// Package appartifact compiles TSX app artifacts with esbuild and builds the
// sandboxed HTML documents served to the side panel and html_preview.
package appartifact

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"io/fs"
	"net/http"
	"strings"
)

//go:embed libs/*.js
var libsFS embed.FS

// BuiltinLibs maps bare module specifiers to their embedded file under /api/artifact-libs/
// with a content-hash query string so immutable browser caches bust whenever a bundle changes.
var BuiltinLibs = map[string]string{
	"react":             libURL("react.js"),
	"react/jsx-runtime": libURL("react-jsx-runtime.js"),
	"react-dom":         libURL("react-dom.js"),
	"react-dom/client":  libURL("react-dom-client.js"),
	"lucide-react":      libURL("lucide-react.js"),
	"recharts":          libURL("recharts.js"),
}

func libURL(name string) string {
	data, err := libsFS.ReadFile("libs/" + name)
	if err != nil {
		return "/api/artifact-libs/" + name
	}
	sum := sha256.Sum256(data)
	return "/api/artifact-libs/" + name + "?v=" + hex.EncodeToString(sum[:4])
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
