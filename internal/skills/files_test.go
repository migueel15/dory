package skills

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/data"
)

func TestBinaryFilesAndScriptPermissions(t *testing.T) {
	ctx := context.Background()
	r, home := setup(t)

	pngBytes := []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d}
	if !IsBinaryBytes(pngBytes) {
		t.Fatal("expected PNG header to be detected as binary")
	}
	encoded := EncodeFile(pngBytes)
	if !IsBinaryContent(encoded) {
		t.Fatalf("expected binary prefix, got %q", encoded)
	}
	decoded, isBin, err := DecodeFile(encoded)
	if err != nil || !isBin || !bytes.Equal(decoded, pngBytes) {
		t.Fatalf("DecodeFile: bin=%v err=%v bytes=%x", isBin, err, decoded)
	}

	s, err := Save(ctx, r.Store, data.Skill{
		Name:        "with-assets",
		Description: "Skill with script and image",
		BodyMD:      "Run scripts/run.sh",
		Files: map[string]string{
			"scripts/run.sh":   "echo hi\n",
			"bin/tool":         "#!/usr/bin/env bash\necho tool\n",
			"assets/logo.png":  encoded,
			"templates/a.txt":  "hello",
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}

	base := filepath.Join(home, ".claude", "skills", s.Name)
	gotPNG, err := os.ReadFile(filepath.Join(base, "assets", "logo.png"))
	if err != nil || !bytes.Equal(gotPNG, pngBytes) {
		t.Fatalf("logo.png mismatch: err=%v bytes=%x", err, gotPNG)
	}

	checkPerm := func(rel string, want os.FileMode) {
		t.Helper()
		info, err := os.Stat(filepath.Join(base, filepath.FromSlash(rel)))
		if err != nil {
			t.Fatalf("stat %s: %v", rel, err)
		}
		if got := info.Mode().Perm(); got != want {
			t.Fatalf("%s perm = %o, want %o", rel, got, want)
		}
	}
	checkPerm("scripts/run.sh", 0o755)
	checkPerm("bin/tool", 0o755)
	checkPerm("templates/a.txt", 0o644)
	checkPerm("assets/logo.png", 0o644)

	// If a script's permissions are downgraded on disk, reconcile restores 0o755.
	scriptPath := filepath.Join(base, "scripts", "run.sh")
	if err := os.Chmod(scriptPath, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := r.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	checkPerm("scripts/run.sh", 0o755)
}

func TestImportDirAndGranularFileOps(t *testing.T) {
	ctx := context.Background()
	r, _ := setup(t)

	src := filepath.Join(t.TempDir(), "my-folder-skill")
	for rel, content := range map[string][]byte{
		"SKILL.md":               []byte("---\nname: folder-skill\ndescription: \"Imported skill\"\n---\n\nBody text.\n"),
		"scripts/check.sh":       []byte("#!/bin/sh\necho ok\n"),
		"assets/icon.bin":        {0x00, 0x01, 0x02, 0xff},
		".git/config":            []byte("[core]"),
		"node_modules/pkg/a.js":  []byte("module.exports = 1"),
		".DS_Store":              []byte{0x00, 0x01},
	} {
		full := filepath.Join(src, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, content, 0o644); err != nil {
			t.Fatal(err)
		}
	}

	sk, err := ImportDir(ctx, r.Store, src, ImportOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if sk.Name != "folder-skill" || sk.Description != "Imported skill" || sk.BodyMD != "Body text." {
		t.Fatalf("unexpected imported skill: %+v", sk)
	}
	if len(sk.Files) != 2 {
		t.Fatalf("expected 2 files (ignoring .git, node_modules, .DS_Store), got %d: %v", len(sk.Files), sk.Files)
	}
	if !IsBinaryContent(sk.Files["assets/icon.bin"]) {
		t.Fatalf("expected assets/icon.bin to be base64-encoded")
	}

	// Second import without Overwrite fails with conflict.
	if _, err := ImportDir(ctx, r.Store, src, ImportOptions{}); err == nil {
		t.Fatal("expected conflict on duplicate import without Overwrite")
	}

	// With Overwrite, updates existing skill.
	if err := os.WriteFile(filepath.Join(src, "README.txt"), []byte("v2"), 0o644); err != nil {
		t.Fatal(err)
	}
	sk, err = ImportDir(ctx, r.Store, src, ImportOptions{Overwrite: true})
	if err != nil {
		t.Fatal(err)
	}
	if sk.Version != 2 || sk.Files["README.txt"] != "v2" {
		t.Fatalf("expected version 2 with README.txt, got v%d files=%v", sk.Version, sk.Files)
	}

	// WriteFile, RenameFile, DeleteFile bump version.
	sk, err = WriteFile(ctx, r.Store, sk.ID, "templates/new.txt", []byte("hello"))
	if err != nil || sk.Version != 3 || sk.Files["templates/new.txt"] != "hello" {
		t.Fatalf("WriteFile: v%d err=%v", sk.Version, err)
	}
	sk, err = RenameFile(ctx, r.Store, sk.ID, "templates/new.txt", "templates/renamed.txt")
	if err != nil || sk.Version != 4 || sk.Files["templates/renamed.txt"] != "hello" || sk.Files["templates/new.txt"] != "" {
		t.Fatalf("RenameFile: v%d err=%v files=%v", sk.Version, err, sk.Files)
	}
	sk, err = DeleteFile(ctx, r.Store, sk.ID, "templates/renamed.txt")
	if err != nil || sk.Version != 5 {
		t.Fatalf("DeleteFile: v%d err=%v", sk.Version, err)
	}
	if _, ok := sk.Files["templates/renamed.txt"]; ok {
		t.Fatal("deleted file still present")
	}
}
