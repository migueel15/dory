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
	s := &Artifacts{Store: openAppStore(t)}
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
	if list, err := s.OfThread(ctx, thread.ID); err != nil || len(list) != 1 || list[0].Threads != 1 {
		t.Fatalf("of thread: %+v: %v", list, err)
	}
	if list, err := s.List(ctx, ArtifactFilter{Query: "OTRO", Scope: "general"}); err != nil || len(list) != 1 {
		t.Fatalf("search: %+v: %v", list, err)
	}
	if err = s.Archive(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if list, err := s.List(ctx, ArtifactFilter{}); err != nil || len(list) != 0 {
		t.Fatalf("archived is listed: %+v: %v", list, err)
	}
	if list, err := s.List(ctx, ArtifactFilter{Archived: true}); err != nil || len(list) != 1 {
		t.Fatalf("trash: %+v: %v", list, err)
	}
	if _, err = s.Write(ctx, a.ID, "no", -1, "user"); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("write archived: %v", err)
	}
	if _, err = s.Restore(ctx, a.ID); err != nil {
		t.Fatal(err)
	}
	if threads, err := s.Threads(ctx, a.ID); err != nil || len(threads) != 1 {
		t.Fatalf("links after restore: %+v: %v", threads, err)
	}
	if err = s.Unlink(ctx, a.ID, thread.ID); err != nil {
		t.Fatal(err)
	}
	if list, err := s.OfThread(ctx, thread.ID); err != nil || len(list) != 0 {
		t.Fatalf("after unlink: %+v, %v", list, err)
	}
	if _, err = s.Link(ctx, a.ID, thread.ID); err != nil {
		t.Fatalf("relink: %v", err)
	}
	if list, err := s.OfThread(ctx, thread.ID); err != nil || len(list) != 1 {
		t.Fatalf("relinked: %+v: %v", list, err)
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
	if got, err := Section(body, "a"); err != nil || !strings.HasSuffix(got, "dos") {
		t.Fatalf("section with children = %q", got)
	}
	if _, err := Section(body, "nada"); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("missing section: %v", err)
	}
}

