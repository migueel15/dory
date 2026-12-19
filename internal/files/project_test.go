package files

import (
	"context"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/apperr"
)

func TestProjectFilesService(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "hello.txt")
	if err := os.WriteFile(path, []byte("before\n"), 0644); err != nil {
		t.Fatal(err)
	}

	svc := &Service{
		ProjectDir: func(context.Context, string) (string, error) { return dir, nil },
	}
	ctx := context.Background()

	entries, err := svc.ListProject(ctx, "project-1", "")
	if err != nil {
		t.Fatalf("ListProject: %v", err)
	}
	if len(entries) != 1 || entries[0].Path != "hello.txt" || entries[0].Kind != "file" {
		t.Fatalf("unexpected project entries: %+v", entries)
	}

	file, err := svc.ReadProject(ctx, "project-1", "hello.txt")
	if err != nil {
		t.Fatalf("ReadProject: %v", err)
	}
	if file.Content != "before\n" || file.Version == "" {
		t.Fatalf("unexpected project file: %+v", file)
	}

	_, err = svc.WriteProject(ctx, "project-1", "hello.txt", "stale\n", "deadbeef")
	var ae *apperr.Error
	if !errors.As(err, &ae) || ae.Code != apperr.RevisionConflict {
		t.Fatalf("expected RevisionConflict for stale version, got %v", err)
	}
	if ae.Params["version"] != file.Version {
		t.Fatalf("expected current version %q in params, got %v", file.Version, ae.Params["version"])
	}

	updated, err := svc.WriteProject(ctx, "project-1", "hello.txt", "after\n", file.Version)
	if err != nil {
		t.Fatalf("WriteProject with current version: %v", err)
	}
	if updated.Content != "after\n" || updated.Version == file.Version {
		t.Fatalf("unexpected updated project file: %+v", updated)
	}

	for _, path := range []string{"../fuera", mustQueryUnescape(t, "..%2f")} {
		_, err := svc.ReadProject(ctx, "project-1", path)
		if !errors.As(err, &ae) || ae.Code != apperr.Forbidden {
			t.Errorf("ReadProject(%q): expected Forbidden, got %v", path, err)
		}
	}
}

func TestProjectFilesServiceRequiresProjectDir(t *testing.T) {
	_, err := (&Service{}).ListProject(context.Background(), "project-1", "")
	var ae *apperr.Error
	if !errors.As(err, &ae) || ae.Code != apperr.Unavailable || ae.Message != "files service not configured" {
		t.Fatalf("expected files service unavailable, got %v", err)
	}
}

func mustQueryUnescape(t *testing.T, value string) string {
	t.Helper()
	decoded, err := url.QueryUnescape(value)
	if err != nil {
		t.Fatal(err)
	}
	return decoded
}
