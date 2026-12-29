package devnode

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
)

const (
	hubHeaderName      = "X-Dory-Dev"
	hubHeaderValue     = "1"
	hubChangesTTL      = 10 * time.Second
	hubIdleTimeout     = 10 * time.Minute
	hubReapInterval    = 30 * time.Second
	hubMinMemAvailable = int64(1536 * 1024 * 1024) // 1.5 GiB in bytes
	hubDefaultLogLines = 100
	hubOutdatedMessage = "Actualiza la rama con main"
	hubStateFileName   = "hub-state.json"
)

var devProtocolRegexp = regexp.MustCompile(`(?m)^\s*const\s+DevProtocol\s*=\s*(\d+)\b`)

type hubErrorBody struct {
	Code    string        `json:"code"`
	Message string        `json:"message"`
	Running []HubWorktree `json:"running,omitempty"`
}

type hubErrorResponse struct {
	Error hubErrorBody `json:"error"`
}

type hubState struct {
	Started map[string]time.Time `json:"started"`
}

type hubChangesEntry struct {
	changes HubChanges
	at      time.Time
}

type worktreeEntry struct {
	ID     string
	Name   string
	Path   string
	Branch string
}

// HubConfig holds optional overrides for testing the development hub.
type HubConfig struct {
	RepoRoot     string
	StatePath    string
	Now          func() time.Time
	MemAvailable func() (int64, error)
	ListWorktree func(ctx context.Context, repoRoot string) ([]worktreeEntry, error)
	CalcChanges  func(ctx context.Context, wtPath string) (HubChanges, error)
	// StartEnv launches the environment. The channel reports the exit of the
	// launched process, so an environment stays "starting" while it compiles.
	StartEnv   func(wt worktreeEntry, dataDir string) (<-chan error, error)
	StopEnv    func(wt worktreeEntry, dataDir string) error
	RestartEnv func(wt worktreeEntry, dataDir string) error
	SeedEnv    func(ctx context.Context, dataDir, mode string) error
	PairEnv    func(ctx context.Context, inst Instance) (string, error)
	LoadInst   func(dataDir string) (Instance, error)
	IsAlive    func(dataDir string, pid int) bool
	DataDirFor func(wtPath string) (string, error)
	Hostname   func() (string, error)
}

// Hub serves the local HTTP control plane for development worktrees.
type Hub struct {
	cfg HubConfig

	mu       sync.Mutex
	state    hubState
	changes  map[string]hubChangesEntry
	starting map[string]bool
	startErr map[string]string
}

// NewHub constructs a Hub with production defaults for any unset config fields.
func NewHub(cfg HubConfig) (*Hub, error) {
	if cfg.RepoRoot == "" {
		cwd, err := os.Getwd()
		if err != nil {
			return nil, err
		}
		cfg.RepoRoot = cwd
	}
	if cfg.StatePath == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		cfg.StatePath = filepath.Join(home, ".dory", "dev-cache", hubStateFileName)
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.MemAvailable == nil {
		cfg.MemAvailable = readMemAvailable
	}
	if cfg.ListWorktree == nil {
		cfg.ListWorktree = listGitWorktrees
	}
	if cfg.CalcChanges == nil {
		cfg.CalcChanges = computeWorktreeChanges
	}
	if cfg.StartEnv == nil {
		cfg.StartEnv = defaultStartEnv
	}
	if cfg.StopEnv == nil {
		cfg.StopEnv = defaultStopEnv
	}
	if cfg.RestartEnv == nil {
		cfg.RestartEnv = defaultRestartEnv
	}
	if cfg.SeedEnv == nil {
		cfg.SeedEnv = func(ctx context.Context, dataDir, mode string) error {
			return SeedInstance(ctx, dataDir, mode, DefaultSeedProjects, DefaultSeedThreads, io.Discard)
		}
	}
	if cfg.PairEnv == nil {
		cfg.PairEnv = func(ctx context.Context, inst Instance) (string, error) {
			a := &androidEnv{}
			return a.pairCode(ctx, inst)
		}
	}
	if cfg.LoadInst == nil {
		cfg.LoadInst = LoadInstance
	}
	if cfg.IsAlive == nil {
		cfg.IsAlive = supervisorAlive
	}
	if cfg.DataDirFor == nil {
		cfg.DataDirFor = DataDir
	}
	if cfg.Hostname == nil {
		cfg.Hostname = os.Hostname
	}

	h := &Hub{
		cfg:      cfg,
		state:    hubState{Started: make(map[string]time.Time)},
		changes:  make(map[string]hubChangesEntry),
		starting: make(map[string]bool),
		startErr: make(map[string]string),
	}
	h.loadState()
	return h, nil
}

