package mcp

import (
	"strings"
	"testing"
)

func TestGroupGuidanceReferences(t *testing.T) {
	for group, want := range map[string]string{
		"artifacts": "dory://artifact/<id>",
		"threads":   "dory://thread/<id>",
		"pulls":     "dory://pull/<owner>/<repo>/<number>",
	} {
		if !strings.Contains(groupGuidance[group], want) {
			t.Errorf("guidance of %s must mention %q: %s", group, want, groupGuidance[group])
		}
	}
}
