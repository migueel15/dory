package files

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/workspace"
)

const (
	searchMaxFiles   = 200
	searchMaxMatches = 2000
	searchMaxLine    = 300
	searchTimeout    = 5 * time.Second
)

// NewSearcher returns a ripgrep-backed Searcher if rg is in PATH, else the pure Go scanner.
func NewSearcher() Searcher {
	if _, err := exec.LookPath("rg"); err == nil {
		return rgSearcher{}
	}
	return goSearcher{}
}

// --- ripgrep implementation ---

type rgSearcher struct{}

type rgMessage struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

type rgMatchData struct {
	Path struct {
		Text string `json:"text"`
	} `json:"path"`
	Lines struct {
		Text string `json:"text"`
	} `json:"lines"`
	LineNumber int `json:"line_number"`
	Submatches []struct {
		Start int `json:"start"`
		End   int `json:"end"`
	} `json:"submatches"`
}

func (rgSearcher) Search(ctx context.Context, root string, q SearchQuery) (SearchResult, error) {
	if q.Query == "" {
		return SearchResult{Files: []SearchFile{}}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, searchTimeout)
	defer cancel()

	args := []string{
		"--json",
		"--max-count", "50",
		"--max-filesize", "2M",
		"--glob", "!.git/**",
	}
	if !q.Regex {
		args = append(args, "-F")
	}
	if !q.Case {
		args = append(args, "-i")
	}
	if q.Word {
		args = append(args, "-w")
	}
	if q.Include != "" {
		args = append(args, "-g", q.Include)
	}
	if q.Ignored {
		args = append(args, "--no-ignore", "--hidden")
	}
	args = append(args, "--", q.Query, ".")

	cmd := cmdexec.CommandContext(ctx, "rg", args...)
	cmd.Dir = root
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return SearchResult{}, apperr.Wrap(apperr.Internal, err, "cannot start search")
	}
	if err := cmd.Start(); err != nil {
		return goSearcher{}.Search(ctx, root, q)
	}

	res := SearchResult{Files: []SearchFile{}}
	byPath := map[string]int{}
	totalMatches := 0

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	for scanner.Scan() {
		var msg rgMessage
		if json.Unmarshal(scanner.Bytes(), &msg) != nil || msg.Type != "match" {
			continue
		}
		var m rgMatchData
		if json.Unmarshal(msg.Data, &m) != nil {
			continue
		}
		rel := strings.TrimPrefix(filepath.ToSlash(m.Path.Text), "./")
		idx, ok := byPath[rel]
		if !ok {
			if len(res.Files) >= searchMaxFiles {
				res.Truncated = true
				cancel()
				break
			}
			idx = len(res.Files)
			byPath[rel] = idx
			res.Files = append(res.Files, SearchFile{Path: rel})
		}
		line := strings.TrimRight(m.Lines.Text, "\r\n")
		if len(line) > searchMaxLine {
			line = line[:searchMaxLine]
		}
		for _, sub := range m.Submatches {
			if totalMatches >= searchMaxMatches {
				res.Truncated = true
				cancel()
				break
			}
			res.Files[idx].Matches = append(res.Files[idx].Matches, SearchMatch{
				Line: m.LineNumber,
				Col:  sub.Start + 1,
				Len:  sub.End - sub.Start,
				Text: line,
			})
			totalMatches++
		}
		if res.Truncated {
			break
		}
	}
	_ = cmd.Wait()
	return res, nil
}

// --- pure Go scanner ---

type goSearcher struct{}