// Handler returns the HTTP handler with header validation wrapping all routes.
func (h *Hub) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/info", h.handleInfo)
	mux.HandleFunc("GET /v1/worktrees", h.handleListWorktrees)
	mux.HandleFunc("POST /v1/worktrees/{id}/open", h.handleOpen)
	mux.HandleFunc("POST /v1/worktrees/{id}/stop", h.handleStop)
	mux.HandleFunc("POST /v1/worktrees/{id}/restart", h.handleRestart)
	mux.HandleFunc("POST /v1/worktrees/{id}/seed", h.handleSeed)
	mux.HandleFunc("POST /v1/worktrees/{id}/keepalive", h.handleKeepalive)
	mux.HandleFunc("POST /v1/worktrees/{id}/pair", h.handlePair)
	mux.HandleFunc("GET /v1/worktrees/{id}/logs", h.handleLogs)
	h.registerFiles(mux)
	return h.guardMiddleware(mux)
}

// Serve runs the hub HTTP server and idle reaper until ctx is cancelled.
func (h *Hub) Serve(ctx context.Context) error {
	addr := "127.0.0.1:" + strconv.Itoa(HubPort)
	srv := &http.Server{
		Addr:    addr,
		Handler: h.Handler(),
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return fmt.Errorf("no se pudo escuchar en %s: %w", addr, err)
	}

	go func() {
		ticker := time.NewTicker(hubReapInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				h.ReapIdle(ctx)
			}
		}
	}()

	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
	}()

	err = srv.Serve(ln)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func (h *Hub) guardMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(hubHeaderName) != hubHeaderValue {
			writeHubError(w, http.StatusForbidden, "forbidden", "falta la cabecera X-Dory-Dev: 1")
			return
		}
		if r.Header.Get("Origin") != "" {
			writeHubError(w, http.StatusForbidden, "forbidden", "no se admiten peticiones con cabecera Origin")
			return
		}
		if !isAllowedHubHost(r.Host) {
			writeHubError(w, http.StatusForbidden, "forbidden", "cabecera Host no permitida")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func isAllowedHubHost(host string) bool {
	if host == "" {
		return false
	}
	h := host
	if parsed, _, err := net.SplitHostPort(host); err == nil {
		h = parsed
	}
	return h == "127.0.0.1" || h == "localhost"
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeHubError(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, hubErrorResponse{
		Error: hubErrorBody{
			Code:    code,
			Message: msg,
		},
	})
}

func (h *Hub) handleInfo(w http.ResponseWriter, _ *http.Request) {
	host, _ := h.cfg.Hostname()
	writeJSON(w, http.StatusOK, map[string]any{
		"protocol": DevProtocol,
		"host":     host,
	})
}

func (h *Hub) handleListWorktrees(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	names := q["name"]
	branches := q["branch"]

	nameSet := make(map[string]bool, len(names))
	for _, n := range names {
		if n != "" {
			nameSet[n] = true
		}
	}

	branchSet := make(map[string]bool, len(branches))
	for _, b := range branches {
		if b != "" {
			branchSet[b] = true
		}
	}
	// A worktree matches by name or by branch: threads may own either one.
	filtered := len(nameSet) > 0 || len(branchSet) > 0

	entries, err := h.cfg.ListWorktree(r.Context(), h.cfg.RepoRoot)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudieron listar los worktrees")
		return
	}

	out := make([]HubWorktree, 0, len(entries))
	for _, e := range entries {
		if filtered && !nameSet[e.Name] && !branchSet[e.Branch] {
			continue
		}
		wt := h.buildHubWorktree(r.Context(), e, filtered)
		out = append(out, wt)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"worktrees": out,
	})
}

func (h *Hub) findWorktree(ctx context.Context, id string) (worktreeEntry, bool, error) {
	entries, err := h.cfg.ListWorktree(ctx, h.cfg.RepoRoot)
	if err != nil {
		return worktreeEntry{}, false, err
	}
	for _, e := range entries {
		if e.ID == id {
			return e, true, nil
		}
	}
	return worktreeEntry{}, false, nil
}

