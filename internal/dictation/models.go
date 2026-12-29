package dictation

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/i18n"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
)

var (
	ErrModelMissing    = apperr.New(apperr.ModelMissing, "download the dictation model before using it")
	ErrModelCorrupt    = apperr.New(apperr.Conflict, "the local model does not match the published checksum; repair it")
	ErrModelInUse      = apperr.New(apperr.Conflict, "the model is transcribing an active session")
	ErrDownloadRunning = apperr.New(apperr.InProgress, "the model download is still running")
)

const (
	// workerIdle is how long a worker without requests lives before it is
	// released; its weights stay on disk and it starts again on next use.
	workerIdle = 10 * time.Minute
	// workerSweep is how often idle workers are looked for.
	workerSweep = time.Minute
	// workerReadyTimeout bounds how long a worker may take to answer its probe.
	workerReadyTimeout = 30 * time.Second
	// workerStartAttempts covers the race between picking a free port and the
	// engine binding it: a worker that exits before answering is retried.
	workerStartAttempts = 3
)

type localModel struct {
	ID, Name, Engine, Repo, Filename, Revision, SHA string
	Bytes                                           int64
	Streaming                                       bool
	Styles                                          bool
}

var localCatalog = []localModel{
	{
		ID: "parakeet-tdt-0.6b-v3", Name: "Parakeet TDT 0.6B v3", Engine: engineNeMo,
		Repo: "nvidia/parakeet-tdt-0.6b-v3", Filename: "parakeet-tdt-0.6b-v3.q8_0.gguf",
		Revision: "541d1f99c6b0c3cd0b11a95167540bb8edefd82b",
		SHA:      "e3880d0aaaaf2c308ea2c35016b2b895c423eb3fda924c1b463d1c19b7f4d32e",
		Bytes:    713975456, Streaming: false,
	},
	{
		ID: "nemotron-3.5-asr-streaming-0.6b", Name: "Nemotron Streaming 3.5 0.6B", Engine: engineNeMo,
		Repo: "nvidia/nemotron-3.5-asr-streaming-0.6b", Filename: "nemotron-3.5-asr-streaming-0.6b.q8_0.gguf",
		Revision: "ea30d66debe3740a08b573244286791d423d6b3e",
		SHA:      "3fc991d3badad7277c11030a7519832cddaf2057aafed6d4b25147e953a070b1",
		Bytes:    742090464, Streaming: true,
	},
	{
		ID: "cohere-transcribe-2.0-nano", Name: "Cohere Transcribe 2 Nano (450M)", Engine: engineTranscribe,
		Repo: "handy-computer/cohere-transcribe-2.0-nano-gguf", Filename: "cohere-transcribe-2.0-nano-Q8_0.gguf",
		Revision: "e964315c3683c5c767418452ccce0819f455ac11",
		SHA:      "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89",
		Bytes:    527797280, Streaming: false, Styles: true,
	},
	{
		ID: "cohere-transcribe-2.0", Name: "Cohere Transcribe 2 (2B)", Engine: engineTranscribe,
		Repo: "handy-computer/cohere-transcribe-2.0-gguf", Filename: "cohere-transcribe-2.0-Q8_0.gguf",
		Revision: "c5ee570b152bafdede71a08da15a10526d889209",
		SHA:      "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca",
		Bytes:    2352361856, Streaming: false, Styles: true,
	},
}

// ModelStatus is the state of one model as clients see it. The fields after
// the original contract are additive: an older node omits them and an older
// client ignores them.
type ModelStatus struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Bytes     int64  `json:"bytes"`
	Streaming bool   `json:"streaming"`
	Styles    bool   `json:"styles,omitempty"`
	Status    string `json:"status"`
	Error     string `json:"error,omitempty"`

	// Engine is ready, missing or remote (an external transcription server).
	Engine string `json:"engine,omitempty"`
	// Weights is installed, missing, partial, corrupt or downloading.
	Weights string `json:"weights,omitempty"`
	// Origin tells where the audio is processed: local or remote.
	Origin string `json:"origin,omitempty"`
	// Downloaded and Total are the bytes of the weights download.
	Downloaded int64 `json:"downloaded,omitempty"`
	Total      int64 `json:"total,omitempty"`
	// Percent is the rounded progress of the download, 0 to 100.
	Percent int `json:"percent,omitempty"`
	// ErrorCode lets the client branch on the failure.
	ErrorCode string `json:"errorCode,omitempty"`
}

