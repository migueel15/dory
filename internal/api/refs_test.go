package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/data"
)

func TestRefsEndpointResolvesCompactly(t *testing.T) {
	ctx := context.Background()
	s, _ := newFinishServer(t, Settings{})
	thread, err := s.Store.Threads().Create(ctx, data.Thread{
		NodeID: s.Node.ID, Title: "Hilo de prueba", Provider: "claude", Status: "idle",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Store.Threads().Archive(ctx, thread.ID); err != nil {
		t.Fatal(err)
	}
	artifact, err := s.Store.Artifacts().Create(ctx, data.Artifact{Kind: "document", Title: "Guía", Body: "# Guía"})
	if err != nil {
		t.Fatal(err)
	}
	task, err := s.Store.Tasks().Create(ctx, data.Task{Title: "Tarea de prueba", Description: "no debe viajar", Stage: "validating"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Store.Tasks().Archive(ctx, task.ID); err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	s.mountRefs(mux)
	target := fmt.Sprintf("/api/refs?threads=%s,%s,%s&artifacts=%s&tasks=%s,%s", thread.ID, thread.ID, "missing-thread", artifact.ID, task.ID, "missing-task")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, target, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/refs = %d %s", rec.Code, rec.Body)
	}
	body := rec.Body.String()
	if strings.Contains(body, "description") || strings.Contains(body, "# Guía") {
		t.Fatalf("refs must be compact: %s", body)
	}
	var got RefsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Threads) != 1 || got.Threads[0].ID != thread.ID || got.Threads[0].Title != "Hilo de prueba" || !got.Threads[0].Archived {
		t.Fatalf("threads = %+v", got.Threads)
	}
	if len(got.Artifacts) != 1 || got.Artifacts[0].ID != artifact.ID || got.Artifacts[0].Kind != "document" || got.Artifacts[0].Title != "Guía" {
		t.Fatalf("artifacts = %+v", got.Artifacts)
	}
	if len(got.Tasks) != 1 || got.Tasks[0].ID != task.ID || got.Tasks[0].Stage != "validating" || !got.Tasks[0].Archived {
		t.Fatalf("tasks = %+v", got.Tasks)
	}
	empty := httptest.NewRecorder()
	mux.ServeHTTP(empty, httptest.NewRequest(http.MethodGet, "/api/refs", nil))
	if empty.Code != http.StatusOK || !strings.Contains(empty.Body.String(), `"threads":[]`) {
		t.Fatalf("empty refs = %d %s", empty.Code, empty.Body)
	}
	var many strings.Builder
	for i := 0; i <= maxRefIDs; i++ {
		if i > 0 {
			many.WriteByte(',')
		}
		fmt.Fprintf(&many, "id-%d", i)
	}
	bad := httptest.NewRecorder()
	mux.ServeHTTP(bad, httptest.NewRequest(http.MethodGet, "/api/refs?threads="+many.String(), nil))
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("too many ids = %d %s", bad.Code, bad.Body)
	}
}
