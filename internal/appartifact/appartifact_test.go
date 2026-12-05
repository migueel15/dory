package appartifact

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCompileValidTSX(t *testing.T) {
	src := `import { useState } from "react";
import { Plus } from "lucide-react";
export default function Counter() {
  const [n, setN] = useState<number>(0);
  return <button onClick={() => setN(n + 1)}><Plus size={14} /> {n}</button>;
}`
	js, externals, err := Compile(src)
	if err != nil {
		t.Fatalf("Compile failed: %v", err)
	}
	if !strings.Contains(js, "Counter as default") {
		t.Fatalf("expected default export in compiled JS, got:\n%s", js)
	}
	if len(externals) != 0 {
		t.Fatalf("expected no external imports, got %v", externals)
	}
}

func TestCompileSyntaxErrorIncludesLocation(t *testing.T) {
	_, _, err := Compile("export default function App() { return <div> }")
	if err == nil {
		t.Fatal("expected syntax error")
	}
	if !strings.Contains(err.Error(), "App.tsx:1:") {
		t.Fatalf("expected line:col in error, got %v", err)
	}
}

func TestCompileRequiresDefaultExport(t *testing.T) {
	_, _, err := Compile("export function App() { return <div />; }")
	if err == nil || !strings.Contains(err.Error(), "default export") {
		t.Fatalf("expected default export error, got %v", err)
	}
}

func TestCompileExternalImportRequiresVersion(t *testing.T) {
	_, _, err := Compile(`import confetti from "canvas-confetti";
export default function App() { return <button onClick={() => confetti()}>Go</button>; }`)
	if err == nil || !strings.Contains(err.Error(), "must pin a version") {
		t.Fatalf("expected pinned version error, got %v", err)
	}

	_, exts, err := Compile(`import confetti from "canvas-confetti@1.9.3";
export default function App() { return <button onClick={() => confetti()}>Go</button>; }`)
	if err != nil {
		t.Fatalf("expected pinned external import to succeed, got %v", err)
	}
	if len(exts) != 1 || exts[0] != "canvas-confetti@1.9.3" {
		t.Fatalf("unexpected externals: %v", exts)
	}
}

func TestRenderAppIncludesImportMapAndBootstrap(t *testing.T) {
	doc, err := RenderApp(`import confetti from "canvas-confetti@1.9.3";
export default function App() { return <button onClick={() => confetti()}>Hi</button>; }`, true)
	if err != nil {
		t.Fatalf("RenderApp failed: %v", err)
	}
	for _, want := range []string{
		`<script type="importmap">`,
		`"/api/artifact-libs/react.js?v=`,
		`"/api/artifact-libs/recharts.js?v=`,
		`"https://esm.sh/canvas-confetti@1.9.3?external=react,react-dom"`,
		`window.dory`,
		`createRoot`,
	} {
		if !strings.Contains(doc, want) {
			t.Errorf("expected %q in rendered document", want)
		}
	}
}

func TestLibHandlerServesEmbeddedLibsWithCORS(t *testing.T) {
	h := http.StripPrefix("/api/artifact-libs/", LibHandler())
	req := httptest.NewRequest("GET", "/api/artifact-libs/react.js", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "*" {
		t.Fatalf("expected CORS *, got %q", got)
	}
	if rec.Body.Len() < 1000 {
		t.Fatalf("expected bundled react.js, got %d bytes", rec.Body.Len())
	}
}
