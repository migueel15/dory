package app

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func historyArtifacts(t *testing.T) (*Artifacts, *oplog.Log) {
	t.Helper()
	ctx := context.Background()
	db, err := localdb.Open(ctx, filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	return &Artifacts{Store: data.New(db, log), DataDir: t.TempDir()}, log
}

func revisions(t *testing.T, s *Artifacts, id string) []int64 {
	t.Helper()
	list, err := s.Store.ArtifactVersions().List(context.Background(), id)
	if err != nil {
		t.Fatal(err)
	}
	out := []int64{}
	for _, v := range list {
		out = append(out, v.Revision)
	}
	return out
}

// age moves the recorded time of some versions back.
func age(t *testing.T, s *Artifacts, id string, by time.Duration, revs ...int64) {
	t.Helper()
	at := time.Now().Add(-by).UTC().Format(time.RFC3339Nano)
	for _, r := range revs {
		if _, err := s.Store.LocalDB().Exec(`UPDATE artifact_versions SET created_at = ? WHERE artifact_id = ? AND revision = ?`, at, id, r); err != nil {
			t.Fatal(err)
		}
	}
}

func TestArtifactVersionsCoalesce(t *testing.T) {
	ctx := context.Background()
	s, _ := historyArtifacts(t)
	a, err := s.Create(ctx, NewArtifact{Title: "Notas", Body: "uno", Author: "user"})
	if err != nil {
		t.Fatal(err)
	}
	write := func(body, author string) {
		t.Helper()
		if a, err = s.Write(ctx, a.ID, body, a.Revision, author); err != nil {
			t.Fatal(err)
		}
	}
	// One writer typing: the saves in between fold into the last one.
	write("uno\ndos", "user")
	write("uno\ndos\ntres", "user")
	write("uno\ndos\ntres\ncuatro", "user")
	if got := revisions(t, s, a.ID); !slices.Equal(got, []int64{1, 4}) {
		t.Fatalf("after a burst = %v, want [1 4]", got)
	}
	// Another writer keeps what the first one left.
	write("uno\ndos\ntres\ncuatro\ncinco", "agent")
	write("uno\ndos\ntres\ncuatro\ncinco\nseis", "user")
	if got := revisions(t, s, a.ID); !slices.Equal(got, []int64{1, 4, 5, 6}) {
		t.Fatalf("after another writer = %v", got)
	}
	// A long session still leaves a version every burst.
	age(t, s, a.ID, 20*time.Minute, 1, 4, 5)
	age(t, s, a.ID, time.Minute, 6)
	write("siete", "user")
	if got := revisions(t, s, a.ID); !slices.Equal(got, []int64{1, 4, 5, 6, 7}) {
		t.Fatalf("after a long burst = %v", got)
	}
	// A pause starts a new version.
	age(t, s, a.ID, 5*time.Minute, 7)
	write("ocho", "user")
	if got := revisions(t, s, a.ID); !slices.Equal(got, []int64{1, 4, 5, 6, 7, 8}) {
		t.Fatalf("after a pause = %v", got)
	}
	// A diff from a coalesced revision starts at the nearest kept one.
	diff, err := s.DiffVersions(ctx, a.ID, 3, 4)
	if err != nil || diff.From != 1 || diff.To != 4 || diff.Added != 3 {
		t.Fatalf("diff from a coalesced revision = %+v, %v", diff, err)
	}
	if got, err := s.Get(ctx, a.ID); err != nil || got.Body != "ocho" || got.Revision != 8 {
		t.Fatalf("current = %+v, %v", got, err)
	}
}

func TestArtifactVersionsRetentionAndCompression(t *testing.T) {
	ctx := context.Background()
	s, _ := historyArtifacts(t)
	a, err := s.Create(ctx, NewArtifact{Title: "Pizarra", Body: "v1", Author: "user"})
	if err != nil {
		t.Fatal(err)
	}
	authors := []string{"user", "agent"}
	for i := 2; i <= versionKeep+10; i++ {
		if a, err = s.Write(ctx, a.ID, "v"+strconv.Itoa(i), a.Revision, authors[i%2]); err != nil {
			t.Fatal(err)
		}
	}
	// A version stored before compression existed.
	if _, err := s.Store.LocalDB().Exec(`INSERT INTO artifact_versions(artifact_id, revision, title, body, author, created_at)
		VALUES ('gone', 1, 't', 'plain', 'user', ?)`, time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		t.Fatal(err)
	}
	other, err := s.Create(ctx, NewArtifact{Title: "Vieja", Body: "x", Author: "user"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.LocalDB().Exec(`UPDATE artifact_versions SET body = 'legacy body', body_z = NULL WHERE artifact_id = ?`, other.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.TidyVersions(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	got := revisions(t, s, a.ID)
	if len(got) != versionKeep || got[len(got)-1] != a.Revision {
		t.Fatalf("kept %d versions ending at %v, want %d ending at %d", len(got), got[len(got)-1], versionKeep, a.Revision)
	}
	if got := revisions(t, s, "gone"); len(got) != 0 {
		t.Fatalf("versions of a missing artifact = %v", got)
	}
	var plain int
	if err := s.Store.LocalDB().QueryRow(`SELECT COUNT(*) FROM artifact_versions WHERE body_z IS NULL OR body <> ''`).Scan(&plain); err != nil || plain != 0 {
		t.Fatalf("plain versions = %d, %v", plain, err)
	}
	if v, err := s.Store.ArtifactVersions().Get(ctx, other.ID, 1); err != nil || v.Body != "legacy body" {
		t.Fatalf("compressed legacy = %+v, %v", v, err)
	}
	// Old versions go; the current revision of every artifact stays.
	if err := s.TidyVersions(ctx, time.Now().Add(versionMaxAge+time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := revisions(t, s, a.ID); !slices.Equal(got, []int64{a.Revision}) {
		t.Fatalf("after the max age = %v", got)
	}
	if cur, err := s.Get(ctx, a.ID); err != nil || cur.Body != a.Body {
		t.Fatalf("current after pruning = %+v, %v", cur, err)
	}
	if list, err := s.ListVersions(ctx, a.ID); err != nil || len(list) != 1 {
		t.Fatalf("history after pruning = %+v, %v", list, err)
	}
}

// Two nodes may save the same revision; the history shows the one the mesh kept.
func TestArtifactVersionsFollowReplicatedRow(t *testing.T) {
	ctx := context.Background()
	s, _ := historyArtifacts(t)
	a, err := s.Create(ctx, NewArtifact{Title: "Notas", Body: "uno", Author: "user"})
	if err != nil {
		t.Fatal(err)
	}
	if a, err = s.Write(ctx, a.ID, "local", a.Revision, "user"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.LocalDB().Exec(`UPDATE artifacts SET body = 'remote', author = 'agent' WHERE id = ?`, a.ID); err != nil {
		t.Fatal(err)
	}
	diff, err := s.DiffVersions(ctx, a.ID, -1, 0)
	if err != nil || diff.To != 2 || diff.Diff != "@@ -1,1 +1,1 @@\n-uno\n+remote" {
		t.Fatalf("diff = %+v, %v", diff, err)
	}
}

func TestArtifactPurgeDropsLocalData(t *testing.T) {
	ctx := context.Background()
	s, log := historyArtifacts(t)
	log.OnPurge = func(tg oplog.Target) {
		if tg.Entity == "artifact" {
			s.Purged(ctx, tg.ID)
		}
	}
	thread, err := s.Store.Threads().Create(ctx, data.Thread{NodeID: "n", Provider: "claude", Title: "Hilo"})
	if err != nil {
		t.Fatal(err)
	}
	board, err := s.Create(ctx, NewArtifact{Kind: "whiteboard", Title: "Pizarra", Author: "user", ThreadID: thread.ID})
	if err != nil {
		t.Fatal(err)
	}
	kept, err := s.Create(ctx, NewArtifact{Kind: "whiteboard", Title: "Otra", Author: "user"})
	if err != nil {
		t.Fatal(err)
	}
	png := []byte("\x89PNG\r\n\x1a\nfake")
	for _, id := range []string{board.ID, kept.ID} {
		if err := s.SaveWhiteboardPreview(ctx, id, 1, png); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Archive(ctx, board.ID); err != nil {
		t.Fatal(err)
	}
	trash, err := s.Store.Trash(ctx)
	if err != nil || len(trash) != 1 || trash[0].Entity != "artifact" || trash[0].ID != board.ID {
		t.Fatalf("trash = %+v, %v", trash, err)
	}
	if n, err := s.Store.Purge(ctx, oplog.PurgeManual, []oplog.Target{{Entity: "artifact", ID: board.ID}}); err != nil || n != 1 {
		t.Fatalf("purge = %d, %v", n, err)
	}
	if _, err := s.Get(ctx, board.ID); err == nil {
		t.Fatal("the purged artifact is still there")
	}
	if links, _ := s.Store.ArtifactLinks().ListAll(ctx, data.Filter{IncludeArchived: true}); len(links) != 0 {
		t.Fatalf("links of the purged artifact = %+v", links)
	}
	if got := revisions(t, s, board.ID); len(got) != 0 {
		t.Fatalf("history of the purged artifact = %v", got)
	}
	if _, err := os.Stat(s.previewPath(board.ID)); !os.IsNotExist(err) {
		t.Fatalf("preview of the purged artifact: %v", err)
	}
	if _, _, _, err := s.WhiteboardPreview(ctx, kept.ID); err != nil {
		t.Fatalf("preview of the other board: %v", err)
	}
	// Previews of boards this node no longer has go in the sweep.
	stray := s.previewPath("missing")
	if err := os.WriteFile(stray, png, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := s.Tidy(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(stray); !os.IsNotExist(err) {
		t.Fatalf("stray preview: %v", err)
	}
	if _, _, _, err := s.WhiteboardPreview(ctx, kept.ID); err != nil {
		t.Fatalf("preview of the other board after the sweep: %v", err)
	}
}
