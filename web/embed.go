// Package web embeds the compiled SPA and serves it with index.html fallback.
package web

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed all:dist
var dist embed.FS

const minGzipBytes = 1024

type embeddedFile struct {
	data        []byte
	etag        string
	contentType string
	compressible bool

	gzOnce sync.Once
	gzData []byte
}

func (f *embeddedFile) gzipped() []byte {
	f.gzOnce.Do(func() {
		var buf bytes.Buffer
		zw, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
		if err != nil {
			return
		}
		if _, err := zw.Write(f.data); err != nil {
			return
		}
		if err := zw.Close(); err != nil {
			return
		}
		if buf.Len() < len(f.data) {
			f.gzData = buf.Bytes()
		}
	})
	return f.gzData
}

func contentTypeForFile(name string, data []byte) string {
	switch strings.ToLower(path.Ext(name)) {
	case ".js", ".mjs":
		return "text/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".html":
		return "text/html; charset=utf-8"
	case ".json":
		return "application/json"
	case ".svg":
		return "image/svg+xml"
	case ".wasm":
		return "application/wasm"
	}
	if ct := mime.TypeByExtension(path.Ext(name)); ct != "" {
		return ct
	}
	return http.DetectContentType(data)
}

func isCompressibleExt(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".js", ".mjs", ".css", ".html", ".svg", ".json":
		return true
	default:
		return false
	}
}

func etagMatches(header, etag string) bool {
	if header == "" {
		return false
	}
	for _, part := range strings.Split(header, ",") {
		tag := strings.TrimSpace(part)
		if tag == "*" || tag == etag || strings.TrimPrefix(tag, "W/") == etag {
			return true
		}
	}
	return false
}

func acceptsGzip(r *http.Request) bool {
	return strings.Contains(strings.ToLower(r.Header.Get("Accept-Encoding")), "gzip")
}

// Handler serves the embedded SPA; unknown paths fall back to index.html.
// With the dorydev build tag, DORY_WEB_PROXY forwards requests to a local Vite
// server. DORY_WEB_DIR serves a build folder from disk instead.
func Handler() http.Handler {
	if h, ok := devProxyHandler(); ok {
		return h
	}
	if dir := os.Getenv("DORY_WEB_DIR"); dir != "" {
		return diskHandler(os.DirFS(dir))
	}
	root, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err)
	}
	return handlerForFS(root)
}

// devBuildPath answers the current build of a DORY_WEB_DIR folder; the page
// polls it and reloads itself when it changes.
const devBuildPath = "/__dory_dev/build"

// devReload is injected into index.html when the web is served from disk.
const devReload = `<script>(()=>{let b;setInterval(async()=>{try{const t=await (await fetch("` + devBuildPath + `",{cache:"no-store"})).text();if(b&&t&&t!==b)location.reload();b=t||b}catch{}},1000)})()</script>`

// devSettle is how long a build folder must stay unchanged before the page is
// told to reload, so it never loads a half-written build.
const devSettle = 800 * time.Millisecond

// diskHandler reloads the build whenever a file in it changes, so a
// `vite build --watch` shows up on the next request without a restart, and
// open pages reload themselves.
func diskHandler(root fs.FS) http.Handler {
	var mu sync.Mutex
	var stamp, settled string
	var changed time.Time
	var current http.Handler
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b strings.Builder
		_ = fs.WalkDir(root, ".", func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			if info, err := d.Info(); err == nil {
				b.WriteString(p + strconv.FormatInt(info.Size(), 10) + info.ModTime().String())
			}
			return nil
		})
		mu.Lock()
		if current == nil || b.String() != stamp {
			stamp, changed = b.String(), time.Now()
			current = serveFS(root, func(name string, data []byte) []byte {
				if name != "index.html" {
					return data
				}
				return bytes.Replace(data, []byte("</head>"), []byte(devReload+"</head>"), 1)
			})
		}
		if _, err := fs.Stat(root, "index.html"); err == nil && time.Since(changed) >= devSettle {
			sum := sha256.Sum256([]byte(stamp))
			settled = hex.EncodeToString(sum[:8])
		}
		h, build := current, settled
		mu.Unlock()
		if r.URL.Path == devBuildPath {
			w.Header().Set("Cache-Control", "no-store")
			_, _ = w.Write([]byte(build))
			return
		}
		h.ServeHTTP(w, r)
	})
}

func handlerForFS(root fs.FS) http.Handler { return serveFS(root, nil) }

// serveFS serves root from memory; edit, when set, rewrites a file once.
func serveFS(root fs.FS, edit func(name string, data []byte) []byte) http.Handler {	cache := make(map[string]*embeddedFile)
	_ = fs.WalkDir(root, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		data, err := fs.ReadFile(root, p)
		if err != nil {
			return nil
		}
		if edit != nil {
			data = edit(p, data)
		}
		sum := sha256.Sum256(data)
		ct := contentTypeForFile(p, data)
		cache[p] = &embeddedFile{
			data:         data,
			etag:         `"` + hex.EncodeToString(sum[:8]) + `"`,
			contentType:  ct,
			compressible: len(data) >= minGzipBytes && isCompressibleExt(p),
		}
		return nil
	})

	serveFile := func(w http.ResponseWriter, r *http.Request, name string, f *embeddedFile) {
		if strings.HasPrefix(name, "assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		w.Header().Set("ETag", f.etag)
		if f.compressible {
			w.Header().Add("Vary", "Accept-Encoding")
		}
		if etagMatches(r.Header.Get("If-None-Match"), f.etag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("Content-Type", f.contentType)
		body := f.data
		if f.compressible && acceptsGzip(r) && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
			if gz := f.gzipped(); len(gz) > 0 {
				w.Header().Set("Content-Encoding", "gzip")
				body = gz
			}
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(body)
		}
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if name == "" {
			name = "index.html"
		}
		if f, ok := cache[name]; ok {
			serveFile(w, r, name, f)
			return
		}
		// A missing built file must not answer with the page: a service worker
		// would keep that HTML as the asset.
		if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(name, "assets/") {
			http.NotFound(w, r)
			return
		}
		idx, ok := cache["index.html"]
		if !ok {
			http.Error(w, "web assets not built (run npm run build in web/)", http.StatusNotFound)
			return
		}
		serveFile(w, r, "index.html", idx)
	})
}
