package quietshift

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func fixture(t *testing.T, parts ...string) string {
	t.Helper()
	dir, e := filepath.Abs("..")
	if e != nil {
		t.Fatal(e)
	}
	return filepath.Join(append([]string{dir}, parts...)...)
}
func read(t *testing.T, path string) []byte {
	t.Helper()
	b, e := os.ReadFile(path)
	if e != nil {
		t.Fatal(e)
	}
	return b
}
func source(t *testing.T, n int) Source {
	return func(ctx context.Context, name string, start, size int64) (io.ReadCloser, int64, error) {
		raw := read(t, fixture(t, fmt.Sprintf("feed%d", n), name))
		return io.NopCloser(bytes.NewReader(raw[start:])), start, nil
	}
}

// Simulate consent and service transitions. The request bytes and signatures
// are real. No process is elevated and no system service is modified.
type machineTest struct {
	calls, rollbacks                  int
	decline, stale, fail, failRestore bool
	current                           string
}

func (m *machineTest) Prepare(ctx context.Context, p ProtectedPayload) error {
	m.calls++
	if m.decline {
		return ErrDeclined
	}
	var buf bytes.Buffer
	if e := p.Send(&buf); e != nil {
		return e
	}
	header := buf.Next(4)
	n := binary.BigEndian.Uint32(header)
	packet := buf.Next(int(n))
	if !ed25519.Verify(p.set.trust.key, packet[64:], packet[:64]) || !bytes.HasPrefix(packet[64:], []byte("quietshift/protected/1\n")) {
		return ErrSignature
	}
	for _, c := range p.set.components {
		if c.Scope == "machine" {
			for _, file := range c.Files {
				if p.set.VerifyFile(file, bytes.NewReader(buf.Next(int(p.set.files[file].Size)))) != nil {
					return ErrIntegrity
				}
			}
		}
	}
	if buf.Len() != 0 {
		return ErrIntegrity
	}
	return nil
}
func (m *machineTest) Activate(_ context.Context, g Generation) error {
	m.current = g.Digest
	if m.fail {
		return ErrHealth
	}
	return nil
}
func (m *machineTest) Restore(_ context.Context, g Generation) error {
	m.rollbacks++
	if m.failRestore {
		return ErrHealth
	}
	m.current = g.Digest
	return nil
}
func (m *machineTest) Probe(_ context.Context, g Generation) ([]MachineReceipt, error) {
	if m.current != g.Digest {
		return nil, ErrHealth
	}
	if g.Set == nil {
		return nil, nil
	}
	var items []MachineReceipt
	for _, c := range g.Set.components {
		if c.Scope == "machine" {
			r := MachineReceipt{c.ID, c.Role, c.Version, g.Set.files[c.Files[0]].SHA256, true}
			if m.stale && r.Role == "service" && g.Version > 1000000000001 {
				r.Version = "v1.0.0"
			}
			items = append(items, r)
		}
	}
	return items, nil
}
func updater(t *testing.T) (*Portable, *machineTest) {
	dir := os.Getenv("QS_PROCESS_HOME")
	if dir == "" {
		dir = t.TempDir()
	}
	dir, e := filepath.EvalSymlinks(dir)
	if e != nil {
		t.Fatal(e)
	}
	trust, e := NewTrust("test.native", string(read(t, fixture(t, "key.pub"))))
	if e != nil {
		t.Fatal(e)
	}
	orig := read(t, fixture(t, "v1.exe"))
	entry := filepath.Join(dir, "Note.exe")
	if _, e = os.Stat(entry); os.IsNotExist(e) {
		if e = os.WriteFile(entry, orig, 0700); e != nil {
			t.Fatal(e)
		}
	}
	m := &machineTest{}
	p := &Portable{Entry: entry, Trust: trust, Home: filepath.Join(dir, "cache"), Machine: m, Baseline: Generation{1000000000001, sum(orig), nil}}
	p.Hooks = Hooks{
		CanSwitch: func() bool { return true },
		Verify: func(ctx context.Context, file string, next *ComponentSet) error {
			if e := next.CrossCheck(ctx, fixture(t, "bridge")); e != nil {
				return e
			}
			if digest, e := whole(file); e != nil || digest != next.files[next.entry].SHA256 {
				return ErrIntegrity
			}
			return nil
		},
		Start: func(ctx context.Context, g Generation) error {
			out, e := exec.CommandContext(ctx, entry).Output()
			if e != nil {
				return ErrHealth
			}
			if string(out) != fmt.Sprintf("healthy %d\n", g.Version-1000000000000) {
				return ErrHealth
			}
			return nil
		},
		Health:  func(context.Context, Generation) error { return nil },
		Restore: func(context.Context, Generation) error { return nil },
		Stop:    func(context.Context, Generation) error { return nil },
	}
	return p, m
}

