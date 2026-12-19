package files

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/workspace"
)

type gitInspector struct{}

// NewGit returns a Git implementation backed by the git CLI via workspace.
func NewGit() Git { return gitInspector{} }

func (gitInspector) Status(ctx context.Context, root string) (StatusResult, error) {
	out, err := cmdexec.CommandContext(ctx, "git", "-C", root, "status", "--porcelain=v2", "-z", "--untracked-files=all").Output()
	if err != nil {
		// Not a git repository (or git unavailable): return empty, never an error.
		return StatusResult{Repo: false, Entries: []StatusEntry{}}, nil
	}
	return StatusResult{
		Repo:    true,
		Entries: parsePorcelainV2(out),
	}, nil
}

// parsePorcelainV2 parses `git status --porcelain=v2 -z` output.
func parsePorcelainV2(out []byte) []StatusEntry {
	entries := []StatusEntry{}
	tokens := bytes.Split(out, []byte{0})
	for i := 0; i < len(tokens); i++ {
		tok := string(tokens[i])
		if tok == "" {
			continue
		}
		switch tok[0] {
		case '1':
			// 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
			fields := strings.SplitN(tok, " ", 9)
			if len(fields) < 9 {
				continue
			}
			entries = append(entries, StatusEntry{
				Path: fields[8],
				Code: statusCode(fields[1]),
			})
		case '2':
			// 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
			fields := strings.SplitN(tok, " ", 10)
			if len(fields) < 10 {
				continue
			}
			var from string
			if i+1 < len(tokens) {
				i++
				from = string(tokens[i])
			}
			entries = append(entries, StatusEntry{
				Path: fields[9],
				From: from,
				Code: "R",
			})
		case 'u':
			// u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
			fields := strings.SplitN(tok, " ", 11)
			if len(fields) < 11 {
				continue
			}
			entries = append(entries, StatusEntry{
				Path: fields[10],
				Code: "U",
			})
		case '?':
			// ? <path>
			if len(tok) > 2 {
				entries = append(entries, StatusEntry{
					Path: tok[2:],
					Code: "?",
				})
			}
		}
	}
	return entries
}

func statusCode(xy string) string {
	if len(xy) < 2 {
		return "M"
	}
	x, y := xy[0], xy[1]
	switch {
	case x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D'):
		return "U"
	case x == 'D' || y == 'D':
		return "D"
	case x == 'R' || y == 'R':
		return "R"
	case x == 'A' || y == 'A':
		return "A"
	default:
		return "M"
	}
}

func (gitInspector) Ignored(ctx context.Context, root string, paths []string) (map[string]bool, error) {
	result := make(map[string]bool)
	if len(paths) == 0 {
		return result, nil
	}
	var stdin bytes.Buffer
	for _, p := range paths {
		stdin.WriteString(p)
		stdin.WriteByte(0)
	}
	cmd := cmdexec.CommandContext(ctx, "git", "-C", root, "check-ignore", "--stdin", "-z")
	cmd.Stdin = &stdin
	out, err := cmd.Output()
	if err != nil {
		// Exit code 1 means none of the paths are ignored; exit 128 means not a repo.
		var ee *exec.ExitError
		if errors.As(err, &ee) && (ee.ExitCode() == 1 || ee.ExitCode() == 128) {
			return result, nil
		}
		return result, nil
	}
	for _, tok := range bytes.Split(out, []byte{0}) {
		if len(tok) > 0 {
			p := strings.TrimSuffix(string(tok), "/")
			result[p] = true
			result[p+"/"] = true
		}
	}
	return result, nil
}

func (gitInspector) Show(ctx context.Context, root, ref, path string) ([]byte, bool, error) {
	if ref == "" {
		ref = "HEAD"
	}
	out, err := cmdexec.CommandContext(ctx, "git", "-C", root, "show", ref+":"+path).Output()
	if err != nil {
		// File does not exist at ref or not a git repo.
		return nil, false, nil
	}
	return out, true, nil
}

// eolWarningFor reproduces the warning git prints on diff when
// core.autocrlf would convert a file's bare LF endings to CRLF the next
// time git touches it. Empty when the content or config would not warn.
func eolWarningFor(rel string, content []byte, autocrlf string) string {
	if !bytes.Contains(content, []byte("\n")) || bytes.Contains(content, []byte("\r\n")) {
		return ""
	}
	if autocrlf != "true" && autocrlf != "input" {
		return ""
	}
	return fmt.Sprintf("warning: in the working copy of '%s', LF will be replaced by CRLF the next time Git touches it", rel)
}

func (gitInspector) EolWarning(ctx context.Context, root, rel string, content []byte) string {
	out, err := cmdexec.CommandContext(ctx, "git", "-C", root, "config", "--get", "core.autocrlf").Output()
	if err != nil {
		return ""
	}
	return eolWarningFor(rel, content, strings.TrimSpace(string(out)))
}

func (gitInspector) Base(ctx context.Context, root, against string) (string, error) {
	if against == "" || against == "HEAD" {
		return "HEAD", nil
	}
	mb, err := workspace.Output(ctx, root, "merge-base", against, "HEAD")
	if err == nil && mb != "" {
		return mb, nil
	}
	return against, nil
}
