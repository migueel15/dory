package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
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

// jsonFields lists the JSON names a struct writes, with its embedded structs.
func jsonFields(t reflect.Type) map[string]bool {
	out := map[string]bool{}
	for i := range t.NumField() {
		f := t.Field(i)
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		if f.Anonymous && name == "" {
			for k := range jsonFields(f.Type) {
				out[k] = true
			}
			continue
		}
		if name != "-" {
			out[name] = true
		}
	}
	return out
}

// A field added to Card must be added to BoardCard, or left out on purpose here.
func TestBoardCardKeepsCardFields(t *testing.T) {
	omitted := map[string]bool{"description": true, "archived_threads": true}
	light := jsonFields(reflect.TypeFor[BoardCard]())
	for name := range jsonFields(reflect.TypeFor[Card]()) {
		if !light[name] && !omitted[name] {
			t.Errorf("BoardCard misses the card field %q", name)
		}
	}
	// Every field must also be copied: a full card leaves none empty.
	var card Card
	fill(reflect.ValueOf(&card).Elem())
	v := reflect.ValueOf(lightCards([]Card{card})[0])
	for i := range v.NumField() {
		if v.Field(i).IsZero() {
			t.Errorf("lightCards does not copy %s", v.Type().Field(i).Name)
		}
	}
}

// fill gives every field of a struct a value that is not its zero value.
func fill(v reflect.Value) {
	switch v.Kind() {
	case reflect.Struct:
		for i := range v.NumField() {
			if v.Field(i).CanSet() {
				fill(v.Field(i))
			}
		}
	case reflect.String:
		v.SetString("x")
	case reflect.Bool:
		v.SetBool(true)
	case reflect.Int, reflect.Int64:
		v.SetInt(1)
	case reflect.Pointer:
		v.Set(reflect.New(v.Type().Elem()))
	case reflect.Slice:
		v.Set(reflect.MakeSlice(v.Type(), 1, 1))
	case reflect.Map:
		v.Set(reflect.MakeMap(v.Type()))
	}
}