func TestPortableHTTPSAndRecovery(t *testing.T) {
	ctx := context.Background()
	p, m := updater(t)
	partial, resumed := false, false
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		file := filepath.Join(fixture(t, "feed2"), filepath.Base(r.URL.Path))
		if strings.Contains(r.URL.Path, "blocks/") {
			file = filepath.Join(fixture(t, "feed2", "blocks"), filepath.Base(r.URL.Path))
			if !partial {
				partial = true
				data := read(t, file)
				w.Header().Set("Content-Length", fmt.Sprint(len(data)))
				_, _ = w.Write(data[:97])
				w.(http.Flusher).Flush()
				return
			}
			if r.Header.Get("Range") == "bytes=97-" {
				resumed = true
			}
		}
		http.ServeFile(w, r, file)
	}))
	defer server.Close()
	src, e := HTTPS(server.URL+"/latest.qsu", server.Client().Transport)
	if e != nil {
		t.Fatal(e)
	}
	_, _, e = p.Update(ctx, src, false)
	if !errors.Is(e, io.ErrUnexpectedEOF) || m.calls != 0 {
		t.Fatal("early effect", e)
	}
	g, stats, e := p.Update(ctx, src, false)
	if e != nil || !resumed || stats.Reused < 98 || g.Set == nil || stats.Downloaded+stats.Reused != g.Set.files["Note.exe"].Size {
		t.Fatal("resume, block dedup or data", e, stats, resumed)
	}
	t.Logf("actual exe bytes fetched=%d reused=%d", stats.Downloaded, stats.Reused)
	first := g
	if _, _, e = p.Update(ctx, src, false); e != nil || m.calls != 1 {
		t.Fatal("duplicate", e)
	}
	if _, _, e = p.Update(ctx, source(t, 1), false); !errors.Is(e, ErrRevision) {
		t.Fatal("stale", e)
	}
	if _, _, e = p.Update(ctx, source(t, 3), false); !errors.Is(e, ErrHealth) {
		t.Fatal("failed worker", e)
	}
	if g, e = p.Recover(); e != nil || g.Digest != first.Digest || m.current != first.Digest {
		t.Fatal("recovery", e)
	}
	if _, _, e = p.Update(ctx, source(t, 3), false); !errors.Is(e, ErrBlocked) {
		t.Fatal("quarantine", e)
	}
	if e = p.FailedBoot(first.Set.Digest()); e != nil {
		t.Fatal("late health", e)
	}
	if g, e = p.Recover(); e != nil || g.Digest != p.Baseline.Digest {
		t.Fatal("baseline", e)
	}
}
func TestBusyDeclinedAndStaleService(t *testing.T) {
	ctx := context.Background()
	p, m := updater(t)
	src := source(t, 2)
	p.Hooks.CanSwitch = func() bool { return false }
	if _, _, e := p.Update(ctx, src, false); !errors.Is(e, ErrBusy) || m.calls != 0 {
		t.Fatal("inactive", e)
	}
	p.Hooks.CanSwitch = func() bool { return true }
	m.decline = true
	if _, _, e := p.Update(ctx, src, false); !errors.Is(e, ErrDeclined) {
		t.Fatal("declined", e)
	}
	m.decline = false
	if _, _, e := p.Update(ctx, src, false); !errors.Is(e, ErrDeclined) || m.calls != 1 {
		t.Fatal("asked again", e)
	}
	m.stale = true
	if _, _, e := p.Update(ctx, src, true); !errors.Is(e, ErrHealth) || m.rollbacks != 1 {
		t.Fatal("stale service", e)
	}
	if b, e := whole(p.Entry); e != nil || b != p.Baseline.Digest {
		t.Fatal("wrong restored exe", e)
	}
}
func TestSameTagCrossingAndInterruptedService(t *testing.T) {
	ctx := context.Background()
	p, m := updater(t)
	src := source(t, 1)
	g, stats, e := p.Update(ctx, src, false)
	if e != nil || stats.Downloaded != 0 || g.Set == nil {
		t.Fatal("same tag", stats, e)
	}
	m.fail, m.failRestore = true, true
	if _, _, e = p.Update(ctx, source(t, 2), false); !errors.Is(e, ErrRecovery) {
		t.Fatal(e)
	}
	m.failRestore = false
	if g, e = p.Recover(); e != nil || m.rollbacks != 2 || g.Set == nil || g.Digest != p.Baseline.Digest {
		t.Fatal("retry", e)
	}
}
func TestHardExitDuringTrial(t *testing.T) {
	p, m := updater(t)
	if os.Getenv("QS_PROCESS_HOME") != "" {
		p.Hooks.Health = func(context.Context, Generation) error { os.Exit(71); return nil }
		_, _, e := p.Update(context.Background(), source(t, 2), false)
		t.Fatal(e)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestHardExitDuringTrial$")
	cmd.Env = append(os.Environ(), "QS_PROCESS_HOME="+filepath.Dir(p.Entry))
	out, e := cmd.CombinedOutput()
	if e == nil || cmd.ProcessState.ExitCode() != 71 {
		t.Fatal(e, string(out))
	}
	if hash, e := whole(p.Entry); e != nil || hash != sum(read(t, fixture(t, "v2.exe"))) {
		t.Fatal("child never reached trial")
	}
	for i := 0; i < 2; i++ {
		old, e := p.Recover()
		if e != nil || old.Digest != p.Baseline.Digest || m.rollbacks != 1 {
			t.Fatal(e)
		}
	}
	if _, _, e = p.Update(context.Background(), source(t, 2), false); !errors.Is(e, ErrBlocked) {
		t.Fatal(e)
	}
}
func TestDenyWrongPairCorruptionAndForeignGate(t *testing.T) {
	p, m := updater(t)
	ctx := context.Background()
	src := source(t, 2)
	for _, target := range []string{"latest.qsu", "components.qsu", "block"} {
		inject := func(ctx context.Context, name string, off, size int64) (io.ReadCloser, int64, error) {
			if target == "latest.qsu" && name == target {
				return source(t, 1)(ctx, name, off, size)
			}
			r, x, e := src(ctx, name, off, size)
			if name == target || target == "block" && strings.HasPrefix(name, "blocks/") {
				data, _ := io.ReadAll(r)
				r.Close()
				data[0] ^= 1
				return io.NopCloser(bytes.NewReader(data)), x, e
			}
			return r, x, e
		}
		if _, _, e := p.Update(ctx, inject, false); e == nil || m.calls != 0 {
			t.Fatal(target, e)
		}
	}
	g := FixedGate{Root: filepath.Dir(p.Entry), SHA256: p.Baseline.Digest}
	if _, e := g.fixed(); !errors.Is(e, ErrAuthorization) {
		t.Fatal("unauthorized path")
	}
}

func TestFixedSlotReceipt(t *testing.T) {
	p, _ := updater(t)
	g, e := p.Trust.OfferComponents(context.Background(), source(t, 2), true)
	if e != nil {
		t.Fatal(e)
	}
	dir, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	// Fake files only. Elevation is never attempted.
	name := "qs-gate"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if e = os.WriteFile(filepath.Join(dir, name), []byte("pinned"), 0600); e != nil {
		t.Fatal(e)
	}
	root := filepath.Join(dir, "component-machine", g.Catalog())
	if e = os.MkdirAll(filepath.Join(root, "protected"), 0700); e != nil {
		t.Fatal(e)
	}
	var items []MachineReceipt
	for _, c := range g.Components() {
		if c.Scope != "machine" {
			continue
		}
		file := c.Files[0]
		if e = os.WriteFile(filepath.Join(root, file), read(t, fixture(t, "v2.exe")), 0700); e != nil {
			t.Fatal(e)
		}
		f, _ := g.File(file)
		items = append(items, MachineReceipt{c.ID, c.Role, c.Version, f.SHA256, true})
	}
	if g.VerifyReceipts(items) != nil || g.VerifyReceipts(items[:1]) == nil || g.VerifyReceipts(append(items, items[0])) == nil {
		t.Fatal("receipt census")
	}
	items[0].SHA256 = strings.Repeat("0", 64)
	if g.VerifyReceipts(items) == nil {
		t.Fatal("unrelated image")
	}
	gate := FixedGate{Root: dir, SHA256: sum([]byte("pinned")), CheckACL: func(string) error { return nil }, CheckPublisher: func(string) error { return nil }}
	if _, e = gate.Resolve(g, "worker", "admin", "v1.0.1"); e != nil {
		t.Fatal(e)
	}
	if _, e = gate.Resolve(g, "worker", "service", "v1.0.1"); e == nil {
		t.Fatal("role")
	}
	if _, e = gate.Resolve(g, "worker", "admin", "v1.0.2"); e == nil {
		t.Fatal("minimum")
	}
	items[0].SHA256 = sum(read(t, fixture(t, "v2.exe")))
	selected := ""
	agent := MachineSlots{Trust: p.Trust, Gate: gate,
		Required:    map[string]Requirement{"worker": {"admin", "machine", "v1.0.1", true}, "service": {"service", "machine", "v1.0.1", true}},
		Select:      func(_ context.Context, digest string) error { selected = digest; return nil },
		RestoreSlot: func(_ context.Context, digest string) error { selected = digest; return nil },
		Observe:     func(context.Context) ([]MachineReceipt, error) { return items, nil }}
	ctx := context.Background()
	gen := Generation{g.Version(), items[0].SHA256, g}
	if agent.Prepare(ctx, ProtectedPayload{set: g}) != nil || agent.Activate(ctx, gen) != nil || selected != g.Catalog() {
		t.Fatal("slot not selected")
	}
	if _, e = agent.Probe(ctx, gen); e != nil {
		t.Fatal(e)
	}
	items[1].Healthy = false
	if _, e = agent.Probe(ctx, gen); !errors.Is(e, ErrHealth) {
		t.Fatal("stale service", e)
	}
	if e = agent.Restore(ctx, p.Baseline); e != nil || selected != "" {
		t.Fatal("restore", e)
	}
	delete(agent.Required, "worker")
	if e = agent.Activate(ctx, gen); !errors.Is(e, ErrAuthorization) || selected != "" {
		t.Fatal("undeclared worker", e)
	}
	agent.Required["worker"] = Requirement{"admin", "machine", "v1.0.1", true}
	agent.Trust.id = "other.app"
	if e = agent.Activate(ctx, gen); !errors.Is(e, ErrAuthorization) {
		t.Fatal("wrong installation")
	}
	if e = os.WriteFile(filepath.Join(root, "spare.dll"), []byte("unlisted"), 0600); e != nil {
		t.Fatal(e)
	}
	if _, e = gate.Resolve(g, "worker", "admin", "v1.0.1"); e == nil {
		t.Fatal("foreign DLL")
	}
}

func TestLateBusyAllowsRetry(t *testing.T) {
	p, _ := updater(t)
	checks := 0
	p.Hooks.CanSwitch = func() bool { checks++; return checks != 3 }
	if _, _, e := p.Update(context.Background(), source(t, 2), false); !errors.Is(e, ErrBusy) {
		t.Fatal(e)
	}
	if _, _, e := p.Update(context.Background(), source(t, 2), false); e != nil {
		t.Fatal("busy quarantined", e)
	}
}

func TestStaleMachineCannotStartOrMasqueradeAsCurrent(t *testing.T) {
	ctx := context.Background()
	p, m := updater(t)
	launches := 0
	start := p.Hooks.Start
	p.Hooks.Start = func(ctx context.Context, g Generation) error {
		launches++
		return start(ctx, g)
	}
	m.stale = true
	if _, _, e := p.Update(ctx, source(t, 2), false); !errors.Is(e, ErrHealth) || launches != 0 {
		t.Fatal("stale privileged version at start", e, launches)
	}
	p, m = updater(t)
	g, _, e := p.Update(ctx, source(t, 2), false)
	if e != nil {
		t.Fatal(e)
	}
	m.stale = true
	if active, e := p.Recover(); !errors.Is(e, ErrHealth) || active.Set == nil || active.Set.Digest() != g.Set.Digest() {
		t.Fatal("cold recovery lost stale machine", e)
	}
	if _, _, e = p.Update(ctx, source(t, 2), false); !errors.Is(e, ErrHealth) {
		t.Fatal("stale machine mistaken for successful no-op", e)
	}
	if e = p.FailedBoot(g.Set.Digest()); e != nil {
		t.Fatal(e)
	}
	if active, e := p.Recover(); e != nil || active.Digest != p.Baseline.Digest {
		t.Fatal("stale installation fallback", e)
	}
}

func TestHighestFaultIsNotForgottenAfterFailedBoot(t *testing.T) {
	p, _ := updater(t)
	ctx := context.Background()
	second, _, e := p.Update(ctx, source(t, 2), false)
	if e != nil {
		t.Fatal(e)
	}
	if _, _, e = p.Update(ctx, source(t, 3), false); !errors.Is(e, ErrHealth) {
		t.Fatal(e)
	}
	if e = p.FailedBoot(second.Set.Digest()); e != nil {
		t.Fatal(e)
	}
	if _, _, e = p.Update(ctx, source(t, 3), false); !errors.Is(e, ErrBlocked) {
		t.Fatal("bad third version was retried", e)
	}
}

func TestCommittedUpdateRetainsOnlyRecoveryBackups(t *testing.T) {
	p, _ := updater(t)
	ctx := context.Background()
	for _, i := range []int{2, 4, 5} {
		if _, _, e := p.Update(ctx, source(t, i), false); e != nil {
			t.Fatal(e)
		}
	}
	backups, e := filepath.Glob(filepath.Join(p.Home, "backup-*.bin"))
	if e != nil || len(backups) != 2 {
		t.Fatal("only the original and last confirmed binaries are needed", len(backups), e)
	}
	receipts, e := filepath.Glob(filepath.Join(p.Home, "*.qsu"))
	if e != nil || len(receipts) != 2 {
		t.Fatal("retired signed manifests", len(receipts), e)
	}
	for _, i := range []int{4, 1} {
		active, err := p.Recover()
		if err != nil || active.Set == nil {
			t.Fatal("cold start", err)
		}
		if e = p.FailedBoot(active.Set.Digest()); e != nil {
			t.Fatal(e)
		}
		active, err = p.Recover()
		if err != nil || active.Digest != sum(read(t, fixture(t, fmt.Sprintf("v%d.exe", i)))) {
			t.Fatal("incorrect recovery target", err)
		}
	}
}
