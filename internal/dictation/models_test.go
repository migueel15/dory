package dictation

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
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

func findStatus(t *testing.T, catalog ModelCatalog, id string) ModelStatus {
	t.Helper()
	for _, status := range catalog.Models {
		if status.ID == id {
			return status
		}
	}
	t.Fatalf("model %s not in catalog", id)
	return ModelStatus{}
}

func TestCleanupLeftoversRemovesPartialDownloadsAndStaging(t *testing.T) {
	dir := t.TempDir()
	runtimeDir := filepath.Join(dir, "runtime")
	removed := []string{
		filepath.Join(dir, "parakeet-tdt-0.6b-v3-123.part"),
		filepath.Join(runtimeDir, "extract-123", "staged"),
		filepath.Join(runtimeDir, "0.3.0.old-123", "bin", "nemo-speech"),
	}
	kept := []string{
		filepath.Join(dir, "parakeet-tdt-0.6b-v3.q8_0.gguf"),
		filepath.Join(runtimeDir, "0.3.0", "bin", "nemo-speech"),
	}
	for _, path := range append(append([]string{}, removed...), kept...) {
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("x"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	NewLocalModels(context.Background(), dir, "")
	for _, path := range removed {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("%s should be removed", path)
		}
	}
	for _, path := range kept {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("%s should stay: %v", path, err)
		}
	}
}

func TestCatalogReportsEngineWeightsOriginAndProgress(t *testing.T) {
	dir := t.TempDir()
	lm := NewLocalModels(context.Background(), dir, "dory-test-missing-nemo-speech")
	parakeet := localCatalog[0]
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lm.path(parakeet), []byte("short"), 0600); err != nil {
		t.Fatal(err)
	}
	status := findStatus(t, lm.Catalog(), parakeet.ID)
	if status.Status != "available" || status.Engine != "missing" || status.Weights != "corrupt" {
		t.Fatalf("unexpected status: %+v", status)
	}
	if status.Origin != "local" || status.Total != parakeet.Bytes || status.Bytes != parakeet.Bytes {
		t.Fatalf("unexpected origin or sizes: %+v", status)
	}

	nano := localCatalog[2]
	job := &download{cancel: func() {}, done: make(chan struct{})}
	job.have.Store(nano.Bytes / 2)
	lm.mu.Lock()
	lm.downloads[nano.ID] = job
	lm.mu.Unlock()
	status = findStatus(t, lm.Catalog(), nano.ID)
	if status.Status != "downloading" || status.Downloaded != nano.Bytes/2 || status.Percent != 50 {
		t.Fatalf("unexpected progress: %+v", status)
	}

	lm.mu.Lock()
	job.err = errors.New("boom")
	lm.mu.Unlock()
	status = findStatus(t, lm.Catalog(), nano.ID)
	if status.Status != "failed" || status.ErrorCode != "download_failed" || status.Error != "boom" {
		t.Fatalf("unexpected failure: %+v", status)
	}
}

func TestCatalogMarksRemoteOrigin(t *testing.T) {
	lm := NewLocalModels(context.Background(), t.TempDir(), "dory-test-missing-nemo-speech").
		WithCohereURL("http://127.0.0.1:9999")
	catalog := lm.Catalog()
	remote := findStatus(t, catalog, "cohere-transcribe-2.0-nano")
	if remote.Origin != "remote" || remote.Engine != "remote" || remote.Status != "installed" {
		t.Fatalf("unexpected remote status: %+v", remote)
	}
	local := findStatus(t, catalog, "parakeet-tdt-0.6b-v3")
	if local.Origin != "local" || local.Engine != "missing" {
		t.Fatalf("unexpected local status: %+v", local)
	}
}

func TestVerifyFileChecksSizeAndHash(t *testing.T) {
	path := filepath.Join(t.TempDir(), "weights.gguf")
	content := []byte("weights")
	if err := os.WriteFile(path, content, 0600); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(content)
	good := hex.EncodeToString(sum[:])
	if err := verifyFile(path, int64(len(content)), good); err != nil {
		t.Fatalf("verify good file: %v", err)
	}
	if err := verifyFile(path, int64(len(content)), strings.Repeat("0", 64)); !errors.Is(err, ErrModelCorrupt) {
		t.Fatalf("wrong hash = %v, want corrupt", err)
	}
	if err := verifyFile(path, int64(len(content))+1, good); !errors.Is(err, ErrModelCorrupt) {
		t.Fatalf("wrong size = %v, want corrupt", err)
	}
	if err := verifyFile(filepath.Join(t.TempDir(), "missing.gguf"), 1, good); !errors.Is(err, ErrModelMissing) {
		t.Fatalf("missing file = %v, want missing", err)
	}
}

