package server

import (
	"archive/zip"
	"os"
	"path/filepath"
	"sort"
	"testing"
)

func TestIsProblem(t *testing.T) {
	cases := map[string]bool{
		"2026/12/06 13:48:05 error: rename failed\n":  true,
		"2026/12/06 13:48:05 warn: POST /api/x 400\n": true,
		"2026/12/06 13:48:05 panic: boom\n":           true,
		"2026/12/06 13:48:05 POST /api/tasks 201\n":   false,
		"2026/12/06 13:48:05 config: x\n":             false,
	}
	for s, want := range cases {
		if got := isProblem([]byte(s)); got != want {
			t.Errorf("%q: got %v", s, got)
		}
	}
}

func TestArchiveMonthly(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []string{"20261101.log", "20261102_error.log", "20261201.log", "notes.txt"} {
		_ = os.WriteFile(filepath.Join(dir, n), []byte(n), 0o644)
	}
	l := &dailyLog{dir: dir}
	l.archive("202612")
	left, _ := filepath.Glob(filepath.Join(dir, "*.*"))
	sort.Strings(left)
	if len(left) != 2 || filepath.Base(left[0]) != "20261201.log" || filepath.Base(left[1]) != "notes.txt" {
		t.Fatalf("left: %v", left)
	}
	// 同じ月の取り残しが後から来ても既存の zip に追記される
	_ = os.WriteFile(filepath.Join(dir, "20261115.log"), []byte("late"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "20261101.log"), []byte("dup"), 0o644)
	l.archive("202612")
	zr, err := zip.OpenReader(filepath.Join(dir, "archive", "202611.zip"))
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	var names []string
	for _, f := range zr.File {
		names = append(names, f.Name)
	}
	sort.Strings(names)
	want := []string{"20261101-2.log", "20261101.log", "20261102_error.log", "20261115.log"}
	if len(names) != len(want) {
		t.Fatalf("zip: %v", names)
	}
	for i := range want {
		if names[i] != want[i] {
			t.Fatalf("zip: %v", names)
		}
	}
}
