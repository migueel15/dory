//go:build linux

package devnode

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type fakeAPKRunner struct {
	mu       sync.Mutex
	calls    []string
	block    chan struct{}
	started  chan struct{}
	failGrad bool
	apkData  []byte
	builds   atomic.Int32
}

func (f *fakeAPKRunner) Start(Command, io.Writer, io.Writer) (Child, error) {
	return nil, nil
}

func (f *fakeAPKRunner) Run(ctx context.Context, cmd Command) ([]byte, []byte, error) {
	f.mu.Lock()
	f.calls = append(f.calls, cmd.Name+" "+strings.Join(cmd.Args, " "))
	f.mu.Unlock()

	switch cmd.Name {
	case "git":
		return []byte("mobile/www/index.html\x00"), nil, nil
	case "keytool":
		// EnsureKeystore runs keytool -genkeypair ... -keystore <path>
		for i := 0; i < len(cmd.Args)-1; i++ {
			if cmd.Args[i] == "-keystore" {
				if err := os.MkdirAll(filepath.Dir(cmd.Args[i+1]), 0o700); err != nil {
					return nil, nil, err
				}
				if err := os.WriteFile(cmd.Args[i+1], []byte("fake-keystore"), 0o600); err != nil {
					return nil, nil, err
				}
			}
		}
		return nil, nil, nil
	case "node":
		if len(cmd.Args) > 0 && cmd.Args[0] == "-p" {
			return []byte("22\n"), nil, nil
		}
		return nil, nil, nil
	case "./gradlew":
		f.builds.Add(1)
		if f.started != nil {
			select {
			case <-f.started:
			default:
				close(f.started)
			}
		}
		if f.block != nil {
			<-f.block
		}
		if f.failGrad {
			return nil, []byte("gradle boom"), errors.New("exit status 1")
		}
		variant := VariantTrial
		if len(cmd.Args) > 0 && strings.Contains(cmd.Args[len(cmd.Args)-1], "Devserver") {
			variant = VariantDevserver
		}
		out := filepath.Join(cmd.Dir, "app", "build", "outputs", "apk", variant, "app-"+variant+".apk")
		if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
			return nil, nil, err
		}
		data := f.apkData
		if len(data) == 0 {
			data = []byte("fake-apk-bytes")
		}
		if err := os.WriteFile(out, data, 0o644); err != nil {
			return nil, nil, err
		}
		return nil, nil, nil
	default:
		return nil, nil, nil
	}
}

