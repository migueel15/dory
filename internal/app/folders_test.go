package app

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestListFolders(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "alpha"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, "alpha", ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, ".hidden"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "file.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	res, err := ListFolders(root, false)
	if err != nil {
		t.Fatalf("ListFolders: %v", err)
	}
	if res["path"] != root {
		t.Fatalf("path = %v, want %s", res["path"], root)
	}
	folders, ok := res["folders"].([]Folder)
	if !ok {
		t.Fatalf("folders type = %T, want []Folder", res["folders"])
	}
	if len(folders) != 1 || folders[0].Name != "alpha" || !folders[0].Git {
		t.Fatalf("folders = %+v, want [alpha git=true]", folders)
	}

	if runtime.GOOS == "windows" {
		drives, ok := res["drives"].([]string)
		if !ok || len(drives) == 0 {
			t.Fatalf("drives = %#v, want non-empty []string on windows", res["drives"])
		}
		vol := strings.ToUpper(filepath.VolumeName(root)) + `\`
		found := false
		for i, d := range drives {
			if len(d) != 3 || d[1:] != `:\` || d[0] < 'A' || d[0] > 'Z' {
				t.Fatalf("invalid drive entry %q in %v", d, drives)
			}
			if i > 0 && drives[i-1] >= d {
				t.Fatalf("drives not sorted: %v", drives)
			}
			if d == vol {
				found = true
			}
		}
		if !found {
			t.Fatalf("drives %v does not contain temp volume %q", drives, vol)
		}
	} else {
		if _, exists := res["drives"]; exists {
			t.Fatalf("drives should not be set on %s", runtime.GOOS)
		}
	}
}

func TestListFoldersDriveRootWindows(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("windows-only drive root behavior")
	}
	if got := normalizeFolderDir("C:"); got != `C:\` {
		t.Fatalf("normalizeFolderDir(C:) = %q, want C:\\", got)
	}
	if got := normalizeFolderDir("e:"); got != `e:\` {
		t.Fatalf("normalizeFolderDir(e:) = %q, want e:\\", got)
	}
	if got := normalizeFolderDir(`C:\Users`); got != `C:\Users` {
		t.Fatalf("normalizeFolderDir(C:\\Users) = %q, want C:\\Users", got)
	}

	vol := filepath.VolumeName(t.TempDir())
	wantRoot := vol + `\`
	res, err := ListFolders(vol, false)
	if err != nil {
		t.Fatalf("ListFolders(%q): %v", vol, err)
	}
	if res["path"] != wantRoot {
		t.Fatalf("path = %v, want %q", res["path"], wantRoot)
	}
	if res["parent"] != "" {
		t.Fatalf("parent = %v, want empty at drive root", res["parent"])
	}
}

func TestOpenFolderValidation(t *testing.T) {
	if err := OpenFolder(""); err == nil {
		t.Fatal("OpenFolder(\"\") = nil, want error")
	}
	if err := OpenFolder(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Fatal("OpenFolder(missing) = nil, want error")
	}
	file := filepath.Join(t.TempDir(), "note.txt")
	if err := os.WriteFile(file, []byte("hi"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := OpenFolder(file); err == nil {
		t.Fatal("OpenFolder(file) = nil, want error")
	}
}
