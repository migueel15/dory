package files

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPreviewReference(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "nota.md")
	if err := os.WriteFile(path, []byte("# Ejemplo"), 0600); err != nil {
		t.Fatal(err)
	}
	data, kind, err := PreviewReference(filepath.ToSlash(path))
	if err != nil || kind != "text/plain" || string(data) != "# Ejemplo" {
		t.Fatalf("preview = %q, %q, %v", data, kind, err)
	}
	for _, bad := range []string{"nota.md", dir, dir + "/../nota.md", dir + "/ausente.md"} {
		if _, _, err := PreviewReference(filepath.ToSlash(bad)); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	link := filepath.Join(dir, "link.md")
	if os.Symlink(path, link) == nil {
		if _, _, err := PreviewReference(filepath.ToSlash(link)); err == nil {
			t.Error("accepted a symlink")
		}
	}
	if err := os.WriteFile(path, []byte{0, 1}, 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := PreviewReference(filepath.ToSlash(path)); err == nil {
		t.Error("accepted binary text")
	}
}
