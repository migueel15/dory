package files

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestGoSearcher(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.go"), []byte("package main\nfunc HelloWorld() {}\nfunc hello() {}\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "b.txt"), []byte("Hello there\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "bin.dat"), []byte{0x00, 'H', 'e', 'l', 'l', 'o'}, 0644); err != nil {
		t.Fatal(err)
	}

	s := goSearcher{}
	ctx := context.Background()

	// Case-insensitive literal
	res, err := s.Search(ctx, dir, SearchQuery{Query: "hello"})
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if len(res.Files) != 2 {
		t.Fatalf("expected 2 files (binary skipped), got %+v", res.Files)
	}

	// Case-sensitive + include glob
	res, err = s.Search(ctx, dir, SearchQuery{Query: "Hello", Case: true, Include: "*.go"})
	if err != nil {
		t.Fatalf("search case+include: %v", err)
	}
	if len(res.Files) != 1 || res.Files[0].Path != "a.go" || len(res.Files[0].Matches) != 1 {
		t.Fatalf("unexpected result: %+v", res)
	}

	// Whole word
	res, err = s.Search(ctx, dir, SearchQuery{Query: "hello", Word: true})
	if err != nil {
		t.Fatalf("search word: %v", err)
	}
	total := 0
	for _, f := range res.Files {
		total += len(f.Matches)
	}
	if total != 2 { // "hello()" in a.go and "Hello" in b.txt (not HelloWorld)
		t.Fatalf("expected 2 whole-word matches, got %d: %+v", total, res.Files)
	}

	// Regex
	res, err = s.Search(ctx, dir, SearchQuery{Query: `func\s+H\w+`, Regex: true, Case: true})
	if err != nil {
		t.Fatalf("search regex: %v", err)
	}
	if len(res.Files) != 1 || len(res.Files[0].Matches) != 1 {
		t.Fatalf("unexpected regex result: %+v", res)
	}
}
