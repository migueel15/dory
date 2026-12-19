package update

import (
	"context"
	"net/url"
	"regexp"
	"strings"
)

// ReleaseNote is one highlight shown to the user before updating.
type ReleaseNote struct {
	Kind  string `json:"kind,omitempty"`
	Scope string `json:"scope,omitempty"`
	Text  string `json:"text"`
}

// ReleaseInfo summarizes what a newer release brings.
type ReleaseInfo struct {
	Tag   string        `json:"tag,omitempty"`
	Title string        `json:"title,omitempty"`
	URL   string        `json:"url,omitempty"`
	Notes []ReleaseNote `json:"notes,omitempty"`
}

const maxReleaseNotes = 8

var (
	// Conventional commit prefix: "feat(scope): summary" or "fix!: summary".
	conventionalRe = regexp.MustCompile(`^([a-zA-Z]+)(?:\(([^)]+)\))?!?:\s*(.+)$`)
	// Trailing GitHub generated-notes attribution: " by @user in https://..."
	ghByInRe = regexp.MustCompile(`\s+by\s+@[\w-]+\s+in\s+https?://\S+$`)
	// Trailing PR reference like " (#123)".
	trailingPRRe = regexp.MustCompile(`\s*\(#\d+\)\s*$`)
)

func compareURL(currentRev, latestSHA string) string {
	return "https://github.com/" + Repo + "/compare/" + url.PathEscape(currentRev) + "..." + url.PathEscape(latestSHA)
}

func formatReleaseTitle(channel, tag string) string {
	if tag == "" {
		return ""
	}
	if channel == "nightly" {
		if rest, ok := strings.CutPrefix(tag, "nightly-"); ok && rest != "" {
			return "Nightly " + rest
		}
	}
	return tag
}

// fetchReleaseInfo gathers the highlights of tag for channel. Any failure
// returns partial metadata (tag and URL) so updates are never blocked by notes.
func fetchReleaseInfo(ctx context.Context, channel, tag, currentRev, latestSHA string) *ReleaseInfo {
	info := &ReleaseInfo{
		Tag:   tag,
		Title: formatReleaseTitle(channel, tag),
		URL:   releaseURL(tag),
	}
	if channel == "nightly" && currentRev != "" && latestSHA != "" && currentRev != latestSHA {
		info.URL = compareURL(currentRev, latestSHA)
	}

	if channel == "stable" && tag != "" {
		var rel struct {
			Name string `json:"name"`
			Body string `json:"body"`
		}
		if err := getJSON(ctx, api+"/releases/tags/"+url.PathEscape(tag), &rel); err == nil {
			if name := strings.TrimSpace(rel.Name); name != "" {
				info.Title = name
			}
			info.Notes = parseReleaseBody(rel.Body)
		}
	}

	if len(info.Notes) == 0 && currentRev != "" && latestSHA != "" && currentRev != latestSHA {
		var cmp struct {
			Commits []struct {
				Commit struct {
					Message string `json:"message"`
				} `json:"commit"`
			} `json:"commits"`
		}
		endpoint := api + "/compare/" + url.PathEscape(currentRev) + "..." + url.PathEscape(latestSHA)
		if err := getJSON(ctx, endpoint, &cmp); err == nil {
			msgs := make([]string, 0, len(cmp.Commits))
			// Newest commits first.
			for i := len(cmp.Commits) - 1; i >= 0; i-- {
				if line := firstLine(cmp.Commits[i].Commit.Message); line != "" {
					msgs = append(msgs, line)
				}
			}
			info.Notes = parseCommitMessages(msgs)
		}
	}

	return info
}

func firstLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	return strings.TrimSpace(s)
}

// parseReleaseBody extracts bullet points from GitHub release notes.
func parseReleaseBody(body string) []ReleaseNote {
	var raw []string
	for _, line := range strings.Split(body, "\n") {
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") || strings.HasPrefix(strings.ToLower(t), "**full changelog**") {
			continue
		}
		if strings.HasPrefix(t, "- ") || strings.HasPrefix(t, "* ") {
			item := strings.TrimSpace(t[2:])
			item = ghByInRe.ReplaceAllString(item, "")
			item = strings.TrimSpace(item)
			if item != "" {
				raw = append(raw, item)
			}
		}
	}
	return selectNotes(raw, false)
}

// parseCommitMessages filters and ranks commit subjects between two revisions.
func parseCommitMessages(msgs []string) []ReleaseNote {
	return selectNotes(msgs, true)
}

func selectNotes(lines []string, filterNoise bool) []ReleaseNote {
	var feats, fixes, others []ReleaseNote
	seen := make(map[string]struct{}, len(lines))

	for _, line := range lines {
		if filterNoise && isNoiseCommit(line) {
			continue
		}
		note, ok := parseNoteLine(line, filterNoise)
		if !ok || note.Text == "" {
			continue
		}
		key := strings.ToLower(note.Text)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}

		switch note.Kind {
		case "feat":
			feats = append(feats, note)
		case "fix":
			fixes = append(fixes, note)
		default:
			others = append(others, note)
		}
	}

	out := make([]ReleaseNote, 0, maxReleaseNotes)
	appendCapped := func(src []ReleaseNote) {
		for _, n := range src {
			if len(out) >= maxReleaseNotes {
				return
			}
			out = append(out, n)
		}
	}
	appendCapped(feats)
	appendCapped(fixes)
	appendCapped(others)
	return out
}

func isNoiseCommit(line string) bool {
	low := strings.ToLower(line)
	if strings.HasPrefix(low, "merge ") || strings.HasPrefix(low, "revert ") {
		return true
	}
	if strings.HasPrefix(low, "actualiza nightly ") || strings.HasPrefix(low, "actualiza stable ") {
		return true
	}
	return false
}

func parseNoteLine(line string, filterNoise bool) (ReleaseNote, bool) {
	cleaned := strings.TrimSpace(trailingPRRe.ReplaceAllString(line, ""))
	if m := conventionalRe.FindStringSubmatch(cleaned); m != nil {
		kind := strings.ToLower(m[1])
		scope := strings.TrimSpace(m[2])
		text := capitalizeFirst(strings.TrimSpace(m[3]))
		switch kind {
		case "feat", "fix", "perf":
			return ReleaseNote{Kind: kind, Scope: scope, Text: text}, true
		case "refactor", "style", "docs":
			if filterNoise {
				return ReleaseNote{}, false
			}
			return ReleaseNote{Kind: "other", Scope: scope, Text: text}, true
		default:
			if filterNoise {
				return ReleaseNote{}, false
			}
			return ReleaseNote{Kind: "other", Scope: scope, Text: text}, true
		}
	}
	if filterNoise {
		return ReleaseNote{}, false
	}
	return ReleaseNote{Kind: "other", Text: capitalizeFirst(cleaned)}, true
}

func capitalizeFirst(s string) string {
	if s == "" {
		return ""
	}
	r := []rune(s)
	if r[0] >= 'a' && r[0] <= 'z' {
		r[0] -= 'a' - 'A'
	}
	return string(r)
}
