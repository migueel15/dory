package cmdexec_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// TestNoDirectExecCommand ensures every background command that can run on
// Windows goes through cmdexec so no console window flashes on screen.
func TestNoDirectExecCommand(t *testing.T) {
	root := filepath.Join("..", "..")
	fset := token.NewFileSet()

	for _, dir := range []string{"cmd", "internal"} {
		err := filepath.WalkDir(filepath.Join(root, dir), func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return nil
			}
			rel, _ := filepath.Rel(root, path)
			rel = filepath.ToSlash(rel)

			// Skip the cmdexec wrapper itself and non-Windows platform files.
			if rel == "internal/cmdexec/cmdexec.go" || isNonWindowsFile(rel) {
				return nil
			}

			file, err := parser.ParseFile(fset, path, nil, 0)
			if err != nil {
				t.Errorf("parse %s: %v", rel, err)
				return nil
			}

			// Track which enclosing function we are in so GUI-only launchers in
			// cmd/dory/control.go can be explicitly allowlisted.
			var fnName string
			ast.Inspect(file, func(n ast.Node) bool {
				if fn, ok := n.(*ast.FuncDecl); ok {
					fnName = fn.Name.Name
					return true
				}
				call, ok := n.(*ast.CallExpr)
				if !ok {
					return true
				}
				sel, ok := call.Fun.(*ast.SelectorExpr)
				if !ok {
					return true
				}
				ident, ok := sel.X.(*ast.Ident)
				if !ok || ident.Name != "exec" {
					return true
				}
				if sel.Sel.Name != "Command" && sel.Sel.Name != "CommandContext" {
					return true
				}
				// GUI app / browser window launches in cmd/dory/control.go are detached.
				if rel == "cmd/dory/control.go" && (fnName == "desktopApp" || fnName == "openWindow") {
					return true
				}
				// killTree hides taskkill directly to avoid recursive cmdexec.CommandContext cancellation.
				if rel == "internal/cmdexec/hide_windows.go" && fnName == "killTree" {
					return true
				}
				pos := fset.Position(call.Pos())
				t.Errorf("%s:%d: direct exec.%s call; use cmdexec.%s to hide console windows on Windows",
					rel, pos.Line, sel.Sel.Name, sel.Sel.Name)
				return true
			})
			return nil
		})
		if err != nil {
			t.Fatalf("walk %s: %v", dir, err)
		}
	}
}

func isNonWindowsFile(rel string) bool {
	base := filepath.Base(rel)
	for _, suffix := range []string{"_linux.go", "-linux.go", "_unix.go", "-unix.go", "_darwin.go", "-darwin.go"} {
		if strings.HasSuffix(base, suffix) {
			return true
		}
	}
	return false
}

var jsSpawnCall = regexp.MustCompile(`\b(?:execFile|execFileSync|spawn|spawnSync)\s*\(`)

// TestDesktopChildProcessesHideWindow ensures child_process calls in desktop/*.js
// pass windowsHide: true so Electron does not flash console windows on Windows.
func TestDesktopChildProcessesHideWindow(t *testing.T) {
	desktopDir := filepath.Join("..", "..", "desktop")
	entries, err := os.ReadDir(desktopDir)
	if err != nil {
		t.Fatalf("read desktop dir: %v", err)
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".js") {
			continue
		}
		path := filepath.Join(desktopDir, e.Name())
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("read %s: %v", path, err)
		}
		lines := strings.Split(string(data), "\n")
		for i, line := range lines {
			if !jsSpawnCall.MatchString(line) {
				continue
			}
			// Check the call line and the next few lines for windowsHide: true.
			end := i + 6
			if end > len(lines) {
				end = len(lines)
			}
			snippet := strings.Join(lines[i:end], "\n")
			if !strings.Contains(snippet, "windowsHide: true") {
				t.Errorf("desktop/%s:%d: child_process call missing windowsHide: true", e.Name(), i+1)
			}
		}
	}
}
