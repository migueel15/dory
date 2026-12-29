package devnode

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"golang.org/x/sys/unix"
)

const (
	hubMinDiskFree = int64(2 * 1024 * 1024 * 1024) // 2 GiB
)

type hubWWWFile struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
}

type hubWWWManifest struct {
	Hash  string       `json:"hash"`
	Files []hubWWWFile `json:"files"`
}

type apkRecord struct {
	state HubApkState
	path  string
}

type hubFilesState struct {
	mu       sync.Mutex
	building bool
	byFP     map[string]apkRecord
	byTarget map[string]string // key: variant + ":" + root -> fingerprint
	runner   Runner
	diskFree func(path string) (int64, error)
}

var hubFilesRegistry sync.Map // map[*Hub]*hubFilesState

func (h *Hub) filesState() *hubFilesState {
	if v, ok := hubFilesRegistry.Load(h); ok {
		return v.(*hubFilesState)
	}
	st := &hubFilesState{
		byFP:     make(map[string]apkRecord),
		byTarget: make(map[string]string),
		diskFree: defaultDiskFree,
	}
	actual, _ := hubFilesRegistry.LoadOrStore(h, st)
	return actual.(*hubFilesState)
}

func defaultDiskFree(path string) (int64, error) {
	var stat unix.Statfs_t
	if err := unix.Statfs(path, &stat); err != nil {
		return 0, err
	}
	return int64(stat.Bavail) * int64(stat.Bsize), nil
}

// registerFiles attaches artifact and static asset routes provided by P8.
func (h *Hub) registerFiles(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/worktrees/{id}/apk", h.handleWorktreeAPKPost)
	mux.HandleFunc("GET /v1/worktrees/{id}/apk/{fingerprint}", h.handleWorktreeAPKGet)
	mux.HandleFunc("POST /v1/dev-app", h.handleDevAppPost)
	mux.HandleFunc("GET /v1/dev-app/{fingerprint}", h.handleDevAppGet)
	mux.HandleFunc("GET /v1/worktrees/{id}/desktop.tar.gz", h.handleDesktopTarGz)
	mux.HandleFunc("GET /v1/worktrees/{id}/www", h.handleWWWManifest)
	mux.HandleFunc("GET /v1/worktrees/{id}/www/{path...}", h.handleWWWFile)
}

func (h *Hub) handleWorktreeAPKPost(w http.ResponseWriter, r *http.Request) {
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
	h.startOrGetAPK(w, r, e.Path, VariantTrial)
}

func (h *Hub) handleWorktreeAPKGet(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, ok, err := h.findWorktree(r.Context(), id); err != nil {
		writeHubError(w, http.StatusInternalServerError, "invalid", "no se pudo consultar los worktrees")
		return
	} else if !ok {
		writeHubError(w, http.StatusNotFound, "not_found", "worktree no encontrado")
		return
	}
	h.serveAPKByFingerprint(w, r, r.PathValue("fingerprint"))
}

func (h *Hub) handleDevAppPost(w http.ResponseWriter, r *http.Request) {
	h.startOrGetAPK(w, r, h.cfg.RepoRoot, VariantDevserver)
}

func (h *Hub) handleDevAppGet(w http.ResponseWriter, r *http.Request) {
	h.serveAPKByFingerprint(w, r, r.PathValue("fingerprint"))
}