func (h *Hub) buildHubWorktree(ctx context.Context, e worktreeEntry, includeChanges bool) HubWorktree {
	wt := HubWorktree{
		ID:       e.ID,
		Name:     e.Name,
		Path:     e.Path,
		Branch:   e.Branch,
		Status:   StatusStopped,
		Outdated: isWorktreeOutdated(e.Path),
	}

	h.mu.Lock()
	_, startedByHub := h.state.Started[e.ID]
	starting := h.starting[e.ID]
	h.mu.Unlock()
	wt.StartedByHub = startedByHub

	dataDir, err := h.cfg.DataDirFor(e.Path)
	if err == nil {
		if inst, loadErr := h.cfg.LoadInst(dataDir); loadErr == nil {
			alive := h.cfg.IsAlive(dataDir, inst.SupervisorPID)
			if alive {
				wt.Status = inst.Status
				if wt.Status == "" {
					wt.Status = StatusStarting
				}
			} else if inst.Status == StatusFailed {
				wt.Status = StatusFailed
			} else {
				wt.Status = StatusStopped
			}
			wt.Error = inst.Error
			wt.BuildError = inst.BuildError
			wt.Seed = inst.Seed
			wt.CorePort = inst.CorePort
			wt.MeshPort = inst.MeshPort
		}
	}
	h.mu.Lock()
	startErr := h.startErr[e.ID]
	if starting && (wt.Status == StatusReady || wt.Status == StatusStarting) {
		delete(h.starting, e.ID)
	}
	h.mu.Unlock()
	switch {
	case starting && wt.Status != StatusReady:
		wt.Status, wt.Error = StatusStarting, ""
	case startErr != "" && wt.Status == StatusStopped:
		wt.Status, wt.Error = StatusFailed, startErr
	}

	if includeChanges {
		ch := h.getChangesCached(ctx, e.Path)
		wt.Changes = &ch
	}
	return wt
}

func (h *Hub) getChangesCached(ctx context.Context, wtPath string) HubChanges {
	now := h.cfg.Now()
	h.mu.Lock()
	entry, ok := h.changes[wtPath]
	h.mu.Unlock()
	if ok && now.Sub(entry.at) < hubChangesTTL {
		return entry.changes
	}
	ch, err := h.cfg.CalcChanges(ctx, wtPath)
	if err != nil {
		return HubChanges{}
	}
	h.mu.Lock()
	h.changes[wtPath] = hubChangesEntry{changes: ch, at: now}
	h.mu.Unlock()
	return ch
}

func (h *Hub) runningWorktrees(ctx context.Context) []HubWorktree {
	entries, err := h.cfg.ListWorktree(ctx, h.cfg.RepoRoot)
	if err != nil {
		return nil
	}
	var running []HubWorktree
	for _, e := range entries {
		wt := h.buildHubWorktree(ctx, e, false)
		if wt.Status == StatusStarting || wt.Status == StatusReady {
			running = append(running, wt)
		}
	}
	return running
}

func (h *Hub) handleOpen(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	e, ok, err := h.findWorktree(r.Context(), id)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo consultar los worktrees")
		return
	}
	if !ok {
		writeHubError(w, http.StatusNotFound, "not_found", "worktree no encontrado")
		return
	}
	if isWorktreeOutdated(e.Path) {
		writeHubError(w, http.StatusConflict, "outdated", hubOutdatedMessage)
		return
	}

	dataDir, err := h.cfg.DataDirFor(e.Path)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo resolver el directorio de datos")
		return
	}

	h.mu.Lock()
	alreadyRunning := h.isRunningLocked(dataDir) || h.starting[e.ID]
	if alreadyRunning {
		if _, byHub := h.state.Started[e.ID]; byHub {
			h.state.Started[e.ID] = h.cfg.Now()
			h.saveStateLocked()
		}
		h.mu.Unlock()
		wt := h.buildHubWorktree(r.Context(), e, false)
		writeJSON(w, http.StatusAccepted, wt)
		return
	}

	avail, memErr := h.cfg.MemAvailable()
	if memErr == nil && avail < hubMinMemAvailable {
		h.mu.Unlock()
		running := h.runningWorktrees(r.Context())
		writeJSON(w, http.StatusInsufficientStorage, hubErrorResponse{
			Error: hubErrorBody{
				Code:    "low_memory",
				Message: "memoria disponible insuficiente (se requieren al menos 1,5 GB)",
				Running: running,
			},
		})
		return
	}

	h.starting[e.ID] = true
	delete(h.startErr, e.ID)
	h.state.Started[e.ID] = h.cfg.Now()
	h.saveStateLocked()
	h.mu.Unlock()

	exited, err := h.cfg.StartEnv(e, dataDir)
	if err != nil {
		h.mu.Lock()
		delete(h.starting, e.ID)
		delete(h.state.Started, e.ID)
		h.saveStateLocked()
		h.mu.Unlock()
		writeHubError(w, http.StatusInternalServerError, "build_failed", fmt.Sprintf("no se pudo arrancar el entorno: %v", err))
		return
	}

	if exited == nil {
		h.mu.Lock()
		delete(h.starting, e.ID)
		h.mu.Unlock()
	} else {
		go h.watchStart(e.ID, exited)
	}

	wt := h.buildHubWorktree(r.Context(), e, false)
	if wt.Status == StatusStopped {
		wt.Status = StatusStarting
	}
	writeJSON(w, http.StatusAccepted, wt)
}

