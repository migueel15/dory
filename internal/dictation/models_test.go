package dictation

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestWorkerArgsUploadLimit(t *testing.T) {
	batch := workerArgs("/models/parakeet.gguf", "8080", "tok", false)
	if !slices.Contains(batch, "--max-upload-mb") {
		t.Fatalf("batch worker should keep --max-upload-mb: %v", batch)
	}
	streaming := workerArgs("/models/nemotron.gguf", "8080", "tok", true)
	if slices.Contains(streaming, "--max-upload-mb") {
		t.Fatalf("streaming worker must not cap --max-upload-mb: %v", streaming)
	}
}

func TestTranscribeCLIArgs(t *testing.T) {
	got := transcribeCLIArgs("/m/cohere.gguf", "/tmp/a.wav", "", "auto")
	want := []string{"-m", "/m/cohere.gguf", "--style", "clean", "/tmp/a.wav"}
	if !slices.Equal(got, want) {
		t.Fatalf("args = %v, want %v", got, want)
	}
	got = transcribeCLIArgs("/m/cohere.gguf", "/tmp/a.wav", "verbatim", "es")
	want = []string{"-m", "/m/cohere.gguf", "--style", "verbatim", "-l", "es", "/tmp/a.wav"}
	if !slices.Equal(got, want) {
		t.Fatalf("args = %v, want %v", got, want)
	}
}

func TestCatalogIncludesCohereModels(t *testing.T) {
	lm := NewLocalModels(context.Background(), t.TempDir(), "").WithCohereURL("http://127.0.0.1:9999")
	cat := lm.Catalog()
	if !cat.Runtime {
		t.Fatal("expected Runtime=true when cohereURL is set")
	}
	found := map[string]ModelStatus{}
	for _, m := range cat.Models {
		found[m.ID] = m
	}
	for _, id := range []string{"cohere-transcribe-2.0-nano", "cohere-transcribe-2.0"} {
		st, ok := found[id]
		if !ok {
			t.Fatalf("missing model %s in catalog", id)
		}
		if !st.Styles {
			t.Fatalf("expected Styles=true for %s", id)
		}
		if st.Status != "installed" {
			t.Fatalf("expected Status=installed with cohereURL for %s, got %s", id, st.Status)
		}
	}
}

func TestTranscribeCohereProxy(t *testing.T) {
	var gotMode string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/audio/transcriptions" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		_ = r.ParseMultipartForm(1 << 20)
		gotMode = r.FormValue("transcript_mode")
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"text": "hola mundo"})
	}))
	defer srv.Close()

	lm := NewLocalModels(context.Background(), t.TempDir(), "").WithCohereURL(srv.URL)
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, _ := mw.CreateFormFile("file", "dictation.wav")
	_, _ = fw.Write([]byte("RIFFfakewav"))
	_ = mw.WriteField("transcript_mode", "verbatim")
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/dictation/models/cohere-transcribe-2.0-nano/transcribe", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	if err := lm.Transcribe(rec, req, "cohere-transcribe-2.0-nano", false); err != nil {
		t.Fatalf("Transcribe failed: %v", err)
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if gotMode != "verbatim" {
		t.Fatalf("transcript_mode = %q, want verbatim", gotMode)
	}
	var out map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || out["text"] != "hola mundo" {
		t.Fatalf("unexpected response: %s", rec.Body.String())
	}
}

func TestTranscribeCohereBinaryDiscovery(t *testing.T) {
	dir := t.TempDir()
	binDir := filepath.Join(dir, "runtime", "transcribe", "bin")
	if err := os.MkdirAll(binDir, 0755); err != nil {
		t.Fatal(err)
	}
	binPath := filepath.Join(binDir, "transcribe-cli")
	if err := os.WriteFile(binPath, []byte("#!/bin/sh\necho ok\n"), 0755); err != nil {
		t.Fatal(err)
	}
	lm := NewLocalModels(context.Background(), dir, "")
	if got := lm.transcribeBinary(); got != binPath {
		t.Fatalf("transcribeBinary() = %q, want %q", got, binPath)
	}
}