func (h *Hub) startOrGetAPK(w http.ResponseWriter, r *http.Request, root, variant string) {
	fsState := h.filesState()
	targetKey := variant + ":" + filepath.Clean(root)

	// While a target builds, report that build; otherwise the fingerprint is
	// computed again, so a later change of the sources gets a new APK.
	fsState.mu.Lock()
	if rec, ok := fsState.byFP[fsState.byTarget[targetKey]]; ok && rec.state.State == "building" {
		fsState.mu.Unlock()
		writeJSON(w, http.StatusAccepted, rec.state)
		return
	}
	runner := fsState.runner
	diskFreeFn := fsState.diskFree
	fsState.mu.Unlock()

	if runner == nil {
		runner = execRunner{}
	}

	// Check JDK and Android SDK availability.
	a := &androidEnv{Worktree: root, Runner: runner}
	if _, _, err := a.buildPreflight(); err != nil {
		writeHubError(w, http.StatusServiceUnavailable, "tools_missing", err.Error())
		return
	}

	// Ensure keystore and compute fingerprint to avoid rebuilding identical inputs.
	keystorePath, err := EnsureKeystore(r.Context(), a.home(), runner, a.env())
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "build_failed", fmt.Sprintf("no se pudo preparar la clave de firma: %v", err))
		return
	}
	fp, err := fingerprint(r.Context(), root, variant, keystorePath, runner, a.env())
	if err != nil {
		writeHubError(w, http.StatusInternalServerError, "build_failed", fmt.Sprintf("no se pudo calcular la huella: %v", err))
		return
	}

	fsState.mu.Lock()
	if rec, exists := fsState.byFP[fp]; exists {
		if rec.state.State == "ready" {
			if _, statErr := os.Stat(rec.path); statErr == nil {
				fsState.byTarget[targetKey] = fp
				fsState.mu.Unlock()
				writeJSON(w, http.StatusOK, rec.state)
				return
			}
			delete(fsState.byFP, fp)
		} else {
			fsState.byTarget[targetKey] = fp
			status := http.StatusAccepted
			if rec.state.State == "failed" {
				status = http.StatusOK
				delete(fsState.byFP, fp)
			}
			fsState.mu.Unlock()
			writeJSON(w, status, rec.state)
			return
		}
	}
	if fsState.building {
		fsState.mu.Unlock()
		writeHubError(w, http.StatusConflict, "busy", "ya hay una compilación de APK en curso")
		return
	}

	// Check if the APK already exists in the on-disk cache.
	cachedPath := filepath.Join(a.apkCacheDir(), variant+"-"+fp+".apk")
	if info, statErr := os.Stat(cachedPath); statErr == nil && !info.IsDir() {
		sha, sumErr := fileSHA256(cachedPath)
		if sumErr == nil {
			rec := apkRecord{
				state: HubApkState{
					State:       "ready",
					Fingerprint: fp,
					SHA256:      sha,
					Size:        info.Size(),
				},
				path: cachedPath,
			}
			fsState.byFP[fp] = rec
			fsState.byTarget[targetKey] = fp
			fsState.mu.Unlock()
			writeJSON(w, http.StatusOK, rec.state)
			return
		}
	}

	// Only building needs room: a cached APK is served on a full disk too.
	if avail, err := diskFreeFn(root); err == nil && avail < hubMinDiskFree {
		fsState.mu.Unlock()
		writeHubError(w, http.StatusInsufficientStorage, "low_memory",
			fmt.Sprintf("espacio en disco insuficiente para compilar la APK (%.1f GB libres; se requieren al menos 2 GB)", float64(avail)/(1024*1024*1024)))
		return
	}

	state := HubApkState{
		State:       "building",
		Fingerprint: fp,
	}
	fsState.building = true
	fsState.byFP[fp] = apkRecord{state: state}
	fsState.byTarget[targetKey] = fp
	fsState.mu.Unlock()

	go h.runAPKBuild(fsState, root, variant, fp, runner)

	writeJSON(w, http.StatusAccepted, state)
}

func (h *Hub) runAPKBuild(fsState *hubFilesState, root, variant, fp string, runner Runner) {
	res, err := BuildAPK(context.Background(), root, variant, runner)

	fsState.mu.Lock()
	defer fsState.mu.Unlock()
	fsState.building = false

	if err != nil {
		fsState.byFP[fp] = apkRecord{
			state: HubApkState{
				State:       "failed",
				Fingerprint: fp,
				Error:       err.Error(),
			},
		}
		return
	}

	sha, sumErr := fileSHA256(res.APK)
	if sumErr != nil {
		fsState.byFP[fp] = apkRecord{
			state: HubApkState{
				State:       "failed",
				Fingerprint: fp,
				Error:       fmt.Sprintf("no se pudo calcular el SHA-256 de la APK: %v", sumErr),
			},
		}
		return
	}
	info, statErr := os.Stat(res.APK)
	if statErr != nil {
		fsState.byFP[fp] = apkRecord{
			state: HubApkState{
				State:       "failed",
				Fingerprint: fp,
				Error:       fmt.Sprintf("no se pudo leer el tamaño de la APK: %v", statErr),
			},
		}
		return
	}

	fsState.byFP[fp] = apkRecord{
		state: HubApkState{
			State:       "ready",
			Fingerprint: fp,
			SHA256:      sha,
			Size:        info.Size(),
		},
		path: res.APK,
	}
}