func setupTestHubWithFiles(t *testing.T, wts []worktreeEntry, runner *fakeAPKRunner, diskFree func(string) (int64, error)) (*Hub, string) {
	t.Helper()
	tmp := t.TempDir()
	home := filepath.Join(tmp, "home")
	sdk := filepath.Join(home, "Android", "sdk")
	jdk := filepath.Join(home, "opt", "jdk21")
	if err := os.MkdirAll(sdk, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(jdk, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("JAVA_HOME", jdk)
	t.Setenv("ANDROID_HOME", sdk)

	repoRoot := filepath.Join(tmp, "repo")
	if err := os.MkdirAll(filepath.Join(repoRoot, "mobile", "node_modules"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(repoRoot, "mobile", "www"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoRoot, "mobile", "www", "index.html"), []byte("<html></html>"), 0o644); err != nil {
		t.Fatal(err)
	}

	h, err := NewHub(HubConfig{
		RepoRoot:  repoRoot,
		StatePath: filepath.Join(tmp, "hub-state.json"),
		ListWorktree: func(context.Context, string) ([]worktreeEntry, error) {
			return wts, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	st := h.filesState()
	st.runner = runner
	if diskFree != nil {
		st.diskFree = diskFree
	} else {
		st.diskFree = func(string) (int64, error) { return 10 * 1024 * 1024 * 1024, nil }
	}
	return h, repoRoot
}

func doFilesReq(h *Hub, method, target string, hdrs map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "http://127.0.0.1:7730"+target, nil)
	req.Host = "127.0.0.1:7730"
	req.Header.Set("X-Dory-Dev", "1")
	for k, v := range hdrs {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.Handler().ServeHTTP(rec, req)
	return rec
}

func waitForAPKState(t *testing.T, h *Hub, method, path, want string) HubApkState {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		rec := doFilesReq(h, method, path, nil)
		if rec.Code == http.StatusOK || rec.Code == http.StatusAccepted {
			var st HubApkState
			if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
				t.Fatal(err)
			}
			if st.State == want {
				return st
			}
			if st.State == "failed" && want != "failed" {
				t.Fatalf("unexpected failed state: %s", st.Error)
			}
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for APK state %q on %s", want, path)
	return HubApkState{}
}

func TestHubFilesAPKConcurrentAndCached(t *testing.T) {
	wtDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(wtDir, "mobile", "node_modules"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(wtDir, "mobile", "www"), 0o755); err != nil {
		t.Fatal(err)
	}
	wt := worktreeEntry{ID: "wt1", Name: "wt1", Path: wtDir, Branch: "feat/a"}

	runner := &fakeAPKRunner{
		block:   make(chan struct{}),
		started: make(chan struct{}),
		apkData: []byte("apk-payload-123"),
	}
	h, _ := setupTestHubWithFiles(t, []worktreeEntry{wt}, runner, nil)

	// Start building trial APK.
	rec := doFilesReq(h, http.MethodPost, "/v1/worktrees/wt1/apk", nil)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d: %s", rec.Code, rec.Body.String())
	}
	<-runner.started

	// Repeating the same request returns building state.
	recRepeat := doFilesReq(h, http.MethodPost, "/v1/worktrees/wt1/apk", nil)
	if recRepeat.Code != http.StatusAccepted {
		t.Fatalf("expected 202 on repeat, got %d", recRepeat.Code)
	}

	// Starting a second build (dev-app) while busy returns 409 busy.
	recBusy := doFilesReq(h, http.MethodPost, "/v1/dev-app", nil)
	if recBusy.Code != http.StatusConflict {
		t.Fatalf("expected 409 busy, got %d: %s", recBusy.Code, recBusy.Body.String())
	}
	if !strings.Contains(recBusy.Body.String(), `"busy"`) {
		t.Fatalf("expected busy code, got %s", recBusy.Body.String())
	}

	close(runner.block)
	st := waitForAPKState(t, h, http.MethodPost, "/v1/worktrees/wt1/apk", "ready")

	wantSum := sha256.Sum256(runner.apkData)
	if st.SHA256 != hex.EncodeToString(wantSum[:]) {
		t.Fatalf("sha256 mismatch: got %s, want %s", st.SHA256, hex.EncodeToString(wantSum[:]))
	}
	if st.Size != int64(len(runner.apkData)) {
		t.Fatalf("size mismatch: got %d, want %d", st.Size, len(runner.apkData))
	}

	// Download APK and verify bytes.
	dl := doFilesReq(h, http.MethodGet, "/v1/worktrees/wt1/apk/"+st.Fingerprint, nil)
	if dl.Code != http.StatusOK {
		t.Fatalf("expected 200 downloading apk, got %d: %s", dl.Code, dl.Body.String())
	}
	if !bytes.Equal(dl.Body.Bytes(), runner.apkData) {
		t.Fatalf("downloaded apk content mismatch")
	}

	// Repeat POST must not recompile.
	recCached := doFilesReq(h, http.MethodPost, "/v1/worktrees/wt1/apk", nil)
	if recCached.Code != http.StatusOK {
		t.Fatalf("expected 200 on cached post, got %d", recCached.Code)
	}
	if got := runner.builds.Load(); got != 1 {
		t.Fatalf("expected exactly 1 gradle build, got %d", got)
	}
}

func TestHubFilesAPKFailure(t *testing.T) {
	wtDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(wtDir, "mobile", "node_modules"), 0o755); err != nil {
		t.Fatal(err)
	}
	wt := worktreeEntry{ID: "wt1", Name: "wt1", Path: wtDir, Branch: "feat/fail"}
	runner := &fakeAPKRunner{failGrad: true}
	h, _ := setupTestHubWithFiles(t, []worktreeEntry{wt}, runner, nil)

	rec := doFilesReq(h, http.MethodPost, "/v1/worktrees/wt1/apk", nil)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d: %s", rec.Code, rec.Body.String())
	}
	st := waitForAPKState(t, h, http.MethodPost, "/v1/worktrees/wt1/apk", "failed")
	if !strings.Contains(st.Error, "gradle boom") {
		t.Fatalf("expected gradle error, got %q", st.Error)
	}
}

func TestHubFilesAPKLowDiskAndToolsMissing(t *testing.T) {
	wt := worktreeEntry{ID: "wt1", Name: "wt1", Path: t.TempDir(), Branch: "feat/disk"}
	runner := &fakeAPKRunner{}
	h, _ := setupTestHubWithFiles(t, []worktreeEntry{wt}, runner, func(string) (int64, error) {
		return 1024 * 1024 * 1024, nil // 1 GiB
	})

	rec := doFilesReq(h, http.MethodPost, "/v1/worktrees/wt1/apk", nil)
	if rec.Code != http.StatusInsufficientStorage {
		t.Fatalf("expected 507 on low disk, got %d: %s", rec.Code, rec.Body.String())
	}

	// Now plenty of disk, but no JDK/SDK.
	h.filesState().diskFree = func(string) (int64, error) { return 10 * 1024 * 1024 * 1024, nil }
	t.Setenv("JAVA_HOME", "")
	t.Setenv("ANDROID_HOME", "")
	t.Setenv("ANDROID_SDK_ROOT", "")
	t.Setenv("HOME", t.TempDir())

	// If system JDK exists in /usr/lib/jvm, skip tools_missing assertion for JDK.
	if matches, _ := filepath.Glob("/usr/lib/jvm/java-21-openjdk-*"); len(matches) == 0 {
		recTools := doFilesReq(h, http.MethodPost, "/v1/worktrees/wt1/apk", nil)
		if recTools.Code != http.StatusServiceUnavailable {
			t.Fatalf("expected 503 tools_missing, got %d: %s", recTools.Code, recTools.Body.String())
		}
		if !strings.Contains(recTools.Body.String(), `"tools_missing"`) {
			t.Fatalf("expected tools_missing code, got %s", recTools.Body.String())
		}
	}
}

func TestHubFilesDesktopTarGzAndArchiveJS(t *testing.T) {
	wtDir := t.TempDir()
	desktop := filepath.Join(wtDir, "desktop")
	for _, d := range []string{"sub", "node_modules/pkg", "dev", "bin"} {
		if err := os.MkdirAll(filepath.Join(desktop, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(desktop, "main.js"), []byte("console.log('hi')\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(desktop, "sub", "helper.js"), []byte("module.exports = {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, skip := range []string{"node_modules/pkg/index.js", "dev/x.js", "bin/dory"} {
		if err := os.WriteFile(filepath.Join(desktop, skip), []byte("skip"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	wt := worktreeEntry{ID: "wt1", Name: "wt1", Path: wtDir, Branch: "feat/desk"}
	h, _ := setupTestHubWithFiles(t, []worktreeEntry{wt}, &fakeAPKRunner{}, nil)

	rec := doFilesReq(h, http.MethodGet, "/v1/worktrees/wt1/desktop.tar.gz", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	etag := rec.Header().Get("ETag")
	sum := sha256.Sum256(rec.Body.Bytes())
	wantETag := `"` + hex.EncodeToString(sum[:]) + `"`
	if etag != wantETag {
		t.Fatalf("etag mismatch: got %q, want %q", etag, wantETag)
	}

	// If-None-Match returns 304.
	rec304 := doFilesReq(h, http.MethodGet, "/v1/worktrees/wt1/desktop.tar.gz", map[string]string{"If-None-Match": etag})
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304, got %d", rec304.Code)
	}

	// Validate tar.gz with desktop/dev/archive.js extractTarGzSafe.
	tarPath := filepath.Join(t.TempDir(), "desktop.tar.gz")
	extractDir := filepath.Join(t.TempDir(), "out")
	if err := os.WriteFile(tarPath, rec.Body.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	archiveJS := filepath.Join("..", "..", "desktop", "dev", "archive.js")
	script := `const fs=require('fs'); const {extractTarGzSafe}=require(process.argv[1]); extractTarGzSafe(fs.readFileSync(process.argv[2]), process.argv[3]);`
	if out, err := exec.Command("node", "-e", script, archiveJS, tarPath, extractDir).CombinedOutput(); err != nil {
		t.Fatalf("extractTarGzSafe failed: %v\n%s", err, string(out))
	}
	if _, err := os.Stat(filepath.Join(extractDir, "main.js")); err != nil {
		t.Fatalf("main.js missing after extract: %v", err)
	}
	if _, err := os.Stat(filepath.Join(extractDir, "sub", "helper.js")); err != nil {
		t.Fatalf("sub/helper.js missing after extract: %v", err)
	}
	for _, skip := range []string{"node_modules", "dev", "bin"} {
		if _, err := os.Stat(filepath.Join(extractDir, skip)); !os.IsNotExist(err) {
			t.Fatalf("%s should have been excluded from tar", skip)
		}
	}

	// Symlink inside desktop/ must be rejected.
	if err := os.Symlink("/etc/passwd", filepath.Join(desktop, "evil-link")); err != nil {
		t.Fatal(err)
	}
	recSym := doFilesReq(h, http.MethodGet, "/v1/worktrees/wt1/desktop.tar.gz", nil)
	if recSym.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on symlink in desktop/, got %d: %s", recSym.Code, recSym.Body.String())
	}
}

func TestHubFilesWWWManifestAndSecurity(t *testing.T) {
	wtDir := t.TempDir()
	www := filepath.Join(wtDir, "mobile", "www")
	if err := os.MkdirAll(filepath.Join(www, "js"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(www, "app.js"), []byte("ok"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(www, "js", "mod.js"), []byte("mod"), 0o644); err != nil {
		t.Fatal(err)
	}
	wt := worktreeEntry{ID: "wt1", Name: "wt1", Path: wtDir, Branch: "feat/www"}
	h, _ := setupTestHubWithFiles(t, []worktreeEntry{wt}, &fakeAPKRunner{}, nil)

	rec := doFilesReq(h, http.MethodGet, "/v1/worktrees/wt1/www", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 manifest, got %d: %s", rec.Code, rec.Body.String())
	}
	var m hubWWWManifest
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatal(err)
	}
	if m.Hash == "" || len(m.Files) != 2 {
		t.Fatalf("unexpected manifest: %+v", m)
	}

	// Serve normal file.
	fileRec := doFilesReq(h, http.MethodGet, "/v1/worktrees/wt1/www/js/mod.js", nil)
	if fileRec.Code != http.StatusOK || fileRec.Body.String() != "mod" {
		t.Fatalf("expected mod file, got %d %q", fileRec.Code, fileRec.Body.String())
	}

	// Reject path traversal.
	for _, bad := range []string{"/v1/worktrees/wt1/www/..%2f..%2fetc/passwd", "/v1/worktrees/wt1/www/js/%2e%2e/app.js"} {
		badRec := doFilesReq(h, http.MethodGet, bad, nil)
		if badRec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for %s, got %d: %s", bad, badRec.Code, badRec.Body.String())
		}
	}

	// Reject symlink.
	if err := os.Symlink("/etc/passwd", filepath.Join(www, "sym.js")); err != nil {
		t.Fatal(err)
	}
	symRec := doFilesReq(h, http.MethodGet, "/v1/worktrees/wt1/www/sym.js", nil)
	if symRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for symlink, got %d: %s", symRec.Code, symRec.Body.String())
	}
}

// A change of the sources gets a new APK, and a failure does not stick.
func TestHubFilesAPKRebuildsAfterChangeAndFailure(t *testing.T) {
	wtDir := t.TempDir()
	page := filepath.Join(wtDir, "mobile", "www", "index.html")
	for _, dir := range []string{filepath.Dir(page), filepath.Join(wtDir, "mobile", "node_modules")} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(page, []byte("one"), 0o644); err != nil {
		t.Fatal(err)
	}
	wt := worktreeEntry{ID: "wt1", Name: "wt1", Path: wtDir, Branch: "feat/again"}
	runner := &fakeAPKRunner{failGrad: true}
	h, _ := setupTestHubWithFiles(t, []worktreeEntry{wt}, runner, nil)
	const url = "/v1/worktrees/wt1/apk"

	doFilesReq(h, http.MethodPost, url, nil)
	failed := waitForAPKState(t, h, http.MethodPost, url, "failed")
	runner.failGrad = false
	doFilesReq(h, http.MethodPost, url, nil)
	first := waitForAPKState(t, h, http.MethodPost, url, "ready")
	if first.Fingerprint != failed.Fingerprint {
		t.Fatalf("retry changed the fingerprint")
	}
	if err := os.WriteFile(page, []byte("two"), 0o644); err != nil {
		t.Fatal(err)
	}
	doFilesReq(h, http.MethodPost, url, nil)
	if next := waitForAPKState(t, h, http.MethodPost, url, "ready"); next.Fingerprint == first.Fingerprint {
		t.Fatalf("a changed source kept the APK %s", next.Fingerprint)
	}
}