type ModelCatalog struct {
	Runtime bool          `json:"runtime"`
	Models  []ModelStatus `json:"models"`
}

// download tracks one weights download in flight. have is updated by the copy
// loop and read by Catalog without blocking it.
type download struct {
	cancel context.CancelFunc
	done   chan struct{}
	err    error
	have   atomic.Int64
}

func (d *download) percent(total int64) int {
	have := d.have.Load()
	if total <= 0 || have <= 0 {
		return 0
	}
	if have > total {
		have = total
	}
	return int(have * 100 / total)
}

type nemoWorker struct {
	ready, exited chan struct{}
	address       *url.URL
	token         string
	err           error
	process       *os.Process
	inFlight      int
	lastUsed      time.Time
}

// LocalModels downloads pinned model artifacts and starts NeMo on loopback
// on first use. The processes belong to the lifetime of the Dory node.
type LocalModels struct {
	ctx           context.Context
	dir           string
	bin           string
	transcribeBin string
	cohereURL     string

	engineMu         sync.Mutex
	mu               sync.Mutex
	downloads        map[string]*download
	workers          map[string]*nemoWorker
	transcribeNative transcribeNativeRuntime
	reapOnce         sync.Once
}

// NewLocalModels takes the NeMo binary configured for the node; when empty,
// the downloaded engine or the one on PATH is used.
func NewLocalModels(ctx context.Context, dir, bin string) *LocalModels {
	m := &LocalModels{ctx: ctx, dir: dir, bin: bin, downloads: map[string]*download{}, workers: map[string]*nemoWorker{}}
	m.cleanupLeftovers()
	return m
}

// WithTranscribeBin configures the transcribe-cli binary path for Cohere Transcribe 2 models.
func (m *LocalModels) WithTranscribeBin(bin string) *LocalModels {
	m.transcribeBin = bin
	return m
}

// WithCohereURL configures an external OpenAI-compatible transcription server
// (e.g. vLLM or mlx-audio) for Cohere Transcribe 2 models.
func (m *LocalModels) WithCohereURL(rawURL string) *LocalModels {
	m.cohereURL = rawURL
	return m
}

func findLocalModel(id string) (localModel, error) {
	for _, model := range localCatalog {
		if model.ID == id {
			return model, nil
		}
	}
	return localModel{}, ErrNotFound
}

func (m *LocalModels) path(model localModel) string {
	return filepath.Join(m.dir, model.Filename)
}

func (m *LocalModels) installed(model localModel) bool {
	info, err := os.Stat(m.path(model))
	return err == nil && info.Mode().IsRegular() && info.Size() == model.Bytes
}

func (m *LocalModels) modelReady(model localModel, nemoEngine, transcribeEngine bool) bool {
	if model.Engine == engineTranscribe {
		return m.cohereURL != "" || (m.installed(model) && transcribeEngine)
	}
	return m.installed(model) && nemoEngine
}

// cleanupLeftovers removes partial downloads and engine staging directories
// left behind by a forced shutdown or a failed engine replacement.
func (m *LocalModels) cleanupLeftovers() {
	if entries, err := os.ReadDir(m.dir); err == nil {
		for _, entry := range entries {
			if strings.HasSuffix(entry.Name(), ".part") {
				_ = os.RemoveAll(filepath.Join(m.dir, entry.Name()))
			}
		}
	}
	runtimeDir := filepath.Join(m.dir, "runtime")
	entries, err := os.ReadDir(runtimeDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, "extract-") || strings.Contains(name, ".old-") {
			_ = os.RemoveAll(filepath.Join(runtimeDir, name))
		}
	}
}

// weightsState classifies the local weights without reading them.
func (m *LocalModels) weightsState(model localModel) string {
	info, err := os.Stat(m.path(model))
	if err == nil && info.Mode().IsRegular() {
		if info.Size() == model.Bytes {
			return "installed"
		}
		return "corrupt"
	}
	if matches, _ := filepath.Glob(filepath.Join(m.dir, model.ID+"-*.part")); len(matches) > 0 {
		return "partial"
	}
	return "missing"
}

// engineState reports the engine that can run the model on this node.
func (m *LocalModels) engineState(model localModel, nemoEngine, transcribeEngine bool) string {
	if model.Engine == engineTranscribe {
		if m.cohereURL != "" {
			return "remote"
		}
		if transcribeEngine {
			return "ready"
		}
		return "missing"
	}
	if nemoEngine {
		return "ready"
	}
	return "missing"
}

