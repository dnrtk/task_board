package server

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestWriteFileAtomicRetry(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "data.json")
	_ = os.WriteFile(p, []byte("old"), 0o644)
	n := 0
	renameFn = func(a, b string) error {
		n++
		if n < 3 {
			return errors.New("Access is denied.")
		}
		return os.Rename(a, b)
	}
	defer func() { renameFn = os.Rename }()
	if err := writeFileAtomic(p, []byte("new"), 0o644); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(p); string(b) != "new" || n != 3 {
		t.Fatalf("got %q after %d tries", b, n)
	}
}

func TestWriteFileAtomicFallback(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "data.json")
	_ = os.WriteFile(p, []byte("old"), 0o644)
	renameFn = func(a, b string) error { return errors.New("Access is denied.") }
	defer func() { renameFn = os.Rename }()
	if err := writeFileAtomic(p, []byte("new"), 0o644); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(p); string(b) != "new" {
		t.Fatalf("got %q", b)
	}
	if _, err := os.Stat(p + ".tmp"); !os.IsNotExist(err) {
		t.Fatal("tmp left behind")
	}
}

func TestMutateRollbackOnSaveError(t *testing.T) {
	dir := t.TempDir()
	s, err := openStore(filepath.Join(dir, "data.json"))
	if err != nil {
		t.Fatal(err)
	}
	before := len(s.d.Projects)
	renameFn = func(a, b string) error { return errors.New("denied") }
	// 直接上書きも失敗させるため、保存先をディレクトリにする
	s.path = dir
	defer func() { renameFn = os.Rename }()
	err = s.mutate(func(d *Data) error { d.Projects = append(d.Projects, Project{ID: "px", Name: "x"}); return nil })
	if err == nil || len(s.d.Projects) != before {
		t.Fatalf("err=%v projects=%d want %d", err, len(s.d.Projects), before)
	}
}
