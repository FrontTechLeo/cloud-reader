package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestShouldIgnore(t *testing.T) {
	if !shouldIgnore(".git/config") {
		t.Fatal("expected .git/config to be ignored")
	}
	if !shouldIgnore("node_modules/pkg/index.js") {
		t.Fatal("expected node_modules to be ignored")
	}
	if !shouldIgnore("docs/.DS_Store") {
		t.Fatal("expected .DS_Store to be ignored")
	}
	if shouldIgnore("docs/README.md") {
		t.Fatal("expected docs/README.md to be included")
	}
}

func TestCollectFiles(t *testing.T) {
	dir := t.TempDir()
	_ = os.MkdirAll(filepath.Join(dir, ".git"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, ".git", "HEAD"), []byte("ref"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "README.md"), []byte("# Hi"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "a.png"), []byte{1, 2, 3}, 0o644)

	files, total, err := collectFiles(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 2 || total != 7 {
		t.Fatalf("expected 2 files / 7 bytes, got %d files / %d bytes", len(files), total)
	}
}