func (h *Hub) serveAPKByFingerprint(w http.ResponseWriter, r *http.Request, fp string) {
	if !isSafeFingerprint(fp) {
		writeHubError(w, http.StatusBadRequest, "invalid", "huella inválida")
		return
	}
	fsState := h.filesState()
	fsState.mu.Lock()
	rec, ok := fsState.byFP[fp]
	fsState.mu.Unlock()

	if !ok || rec.state.State != "ready" || rec.path == "" {
		writeHubError(w, http.StatusNotFound, "not_found", "APK no encontrada")
		return
	}
	f, err := os.Open(rec.path)
	if err != nil {
		writeHubError(w, http.StatusNotFound, "not_found", "APK no disponible en disco")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		writeHubError(w, http.StatusNotFound, "not_found", "APK no disponible en disco")
		return
	}

	w.Header().Set("Content-Type", "application/vnd.android.package-archive")
	w.Header().Set("ETag", `"`+rec.state.SHA256+`"`)
	http.ServeContent(w, r, "app.apk", info.ModTime(), f)
}

func isSafeFingerprint(fp string) bool {
	if fp == "" || len(fp) > 128 {
		return false
	}
	for i := 0; i < len(fp); i++ {
		c := fp[i]
		isHex := (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
		if !isHex {
			return false
		}
	}
	return true
}

func (h *Hub) handleDesktopTarGz(w http.ResponseWriter, r *http.Request) {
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

	desktopDir := filepath.Join(e.Path, "desktop")
	data, etag, err := buildDesktopTarGz(desktopDir)
	if err != nil {
		if errors.Is(err, errUnsafePath) {
			writeHubError(w, http.StatusBadRequest, "invalid", err.Error())
			return
		}
		if os.IsNotExist(err) {
			writeHubError(w, http.StatusNotFound, "not_found", "carpeta desktop/ no encontrada")
			return
		}
		writeHubError(w, http.StatusInternalServerError, "invalid", fmt.Sprintf("no se pudo empaquetar desktop/: %v", err))
		return
	}

	quotedETag := `"` + etag + `"`
	w.Header().Set("ETag", quotedETag)
	if r.Header.Get("If-None-Match") == quotedETag || r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(data)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

var errUnsafePath = errors.New("ruta no permitida")

func buildDesktopTarGz(desktopDir string) ([]byte, string, error) {
	info, err := os.Lstat(desktopDir)
	if err != nil {
		return nil, "", err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return nil, "", fmt.Errorf("%w: desktop/ no es un directorio válido", errUnsafePath)
	}

	var buf bytes.Buffer
	gzw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gzw)

	err = filepath.WalkDir(desktopDir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if p == desktopDir {
			return nil
		}
		rel, err := filepath.Rel(desktopDir, p)
		if err != nil {
			return err
		}
		relSlash := filepath.ToSlash(rel)

		if d.IsDir() {
			base := d.Name()
			if base == "node_modules" || base == "dev" || base == "bin" {
				return filepath.SkipDir
			}
		}

		fi, err := os.Lstat(p)
		if err != nil {
			return err
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("%w: enlace simbólico no permitido: %s", errUnsafePath, relSlash)
		}
		if fi.IsDir() {
			hdr := &tar.Header{
				Name:     relSlash + "/",
				Mode:     int64(fi.Mode().Perm()),
				Typeflag: tar.TypeDir,
				Format:   tar.FormatGNU,
			}
			return tw.WriteHeader(hdr)
		}
		if !fi.Mode().IsRegular() {
			return fmt.Errorf("%w: tipo de archivo no permitido: %s", errUnsafePath, relSlash)
		}

		hdr := &tar.Header{
			Name:     relSlash,
			Size:     fi.Size(),
			Mode:     int64(fi.Mode().Perm()),
			Typeflag: tar.TypeReg,
			Format:   tar.FormatGNU,
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		f, err := os.Open(p)
		if err != nil {
			return err
		}
		defer f.Close()
		_, err = io.Copy(tw, f)
		return err
	})
	if err != nil {
		_ = tw.Close()
		_ = gzw.Close()
		return nil, "", err
	}
	if err := tw.Close(); err != nil {
		_ = gzw.Close()
		return nil, "", err
	}
	if err := gzw.Close(); err != nil {
		return nil, "", err
	}

	out := buf.Bytes()
	sum := sha256.Sum256(out)
	return out, hex.EncodeToString(sum[:]), nil
}

func (h *Hub) handleWWWManifest(w http.ResponseWriter, r *http.Request) {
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

	wwwDir := filepath.Join(e.Path, "mobile", "www")
	manifest, err := buildWWWManifest(wwwDir)
	if err != nil {
		if errors.Is(err, errUnsafePath) {
			writeHubError(w, http.StatusBadRequest, "invalid", err.Error())
			return
		}
		if os.IsNotExist(err) {
			writeHubError(w, http.StatusNotFound, "not_found", "carpeta mobile/www no encontrada")
			return
		}
		writeHubError(w, http.StatusInternalServerError, "invalid", fmt.Sprintf("no se pudo leer mobile/www: %v", err))
		return
	}
	writeJSON(w, http.StatusOK, manifest)
}

func buildWWWManifest(wwwDir string) (hubWWWManifest, error) {
	info, err := os.Lstat(wwwDir)
	if err != nil {
		return hubWWWManifest{}, err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return hubWWWManifest{}, fmt.Errorf("%w: mobile/www no es un directorio válido", errUnsafePath)
	}

	var files []hubWWWFile
	err = filepath.WalkDir(wwwDir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if p == wwwDir {
			return nil
		}
		fi, err := os.Lstat(p)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(wwwDir, p)
		if err != nil {
			return err
		}
		relSlash := filepath.ToSlash(rel)
		if fi.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("%w: enlace simbólico no permitido: %s", errUnsafePath, relSlash)
		}
		if fi.IsDir() {
			return nil
		}
		if !fi.Mode().IsRegular() {
			return fmt.Errorf("%w: tipo de archivo no permitido: %s", errUnsafePath, relSlash)
		}
		sha, err := fileSHA256(p)
		if err != nil {
			return err
		}
		files = append(files, hubWWWFile{Path: relSlash, SHA256: sha})
		return nil
	})
	if err != nil {
		return hubWWWManifest{}, err
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })

	mh := sha256.New()
	for _, f := range files {
		_, _ = mh.Write([]byte(f.Path))
		_, _ = mh.Write([]byte{0})
		_, _ = mh.Write([]byte(f.SHA256))
		_, _ = mh.Write([]byte{'\n'})
	}
	if files == nil {
		files = []hubWWWFile{}
	}
	return hubWWWManifest{
		Hash:  hex.EncodeToString(mh.Sum(nil)),
		Files: files,
	}, nil
}