func (m *LocalModels) Catalog() ModelCatalog {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, supported := platformAsset()
	_, transcribeSupported := transcribePlatformAsset()
	nemoEngine := m.binary() != ""
	transcribeEngine := m.transcribeBinary() != "" || m.transcribeLibInstalled()
	out := ModelCatalog{
		Runtime: supported || transcribeSupported || nemoEngine || transcribeEngine || m.cohereURL != "",
		Models:  make([]ModelStatus, 0, len(localCatalog)),
	}
	for _, model := range localCatalog {
		status := ModelStatus{
			ID: model.ID, Name: model.Name, Bytes: model.Bytes,
			Streaming: model.Streaming, Styles: model.Styles, Status: "available",
			Total: model.Bytes,
		}
		status.Engine = m.engineState(model, nemoEngine, transcribeEngine)
		status.Origin = "local"
		if status.Engine == "remote" {
			status.Origin = "remote"
		}
		status.Weights = m.weightsState(model)
		switch job := m.downloads[model.ID]; {
		case job != nil && job.err != nil:
			status.Status, status.Weights = "failed", "missing"
			status.Error, status.ErrorCode = job.err.Error(), "download_failed"
		case job != nil:
			status.Status, status.Weights = "downloading", "downloading"
			status.Downloaded = job.have.Load()
			status.Percent = job.percent(model.Bytes)
		case m.modelReady(model, nemoEngine, transcribeEngine):
			status.Status = "installed"
		}
		out.Models = append(out.Models, status)
	}
	return out
}

func (m *LocalModels) Download(id string) error {
	model, err := findLocalModel(id)
	if err != nil {
		return err
	}
	m.mu.Lock()
	nemoEngine := m.binary() != ""
	transcribeEngine := m.transcribeBinary() != "" || m.transcribeLibInstalled()
	if job := m.downloads[id]; job != nil && job.err == nil {
		m.mu.Unlock()
		return nil
	}
	if m.modelReady(model, nemoEngine, transcribeEngine) && m.weightsState(model) == "installed" {
		m.mu.Unlock()
		return nil
	}
	ctx, cancel := context.WithCancel(m.ctx)
	job := &download{cancel: cancel, done: make(chan struct{})}
	m.downloads[id] = job
	m.mu.Unlock()
	go func() {
		var err error
		if model.Engine == engineNeMo {
			err = m.ensureEngine(ctx)
		} else if model.Engine == engineTranscribe && m.cohereURL == "" {
			err = m.ensureTranscribeEngine(ctx)
		}
		if err == nil && ctx.Err() == nil && m.weightsState(model) != "installed" {
			err = m.download(model, job, ctx)
		}
		m.mu.Lock()
		if err != nil && ctx.Err() != nil {
			// Canceled by the user: nothing to report.
			err = nil
		}
		job.err = err
		if err == nil {
			delete(m.downloads, id)
		}
		m.mu.Unlock()
		close(job.done)
	}()
	return nil
}

// progress counts the bytes copied by the download without storing them.
type progress struct{ have *atomic.Int64 }

func (p progress) Write(b []byte) (int, error) {
	p.have.Add(int64(len(b)))
	return len(b), nil
}

func (m *LocalModels) download(model localModel, job *download, ctx context.Context) error {
	if err := os.MkdirAll(m.dir, 0700); err != nil {
		return err
	}
	file, err := os.CreateTemp(m.dir, model.ID+"-*.part")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	ctx, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	address := "https://huggingface.co/" + model.Repo + "/resolve/" + model.Revision + "/" + filepath.Base(m.path(model))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return errors.New(i18n.Text("dictation.no_pudo_descargar_modelo"))
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf(i18n.Text("dictation.hugging_face_respondio_http"), resp.StatusCode)
	}
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(file, hash, progress{have: &job.have}), io.LimitReader(resp.Body, model.Bytes+1))
	if err != nil {
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	if size != model.Bytes || hex.EncodeToString(hash.Sum(nil)) != model.SHA {
		return errors.New(i18n.Text("dictation.archivo_descargado_no_coincide"))
	}
	return os.Rename(file.Name(), m.path(model))
}

// Cancel stops the download of id. It does nothing when none is running.
func (m *LocalModels) Cancel(id string) error {
	if _, err := findLocalModel(id); err != nil {
		return err
	}
	m.mu.Lock()
	job := m.downloads[id]
	m.mu.Unlock()
	if job == nil || job.err != nil {
		return nil
	}
	job.cancel()
	<-job.done
	return nil
}

