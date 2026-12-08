package dictation

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"math"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"unsafe"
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

func TestTranscribePlatformAssetsAndLibDiscovery(t *testing.T) {
	for _, key := range []string{"linux/amd64", "linux/arm64", "darwin/arm64", "darwin/amd64", "windows/amd64"} {
		asset, ok := transcribeAssets[key]
		if !ok {
			t.Fatalf("missing transcribe asset for %s", key)
		}
		if len(asset.SHA) != 64 || asset.Bytes <= 0 || asset.File == "" {
			t.Fatalf("invalid transcribe asset for %s: %+v", key, asset)
		}
	}

	dir := t.TempDir()
	lm := NewLocalModels(context.Background(), dir, "")
	if lm.transcribeLibInstalled() {
		t.Fatal("expected transcribeLibInstalled() = false in empty dir")
	}
	libPath := lm.transcribeLibPath()
	if err := os.MkdirAll(filepath.Dir(libPath), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(libPath, []byte("fake"), 0644); err != nil {
		t.Fatal(err)
	}
	if !lm.transcribeLibInstalled() {
		t.Fatalf("expected transcribeLibInstalled() = true after creating %s", libPath)
	}
}

func TestTranscribeRunParamsStructSize(t *testing.T) {
	if unsafe.Sizeof(uintptr(0)) == 8 {
		if got := unsafe.Sizeof(cTranscribeRunParams{}); got != 112 {
			t.Fatalf("sizeof(cTranscribeRunParams) = %d, want 112", got)
		}
	}
}

func TestDecodeWAVToFloat32(t *testing.T) {
	makeWAV := func(format, channels, bits uint16, payload []byte) []byte {
		var buf bytes.Buffer
		buf.WriteString("RIFF")
		_ = binary.Write(&buf, binary.LittleEndian, uint32(36+len(payload)))
		buf.WriteString("WAVE")
		buf.WriteString("fmt ")
		_ = binary.Write(&buf, binary.LittleEndian, uint32(16))
		_ = binary.Write(&buf, binary.LittleEndian, format)
		_ = binary.Write(&buf, binary.LittleEndian, channels)
		_ = binary.Write(&buf, binary.LittleEndian, uint32(16000))
		byteRate := uint32(16000) * uint32(channels) * uint32(bits/8)
		_ = binary.Write(&buf, binary.LittleEndian, byteRate)
		_ = binary.Write(&buf, binary.LittleEndian, channels*(bits/8))
		_ = binary.Write(&buf, binary.LittleEndian, bits)
		buf.WriteString("data")
		_ = binary.Write(&buf, binary.LittleEndian, uint32(len(payload)))
		buf.Write(payload)
		return buf.Bytes()
	}

	// 16-bit mono PCM: 0, 16384 (~0.5), -32768 (-1.0)
	var pcm16 bytes.Buffer
	for _, s := range []int16{0, 16384, -32768} {
		_ = binary.Write(&pcm16, binary.LittleEndian, s)
	}
	got, err := decodeWAVToFloat32(makeWAV(1, 1, 16, pcm16.Bytes()))
	if err != nil {
		t.Fatalf("decode 16-bit mono: %v", err)
	}
	if len(got) != 3 || math.Abs(float64(got[0])) > 1e-6 || math.Abs(float64(got[1]-0.5)) > 1e-4 || math.Abs(float64(got[2]+1.0)) > 1e-6 {
		t.Fatalf("unexpected mono samples: %v", got)
	}

	// 32-bit float stereo downmixed to mono: (0.25, 0.75) -> 0.5
	var f32 bytes.Buffer
	_ = binary.Write(&f32, binary.LittleEndian, float32(0.25))
	_ = binary.Write(&f32, binary.LittleEndian, float32(0.75))
	got, err = decodeWAVToFloat32(makeWAV(3, 2, 32, f32.Bytes()))
	if err != nil {
		t.Fatalf("decode 32-bit float stereo: %v", err)
	}
	if len(got) != 1 || math.Abs(float64(got[0]-0.5)) > 1e-6 {
		t.Fatalf("unexpected stereo downmix: %v", got)
	}

	if _, err := decodeWAVToFloat32([]byte("not-a-wav")); err == nil {
		t.Fatal("expected error for invalid WAV")
	}
}
