package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/data"
)

func TestBoardLightAndCardFull(t *testing.T) {
	ctx := context.Background()
	s, _ := newFinishServer(t, Settings{})
	task, err := s.Store.Tasks().Create(ctx, data.Task{
		Title:       "Light board test",
		Description: "Full description that should not appear on GET /api/board",
		Stage:       "ready",
	})
	if err != nil {
		t.Fatal(err)
	}
	active, err := s.Store.Threads().Create(ctx, data.Thread{
		TaskID:   &task.ID,
		Title:    "Active thread",
		Provider: "claude",
		Status:   "idle",
		NodeID:   s.Node.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	archived, err := s.Store.Threads().Create(ctx, data.Thread{
		TaskID:   &task.ID,
		Title:    "Archived thread",
		Provider: "claude",
		Status:   "idle",
		NodeID:   s.Node.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Store.Threads().Archive(ctx, archived.ID); err != nil {
		t.Fatal(err)
	}
	taskNoArchived, err := s.Store.Tasks().Create(ctx, data.Task{
		Title:       "No archived threads",
		Description: "Another full description",
		Stage:       "inbox",
	})
	if err != nil {
		t.Fatal(err)
	}

	fullCards, err := s.Tasks.BoardMulti(ctx, app.TaskFilter{})
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]app.Card{}
	for _, c := range fullCards {
		byID[c.ID] = c
	}
	if byID[task.ID].Description == "" || len(byID[task.ID].ArchivedThreads) != 1 {
		t.Fatalf("BoardMulti should keep full data: %+v", byID[task.ID])
	}

	mux := http.NewServeMux()
	s.mountTasks(mux)

	req := httptest.NewRequest(http.MethodGet, "/api/board", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/board status = %d: %s", rec.Code, rec.Body.String())
	}

	var raw struct {
		Columns []string         `json:"columns"`
		Cards   []map[string]any `json:"cards"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatal(err)
	}
	if len(raw.Columns) != len(Columns) {
		t.Fatalf("columns mismatch: got %d, want %d", len(raw.Columns), len(Columns))
	}
	rawByID := map[string]map[string]any{}
	for _, c := range raw.Cards {
		id, _ := c["id"].(string)
		rawByID[id] = c
		if _, ok := c["description"]; ok {
			t.Fatalf("board card %s should omit description", id)
		}
		if _, ok := c["archived_threads"]; ok {
			t.Fatalf("board card %s should omit archived_threads", id)
		}
	}

	light := rawByID[task.ID]
	if got, _ := light["archived_threads_count"].(float64); int(got) != 1 {
		t.Fatalf("archived_threads_count = %v, want 1", light["archived_threads_count"])
	}
	if light["column"] != byID[task.ID].Column {
		t.Fatalf("column = %v, want %v", light["column"], byID[task.ID].Column)
	}
	if threads, _ := light["threads"].([]any); len(threads) != 1 {
		t.Fatalf("active threads = %v, want 1 (%s)", light["threads"], active.ID)
	}
	if _, ok := rawByID[taskNoArchived.ID]["archived_threads_count"]; ok {
		t.Fatalf("archived_threads_count should be omitted when 0")
	}

	cardReq := httptest.NewRequest(http.MethodGet, "/api/tasks/"+task.ID+"/card", nil)
	cardRec := httptest.NewRecorder()
	mux.ServeHTTP(cardRec, cardReq)
	if cardRec.Code != http.StatusOK {
		t.Fatalf("GET /api/tasks/{id}/card status = %d: %s", cardRec.Code, cardRec.Body.String())
	}
	var full app.Card
	if err := json.Unmarshal(cardRec.Body.Bytes(), &full); err != nil {
		t.Fatal(err)
	}
	if full.Description != task.Description {
		t.Fatalf("card description = %q, want %q", full.Description, task.Description)
	}
	if len(full.ArchivedThreads) != 1 || full.ArchivedThreads[0].ID != archived.ID {
		t.Fatalf("card archived_threads = %+v, want [%s]", full.ArchivedThreads, archived.ID)
	}
}
