package update

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/version"
)

// fakeReleases serves a manifest and a release with every asset of this system.
func fakeReleases(t *testing.T) {
	t.Helper()
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/contents/"):
			manifest, _ := json.Marshal(map[string]string{"tag": "nightly-1", "sha": "0123456789abcdef"})
			json.NewEncoder(w).Encode(map[string]string{"content": base64.StdEncoding.EncodeToString(manifest)})
		case strings.HasPrefix(r.URL.Path, "/releases/"):
			names := append(desktopAssets(), "dory-"+runtime.GOOS+"-"+runtime.GOARCH+".exe", "dory-"+runtime.GOOS+"-"+runtime.GOARCH)
			var assets []map[string]string
			for _, n := range names {
				n = strings.ReplaceAll(n, "*", "Dory-Setup")
				assets = append(assets, map[string]string{"name": n, "browser_download_url": srv.URL + "/files/" + n})
			}
			json.NewEncoder(w).Encode(map[string]any{"assets": assets})
		default:
			w.Write([]byte("bin"))
		}
	}))
	t.Cleanup(srv.Close)
	prevAPI, prevChannel, prevReplace := api, version.Channel, replaceCore
	api, version.Channel = srv.URL, "nightly"
	t.Cleanup(func() { api, version.Channel, replaceCore = prevAPI, prevChannel, prevReplace })
	t.Setenv("HOME", t.TempDir())
	t.Setenv("USERPROFILE", t.TempDir())
}

func TestRunInAppDoesNotReplace(t *testing.T) {
	fakeReleases(t)
	t.Setenv(DesktopEnv, "1")
	replaced, restarted := false, false
	replaceCore = func(string) error { replaced = true; return nil }
	u := &Updater{DataDir: t.TempDir(), Restart: func() { restarted = true }}
	if err := u.run(context.Background(), Options{}); err != nil {
		t.Fatal(err)
	}
	if replaced || restarted {
		t.Fatalf("replaced=%v restarted=%v; the app brings the core", replaced, restarted)
	}
}

func TestRunServiceReplaceFailureDoesNotRestart(t *testing.T) {
	fakeReleases(t)
	t.Setenv(DesktopEnv, "")
	restarted := false
	replaceCore = func(string) error { return errors.New("locked") }
	u := &Updater{DataDir: t.TempDir(), Restart: func() { restarted = true }}
	if err := u.run(context.Background(), Options{}); err == nil || restarted {
		t.Fatalf("err=%v restarted=%v", err, restarted)
	}
}

func TestReplaceFileWindowsFallbackWhenOldLocked(t *testing.T) {
	dir := t.TempDir()
	self := filepath.Join(dir, "dory.exe")
	next := filepath.Join(dir, "next.exe")
	if err := os.WriteFile(self, []byte("old-bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(next, []byte("new-bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Make .old a non-empty directory so os.Remove(old) fails.
	lockedOld := self + ".old"
	if err := os.MkdirAll(filepath.Join(lockedOld, "busy"), 0o755); err != nil {
		t.Fatal(err)
	}

	if err := replaceFile(self, next, true); err != nil {
		t.Fatalf("replaceFile: %v", err)
	}
	got, err := os.ReadFile(self)
	if err != nil || string(got) != "new-bin" {
		t.Fatalf("self = %q, err = %v; want new-bin", got, err)
	}
	pidOld := fmt.Sprintf("%s.old-%d", self, os.Getpid())
	backup, err := os.ReadFile(pidOld)
	if err != nil || string(backup) != "old-bin" {
		t.Fatalf("backup = %q, err = %v; want old-bin", backup, err)
	}
	if _, err := os.Stat(self + ".new"); !os.IsNotExist(err) {
		t.Fatalf("tmp file still exists: err=%v", err)
	}
}

func TestReplaceFileCleansTmpOnRenameFailure(t *testing.T) {
	dir := t.TempDir()
	self := filepath.Join(dir, "missing.exe")
	next := filepath.Join(dir, "next.exe")
	if err := os.WriteFile(next, []byte("new-bin"), 0o755); err != nil {
		t.Fatal(err)
	}

	if err := replaceFile(self, next, true); err == nil {
		t.Fatal("expected error when self does not exist")
	}
	if _, err := os.Stat(self + ".new"); !os.IsNotExist(err) {
		t.Fatalf("tmp file was not cleaned up: err=%v", err)
	}
}
