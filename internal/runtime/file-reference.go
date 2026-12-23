package runtime

import (
	"context"
	"net/url"
	"regexp"
	"strings"
)

var percentSeqRe = regexp.MustCompile(`(?:%[0-9A-Fa-f]{2})+`)

func unescapePercentSequences(s string) string {
	return percentSeqRe.ReplaceAllStringFunc(s, func(m string) string {
		if decoded, err := url.PathUnescape(m); err == nil {
			return decoded
		}
		return m
	})
}

// HasFileReference checks the complete reference, not a prefix or the tail
// of a longer path. Avoid loading tool results and attachments for this check.
func (m *Manager) HasFileReference(ctx context.Context, threadID, path string) (bool, error) {
	rows, err := m.readDB().QueryContext(ctx, "SELECT text FROM thread_messages WHERE thread_id=? AND role IN ('user','assistant')", threadID)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	prefix := "file://(?:localhost)?"
	if !strings.HasPrefix(path, "/") {
		prefix += "/?"
	}
	ref, err := regexp.Compile(`(^|[[:space:](` + "`" + `<"])(?:` + prefix + `)?` + regexp.QuoteMeta(path) + `(?:(?:#L|:)[0-9]+(?:-L?[0-9]+|:[0-9]+)?)?($|[[:space:])` + "`" + `>"])`)
	if err != nil {
		return false, err
	}
	for rows.Next() {
		var text string
		if err := rows.Scan(&text); err != nil {
			return false, err
		}
		text = unescapePercentSequences(strings.ReplaceAll(text, "\\", "/"))
		if ref.MatchString(text) {
			return true, nil
		}
	}
	return false, rows.Err()
}