// Verify reads the local weights and checks their size and SHA-256. Peer
// models served by an external transcription server need no weights.
func (m *LocalModels) Verify(id string) error {
	model, err := findLocalModel(id)
	if err != nil {
		return err
	}
	if model.Engine == engineTranscribe && m.cohereURL != "" {
		return nil
	}
	return verifyFile(m.path(model), model.Bytes, model.SHA)
}

func verifyFile(path string, size int64, want string) error {
	info, err := os.Stat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return ErrModelMissing
		}
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != size {
		return ErrModelCorrupt
	}
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err = io.Copy(hash, file); err != nil {
		return err
	}
	if hex.EncodeToString(hash.Sum(nil)) != want {
		return ErrModelCorrupt
	}
	return nil
}

// Repair downloads the weights again when the local copy fails the integrity
// check; a valid copy is left untouched.
func (m *LocalModels) Repair(id string) error {
	model, err := findLocalModel(id)
	if err != nil {
		return err
	}
	if model.Engine == engineTranscribe && m.cohereURL != "" {
		return nil
	}
	if m.weightsState(model) == "installed" && verifyFile(m.path(model), model.Bytes, model.SHA) == nil {
		return nil
	}
	if err := os.Remove(m.path(model)); err != nil && !os.IsNotExist(err) {
		return err
	}
	return m.Download(id)
}

// Remove deletes the local weights of a model. Engines configured by env or
// PATH stay untouched, and a transcription in progress blocks it.
func (m *LocalModels) Remove(id string) error {
	model, err := findLocalModel(id)
	if err != nil {
		return err
	}
	m.mu.Lock()
	job := m.downloads[id]
	worker := m.workers[id]
	if worker != nil {
		select {
		case <-worker.ready:
			if worker.inFlight == 0 {
				// An idle worker may hold the file open on Windows.
				if worker.process != nil {
					_ = worker.process.Kill()
				}
				delete(m.workers, id)
				worker = nil
			}
		default:
			// Still starting: refuse so the engine does not keep the file open.
		}
	}
	m.mu.Unlock()
	if job != nil && job.err == nil {
		return ErrDownloadRunning
	}
	if worker != nil {
		return ErrModelInUse
	}
	if matches, _ := filepath.Glob(filepath.Join(m.dir, model.ID+"-*.part")); len(matches) > 0 {
		for _, part := range matches {
			_ = os.Remove(part)
		}
	}
	return removeWithRetry(m.path(model))
}