// watchStart ends the starting state when the launched process exits.
func (h *Hub) watchStart(id string, exited <-chan error) {
	err := <-exited
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.starting, id)
	if err != nil {
		h.startErr[id] = "el entorno terminó al arrancar; revisa los registros"
	}
}

func (h *Hub) isRunningLocked(dataDir string) bool {
	inst, err := h.cfg.LoadInst(dataDir)
	if err != nil {
		return false
	}
	return h.cfg.IsAlive(dataDir, inst.SupervisorPID)
}

func (h *Hub) handleStop(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	e, ok, err := h.findWorktree(r.Context(), id)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo consultar los worktrees")
		return
	}
	if !ok {
		writeHubError(w, http.StatusNotFound, "not_found", "worktree no encontrado")
		return
	}
	dataDir, err := h.cfg.DataDirFor(e.Path)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo resolver el directorio de datos")
		return
	}
	if err := h.cfg.StopEnv(e, dataDir); err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", fmt.Sprintf("no se pudo detener el entorno: %v", err))
		return
	}
	h.mu.Lock()
	delete(h.state.Started, e.ID)
	delete(h.starting, e.ID)
	h.saveStateLocked()
	h.mu.Unlock()
	writeJSON(w, http.StatusAccepted, h.buildHubWorktree(r.Context(), e, false))
}

func (h *Hub) handleRestart(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	e, ok, err := h.findWorktree(r.Context(), id)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo consultar los worktrees")
		return
	}
	if !ok {
		writeHubError(w, http.StatusNotFound, "not_found", "worktree no encontrado")
		return
	}
	dataDir, err := h.cfg.DataDirFor(e.Path)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo resolver el directorio de datos")
		return
	}
	if err := h.cfg.RestartEnv(e, dataDir); err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", fmt.Sprintf("no se pudo reiniciar el entorno: %v", err))
		return
	}
	h.mu.Lock()
	if _, byHub := h.state.Started[e.ID]; byHub {
		h.state.Started[e.ID] = h.cfg.Now()
		h.saveStateLocked()
	}
	h.mu.Unlock()
	writeJSON(w, http.StatusAccepted, h.buildHubWorktree(r.Context(), e, false))
}

