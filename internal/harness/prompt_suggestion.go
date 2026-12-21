package harness

import (
	"regexp"
	"strings"
	"unicode"
)

// PromptSuggestionInstruction is sent to providers that predict the next user
// prompt by sampling a throwaway turn.
const PromptSuggestionInstruction = "Predict the human user's next message in their own words, under 20 words. Never mimic automatic notifications. If there's no clear follow-up, reply with nothing. Output only the message. Do not use tools."

var prUpdateSuggestionRe = regexp.MustCompile(`(?i)^Update on pull request #\d+(?: \(|[,:])`)

// OfferablePromptSuggestion returns the trimmed suggestion to offer after a
// turn, or "" when the text is not worth offering.
func OfferablePromptSuggestion(lastUserText string, hasAttachments bool, raw string) string {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ""
	}
	hasAlphaNum := false
	for _, r := range text {
		if unicode.IsControl(r) && r != '\t' && r != '\n' && r != '\r' {
			return ""
		}
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			hasAlphaNum = true
		}
	}
	if !hasAlphaNum {
		return ""
	}
	if strings.HasPrefix(text, "Delegated task") || prUpdateSuggestionRe.MatchString(text) {
		return ""
	}
	if hasAttachments && strings.EqualFold(strings.TrimSpace(lastUserText), text) {
		return ""
	}
	return text
}
