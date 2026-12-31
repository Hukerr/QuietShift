package acl

import (
	"golang.org/x/sys/windows"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestACL(t *testing.T) {
	if Check(t.TempDir()) == nil {
		t.Fatal("temporary directory permitted")
	}
	for _, s := range []struct {
		text string
		ok   bool
	}{
		{"O:SYD:(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;BU)", true},
		{"O:SYD:(A;;FA;;;SY)(A;;FW;;;BU)", false},
		{"O:BUD:(A;;FR;;;BU)", false},
		{"O:SYD:(A;;FA;;;SY)(A;;WD;;;AU)", false},
	} {
		sd, e := windows.SecurityDescriptorFromString(s.text)
		if e != nil || (descriptor(sd, false) == nil) != s.ok {
			t.Fatal(s, e)
		}
	}
	// Real descriptor access is read-only. The installer must run its own probe.
	t.Log("read-only Program Files policy probe", Check(os.Getenv("ProgramFiles")))
	t.Log("read-only system binary policy probe", Check(filepath.Join(os.Getenv("SystemRoot"), "System32", "where.exe")))
}

func TestReadOnlyProcessAndSCM(t *testing.T) {
	dir := filepath.Join(os.Getenv("SystemRoot"), "System32")
	expected := filepath.Join(dir, "sort.exe")
	if Check(expected) != nil {
		t.Skip("local policy does not trust System32")
	}
	cmd := exec.Command(expected)
	in, e := cmd.StdinPipe()
	if e != nil {
		t.Fatal(e)
	}
	if e = cmd.Start(); e != nil {
		t.Fatal(e)
	}
	defer func() { in.Close(); cmd.Wait() }()
	pid := uint32(cmd.Process.Pid)
	if e = CheckProcess(pid, expected); e != nil {
		t.Fatal("expected image", e)
	}
	if CheckProcess(pid, filepath.Join(dir, "where.exe")) == nil || CheckProcess(0, expected) == nil {
		t.Fatal("unexpected image")
	}
	// A read-only negative observation. EventLog is never the test process.
	if e = CheckService("EventLog", expected); e == nil {
		t.Fatal("service image mismatch not detected")
	}
	t.Log("live process observed, EventLog image mismatch rejected", e)
}