func (h *Hub) handleSeed(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	e, ok, err := h.findWorktree(r.Context(), id)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo consultar los worktrees")
		return
	}
	if !ok {
		writeHubError(w, http.StatusNotFound, "not_found", "worktree no encontrado")
		return
	}
	var body struct {
		Mode string `json:"mode"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeHubError(w, http.StatusBadRequest, "invalid", "cuerpo JSON inválido")
		return
	}
	if body.Mode != SeedCopy && body.Mode != SeedDemo && body.Mode != SeedEmpty {
		writeHubError(w, http.StatusBadRequest, "invalid", "modo de semilla inválido (usa copy, demo o empty)")
		return
	}
	dataDir, err := h.cfg.DataDirFor(e.Path)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo resolver el directorio de datos")
		return
	}
	h.mu.Lock()
	running := h.isRunningLocked(dataDir) || h.starting[e.ID]
	h.mu.Unlock()
	if running {
		writeHubError(w, http.StatusConflict, "busy", "el entorno está en marcha")
		return
	}
	if err := h.cfg.SeedEnv(r.Context(), dataDir, body.Mode); err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", fmt.Sprintf("no se pudo sembrar el entorno: %v", err))
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"mode": body.Mode})
}

func (h *Hub) handleKeepalive(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	e, ok, err := h.findWorktree(r.Context(), id)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo consultar los worktrees")
		return
	}
	if !ok {
		writeHubError(w, http.StatusNotFound, "not_found", "worktree no encontrado")
		return
	}
	h.mu.Lock()
	if _, byHub := h.state.Started[e.ID]; byHub {
		h.state.Started[e.ID] = h.cfg.Now()
		h.saveStateLocked()
	}
	h.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func (h *Hub) handlePair(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	e, ok, err := h.findWorktree(r.Context(), id)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo consultar los worktrees")
		return
	}
	if !ok {
		writeHubError(w, http.StatusNotFound, "not_found", "worktree no encontrado")
		return
	}
	dataDir, err := h.cfg.DataDirFor(e.Path)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo resolver el directorio de datos")
		return
	}
	inst, err := h.cfg.LoadInst(dataDir)
	if err != nil || !h.cfg.IsAlive(dataDir, inst.SupervisorPID) {
		writeHubError(w, http.StatusConflict, "invalid", "el entorno no está en marcha")
		return
	}
	code, err := h.cfg.PairEnv(r.Context(), inst)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo obtener el código de emparejamiento")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"code":      code,
		"mesh_port": inst.MeshPort,
	})
}

func (h *Hub) handleLogs(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	e, ok, err := h.findWorktree(r.Context(), id)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo consultar los worktrees")
		return
	}
	if !ok {
		writeHubError(w, http.StatusNotFound, "not_found", "worktree no encontrado")
		return
	}
	stream := r.URL.Query().Get("name")
	if stream != "core" && stream != "web" {
		writeHubError(w, http.StatusBadRequest, "invalid", "nombre de registro inválido (usa core o web)")
		return
	}
	dataDir, err := h.cfg.DataDirFor(e.Path)
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo resolver el directorio de datos")
		return
	}
	var buf bytes.Buffer
	if err := ReadLogs(dataDir, stream, LogOptions{Lines: hubDefaultLogLines}, &buf, h.cfg.Now()); err != nil {
		writeHubError(w, http.StatusNotFound, "not_found", fmt.Sprintf("no se encontraron los registros de %s", stream))
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}

// ReapIdle stops hub-started environments that have not received a keepalive for hubIdleTimeout.
func (h *Hub) ReapIdle(ctx context.Context) {
	h.forgetDead(ctx)
	now := h.cfg.Now()
	h.mu.Lock()
	var expired []string
	for id, last := range h.state.Started {
		if now.Sub(last) >= hubIdleTimeout {
			expired = append(expired, id)
		}
	}
	h.mu.Unlock()
	if len(expired) == 0 {
		return
	}
	entries, err := h.cfg.ListWorktree(ctx, h.cfg.RepoRoot)
	if err != nil {
		return
	}
	byID := make(map[string]worktreeEntry, len(entries))
	for _, e := range entries {
		byID[e.ID] = e
	}
	for _, id := range expired {
		e, ok := byID[id]
		if !ok {
			h.mu.Lock()
			delete(h.state.Started, id)
			h.saveStateLocked()
			h.mu.Unlock()
			continue
		}
		dataDir, err := h.cfg.DataDirFor(e.Path)
		if err != nil {
			continue
		}
		_ = h.cfg.StopEnv(e, dataDir)
		h.mu.Lock()
		delete(h.state.Started, id)
		h.saveStateLocked()
		h.mu.Unlock()
	}
}

// forgetDead drops hub ownership of environments that stopped by other means.
func (h *Hub) forgetDead(ctx context.Context) {
	entries, err := h.cfg.ListWorktree(ctx, h.cfg.RepoRoot)
	if err != nil {
		return
	}
	for _, e := range entries {
		dataDir, err := h.cfg.DataDirFor(e.Path)
		if err != nil {
			continue
		}
		h.mu.Lock()
		if _, byHub := h.state.Started[e.ID]; byHub && !h.starting[e.ID] && !h.isRunningLocked(dataDir) {
			delete(h.state.Started, e.ID)
			h.saveStateLocked()
		}
		h.mu.Unlock()
	}
}

func (h *Hub) loadState() {
	data, err := os.ReadFile(h.cfg.StatePath)
	if err != nil {
		return
	}
	var st hubState
	if err := json.Unmarshal(data, &st); err != nil {
		return
	}
	if st.Started == nil {
		st.Started = make(map[string]time.Time)
	}
	h.state = st
}

func (h *Hub) saveStateLocked() {
	data, err := json.Marshal(h.state)
	if err != nil {
		return
	}
	_ = writeFileAtomic(h.cfg.StatePath, data, 0o600)
}

func isWorktreeOutdated(wtPath string) bool {
	data, err := os.ReadFile(filepath.Join(wtPath, "internal", "devnode", "hub-types.go"))
	if err != nil {
		return true
	}
	m := devProtocolRegexp.FindSubmatch(data)
	if len(m) < 2 {
		return true
	}
	v, err := strconv.Atoi(string(m[1]))
	if err != nil {
		return true
	}
	return v < DevProtocol
}

func listGitWorktrees(ctx context.Context, repoRoot string) ([]worktreeEntry, error) {
	cmd := cmdexec.CommandContext(ctx, "git", "-C", repoRoot, "worktree", "list", "--porcelain")
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	return parseGitWorktrees(string(out)), nil
}

func parseGitWorktrees(porcelain string) []worktreeEntry {
	var entries []worktreeEntry
	blocks := strings.Split(porcelain, "\n\n")
	for i, block := range blocks {
		if i == 0 {
			// Skip the main checkout (always listed first by git worktree list --porcelain).
			continue
		}
		var wtPath, branch string
		for _, line := range strings.Split(block, "\n") {
			line = strings.TrimSpace(line)
			switch {
			case strings.HasPrefix(line, "worktree "):
				wtPath = strings.TrimPrefix(line, "worktree ")
			case strings.HasPrefix(line, "branch "):
				ref := strings.TrimPrefix(line, "branch ")
				branch = strings.TrimPrefix(ref, "refs/heads/")
			}
		}
		if wtPath == "" {
			continue
		}
		if info, err := os.Stat(wtPath); err != nil || !info.IsDir() {
			continue
		}
		abs, err := filepath.Abs(wtPath)
		if err != nil {
			abs = wtPath
		}
		abs = filepath.Clean(abs)
		entries = append(entries, worktreeEntry{
			ID:     InstanceID(abs),
			Name:   filepath.Base(abs),
			Path:   abs,
			Branch: branch,
		})
	}
	return entries
}

func computeWorktreeChanges(ctx context.Context, wtPath string) (HubChanges, error) {
	var ch HubChanges
	base := "origin/main"
	if out, err := cmdexec.CommandContext(ctx, "git", "-C", wtPath, "merge-base", "HEAD", "origin/main").Output(); err == nil {
		if mb := strings.TrimSpace(string(out)); mb != "" {
			base = mb
		}
	}
	if out, err := cmdexec.CommandContext(ctx, "git", "-C", wtPath, "diff", "--name-only", base).Output(); err == nil {
		applyChangedPaths(&ch, string(out))
	}
	if out, err := cmdexec.CommandContext(ctx, "git", "-C", wtPath, "ls-files", "--others", "--exclude-standard").Output(); err == nil {
		applyChangedPaths(&ch, string(out))
	}
	return ch, nil
}

func applyChangedPaths(ch *HubChanges, list string) {
	for _, line := range strings.Split(list, "\n") {
		p := strings.TrimSpace(line)
		if strings.HasPrefix(p, "mobile/") {
			ch.Mobile = true
		}
		if strings.HasPrefix(p, "desktop/") {
			ch.Desktop = true
		}
	}
}

func readMemAvailable() (int64, error) {
	data, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0, err
	}
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "MemAvailable:") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				kib, err := strconv.ParseInt(fields[1], 10, 64)
				if err != nil {
					return 0, err
				}
				return kib * 1024, nil
			}
		}
	}
	return 0, errors.New("MemAvailable no encontrado en /proc/meminfo")
}

func defaultStartEnv(wt worktreeEntry, dataDir string) (<-chan error, error) {
	logDir := filepath.Join(dataDir, "logs")
	if err := os.MkdirAll(logDir, 0o700); err != nil {
		return nil, err
	}
	logFile, err := os.OpenFile(filepath.Join(logDir, "hub-run.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	cmd := cmdexec.Command(filepath.Join(wt.Path, "scripts", "dory-dev"), "run")
	cmd.Dir = wt.Path
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		logFile.Close()
		return nil, err
	}
	logFile.Close()
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	return exited, nil
}

func defaultStopEnv(wt worktreeEntry, _ string) error {
	s, err := NewSupervisor(wt.Path)
	if err != nil {
		return err
	}
	return s.Stop()
}

func defaultRestartEnv(wt worktreeEntry, _ string) error {
	s, err := NewSupervisor(wt.Path)
	if err != nil {
		return err
	}
	return s.Restart()
}
