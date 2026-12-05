// Package appartifact compiles TSX app artifacts with esbuild and builds the
// sandboxed HTML documents served to the side panel and html_preview.
package appartifact

import (
	"embed"
	"io/fs"
	"net/http"
	"strings"
)

//go:embed libs/*.js
var libsFS embed.FS

// BuiltinLibs maps bare module specifiers to their embedded file under /api/artifact-libs/.
var BuiltinLibs = map[string]string{
	"react":             "/api/artifact-libs/react.js",
	"react/jsx-runtime": "/api/artifact-libs/react-jsx-runtime.js",
	"react-dom":         "/api/artifact-libs/react-dom.js",
	"react-dom/client":  "/api/artifact-libs/react-dom-client.js",
	"lucide-react":      "/api/artifact-libs/lucide-react.js",
	"recharts":          "/api/artifact-libs/recharts.js",
}

// LibHandler serves the prebundled ESM libraries with CORS headers so
// sandboxed opaque-origin iframes can import them.
func LibHandler() http.Handler {
	sub, err := fs.Sub(libsFS, "libs")
	if err != nil {
		panic(err)
	}
	fileServer := http.FileServer(http.FS(sub))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, ".js") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		fileServer.ServeHTTP(w, r)
	})
}
