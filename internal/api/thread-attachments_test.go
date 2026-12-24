package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/runtime"
)

func TestThreadAttachmentVideoRoute(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	state := nodestate.New(db)
	srv := &Server{Store: store, Node: Node{ID: log.Node()}, Settings: NewSettingsStore(state, Settings{})}
	srv.Runtime = runtime.NewManager(db, store, log.Node(), dir, state, nil)
	mux := http.NewServeMux()
	srv.mountThreads(mux)

	thread, err := store.Threads().Create(ctx, data.Thread{NodeID: srv.Node.ID, Provider: "fake", Title: "t"})
	if err != nil {
		t.Fatal(err)
	}

	webmData := []byte{0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04, 0x05}
	mp4Data := []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 0x01, 0x02, 0x03, 0x04}
	for _, tc := range []struct {
		name, file, mime string
		data             []byte
	}{
		{"webm", "clip.webm", "video/webm", webmData},
		{"mp4", "clip.mp4", "video/mp4", mp4Data},
	} {
		a, err := srv.Runtime.SaveAttachment(thread.ID, tc.file, tc.mime, bytes.NewReader(tc.data))
		if err != nil {
			t.Fatal(err)
		}
		path := "/api/threads/" + thread.ID + "/attachments/" + a.ID

		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s GET status = %d: %s", tc.name, rec.Code, rec.Body)
		}
		if got := rec.Header().Get("Content-Type"); got != tc.mime {
			t.Fatalf("%s Content-Type = %q, want %q", tc.name, got, tc.mime)
		}
		if got := rec.Header().Get("Content-Disposition"); got != "" {
			t.Fatalf("%s forces download: Content-Disposition = %q", tc.name, got)
		}
		if got := rec.Body.Bytes(); !bytes.Equal(got, tc.data) {
			t.Fatalf("%s body = %x, want %x", tc.name, got, tc.data)
		}

		req = httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("Range", "bytes=1-3")
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusPartialContent {
			t.Fatalf("%s Range status = %d, want 206: %s", tc.name, rec.Code, rec.Body)
		}
		if got := rec.Header().Get("Accept-Ranges"); got != "bytes" {
			t.Fatalf("%s Accept-Ranges = %q", tc.name, got)
		}
		if got := rec.Body.Bytes(); !bytes.Equal(got, tc.data[1:4]) {
			t.Fatalf("%s Range body = %x, want %x", tc.name, got, tc.data[1:4])
		}
	}
}
