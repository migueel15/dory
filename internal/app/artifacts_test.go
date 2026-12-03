package app

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
)

func TestArtifacts(t *testing.T) {
	ctx := context.Background()
	plans, _ := newPlanServer(t)
	s := &Artifacts{Store: plans.Store}
	thread, err := s.Store.Threads().Create(ctx, data.Thread{NodeID: "n", Provider: "claude", Title: "Hilo"})
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.Create(ctx, NewArtifact{Title: "Notas", Body: "# Uno\n\ntexto", Author: "agent", ThreadID: thread.ID})
	if err != nil || a.Kind != "document" || a.Revision != 1 || a.ProjectID != nil {
		t.Fatalf("created %+v: %v", a, err)
	}
	if _, err = s.Create(ctx, NewArtifact{Title: "x", Kind: "unknown"}); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("unknown kind: %v", err)
	}
	if _, err = s.Write(ctx, a.ID, strings.Repeat("a", MaxArtifactBody+1), 1, "user"); !errors.Is(err, apperr.New(apperr.PayloadTooLarge, "")) {
		t.Fatalf("too large: %v", err)
	}
	if a, err = s.Edit(ctx, a.ID, "texto", "otro", -1, "user"); err != nil || a.Revision != 2 || a.Body != "# Uno\n\notro" {
		t.Fatalf("edited %+v: %v", a, err)
	}
	if _, err = s.Write(ctx, a.ID, "pisado", 1, "user"); !errors.Is(err, ErrArtifactConflict) {
		t.Fatalf("stale write: %v", err)
	}
	if list, _ := s.OfThread(ctx, thread.ID); len(list) != 1 || list[0].Threads != 1 {
		t.Fatalf("of thread: %+v", list)
	}
	if list, _ := s.List(ctx, ArtifactFilter{Query: "OTRO", Scope: "general"}); len(list) != 1 {
		t.Fatalf("search: %+v", list)
	}
	if err = s.Archive(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.List(ctx, ArtifactFilter{}); len(list) != 0 {
		t.Fatalf("archived is listed: %+v", list)
	}
	if list, _ := s.List(ctx, ArtifactFilter{Archived: true}); len(list) != 1 {
		t.Fatalf("trash: %+v", list)
	}
	if _, err = s.Write(ctx, a.ID, "no", -1, "user"); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("write archived: %v", err)
	}
	if _, err = s.Restore(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if threads, _ := s.Threads(ctx, a.ID); len(threads) != 1 {
		t.Fatalf("links after restore: %+v", threads)
	}
	if err = s.Unlink(ctx, a.ID, thread.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Link(ctx, a.ID, thread.ID); err != nil {
		t.Fatalf("relink: %v", err)
	}
	if list, _ := s.OfThread(ctx, thread.ID); len(list) != 1 {
		t.Fatalf("relinked: %+v", list)
	}
}

func TestOutlineAndSection(t *testing.T) {
	body := "# A\n\nuno\n\n```sh\n# no es un encabezado\n```\n\n## B\n\ndos\n\n# C\n\ntres"
	if got := strings.Join(Outline(body), "|"); got != "# A|## B|# C" {
		t.Fatalf("outline = %q", got)
	}
	if got, err := Section(body, "## B"); err != nil || got != "## B\n\ndos" {
		t.Fatalf("section = %q: %v", got, err)
	}
	if got, _ := Section(body, "a"); !strings.HasSuffix(got, "dos") {
		t.Fatalf("section with children = %q", got)
	}
	if _, err := Section(body, "nada"); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("missing section: %v", err)
	}
}
