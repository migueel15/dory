package api

import (
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/migueel15/dory/internal/harness"
)

const lightClipRunes = 300

var (
	askToolRe      = regexp.MustCompile(`(^|[_:/])ask_user$`)
	asyncAskToolRe = regexp.MustCompile(`(^|[_:/])ask_user_async$`)
	artifactToolRe = regexp.MustCompile(`(?:^|[_\s.:/])artifact_(?:create|write|edit|rename|link)$`)
	artifactTools  = map[string]bool{
		"artifact_create": true,
		"artifact_write":  true,
		"artifact_edit":   true,
		"artifact_rename": true,
		"artifact_link":   true,
	}
)

// lightMessages returns a copy of msgs with large tool outputs, inputs and
// diffs removed or clipped so the thread view stays small. It never mutates
// its input.
func lightMessages(msgs []harness.Message) []harness.Message {
	if len(msgs) == 0 {
		return msgs
	}
	out := make([]harness.Message, len(msgs))
	for i, m := range msgs {
		out[i] = lightMessage(m)
	}
	return out
}

func lightMessage(m harness.Message) harness.Message {
	switch m.Role {
	case "changes":
		return trimChanges(m)
	case "tool":
		return trimTool(m)
	default:
		return m
	}
}

func trimChanges(m harness.Message) harness.Message {
	if m.Tool == nil || len(m.Tool.Files) == 0 {
		return m
	}
	var trimmed bool
	files := make([]harness.FileEdit, len(m.Tool.Files))
	for i, f := range m.Tool.Files {
		if f.Diff != "" {
			f.Diff = ""
			trimmed = true
		}
		files[i] = f
	}
	if !trimmed {
		return m
	}
	tc := *m.Tool
	tc.Files = files
	m.Tool = &tc
	m.Trimmed = true
	return m
}

func keepToolWhole(m harness.Message) bool {
	if m.Streaming || m.Status != "completed" {
		return true
	}
	if m.Tool != nil {
		switch m.Tool.Kind {
		case "todo", "plan", "question":
			return true
		}
	}
	if isAskTool(m) || isAsyncAskTool(m) || isArtifactToolMsg(m) {
		return true
	}
	// Conversation cards need the destination in the result and the
	// message or deferred tool name in the input after a reload.
	if t := m.Tool; t != nil && (strings.Contains(m.Text, "thread_id") || strings.Contains(m.Detail, "thread_id")) {
		isDory := t.Server == "dory" || t.Server == "dory_extra" || strings.Contains(t.Input, `"ServerName":"dory"`) || strings.Contains(t.Input, `"ServerName":"dory_extra"`) || t.Name == "execute"
		if isDory && (t.Tool == "subagent_spawn" || t.Tool == "thread_send" ||
			strings.Contains(t.Input, "subagent_spawn") || strings.Contains(t.Input, "thread_send")) {
			return true
		}
	}
	if containsRenderRef(m) {
		return true
	}
	return false
}

func isAskTool(m harness.Message) bool {
	return m.Tool != nil && (m.Tool.Tool == "ask_user" || askToolRe.MatchString(m.Tool.Name))
}

func isAsyncAskTool(m harness.Message) bool {
	return m.Tool != nil && (m.Tool.Tool == "ask_user_async" || asyncAskToolRe.MatchString(m.Tool.Name))
}

func isArtifactToolMsg(m harness.Message) bool {
	if m.Tool != nil {
		if m.Tool.Tool != "" && artifactTools[m.Tool.Tool] {
			return true
		}
		if m.Tool.Name != "" && artifactToolRe.MatchString(m.Tool.Name) {
			return true
		}
	}
	return m.Title != "" && artifactToolRe.MatchString(m.Title)
}

func containsRenderRef(m harness.Message) bool {
	check := func(s string) bool {
		return strings.Contains(s, "html_render") || strings.Contains(s, "image_render") || strings.Contains(s, "video_render") || strings.Contains(s, "mcp_app")
	}
	if check(m.Text) || check(m.Detail) || check(m.Title) {
		return true
	}
	return m.Tool != nil && check(m.Tool.Command)
}

func clipLight(s string, max int) (string, bool) {
	if utf8.RuneCountInString(s) <= max {
		return s, false
	}
	i := 0
	for count := 0; count < max && i < len(s); count++ {
		_, size := utf8.DecodeRuneInString(s[i:])
		i += size
	}
	return s[:i], true
}

func trimTool(m harness.Message) harness.Message {
	if keepToolWhole(m) {
		return m
	}
	var trimmed bool
	isSearch := m.Tool != nil && m.Tool.Kind == "search"
	if !isSearch && m.Text != "" {
		m.Text = ""
		trimmed = true
	}

	if m.Tool != nil {
		tc := *m.Tool
		toolChanged := false
		if tc.Input != "" {
			tc.Input = ""
			toolChanged = true
		}
		if len(tc.Files) > 0 {
			files := make([]harness.FileEdit, len(tc.Files))
			filesChanged := false
			for i, f := range tc.Files {
				if f.Diff != "" {
					f.Diff = ""
					filesChanged = true
				}
				files[i] = f
			}
			if filesChanged {
				tc.Files = files
				toolChanged = true
			}
		}
		if clipped, ok := clipLight(tc.Command, lightClipRunes); ok {
			tc.Command = clipped
			toolChanged = true
		}
		if clipped, ok := clipLight(tc.Name, lightClipRunes); ok {
			tc.Name = clipped
			toolChanged = true
		}
		if toolChanged {
			m.Tool = &tc
			trimmed = true
		}
	}

	keepDetail := m.Tool == nil || (m.Tool.Kind == "command" && m.Tool.Command == "")
	if keepDetail {
		if clipped, ok := clipLight(m.Detail, lightClipRunes); ok {
			m.Detail = clipped
			trimmed = true
		}
	} else if m.Detail != "" {
		m.Detail = ""
		trimmed = true
	}

	if trimmed {
		m.Trimmed = true
	}
	return m
}
