//go:build linux

package devnode

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEnsureKeystoreCreatesWith0600(t *testing.T) {
	home := t.TempDir()
	runner := &scriptRunner{runFn: func(_ context.Context, cmd Command) ([]byte, []byte, error) {
		var ks string
		for i := 0; i < len(cmd.Args)-1; i++ {
			if cmd.Args[i] == "-keystore" {
				ks = cmd.Args[i+1]
			}
		}
		if ks == "" {
			t.Fatal("missing -keystore argument")
		}
		if err := os.WriteFile(ks, []byte("fake-pkcs12"), 0o644); err != nil {
			t.Fatal(err)
		}
		return nil, nil, nil
	}}
	path, err := EnsureKeystore(context.Background(), home, runner, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	if path != KeystorePathForHome(home) {
		t.Fatalf("unexpected path: %s", path)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Fatalf("keystore mode = %o, want 0600", mode)
	}
}

func TestImportKeystoreRequiresForce(t *testing.T) {
	home := t.TempDir()
	existing := KeystorePathForHome(home)
	writeTestFile(t, existing, "old-key", 0o600)

	src := filepath.Join(t.TempDir(), "new.keystore")
	writeTestFile(t, src, "new-key", 0o600)

	if err := ImportKeystore(home, src, false); err == nil {
		t.Fatal("expected error when importing over existing keystore without force")
	}
	data, _ := os.ReadFile(existing)
	if string(data) != "old-key" {
		t.Fatalf("keystore was overwritten without force: %q", string(data))
	}

	if err := ImportKeystore(home, src, true); err != nil {
		t.Fatalf("import with force failed: %v", err)
	}
	data, _ = os.ReadFile(existing)
	if string(data) != "new-key" {
		t.Fatalf("keystore content = %q, want new-key", string(data))
	}
}

func TestExportKeystoreCopiesWith0600(t *testing.T) {
	home := t.TempDir()
	writeTestFile(t, KeystorePathForHome(home), "exported-key", 0o600)
	dest := filepath.Join(t.TempDir(), "out.keystore")
	if err := ExportKeystore(context.Background(), home, dest, nil, nil); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(dest)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "exported-key" {
		t.Fatalf("exported content = %q, want exported-key", string(data))
	}
	info, err := os.Stat(dest)
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Fatalf("exported mode = %o, want 0600", mode)
	}
}

func TestFingerprintVariantAndDevapp(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "mobile", "a.txt"), "mobile", 0o600)
	writeTestFile(t, filepath.Join(root, "devapp", "b.txt"), "devapp-1", 0o600)
	ks := filepath.Join(t.TempDir(), "dev.keystore")
	writeTestFile(t, ks, "ks", 0o600)

	runner := &scriptRunner{runFn: func(_ context.Context, cmd Command) ([]byte, []byte, error) {
		var files []string
		for _, a := range cmd.Args {
			switch a {
			case "mobile":
				files = append(files, "mobile/a.txt")
			case "devapp":
				files = append(files, "devapp/b.txt")
			}
		}
		return []byte(strings.Join(files, "\x00") + "\x00"), nil, nil
	}}
	ctx := context.Background()

	dev1, err := fingerprint(ctx, root, VariantDevserver, ks, runner, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	trial1, err := fingerprint(ctx, root, VariantTrial, ks, runner, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	if dev1 == trial1 {
		t.Fatal("devserver and trial produced the same fingerprint")
	}

	writeTestFile(t, filepath.Join(root, "devapp", "b.txt"), "devapp-2", 0o600)
	dev2, err := fingerprint(ctx, root, VariantDevserver, ks, runner, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	trial2, err := fingerprint(ctx, root, VariantTrial, ks, runner, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	if dev2 == dev1 {
		t.Fatal("devapp change did not change devserver fingerprint")
	}
	if trial2 != trial1 {
		t.Fatal("devapp change changed trial fingerprint")
	}
}
