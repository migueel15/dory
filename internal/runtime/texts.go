package runtime

import (
	"errors"
	"strings"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/i18n"
)

// ErrUsageLimit indicates an auxiliary one-shot call was skipped or failed
// because the provider/model quota is currently exhausted.
var ErrUsageLimit = errors.New("usage limit reached")

// IsUsageLimitError reports whether an error message indicates the provider's
// usage quota or rate limit was hit.
func IsUsageLimitError(text string) bool {
	return isUsageLimitError(text)
}

// isUsageLimitError reports whether a turn error indicates the provider's
// usage quota or rate limit was hit.
func isUsageLimitError(text string) bool {
	s := strings.ToLower(strings.TrimSpace(text))
	if s == "" {
		return false
	}
	for _, needle := range []string{
		"usage limit",
		"hit your usage limit",
		"rate limit",
		"rate_limit",
		"quota exceeded",
		"out of extra usage",
		"too many requests",
		"status 429",
		"http 429",
		"error 429",
		"429 too many",
	} {
		if strings.Contains(s, needle) {
			return true
		}
	}
	return false
}

// turnError is the error a thread keeps in its state when a turn ends badly.
func turnError(end harness.TurnEnded) string {
	switch end.Reason {
	case harness.Interrupted:
		return i18n.Text("turn.interrupted")
	case harness.NoResponse:
		return i18n.Text("turn.no_response")
	case harness.Failed:
		if end.Error != "" {
			return end.Error
		}
		return i18n.Text("turn.failed")
	default:
		return ""
	}
}

// turnFailureCode is the code of the chat message of a failed turn. The text
// the agent reported itself is not ours to translate: it travels as Text.
func turnFailureCode(end harness.TurnEnded) string {
	switch {
	case end.Reason == harness.NoResponse:
		return "turn.no_response"
	case end.Reason == harness.Failed && isUsageLimitError(end.Error):
		return "turn.usage_limit"
	case end.Reason == harness.Failed && end.Error == "":
		return "turn.failed"
	}
	return ""
}

func turnFailureText(end harness.TurnEnded) string {
	if code := turnFailureCode(end); code != "" && code != "turn.usage_limit" {
		return ""
	}
	return turnError(end)
}
