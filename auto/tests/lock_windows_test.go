package quietshift

import (
	"syscall"
	"testing"
)

func TestSharingViolation(t *testing.T) {
	p, _ := updater(t)
	ptr, e := syscall.UTF16PtrFromString(p.Entry)
	if e != nil {
		t.Fatal(e)
	}
	h, e := syscall.CreateFile(ptr, syscall.GENERIC_READ, syscall.FILE_SHARE_READ, nil, syscall.OPEN_EXISTING, 0, 0)
	if e != nil {
		t.Fatal(e)
	}
	if replaceable(p.Entry) {
		t.Fatal("missed share lock")
	}
	syscall.CloseHandle(h)
	if !replaceable(p.Entry) {
		t.Fatal("lock was released")
	}
}
