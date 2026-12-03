package app

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func TestArtifactVersionsAndDiff(t *testing.T) {
	ctx := t.Context()
	db, err := localdb.Open(ctx, filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	svc := &Artifacts{Store: data.New(db, log)}

	a, err := svc.Create(ctx, NewArtifact{Title: "Spec", Body: "line 1\nline 2", Author: "user"})
	if err != nil {
		t.Fatal(err)
	}
	a, err = svc.Write(ctx, a.ID, "line 1\nline 2 updated\nline 3", a.Revision, "agent")
	if err != nil {
		t.Fatal(err)
	}
	a, err = svc.Rename(ctx, a.ID, "Spec v2")
	if err != nil {
		t.Fatal(err)
	}

	versions, err := svc.ListVersions(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(versions) != 2 {
		t.Fatalf("got %d versions, want 2", len(versions))
	}
	if versions[0].Revision != 2 || versions[0].Title != "Spec v2" || versions[0].Added != 2 || versions[0].Removed != 1 {
		t.Fatalf("unexpected v2 summary: %+v", versions[0])
	}
	if versions[1].Revision != 1 || versions[1].Added != 2 || versions[1].Removed != 0 {
		t.Fatalf("unexpected v1 summary: %+v", versions[1])
	}

	diff, err := svc.DiffVersions(ctx, a.ID, -1, 0)
	if err != nil {
		t.Fatal(err)
	}
	if diff.From != 1 || diff.To != 2 || diff.TitleFrom != "Spec" || diff.TitleTo != "Spec v2" {
		t.Fatalf("unexpected diff metadata: %+v", diff)
	}
	if diff.Added != 2 || diff.Removed != 1 || !strings.Contains(diff.Diff, "-line 2\n+line 2 updated\n+line 3") {
		t.Fatalf("unexpected diff content:\n%s", diff.Diff)
	}
}
