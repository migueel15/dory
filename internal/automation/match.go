package automation

import (
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/migueel15/dory/internal/signals"
)

// matches combines every condition with AND. Event texts are only ever
// compared, never used as patterns.
func matches(t Trigger, e signals.Event) bool {
	if t.Source != e.Source || (len(t.Types) > 0 && !slices.Contains(t.Types, e.Type)) {
		return false
	}
	if t.Repo != "" && !strings.EqualFold(t.Repo, e.Repo) {
		return false
	}
	// A PR and its source branch have separate CI results, even on the
	// same commit. A branch subscription must never consume the PR result.
	if e.Type == signals.CIFinished && t.Number == 0 && t.Branch != "" && e.Number != 0 {
		return false
	}
	if t.Number != 0 && t.Number != e.Number {
		return false
	}
	if t.Branch != "" && t.Branch != e.Branch {
		return false
	}
	if t.Workflow != "" && !e.IncludesWorkflow(t.Workflow) {
		return false
	}
	if t.SHA != "" && !strings.HasPrefix(strings.ToLower(e.SHA), strings.ToLower(t.SHA)) {
		return false
	}
	if len(t.Results) > 0 && !slices.Contains(t.Results, e.Result) {
		return false
	}
	fold := func(list []string, v string) bool {
		return len(list) == 0 || slices.ContainsFunc(list, func(x string) bool { return strings.EqualFold(x, v) })
	}
	if !fold(t.Labels, e.Label) || !fold(t.Actors, e.Actor) {
		return false
	}
	if t.WebhookID != "" && t.WebhookID != e.WebhookID {
		return false
	}
	for _, f := range t.Filters {
		if !matchFilter(f, e.Payload) {
			return false
		}
	}
	return true
}

func lookup(payload map[string]any, path string) (any, bool) {
	var v any = payload
	for _, key := range strings.Split(path, ".") {
		switch node := v.(type) {
		case map[string]any:
			next, ok := node[key]
			if !ok {
				return nil, false
			}
			v = next
		case []any:
			i, err := strconv.Atoi(key)
			if err != nil || i < 0 || i >= len(node) {
				return nil, false
			}
			v = node[i]
		default:
			return nil, false
		}
	}
	return v, true
}

func text(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	default:
		raw, err := json.Marshal(x)
		if err != nil {
			return fmt.Sprint(x)
		}
		return string(raw)
	}
}

func matchFilter(f Filter, payload map[string]any) bool {
	v, ok := lookup(payload, f.Path)
	if !ok {
		return false
	}
	switch f.Op {
	case "exists":
		return true
	case "eq":
		return text(v) == text(f.Value)
	case "neq":
		return text(v) != text(f.Value)
	case "contains":
		if items, isList := v.([]any); isList {
			return slices.ContainsFunc(items, func(x any) bool { return text(x) == text(f.Value) })
		}
		return strings.Contains(text(v), text(f.Value))
	case "gt", "lt":
		a, errA := strconv.ParseFloat(text(v), 64)
		b, errB := strconv.ParseFloat(text(f.Value), 64)
		if errA != nil || errB != nil {
			return false
		}
		if f.Op == "gt" {
			return a > b
		}
		return a < b
	}
	return false
}
