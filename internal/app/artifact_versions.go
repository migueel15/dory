package app

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/migueel15/dory/internal/data"
)

// ArtifactVersionSummary is one entry in an artifact's version history (no body).
type ArtifactVersionSummary struct {
	Revision  int64  `json:"revision"`
	Title     string `json:"title"`
	Author    string `json:"author"`
	CreatedAt string `json:"created_at"`
	Added     int    `json:"added"`
	Removed   int    `json:"removed"`
}

// ArtifactDiff is a compact unified diff between two revisions of an artifact.
type ArtifactDiff struct {
	From      int64  `json:"from"`
	To        int64  `json:"to"`
	TitleFrom string `json:"title_from"`
	TitleTo   string `json:"title_to"`
	Diff      string `json:"diff"`
	Added     int    `json:"added"`
	Removed   int    `json:"removed"`
}

// ensureCurrentVersion makes sure the artifact's current revision is present in
// the local artifact_versions table (e.g. for artifacts created before the
// table existed or replicated from another node).
func (s *Artifacts) ensureCurrentVersion(ctx context.Context, a data.Artifact) ([]data.ArtifactVersion, error) {
	versions, err := s.Store.ArtifactVersions().List(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	hasCurrent := false
	for _, v := range versions {
		if v.Revision == a.Revision {
			hasCurrent = true
			break
		}
	}
	if !hasCurrent {
		if err := s.Store.ArtifactVersions().Record(ctx, a); err != nil {
			return nil, err
		}
		ts := a.UpdatedAt
		if ts == "" {
			ts = a.CreatedAt
		}
		versions = append(versions, data.ArtifactVersion{
			ArtifactID: a.ID,
			Revision:   a.Revision,
			Title:      a.Title,
			Body:       a.Body,
			Author:     a.Author,
			CreatedAt:  ts,
		})
		slices.SortFunc(versions, func(x, y data.ArtifactVersion) int {
			if x.Revision < y.Revision {
				return -1
			}
			if x.Revision > y.Revision {
				return 1
			}
			return 0
		})
	}
	return versions, nil
}

// ListVersions returns the version history of an artifact (latest first),
// without bodies, with added/removed line counts relative to the previous version.
func (s *Artifacts) ListVersions(ctx context.Context, id string) ([]ArtifactVersionSummary, error) {
	a, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	versions, err := s.ensureCurrentVersion(ctx, a)
	if err != nil {
		return nil, err
	}
	out := make([]ArtifactVersionSummary, len(versions))
	prevBody := ""
	for i, v := range versions {
		_, added, removed := unifiedDiff(prevBody, v.Body, 0)
		out[i] = ArtifactVersionSummary{
			Revision:  v.Revision,
			Title:     v.Title,
			Author:    v.Author,
			CreatedAt: v.CreatedAt,
			Added:     added,
			Removed:   removed,
		}
		prevBody = v.Body
	}
	slices.Reverse(out)
	return out, nil
}

// DiffVersions returns a compact unified diff between two revisions.
// If toRev <= 0, it defaults to the artifact's latest revision.
// If fromRev < 0, it defaults to the previous revision (or 0 for the first revision).
// Passing fromRev == 0 diffs against an empty document.
func (s *Artifacts) DiffVersions(ctx context.Context, id string, fromRev, toRev int64) (ArtifactDiff, error) {
	a, err := s.Get(ctx, id)
	if err != nil {
		return ArtifactDiff{}, err
	}
	versions, err := s.ensureCurrentVersion(ctx, a)
	if err != nil {
		return ArtifactDiff{}, err
	}
	byRev := make(map[int64]data.ArtifactVersion, len(versions))
	for _, v := range versions {
		byRev[v.Revision] = v
	}

	if toRev <= 0 {
		toRev = versions[len(versions)-1].Revision
	}
	toVer, ok := byRev[toRev]
	if !ok {
		return ArtifactDiff{}, data.ErrNotFound.Msgf("artifact %q revision %d", id, toRev)
	}

	if fromRev < 0 {
		fromRev = 0
		for _, v := range versions {
			if v.Revision < toRev {
				fromRev = v.Revision
			}
		}
	}

	var fromVer data.ArtifactVersion
	if fromRev > 0 {
		fromVer, ok = byRev[fromRev]
		if !ok {
			return ArtifactDiff{}, data.ErrNotFound.Msgf("artifact %q revision %d", id, fromRev)
		}
	}

	diff, added, removed := unifiedDiff(fromVer.Body, toVer.Body, 3)
	return ArtifactDiff{
		From:      fromRev,
		To:        toRev,
		TitleFrom: fromVer.Title,
		TitleTo:   toVer.Title,
		Diff:      diff,
		Added:     added,
		Removed:   removed,
	}, nil
}

type diffOp struct {
	kind byte // ' ', '-', '+'
	line string
}

func splitLines(s string) []string {
	if s == "" {
		return nil
	}
	return strings.Split(strings.TrimSuffix(s, "\n"), "\n")
}

// unifiedDiff computes a compact unified diff between oldText and newText.
func unifiedDiff(oldText, newText string, contextLines int) (string, int, int) {
	a := splitLines(oldText)
	b := splitLines(newText)

	// Trim common prefix and suffix to keep the DP table small.
	prefix := 0
	for prefix < len(a) && prefix < len(b) && a[prefix] == b[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < len(a)-prefix && suffix < len(b)-prefix && a[len(a)-1-suffix] == b[len(b)-1-suffix] {
		suffix++
	}

	midA := a[prefix : len(a)-suffix]
	midB := b[prefix : len(b)-suffix]

	var ops []diffOp
	for i := 0; i < prefix; i++ {
		ops = append(ops, diffOp{' ', a[i]})
	}

	added, removed := 0, 0
	// Guard against huge quadratic DP tables on giant documents.
	if len(midA)*len(midB) <= 2_000_000 {
		m, n := len(midA), len(midB)
		dp := make([][]int, m+1)
		for i := range dp {
			dp[i] = make([]int, n+1)
		}
		for i := m - 1; i >= 0; i-- {
			for j := n - 1; j >= 0; j-- {
				if midA[i] == midB[j] {
					dp[i][j] = dp[i+1][j+1] + 1
				} else if dp[i+1][j] >= dp[i][j+1] {
					dp[i][j] = dp[i+1][j]
				} else {
					dp[i][j] = dp[i][j+1]
				}
			}
		}
		i, j := 0, 0
		for i < m && j < n {
			if midA[i] == midB[j] {
				ops = append(ops, diffOp{' ', midA[i]})
				i++
				j++
			} else if dp[i+1][j] >= dp[i][j+1] {
				ops = append(ops, diffOp{'-', midA[i]})
				removed++
				i++
			} else {
				ops = append(ops, diffOp{'+', midB[j]})
				added++
				j++
			}
		}
		for ; i < m; i++ {
			ops = append(ops, diffOp{'-', midA[i]})
			removed++
		}
		for ; j < n; j++ {
			ops = append(ops, diffOp{'+', midB[j]})
			added++
		}
	} else {
		for _, l := range midA {
			ops = append(ops, diffOp{'-', l})
			removed++
		}
		for _, l := range midB {
			ops = append(ops, diffOp{'+', l})
			added++
		}
	}

	for i := len(a) - suffix; i < len(a); i++ {
		ops = append(ops, diffOp{' ', a[i]})
	}

	if added == 0 && removed == 0 {
		return "", 0, 0
	}
	if contextLines < 0 {
		return "", added, removed
	}

	// Build unified hunks around changed indices.
	type span struct{ start, end int }
	var hunks []span
	for i, op := range ops {
		if op.kind == ' ' {
			continue
		}
		s := max(0, i-contextLines)
		e := min(len(ops), i+contextLines+1)
		if len(hunks) > 0 && s <= hunks[len(hunks)-1].end {
			hunks[len(hunks)-1].end = e
		} else {
			hunks = append(hunks, span{s, e})
		}
	}

	// Precompute 1-based line numbers for each op index.
	oldLine := make([]int, len(ops)+1)
	newLine := make([]int, len(ops)+1)
	ol, nl := 1, 1
	for i, op := range ops {
		oldLine[i] = ol
		newLine[i] = nl
		if op.kind != '+' {
			ol++
		}
		if op.kind != '-' {
			nl++
		}
	}
	oldLine[len(ops)] = ol
	newLine[len(ops)] = nl

	var out strings.Builder
	for hi, h := range hunks {
		if hi > 0 {
			out.WriteByte('\n')
		}
		oldCount, newCount := 0, 0
		for i := h.start; i < h.end; i++ {
			if ops[i].kind != '+' {
				oldCount++
			}
			if ops[i].kind != '-' {
				newCount++
			}
		}
		oldStart := oldLine[h.start]
		if oldCount == 0 {
			oldStart--
		}
		newStart := newLine[h.start]
		if newCount == 0 {
			newStart--
		}
		fmt.Fprintf(&out, "@@ -%d,%d +%d,%d @@", oldStart, oldCount, newStart, newCount)
		for i := h.start; i < h.end; i++ {
			out.WriteByte('\n')
			out.WriteByte(ops[i].kind)
			out.WriteString(ops[i].line)
		}
	}
	return out.String(), added, removed
}
