package app

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/data"
)

func f(v float64) *float64 { return &v }

func TestWhiteboardOps(t *testing.T) {
	now := time.Now()
	var w Whiteboard
	w, _ = ParseWhiteboard("")
	ids, err := w.ApplyOps([]WhiteboardOp{
		{Op: "add", ID: "api", Type: "rectangle", Label: "API", X: f(0), Y: f(0)},
		{Op: "add", ID: "db", Type: "ellipse", Label: "Base de datos", RightOf: "api", Fill: "blue"},
		{Op: "add", ID: "q", Type: "arrow", From: "api", To: "db", Label: "SQL"},
		{Op: "add", ID: "f", Type: "frame", Label: "Backend", Children: []string{"api", "db"}},
	}, now)
	if err != nil || strings.Join(ids, ",") != "api,db,q,f" {
		t.Fatalf("apply: %v %v", ids, err)
	}
	sum := map[string]WhiteboardElement{}
	for _, e := range w.Summary() {
		sum[e.ID] = e
	}
	if len(sum) != 4 || sum["api"].Label != "API" || sum["db"].X != 280 || sum["db"].Fill != "#a5d8ff" {
		t.Fatalf("summary: %+v", sum)
	}
	if q := sum["q"]; q.From != "api" || q.To != "db" || q.Label != "SQL" || q.X != 168 {
		t.Fatalf("arrow: %+v", q)
	}
	if sum["api"].Frame != "f" || sum["f"].Label != "Backend" {
		t.Fatalf("frame: %+v", sum)
	}
	// Moving an end redraws the arrow.
	if _, err := w.ApplyOps([]WhiteboardOp{{Op: "update", ID: "db", Y: f(300)}}, now); err != nil {
		t.Fatal(err)
	}
	for _, e := range w.Summary() {
		if e.ID == "q" && e.H < 100 {
			t.Fatalf("arrow not rerouted: %+v", e)
		}
	}
	// Deleting a shape removes its label and unbinds the arrow.
	if _, err := w.ApplyOps([]WhiteboardOp{{Op: "delete", ID: "db"}}, now); err != nil {
		t.Fatal(err)
	}
	for _, e := range w.Summary() {
		if e.ID == "db" || e.ID == "db-label" || (e.ID == "q" && e.To != "") {
			t.Fatalf("after delete: %+v", e)
		}
	}
	if _, err := w.ApplyOps([]WhiteboardOp{{Op: "add", ID: "api", Type: "text", Label: "x"}}, now); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("repeated id: %v", err)
	}
	// Old tombstones are dropped when stored; recent ones stay.
	body, _ := w.Encode()
	if kept, _ := normalizeWhiteboardAt(body, now); !strings.Contains(kept, `"id":"db"`) {
		t.Fatal("recent tombstone dropped")
	}
	if kept, _ := normalizeWhiteboardAt(body, now.Add(48*time.Hour)); strings.Contains(kept, `"id":"db"`) {
		t.Fatal("old tombstone kept")
	}
	if _, err := ParseWhiteboard(`{"elements":[{"id":"a","type":"text"},{"id":"a","type":"text"}]}`); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("duplicate ids: %v", err)
	}
}

func TestWhiteboardMultilineLabels(t *testing.T) {
	now := time.Now()
	w, _ := ParseWhiteboard("")
	_, err := w.ApplyOps([]WhiteboardOp{
		{Op: "add", ID: "box", Type: "rectangle", Label: `1. Registro\nPOST /register\n(email + contraseña)`},
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	sum := w.Summary()
	if len(sum) != 1 || sum[0].Label != "1. Registro\nPOST /register\n(email + contraseña)" {
		t.Fatalf("escaped newline not normalized: %+v", sum)
	}
	if sum[0].H < 100 {
		t.Fatalf("expected taller box for 3-line label, got h=%v", sum[0].H)
	}
}

func TestApplyWhiteboard(t *testing.T) {
	ctx := context.Background()
	plans, _ := newPlanServer(t)
	s := &Artifacts{Store: plans.Store}
	a, err := s.Create(ctx, NewArtifact{Kind: "whiteboard", Title: "Pizarra"})
	if err != nil || !strings.Contains(a.Body, `"elements":[]`) {
		t.Fatalf("created %+v: %v", a, err)
	}
	a, ids, err := s.ApplyWhiteboard(ctx, a.ID, []WhiteboardOp{{Op: "add", ID: "n", Type: "text", Label: "Hola"}}, a.Revision, "agent")
	if err != nil || a.Revision != 2 || len(ids) != 1 {
		t.Fatalf("applied %+v %v: %v", a, ids, err)
	}
	if _, _, err = s.ApplyWhiteboard(ctx, a.ID, []WhiteboardOp{{Op: "delete", ID: "n"}}, 1, "agent"); !errors.Is(err, ErrArtifactConflict) {
		t.Fatalf("stale: %v", err)
	}
	doc, _ := s.Create(ctx, NewArtifact{Title: "Doc"})
	if _, _, err = s.ApplyWhiteboard(ctx, doc.ID, []WhiteboardOp{{Op: "delete", ID: "n"}}, -1, "agent"); !errors.Is(err, data.ErrInvalid) {
		t.Fatalf("not a board: %v", err)
	}
}
