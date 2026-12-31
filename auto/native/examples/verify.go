// Offline CI preflight for examples/portable.json. No downloads or elevation.
// Keep the known-good configuration separate from the feed. In production
// bind the application's identity and public key at the trusted entry point.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	qs "example.com/nativeapp/internal/quietshift"
)

func read(file string) ([]byte, error) {
	f, e := os.Open(file)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	buf, e := io.ReadAll(io.LimitReader(f, (16<<20)+1))
	if e != nil || len(buf) > 16<<20 {
		return nil, errors.New("invalid input")
	}
	return buf, nil
}
func verify(config, feed, exe, expectedTag string) error {
	var pin struct{ ID, PublicKey string }
	raw, e := read(config)
	if e != nil || json.Unmarshal(raw, &pin) != nil {
		return errors.New("missing installation identity")
	}
	trust, e := qs.NewTrust(pin.ID, pin.PublicKey)
	if e != nil {
		return e
	}
	a, e := read(filepath.Join(feed, "components.qsu"))
	if e != nil {
		return e
	}
	b, e := read(filepath.Join(feed, "latest.qsu"))
	if e != nil {
		return e
	}
	set, e := trust.VerifyPair(a, b)
	if e != nil {
		return e
	}
	expected, e := qs.Serial(expectedTag)
	if e != nil || set.Version() != expected || set.Entry() != "Note.exe" || len(set.Components()) != 3 {
		return qs.ErrRevision
	}
	e = set.Require(map[string]qs.Requirement{
		"main":    {Role: "app", Scope: "user", Minimum: "v1.0.0"},
		"worker":  {Role: "admin", Scope: "machine", Minimum: "v1.0.0", SameImage: true},
		"service": {Role: "service", Scope: "machine", Minimum: "v1.0.0", SameImage: true},
	})
	if e != nil {
		return e
	}
	f, e := os.Open(exe)
	if e != nil {
		return e
	}
	defer f.Close()
	if e = set.VerifyFile(set.Entry(), f); e != nil {
		return e
	}
	fmt.Printf("verified %s %s %s\n", expectedTag, set.Entry(), set.Digest())
	return nil
}

func main() {
	if len(os.Args) != 5 {
		fmt.Fprintln(os.Stderr, "verify TRUSTED_CONFIG FEED EXE vX.Y.Z")
		os.Exit(2)
	}
	if err := verify(os.Args[1], os.Args[2], os.Args[3], os.Args[4]); err != nil {
		fmt.Fprintln(os.Stderr, "verification failed")
		os.Exit(1)
	}
}