func TestArtifactEditBatch(t *testing.T) {
	ctx := context.Background()
	s := &Artifacts{Store: openAppStore(t)}

	// Empty batch is rejected.
	if _, err := s.EditBatch(ctx, "any", nil, -1, "agent"); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("empty edits: got %v, want ErrInvalid", err)
	}

	// Batch on a document artifact: multiple replacements in one save (+1 revision).
	doc, err := s.Create(ctx, NewArtifact{Title: "Doc", Body: "alpha beta gamma", Author: "user"})
	if err != nil {
		t.Fatal(err)
	}
	// Replacing "alpha" -> "beta" and "beta" -> "BETA" must both match against the original body.
	doc, err = s.EditBatch(ctx, doc.ID, []ArtifactEdit{
		{Old: "gamma", New: "GAMMA"},
		{Old: "alpha", New: "beta"},
		{Old: "beta", New: "BETA"},
	}, doc.Revision, "agent")
	if err != nil {
		t.Fatalf("batch edit failed: %v", err)
	}
	if doc.Body != "beta BETA GAMMA" || doc.Revision != 2 {
		t.Fatalf("unexpected doc after batch: body=%q rev=%d", doc.Body, doc.Revision)
	}

	// Atomic failure: missing old in second edit leaves body and revision untouched.
	if _, err := s.EditBatch(ctx, doc.ID, []ArtifactEdit{
		{Old: "BETA", New: "B"},
		{Old: "missing", New: "X"},
	}, doc.Revision, "agent"); !errors.Is(err, data.ErrInvalid) || !strings.Contains(err.Error(), "edits[1]") {
		t.Fatalf("missing edit: got %v, want ErrInvalid mentioning edits[1]", err)
	}
	got, err := s.Get(ctx, doc.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Body != "beta BETA GAMMA" || got.Revision != 2 {
		t.Fatalf("doc mutated after failed batch: %+v", got)
	}

	// Ambiguous match reports index and does not mutate.
	dup, err := s.Create(ctx, NewArtifact{Title: "Dup", Body: "foo bar foo", Author: "user"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.EditBatch(ctx, dup.ID, []ArtifactEdit{
		{Old: "bar", New: "baz"},
		{Old: "foo", New: "qux"},
	}, -1, "agent"); !errors.Is(err, data.ErrInvalid) || !strings.Contains(err.Error(), "edits[1]") {
		t.Fatalf("ambiguous edit: got %v, want ErrInvalid mentioning edits[1]", err)
	}
	gotDup, err := s.Get(ctx, dup.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotDup.Body != "foo bar foo" || gotDup.Revision != 1 {
		t.Fatalf("dup mutated after ambiguous batch: %+v", gotDup)
	}

	// Empty old reports index.
	if _, err := s.EditBatch(ctx, doc.ID, []ArtifactEdit{{Old: "", New: "x"}}, -1, "agent"); !errors.Is(err, data.ErrInvalid) || !strings.Contains(err.Error(), "edits[0]") {
		t.Fatalf("empty old: got %v, want ErrInvalid mentioning edits[0]", err)
	}

	// Overlapping edits report both indices and do not mutate.
	if _, err := s.EditBatch(ctx, doc.ID, []ArtifactEdit{
		{Old: "beta BETA", New: "X"},
		{Old: "BETA GAMMA", New: "Y"},
	}, doc.Revision, "agent"); !errors.Is(err, data.ErrInvalid) || !strings.Contains(err.Error(), "edits[0]") || !strings.Contains(err.Error(), "edits[1]") {
		t.Fatalf("overlapping edits: got %v, want ErrInvalid mentioning edits[0] and edits[1]", err)
	}
	got, err = s.Get(ctx, doc.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Body != "beta BETA GAMMA" || got.Revision != 2 {
		t.Fatalf("doc mutated after overlapping batch: %+v", got)
	}

	// Revision conflict returns ErrArtifactConflict.
	if _, err := s.EditBatch(ctx, doc.ID, []ArtifactEdit{{Old: "GAMMA", New: "G"}}, 1, "agent"); !errors.Is(err, ErrArtifactConflict) {
		t.Fatalf("stale revision: got %v, want ErrArtifactConflict", err)
	}

	// PDF artifact remains read-only.
	pdf, err := s.Create(ctx, NewArtifact{Kind: "pdf", Title: "Doc.pdf", Body: "page 1", Author: "user"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.EditBatch(ctx, pdf.ID, []ArtifactEdit{{Old: "page 1", New: "page 2"}}, -1, "agent"); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("pdf edit: got %v, want ErrInvalid", err)
	}
}

func TestAppArtifactEditBatch(t *testing.T) {
	ctx := t.Context()
	s := &Artifacts{Store: openAppStore(t)}
	// Batch on an app artifact: single revision bump.
	appArt, err := s.Create(ctx, NewArtifact{
		Kind:   "app",
		Title:  "Counter",
		Body:   "export default function App() { const n = 1; return <div>{n}</div>; }",
		Author: "user",
	})
	if err != nil {
		t.Fatal(err)
	}
	appArt, err = s.EditBatch(ctx, appArt.ID, []ArtifactEdit{
		{Old: "const n = 1;", New: "const n = 42;"},
		{Old: "<div>{n}</div>", New: "<main>{n}</main>"},
	}, appArt.Revision, "agent")
	if err != nil {
		t.Fatalf("app batch edit failed: %v", err)
	}
	if appArt.Revision != 2 || !strings.Contains(appArt.Body, "const n = 42;") || !strings.Contains(appArt.Body, "<main>{n}</main>") {
		t.Fatalf("unexpected app after batch: %+v", appArt)
	}
}