func TestRemoveDeletesWeightsAndRefusesWhileInUse(t *testing.T) {
	dir := t.TempDir()
	lm := NewLocalModels(context.Background(), dir, "")
	model := localCatalog[0]
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(lm.path(model), []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	ready := make(chan struct{})
	close(ready)
	lm.mu.Lock()
	lm.workers[model.ID] = &nemoWorker{ready: ready, exited: make(chan struct{}), inFlight: 1}
	lm.mu.Unlock()
	if err := lm.Remove(model.ID); !errors.Is(err, ErrModelInUse) {
		t.Fatalf("remove while in use = %v, want in use", err)
	}
	lm.mu.Lock()
	delete(lm.workers, model.ID)
	lm.mu.Unlock()
	if err := lm.Remove(model.ID); err != nil {
		t.Fatalf("remove: %v", err)
	}
	if _, err := os.Stat(lm.path(model)); !os.IsNotExist(err) {
		t.Fatal("weights should be removed")
	}
	if err := lm.Remove(model.ID); err != nil {
		t.Fatalf("remove twice: %v", err)
	}
}

func TestCancelStopsDownload(t *testing.T) {
	lm := NewLocalModels(context.Background(), t.TempDir(), "")
	model := localCatalog[0]
	ctx, cancel := context.WithCancel(context.Background())
	job := &download{cancel: cancel, done: make(chan struct{})}
	go func() { <-ctx.Done(); close(job.done) }()
	lm.mu.Lock()
	lm.downloads[model.ID] = job
	lm.mu.Unlock()
	if err := lm.Cancel(model.ID); err != nil {
		t.Fatalf("cancel: %v", err)
	}
	if err := lm.Cancel(model.ID); err != nil {
		t.Fatalf("cancel idle model: %v", err)
	}
	if err := lm.Cancel("no-such-model"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cancel unknown model = %v, want not found", err)
	}
}

func TestReleaseIdleStopsOnlyIdleWorkers(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a sleep helper process")
	}
	lm := NewLocalModels(context.Background(), t.TempDir(), "")
	idle := exec.Command("sleep", "60")
	active := exec.Command("sleep", "60")
	for _, cmd := range []*exec.Cmd{idle, active} {
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
	}
	defer func() {
		_ = active.Process.Kill()
		_ = active.Wait()
	}()
	ready := make(chan struct{})
	close(ready)
	stale := time.Now().Add(-time.Hour)
	lm.mu.Lock()
	lm.workers["idle"] = &nemoWorker{ready: ready, exited: make(chan struct{}), process: idle.Process, lastUsed: stale}
	lm.workers["active"] = &nemoWorker{ready: ready, exited: make(chan struct{}), process: active.Process, inFlight: 1, lastUsed: stale}
	lm.mu.Unlock()
	if got := lm.ReleaseIdle(time.Minute); got != 1 {
		t.Fatalf("released %d workers, want 1", got)
	}
	lm.mu.Lock()
	_, idleTracked := lm.workers["idle"]
	_, activeTracked := lm.workers["active"]
	lm.mu.Unlock()
	if idleTracked || !activeTracked {
		t.Fatalf("idle=%v active=%v, want idle released and active kept", idleTracked, activeTracked)
	}
	_ = idle.Wait()
}

func TestReplaceDirSwapsRuntime(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "0.3.0")
	staging := filepath.Join(root, "extract-1")
	for path := range map[string]string{
		filepath.Join(target, "bin", "old"):  filepath.Join(root, "old"),
		filepath.Join(staging, "bin", "new"): filepath.Join(root, "new"),
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("x"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := replaceDir(staging, target); err != nil {
		t.Fatalf("replace: %v", err)
	}
	if _, err := os.Stat(filepath.Join(target, "bin", "new")); err != nil {
		t.Fatalf("new runtime missing: %v", err)
	}
	if _, err := os.Stat(filepath.Join(target, "bin", "old")); !os.IsNotExist(err) {
		t.Fatal("previous runtime should be replaced")
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.Contains(entry.Name(), ".old-") {
			t.Fatalf("backup left behind: %s", entry.Name())
		}
	}
}

func TestReplaceDirRestoresRuntimeOnFailure(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "0.3.0")
	old := filepath.Join(target, "bin", "old")
	if err := os.MkdirAll(filepath.Dir(old), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(old, []byte("x"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := replaceDir(filepath.Join(root, "missing-staging"), target); err == nil {
		t.Fatal("expected an error with a missing staging directory")
	}
	if _, err := os.Stat(old); err != nil {
		t.Fatalf("previous runtime should be restored: %v", err)
	}
}
