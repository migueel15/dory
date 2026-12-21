package harness

import "testing"

func TestOfferablePromptSuggestion(t *testing.T) {
	tests := []struct {
		name           string
		lastUserText   string
		hasAttachments bool
		raw            string
		want           string
	}{
		{name: "valid trimmed", raw: "  Run the tests  ", want: "Run the tests"},
		{name: "empty", raw: "   ", want: ""},
		{name: "punctuation only", raw: "...", want: ""},
		{name: "dash only", raw: "—", want: ""},
		{name: "delegated notification", raw: "Delegated task finished", want: ""},
		{name: "pr update notification", raw: "Update on pull request #12: merged", want: ""},
		{name: "control chars rejected", raw: "hello\x1b[31mworld", want: ""},
		{name: "repeats attachment prompt", lastUserText: "Inspect image", hasAttachments: true, raw: "inspect image", want: ""},
		{name: "same text without attachments allowed", lastUserText: "Run tests", hasAttachments: false, raw: "Run tests", want: "Run tests"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := OfferablePromptSuggestion(tc.lastUserText, tc.hasAttachments, tc.raw); got != tc.want {
				t.Fatalf("OfferablePromptSuggestion() = %q, want %q", got, tc.want)
			}
		})
	}
}
