// Package quietshift wraps the optional Auto bridge. Use on a background
// thread under the signed-in user, never inside an elevated service.
package quietshift

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

var configureProcess = func(*exec.Cmd) {}

// Offer identifies the same signed application manifest the caller supplied.
// The host still validates the manifest, binary signer and application policy.
type Offer struct {
	Format  string `json:"format"`
	ID      string `json:"id"`
	Status  string `json:"status"`
	Tag     string `json:"tag"`
	Version uint64 `json:"version"`
	Digest  string `json:"digest"`
	SDK     string `json:"sdk"`
}

// SDKStatus is the result of a check independent of the application feed.
type SDKStatus struct {
	Enabled bool   `json:"enabled"`
	Policy  string `json:"policy"`
	Active  string `json:"active"`
	Bundled string `json:"bundled"`
}

func invoke(ctx context.Context, dir string, args []string, manifest []byte, out any) error {
	if !filepath.IsAbs(dir) {
		return errors.New("invalid bridge directory")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	exe := "node"
	if runtime.GOOS == "windows" {
		exe += ".exe"
	}
	cmd := exec.CommandContext(ctx, filepath.Join(dir, "runtime", exe), append([]string{filepath.Join(dir, "start.cjs")}, args...)...)
	cmd.Dir = dir
	configureProcess(cmd)
	cmd.Env = []string{}
	for _, name := range []string{"SystemRoot", "SystemDrive", "USERPROFILE", "LOCALAPPDATA", "TEMP", "TMP", "HOME", "LANG"} {
		if v, ok := os.LookupEnv(name); ok {
			cmd.Env = append(cmd.Env, name+"="+v)
		}
	}
	cmd.Stdin = bytes.NewReader(manifest)
	cmd.WaitDelay = time.Second
	reply, err := cmd.Output()
	if err != nil || len(reply) > 8192 || json.Unmarshal(reply, out) != nil {
		return errors.New("QuietShift bridge unavailable")
	}
	return nil
}

// RefreshSDK works even when the application feed is offline or returns 304.
// Schedule it from a single background worker, never from a UI callback.
func RefreshSDK(ctx context.Context, dir string) (SDKStatus, error) {
	var out SDKStatus
	if err := invoke(ctx, dir, []string{"sdk", "check"}, nil, &out); err != nil {
		return SDKStatus{}, err
	}
	if out.Policy == "" || out.Active == "" || out.Bundled == "" {
		return SDKStatus{}, errors.New("invalid SDK status")
	}
	return out, nil
}

func Inspect(ctx context.Context, dir, appID, current string, manifest []byte) (Offer, error) {
	var out Offer
	if len(manifest) == 0 || len(manifest) > 16<<20 {
		return out, errors.New("invalid bridge arguments")
	}
	if err := invoke(ctx, dir, []string{"native", current, "--stdin"}, manifest, &out); err != nil {
		return Offer{}, err
	}
	digest := sha256.Sum256(manifest)
	if out.Format != "quietshift/offer/1" || out.ID != appID || out.Digest != hex.EncodeToString(digest[:]) ||
		out.SDK == "" || out.Version == 0 || (out.Status != "available" && out.Status != "unchanged") {
		return Offer{}, errors.New("invalid QuietShift response")
	}
	return out, nil
}
