package files

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/apperr"
)

func TestRootResolve(t *testing.T) {
	base := t.TempDir()
	ws := filepath.Join(base, "ws")
	outside := filepath.Join(base, "outside")
	if err := os.MkdirAll(filepath.Join(ws, "sub"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(ws, ".git"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(outside, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ws, "sub", "a.txt"), []byte("hi"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("no"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(ws, "sub", "a.txt"), filepath.Join(ws, "link-in.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(ws, "link-out.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(ws, "link-dir-out")); err != nil {
		t.Fatal(err)
	}

	root, err := NewRoot(ws)
	if err != nil {
		t.Fatalf("NewRoot: %v", err)
	}

	tests := []struct {
		name     string
		rel      string
		write    bool
		wantCode apperr.Code
	}{
		{name: "empty root", rel: ""},
		{name: "existing file", rel: "sub/a.txt"},
		{name: "new nested file", rel: "newdir/newfile.txt", write: true},
		{name: "symlink inside", rel: "link-in.txt"},
		{name: "dotdot escape", rel: "../outside/secret.txt", wantCode: apperr.Forbidden},
		{name: "nested dotdot escape", rel: "sub/../../outside/secret.txt", wantCode: apperr.Forbidden},
		{name: "absolute path", rel: "/etc/passwd", wantCode: apperr.Invalid},
		{name: "nul byte", rel: "a\x00b", wantCode: apperr.Invalid},
		{name: "symlink outside", rel: "link-out.txt", wantCode: apperr.Forbidden},
		{name: "new file through symlink dir outside", rel: "link-dir-out/new.txt", write: true, wantCode: apperr.Forbidden},
		{name: "read inside .git allowed", rel: ".git/HEAD"},
		{name: "write inside .git forbidden", rel: ".git/HEAD", write: true, wantCode: apperr.Forbidden},
		{name: "write .git itself forbidden", rel: ".git", write: true, wantCode: apperr.Forbidden},
		{name: "dot segment allowed", rel: "./sub/a.txt"},
		{name: "windows reserved CON", rel: "CON", wantCode: apperr.Invalid},
		{name: "windows reserved con with ext", rel: "con.txt", wantCode: apperr.Invalid},
		{name: "windows reserved PRN nested", rel: "sub/PRN", wantCode: apperr.Invalid},
		{name: "windows reserved AUX with ext", rel: "AUX.log", wantCode: apperr.Invalid},
		{name: "windows reserved nul", rel: "nul", wantCode: apperr.Invalid},
		{name: "windows reserved COM1", rel: "COM1", wantCode: apperr.Invalid},
		{name: "windows reserved com9 with ext", rel: "sub/com9.tar.gz", wantCode: apperr.Invalid},
		{name: "windows reserved LPT1", rel: "LPT1", wantCode: apperr.Invalid},
		{name: "windows reserved lpt9 with ext", rel: "lpt9.txt", wantCode: apperr.Invalid},
		{name: "windows non-reserved COM0", rel: "COM0"},
		{name: "windows non-reserved COM10", rel: "COM10"},
		{name: "windows non-reserved console", rel: "console.txt"},
		{name: "trailing dot segment", rel: "foo.", wantCode: apperr.Invalid},
		{name: "nested trailing dot segment", rel: "sub/bar./baz", wantCode: apperr.Invalid},
		{name: "trailing space segment", rel: "foo ", wantCode: apperr.Invalid},
		{name: "nested trailing space segment", rel: "sub/bar /baz", wantCode: apperr.Invalid},
		{name: "colon drive prefix", rel: "C:foo", wantCode: apperr.Invalid},
		{name: "colon ADS stream", rel: "sub/file.txt:stream", wantCode: apperr.Invalid},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var err error
			if tc.write {
				_, err = root.ResolveWrite(tc.rel)
			} else {
				_, err = root.Resolve(tc.rel)
			}
			if tc.wantCode == "" {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("expected error %s, got nil", tc.wantCode)
			}
			var ae *apperr.Error
			if !errors.As(err, &ae) || ae.Code != tc.wantCode {
				t.Fatalf("got error %v, want code %s", err, tc.wantCode)
			}
		})
	}
}
