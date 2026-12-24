package devnode

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInstanceIDStableAndDistinct(t *testing.T) {
	base := t.TempDir()
	a := filepath.Join(base, "alpha")
	b := filepath.Join(base, "beta")
	if err := os.MkdirAll(a, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(b, 0o700); err != nil {
		t.Fatal(err)
	}
	first := InstanceID(a)
	second := InstanceID(filepath.Join(a, "."))
	if first != second {
		t.Fatalf("ID changed for the same path: %q != %q", first, second)
	}
	if first == InstanceID(b) {
		t.Fatalf("different paths got the same ID %q", first)
	}
	if !strings.HasPrefix(first, "alpha-") || len(first) != len("alpha-")+8 {
		t.Fatalf("unexpected ID %q", first)
	}
}

func TestSaveInstanceIsAtomicAndPrivate(t *testing.T) {
	dir := t.TempDir()
	inst := Instance{
		ID: "alpha-12345678", Worktree: "/tmp/alpha", Branch: "main",
		DataDir: dir, Status: StatusReady, CorePort: 9001, WebPort: 9002,
		URL: "http://127.0.0.1:9002", MCPURL: "http://127.0.0.1:9001/mcp",
		Seed: "empty", Logs: Logs{Core: filepath.Join(dir, "core.log"), Web: filepath.Join(dir, "web.log")},
	}
	if err := SaveInstance(dir, inst); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(dir, "instance.json"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("instance.json permissions = %o, want 600", info.Mode().Perm())
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if entry.Name() != "instance.json" {
			t.Fatalf("leftover temporary file %q", entry.Name())
		}
	}
	data, err := os.ReadFile(filepath.Join(dir, "instance.json"))
	if err != nil {
		t.Fatal(err)
	}
	var loaded Instance
	if err := json.Unmarshal(data, &loaded); err != nil {
		t.Fatal(err)
	}
	if loaded != inst {
		t.Fatalf("loaded %+v, want %+v", loaded, inst)
	}

	loaded.Status = StatusStopped
	if err := SaveInstance(dir, loaded); err != nil {
		t.Fatal(err)
	}
	again, err := LoadInstance(dir)
	if err != nil {
		t.Fatal(err)
	}
	if again.Status != StatusStopped {
		t.Fatalf("status = %q, want %q", again.Status, StatusStopped)
	}
}
