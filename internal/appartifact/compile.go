package appartifact

import (
	"fmt"
	"regexp"
	"strings"

	esbuild "github.com/evanw/esbuild/pkg/api"
	"github.com/migueel15/dory/internal/apperr"
)

var (
	reDefaultExport = regexp.MustCompile(`\bexport\s+default\b|\bas\s+default\b`)
	reImportSpec    = regexp.MustCompile(`(?m)(?:^|[;\s])(?:import|export)\s+(?:[^"'` + "`" + `;]*?\s+from\s+)?["']([^"']+)["']`)
)

// Compile transforms a TSX app artifact into ESM JavaScript, checks for a
// default export, and returns any external bare imports (which must be pinned
// with @version).
func Compile(tsx string) (string, []string, error) {
	if strings.TrimSpace(tsx) == "" {
		return "", nil, apperr.New(apperr.Invalid, "app artifact body cannot be empty")
	}
	res := esbuild.Transform(tsx, esbuild.TransformOptions{
		Loader:     esbuild.LoaderTSX,
		Format:     esbuild.FormatESModule,
		JSX:        esbuild.JSXAutomatic,
		Target:     esbuild.ES2022,
		Sourcefile: "App.tsx",
	})
	if len(res.Errors) > 0 {
		var parts []string
		for _, e := range res.Errors {
			if e.Location != nil {
				parts = append(parts, fmt.Sprintf("App.tsx:%d:%d: %s", e.Location.Line, e.Location.Column, e.Text))
			} else {
				parts = append(parts, e.Text)
			}
		}
		return "", nil, apperr.Newf(apperr.Invalid, "TSX compile error:\n%s", strings.Join(parts, "\n"))
	}
	js := string(res.Code)
	if !reDefaultExport.MatchString(js) {
		return "", nil, apperr.New(apperr.Invalid, "app artifact must have a default export (e.g. export default function App() { ... })")
	}
	externals, err := extractExternalImports(js)
	if err != nil {
		return "", nil, err
	}
	return js, externals, nil
}

// Validate normalizes and validates a TSX app artifact body on save.
func Validate(tsx string) (string, error) {
	trimmed := strings.TrimSpace(tsx)
	if _, _, err := Compile(trimmed); err != nil {
		return "", err
	}
	return trimmed, nil
}

func extractExternalImports(js string) ([]string, error) {
	seen := map[string]bool{}
	var out []string
	for _, m := range reImportSpec.FindAllStringSubmatch(js, -1) {
		spec := m[1]
		if spec == "" || strings.HasPrefix(spec, ".") || strings.HasPrefix(spec, "/") ||
			strings.HasPrefix(spec, "http://") || strings.HasPrefix(spec, "https://") {
			continue
		}
		if _, ok := BuiltinLibs[spec]; ok {
			continue
		}
		if !hasPinnedVersion(spec) {
			return nil, apperr.Newf(apperr.Invalid, "external import %q must pin a version (e.g. %s@1.0.0); bundled offline libraries are react, react-dom, lucide-react, recharts", spec, spec)
		}
		if !seen[spec] {
			seen[spec] = true
			out = append(out, spec)
		}
	}
	return out, nil
}

// hasPinnedVersion checks that a bare package specifier includes @<version>,
// handling scoped packages like @scope/pkg@1.2.3.
func hasPinnedVersion(spec string) bool {
	s := spec
	if strings.HasPrefix(s, "@") {
		slash := strings.IndexByte(s, '/')
		if slash < 0 {
			return false
		}
		s = s[slash+1:]
	}
	at := strings.IndexByte(s, '@')
	return at > 0 && at < len(s)-1
}
