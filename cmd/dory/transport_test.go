package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// A connection that stops answering without closing is replaced.
func TestDeadConnectionIsReplaced(t *testing.T) {
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, r.Proto) }))
	server.EnableHTTP2 = true
	server.StartTLS()
	defer server.Close()

	proxy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer proxy.Close()
	var accepted atomic.Int32
	var frozen atomic.Bool // only the first connection
	go func() {
		for {
			in, err := proxy.Accept()
			if err != nil {
				return
			}
			first := accepted.Add(1) == 1
			out, err := net.Dial("tcp", server.Listener.Addr().String())
			if err != nil {
				in.Close()
				continue
			}
			pipe := func(dst, src net.Conn) {
				buf := make([]byte, 4096)
				for {
					n, err := src.Read(buf)
					if err != nil {
						dst.Close()
						return
					}
					if first && frozen.Load() {
						continue
					}
					_, _ = dst.Write(buf[:n])
				}
			}
			go pipe(out, in)
			go pipe(in, out)
		}
	}()

	transport := server.Client().Transport.(*http.Transport).Clone()
	checkConnections(transport, 100*time.Millisecond, 100*time.Millisecond)
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 5 * time.Second}
	get := func() string {
		res, err := client.Get("https://" + proxy.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return string(body)
	}
	if proto := get(); proto != "HTTP/2.0" {
		t.Fatalf("protocol %s", proto)
	}
	frozen.Store(true)
	time.Sleep(500 * time.Millisecond)
	get()
	if n := accepted.Load(); n != 2 {
		t.Fatalf("connections = %d", n)
	}
}
