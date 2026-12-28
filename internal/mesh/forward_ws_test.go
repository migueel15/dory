package mesh

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// A WebSocket to a thread of another node reaches it through the mesh, as
// the browser panel and its tunnel do.
func TestForwardWebSocket(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, b := start(t, ctx, "a"), start(t, ctx, "b")
	a.m.API = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Origin"); got != "" {
			t.Errorf("forwarded request kept browser Origin %q", got)
		}
		ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			t.Error("accept", err)
			return
		}
		defer ws.CloseNow()
		kind, m, err := ws.Read(r.Context())
		if err != nil {
			t.Error(err)
			return
		}
		if err := ws.Write(r.Context(), kind, m); err != nil {
			t.Error(err)
		}
	})
	code, _ := a.m.PairCode()
	if _, err := b.m.Pair(ctx, fmt.Sprintf("127.0.0.1:%d", a.m.port), code); err != nil {
		t.Fatal(err)
	}
	eventually(t, "presence", func() bool { pb, _ := b.m.Peers(ctx); return len(pb) == 1 && pb[0].Connected })
	front := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !b.m.Forward(w, r, a.m.log.Node()) {
			t.Error("forward failed")
		}
	}))
	defer front.Close()
	ioCtx, stop := context.WithTimeout(ctx, 10*time.Second)
	defer stop()
	ws, resp, err := websocket.Dial(ioCtx, "ws"+strings.TrimPrefix(front.URL, "http")+"/api/x", &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {front.URL}},
	})
	if err != nil {
		t.Fatal(err, resp)
	}
	defer ws.CloseNow()
	if err := ws.Write(ioCtx, websocket.MessageText, []byte("hi")); err != nil {
		t.Fatal(err)
	}
	kind, m, err := ws.Read(ioCtx)
	if err != nil || kind != websocket.MessageText || string(m) != "hi" {
		t.Fatalf("echo type %v, %q, %v", kind, m, err)
	}
}
