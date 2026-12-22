package files

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/apperr"
)

func TestReadOutsideWorkspace(t *testing.T) {
	ctx := context.Background()
	ws, other := t.TempDir(), t.TempDir()
	inside, outside := filepath.Join(ws, "in.txt"), filepath.Join(other, "mi archivo.txt")
	for _, p := range []string{inside, outside} {
		if err := os.WriteFile(p, []byte("hola"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	noFolder := func(context.Context, string) (string, error) {
		return "", apperr.New(apperr.NotFound, "thread has no workspace folder")
	}
	withFolder := func(context.Context, string) (string, error) { return ws, nil }
	for name, dir := range map[string]func(context.Context, string) (string, error){"folder": withFolder, "no folder": noFolder} {
		f, err := (&Service{Dir: dir}).Read(ctx, "t", filepath.ToSlash(outside))
		if err != nil || f.Content != "hola" || !f.ReadOnly {
			t.Fatalf("%s: got %+v, %v", name, f, err)
		}
	}

	s := &Service{Dir: withFolder}
	if f, err := s.Read(ctx, "t", inside); err != nil || f.Path != "in.txt" || f.ReadOnly {
		t.Fatalf("inside: got %+v, %v", f, err)
	}
	if f, err := s.Read(ctx, "t", "/in.txt"); err != nil || f.Path != "in.txt" {
		t.Fatalf("from the root of the repository: got %+v, %v", f, err)
	}
	if _, err := s.Write(ctx, "t", outside, "x", ""); err == nil {
		t.Fatal("a file outside the workspace was written")
	}
	up, err := filepath.Rel(ws, outside)
	if err != nil {
		t.Fatal(err)
	}
	if f, err := s.Read(ctx, "t", filepath.ToSlash(up)); err != nil || f.Content != "hola" || !f.ReadOnly || !filepath.IsAbs(f.Path) {
		t.Fatalf("relative to the folder of the agent: got %+v, %v", f, err)
	}
	if _, err := s.Write(ctx, "t", filepath.ToSlash(up), "x", ""); err == nil {
		t.Fatal("a relative path wrote outside the workspace")
	}
	if err := os.Symlink(outside, filepath.Join(ws, "link.txt")); err == nil {
		if f, err := s.Read(ctx, "t", "link.txt"); err != nil || f.Content != "hola" || !f.ReadOnly {
			t.Fatalf("link to the outside: got %+v, %v", f, err)
		}
	}
}

func TestReadPDF(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	pdf, fake := filepath.Join(dir, "a.pdf"), filepath.Join(dir, "b.pdf")
	for p, body := range map[string]string{pdf: "%PDF-1.7 x", fake: "hola"} {
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	s := &Service{Dir: func(context.Context, string) (string, error) { return t.TempDir(), nil }}
	if raw, err := s.ReadPDF(ctx, "t", pdf, 100); err != nil || string(raw) != "%PDF-1.7 x" {
		t.Fatalf("got %q, %v", raw, err)
	}
	if _, err := s.ReadPDF(ctx, "t", fake, 100); apperr.CodeOf(err) != apperr.Invalid {
		t.Fatalf("not a PDF: got %v", err)
	}
	if _, err := s.ReadPDF(ctx, "t", pdf, 4); apperr.CodeOf(err) != apperr.PayloadTooLarge {
		t.Fatalf("too large: got %v", err)
	}
	if _, err := s.Read(ctx, "t", dir); apperr.CodeOf(err) != apperr.Invalid {
		t.Fatalf("a directory: got %v", err)
	}
}

func TestDriveRootContainsItsFiles(t *testing.T) {
	top := filepath.VolumeName(t.TempDir()) + string(filepath.Separator)
	r := &Root{dir: top}
	if !r.contains(filepath.Join(top, "a.txt")) {
		t.Fatalf("%s does not contain its own files", top)
	}
}