func (goSearcher) Search(ctx context.Context, root string, q SearchQuery) (SearchResult, error) {
	if q.Query == "" {
		return SearchResult{Files: []SearchFile{}}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, searchTimeout)
	defer cancel()

	var re *regexp.Regexp
	if q.Regex || q.Word {
		pattern := q.Query
		if !q.Regex {
			pattern = regexp.QuoteMeta(pattern)
		}
		if q.Word {
			pattern = `\b` + pattern + `\b`
		}
		if !q.Case {
			pattern = "(?i)" + pattern
		}
		var err error
		re, err = regexp.Compile(pattern)
		if err != nil {
			return SearchResult{}, apperr.Wrap(apperr.Invalid, err, "invalid search pattern")
		}
	}

	needle := q.Query
	if !q.Case {
		needle = strings.ToLower(needle)
	}

	paths := listSearchPaths(ctx, root, q.Ignored)
	res := SearchResult{Files: []SearchFile{}}
	totalMatches := 0

	for _, rel := range paths {
		if ctx.Err() != nil {
			res.Truncated = true
			break
		}
		if rel == "" || isGitInternal(rel) {
			continue
		}
		if q.Include != "" && !matchInclude(rel, q.Include) {
			continue
		}
		abs := filepath.Join(root, filepath.FromSlash(rel))
		info, err := os.Stat(abs)
		if err != nil || info.IsDir() || info.Size() > MaxEditable {
			continue
		}
		data, err := os.ReadFile(abs)
		if err != nil || IsBinary(data) {
			continue
		}

		var matches []SearchMatch
		sc := bufio.NewScanner(bytes.NewReader(data))
		sc.Buffer(make([]byte, 64*1024), MaxEditable+1)
		lineNo := 0
		for sc.Scan() {
			lineNo++
			line := sc.Text()
			hits := findLineMatches(line, needle, q.Case, re)
			if len(hits) == 0 {
				continue
			}
			display := line
			if len(display) > searchMaxLine {
				display = display[:searchMaxLine]
			}
			for _, h := range hits {
				if totalMatches >= searchMaxMatches {
					res.Truncated = true
					break
				}
				matches = append(matches, SearchMatch{
					Line: lineNo,
					Col:  h[0] + 1,
					Len:  h[1] - h[0],
					Text: display,
				})
				totalMatches++
			}
			if res.Truncated {
				break
			}
		}

		if len(matches) > 0 {
			if len(res.Files) >= searchMaxFiles {
				res.Truncated = true
				break
			}
			res.Files = append(res.Files, SearchFile{
				Path:    rel,
				Matches: matches,
			})
		}
		if res.Truncated {
			break
		}
	}

	return res, nil
}

func listSearchPaths(ctx context.Context, root string, includeIgnored bool) []string {
	if !includeIgnored {
		if files, err := workspace.Files(ctx, root); err == nil {
			return files
		}
	}
	var out []string
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			name := d.Name()
			if name == ".git" || (!includeIgnored && name == "node_modules") {
				return filepath.SkipDir
			}
			return nil
		}
		if rel, err := filepath.Rel(root, p); err == nil {
			out = append(out, filepath.ToSlash(rel))
		}
		return nil
	})
	return out
}

func matchInclude(rel, pattern string) bool {
	if ok, _ := filepath.Match(pattern, filepath.Base(rel)); ok {
		return true
	}
	if ok, _ := filepath.Match(pattern, rel); ok {
		return true
	}
	return false
}

func findLineMatches(line, needle string, caseSensitive bool, re *regexp.Regexp) [][2]int {
	if re != nil {
		raw := re.FindAllStringIndex(line, 20)
		out := make([][2]int, 0, len(raw))
		for _, r := range raw {
			if r[1] > r[0] {
				out = append(out, [2]int{r[0], r[1]})
			}
		}
		return out
	}
	hay := line
	if !caseSensitive {
		hay = strings.ToLower(line)
	}
	var out [][2]int
	offset := 0
	for len(out) < 20 {
		idx := strings.Index(hay[offset:], needle)
		if idx < 0 {
			break
		}
		start := offset + idx
		end := start + len(needle)
		out = append(out, [2]int{start, end})
		offset = end
		if offset >= len(hay) {
			break
		}
	}
	return out
}

// keep unicode imported if needed later
var _ = unicode.IsLetter
