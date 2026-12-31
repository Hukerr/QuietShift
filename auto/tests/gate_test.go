package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Windows runners may supply an 8.3 alias for TEMP. Pin the real installation
// path just as an installer would, without resolving the candidate under test.
func installFixtureDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestInstallAndDamage(t *testing.T) {
	pub, secret, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cfg := trust{ID: "app.example", Public: pub, Target: "linux-x64", Minimum: 12}
	a := file{"worker/worker.exe", 9, fmt.Sprintf("%x", sha256.Sum256([]byte("streaming"))), true}
	b := file{"worker/api.dll", 3, fmt.Sprintf("%x", sha256.Sum256([]byte("api"))), false}
	payload := func(seq string, entries ...file) []byte {
		raw, _ := json.Marshal(entries)
		msg := append([]byte("quietshift/protected/1\napp.example\nlinux-x64\n"+seq+"\n"), raw...)
		return append(ed25519.Sign(secret, msg), msg...)
	}
	good := payload("14", a, b)
	packet := func(signed []byte, data string) *bytes.Reader {
		var buf bytes.Buffer
		binary.Write(&buf, binary.BigEndian, uint32(len(signed)))
		buf.Write(signed)
		buf.WriteString(data)
		return bytes.NewReader(buf.Bytes())
	}
	root := filepath.Join(installFixtureDir(t), "managed")
	deny := func(c trust, signed []byte, data string) {
		t.Helper()
		if install(c, root, packet(signed, data)) == nil {
			t.Fatal("invalid installation accepted")
		}
		files, err := os.ReadDir(root)
		if len(files) != 0 || err != nil && !os.IsNotExist(err) {
			t.Fatal("left partial or unexpected files", files, err)
		}
	}
	bad := bytes.Clone(good)
	bad[0] ^= 1
	deny(cfg, bad, "streamingapi")
	deny(cfg, payload("11", a, b), "streamingapi")
	other := cfg
	other.ID = "other.app"
	deny(other, good, "streamingapi")
	other = cfg
	other.Target = "win32-x64"
	deny(other, good, "streamingapi")
	for _, name := range []string{"../opaque", "/file", "C:/name", "w:file", "AUX.exe", "a/./b", "Worker/WORKER.exe", "a\\b", "file.", "b//name"} {
		c := b
		c.Name = name
		deny(cfg, payload("14", a, c), "streamingapi")
	}
	deny(cfg, good, "streaming")
	deny(cfg, good, "streamingbad")
	if err := install(cfg, root, packet(good, "streamingapi")); err != nil {
		t.Fatal(err)
	}
	if err := install(cfg, root, packet(good, "streamingapi")); err == nil {
		t.Fatal("existing set overwritten")
	}
	_, key, _ := verify(cfg, good)
	worker := filepath.Join(root, key, a.Name)
	contents, err := os.ReadFile(worker)
	if err != nil || string(contents) != "streaming" {
		t.Fatal("wrong worker")
	}
	if info, err := os.Stat(worker); err != nil || runtime.GOOS == "linux" && info.Mode()&0111 != 0111 {
		t.Fatal("worker must be executable")
	}
	if runtime.GOOS == "linux" {
		otherRoot := filepath.Join(installFixtureDir(t), "alias")
		if os.Symlink(root, otherRoot) != nil || install(cfg, otherRoot, packet(payload("15", b), "api")) == nil {
			t.Fatal("linked destination")
		}
	}
}

func TestFixedPath(t *testing.T) {
	dir := installFixtureDir(t)
	cfg := trust{Dir: dir}
	name := "qs-gate"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	for _, d := range []string{dir, installFixtureDir(t)} {
		path := filepath.Join(d, name)
		if err := os.WriteFile(path, []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
		if installed(cfg, path) != (d == dir) {
			t.Fatal("incorrect install location")
		}
	}
}

// The external fixture is a signed application release from the Node CLI.
// Exercise the receiver in a temporary non-system directory without UAC.
func TestSignedNodeData(t *testing.T) {
	dir := os.Getenv("QS_TEST_CATALOG")
	if dir == "" {
		t.Skip("use components-native.py for the Node interop fixture")
	}
	var cfg trust
	raw, err := os.ReadFile(filepath.Join(dir, "test-trust.json"))
	if err != nil || json.Unmarshal(raw, &cfg) != nil || !strings.HasPrefix(cfg.ID, "test.") {
		t.Fatal("missing test identity")
	}
	packet, err := os.ReadFile(filepath.Join(dir, "test-packet.bin"))
	if err != nil {
		t.Fatal(err)
	}
	destination := filepath.Join(dir, "component-machine")
	if err := install(cfg, destination, bytes.NewReader(packet)); err != nil {
		t.Fatal(err)
	}
}