// removeWithRetry waits for a killed worker to release its file on Windows.
func removeWithRetry(path string) error {
	var err error
	for attempt := 0; attempt < 20; attempt++ {
		if err = os.Remove(path); err == nil || os.IsNotExist(err) {
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return err
}

func (m *LocalModels) worker(ctx context.Context, model localModel) (*nemoWorker, error) {
	if !m.installed(model) {
		return nil, ErrModelMissing
	}
	bin := m.binary()
	if bin == "" {
		return nil, ErrModelMissing
	}
	m.mu.Lock()
	worker := m.workers[model.ID]
	if worker != nil {
		select {
		case <-worker.exited:
			worker = nil
		default:
		}
	}
	if worker == nil {
		worker = &nemoWorker{ready: make(chan struct{}), exited: make(chan struct{}), token: newID(), lastUsed: time.Now()}
		m.workers[model.ID] = worker
		go m.startWorker(bin, model, worker)
		m.reapOnce.Do(func() { go m.reapIdle() })
	}
	// Count the request under the same lock ReleaseIdle uses, so a worker that
	// is starting or waiting is never released under an active request.
	worker.inFlight++
	m.mu.Unlock()
	select {
	case <-ctx.Done():
		m.releaseRequest(worker)
		return nil, ctx.Err()
	case <-worker.ready:
		if worker.err != nil {
			m.releaseRequest(worker)
			return worker, worker.err
		}
		return worker, nil
	}
}

// releaseRequest ends a request counted by worker, even when it failed.
func (m *LocalModels) releaseRequest(worker *nemoWorker) {
	m.mu.Lock()
	worker.inFlight--
	worker.lastUsed = time.Now()
	m.mu.Unlock()
}

func workerArgs(modelPath, port, token string, streaming bool) []string {
	args := []string{"serve", "--host", "127.0.0.1", "--port", port,
		"--asr-model", modelPath, "--no-ui", "--api-key", token}
	if !streaming {
		args = append(args, "--max-upload-mb", "12")
	}
	return args
}

// freePort picks a loopback port. The listener is closed before the engine
// binds it, so the caller retries when another process takes it first.
func freePort() (string, error) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	defer listener.Close()
	return strconv.Itoa(listener.Addr().(*net.TCPAddr).Port), nil
}

func (m *LocalModels) startWorker(bin string, model localModel, worker *nemoWorker) {
	defer close(worker.ready)
	var failure error
	for attempt := 0; attempt < workerStartAttempts; attempt++ {
		port, err := freePort()
		if err != nil {
			failure = err
			break
		}
		worker.address = &url.URL{Scheme: "http", Host: "127.0.0.1:" + port}
		exit, retry, err := m.runWorker(bin, model, worker)
		if err == nil {
			go func() { <-exit; close(worker.exited) }()
			return
		}
		failure = err
		if !retry {
			break
		}
	}
	worker.err = failure
	close(worker.exited)
}

// runWorker starts one attempt and waits for the readiness probe. retry is
// true when the engine exited before answering, which points at a lost port.
func (m *LocalModels) runWorker(bin string, model localModel, worker *nemoWorker) (chan struct{}, bool, error) {
	cmd := cmdexec.CommandContext(m.ctx, bin, workerArgs(m.path(model), worker.address.Port(), worker.token, model.Streaming)...)
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		return nil, false, fmt.Errorf("%s: %w", i18n.Text("dictation.nemo_speech_no_arranco"), err)
	}
	worker.process = cmd.Process
	exit := make(chan struct{})
	go func() { _ = cmd.Wait(); close(exit) }()
	ctx, cancel := context.WithTimeout(m.ctx, workerReadyTimeout)
	defer cancel()
	tick := time.NewTicker(150 * time.Millisecond)
	defer tick.Stop()
	for {
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, worker.address.String()+"/v1/models", nil)
		req.Header.Set("Authorization", "Bearer "+worker.token)
		ready := false
		if res, err := http.DefaultClient.Do(req); err == nil {
			res.Body.Close()
			ready = res.StatusCode == http.StatusOK
		}
		if ready {
			return exit, false, nil
		}
		select {
		case <-exit:
			return exit, true, errors.New(i18n.Text("dictation.nemo_speech_termino_antes"))
		case <-ctx.Done():
			_ = cmd.Process.Kill()
			return exit, false, errors.New(i18n.Text("dictation.nemo_speech_tardo_demasiado"))
		case <-tick.C:
		}
	}
}

// ReleaseIdle stops workers without an active request after maxIdle and
// returns how many it released. Weights stay on disk; the next request starts
// the worker again.
func (m *LocalModels) ReleaseIdle(maxIdle time.Duration) int {
	now := time.Now()
	m.mu.Lock()
	defer m.mu.Unlock()
	released := 0
	for id, worker := range m.workers {
		if worker.inFlight > 0 || worker.process == nil || now.Sub(worker.lastUsed) < maxIdle {
			continue
		}
		select {
		case <-worker.ready:
		default:
			continue
		}
		_ = worker.process.Kill()
		delete(m.workers, id)
		released++
	}
	return released
}

func (m *LocalModels) reapIdle() {
	ticker := time.NewTicker(workerSweep)
	defer ticker.Stop()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-ticker.C:
			m.ReleaseIdle(workerIdle)
		}
	}
}

func (m *LocalModels) Transcribe(w http.ResponseWriter, r *http.Request, id string, streaming bool) error {
	model, err := findLocalModel(id)
	if err != nil {
		return err
	}
	if streaming && !model.Streaming {
		return ErrUnavailable
	}
	if model.Engine == engineTranscribe {
		return m.transcribeCohere(w, r, model)
	}
	worker, err := m.worker(r.Context(), model)
	if err != nil {
		return err
	}
	defer m.releaseRequest(worker)
	if model.Streaming && !streaming {
		return transcribeRecording(w, r, worker)
	}
	endpoint := "/v1/audio/transcriptions"
	if streaming {
		endpoint += "/realtime"
	}
	proxy := httputil.ReverseProxy{Rewrite: func(req *httputil.ProxyRequest) {
		req.SetURL(worker.address)
		req.Out.URL.Path, req.Out.URL.RawPath, req.Out.URL.RawQuery = endpoint, "", ""
		req.Out.Header.Del("Cookie")
		req.Out.Header.Del("Origin")
		req.Out.Header.Set("Authorization", "Bearer "+worker.token)
	}}
	proxy.ServeHTTP(w, r)
	return nil
}