func (h *Hub) handleWWWFile(w http.ResponseWriter, r *http.Request) {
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

	rel := r.PathValue("path")
	wwwDir := filepath.Join(e.Path, "mobile", "www")
	target, err := resolveSafeRegularFile(wwwDir, rel)
	if err != nil {
		if errors.Is(err, errUnsafePath) {
			writeHubError(w, http.StatusBadRequest, "invalid", err.Error())
			return
		}
		if os.IsNotExist(err) {
			writeHubError(w, http.StatusNotFound, "not_found", "archivo no encontrado")
			return
		}
		writeHubError(w, http.StatusInternalServerError, "invalid", fmt.Sprintf("no se pudo leer el archivo: %v", err))
		return
	}

	f, err := os.Open(target)
	if err != nil {
		writeHubError(w, http.StatusNotFound, "not_found", "archivo no encontrado")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		writeHubError(w, http.StatusBadRequest, "invalid", "solo se sirven archivos normales")
		return
	}
	http.ServeContent(w, r, filepath.Base(target), info.ModTime(), f)
}

func resolveSafeRegularFile(baseDir, rawRel string) (string, error) {
	if rawRel == "" || strings.ContainsRune(rawRel, '\x00') || strings.ContainsRune(rawRel, '\\') {
		return "", fmt.Errorf("%w: ruta inválida", errUnsafePath)
	}
	if strings.HasPrefix(rawRel, "/") {
		return "", fmt.Errorf("%w: ruta absoluta no permitida", errUnsafePath)
	}
	parts := strings.Split(rawRel, "/")
	cleanParts := make([]string, 0, len(parts))
	for _, part := range parts {
		if part == "" || part == "." {
			continue
		}
		if part == ".." {
			return "", fmt.Errorf("%w: ruta con '..' no permitida", errUnsafePath)
		}
		cleanParts = append(cleanParts, part)
	}
	if len(cleanParts) == 0 {
		return "", fmt.Errorf("%w: ruta vacía", errUnsafePath)
	}

	baseClean := filepath.Clean(baseDir)
	cur := baseClean
	for i, part := range cleanParts {
		cur = filepath.Join(cur, part)
		fi, err := os.Lstat(cur)
		if err != nil {
			return "", err
		}
		if fi.Mode()&os.ModeSymlink != 0 {
			return "", fmt.Errorf("%w: enlace simbólico no permitido", errUnsafePath)
		}
		isLast := i == len(cleanParts)-1
		if isLast && !fi.Mode().IsRegular() {
			return "", fmt.Errorf("%w: solo se sirven archivos normales", errUnsafePath)
		}
		if !isLast && !fi.IsDir() {
			return "", fmt.Errorf("%w: ruta no es un directorio", errUnsafePath)
		}
	}

	if !strings.HasPrefix(cur, baseClean+string(filepath.Separator)) {
		return "", fmt.Errorf("%w: la ruta sale de la carpeta base", errUnsafePath)
	}
	return cur, nil
}

func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
