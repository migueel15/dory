package claude

import (
	"context"
	"encoding/json"
	"fmt"
	"math/big"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit"
)

const claudeUsageURL = "https://claude.ai/settings/usage"

func (c Claude) Session(ctx context.Context) (bool, string, error) {
	out, err := kit.WithEnv(cmdexec.CommandContext(ctx, c.bin(), "auth", "status"), c.Environ()).Output()
	var st struct {
		LoggedIn         *bool  `json:"loggedIn"`
		AuthMethod       string `json:"authMethod"`
		SubscriptionType string `json:"subscriptionType"`
	}
	// A signed-out CLI can exit nonzero with a valid JSON status.
	if json.Unmarshal(out, &st) != nil || st.LoggedIn == nil {
		return false, "", fmt.Errorf("invalid Claude session status")
	}
	if *st.LoggedIn && err != nil {
		return false, "", err
	}
	return *st.LoggedIn, formatSubscription(st.SubscriptionType, st.AuthMethod), nil
}

func formatSubscription(sub, authMethod string) string {
	switch sub {
	case "pro":
		return "Claude Pro"
	case "max":
		return "Claude Max"
	case "team":
		return "Claude Team"
	case "enterprise":
		return "Claude Enterprise"
	case "free":
		return "Claude Free"
	case "":
		return authMethod
	default:
		return sub
	}
}
func (c Claude) LoginCommand() []string  { return []string{c.bin(), "auth", "login"} }
func (c Claude) LogoutCommand() []string { return []string{c.bin(), "auth", "logout"} }
func (c Claude) UpdateCommand() []string { return []string{c.bin(), "update"} }

func (Claude) InstallCommand() []string {
	return kit.ShellInstall("https://claude.ai/install.sh", "https://claude.ai/install.ps1")
}

// Usage sends Claude Code the get_usage control request, which answers
// without a turn and costs nothing.
func (c Claude) Usage(ctx context.Context) ([]harness.Window, error) {
	rep, err := c.ReadUsage(ctx, harness.UsageQuery{})
	return rep.Windows, err
}

// ReadUsage sends Claude Code the get_usage control request once and returns
// both rate-limit windows and extra_usage spending metadata.
func (c Claude) ReadUsage(ctx context.Context, _ harness.UsageQuery) (harness.UsageReport, error) {
	c.renew(ctx)
	request := `{"type":"control_request","request_id":"dory-usage","request":{"subtype":"get_usage","skip_behaviors":true}}`
	var out []harness.Window
	var spending *harness.Reading[harness.CreditSpending]
	err := kit.Ask(ctx, kit.WithEnv(cmdexec.Command(c.bin(), "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"), c.Environ()), []string{request},
		func(line []byte) (bool, error) {
			var msg struct {
				Type     string `json:"type"`
				Response struct {
					Subtype   string `json:"subtype"`
					RequestID string `json:"request_id"`
					Error     string `json:"error"`
					Response  struct {
						// Not every entry is a window, so each one is decoded on its own.
						RateLimits map[string]json.RawMessage `json:"rate_limits"`
					} `json:"response"`
				} `json:"response"`
			}
			if json.Unmarshal(line, &msg) != nil || msg.Type != "control_response" || msg.Response.RequestID != "dory-usage" {
				return false, nil
			}
			if msg.Response.Subtype != "success" {
				return true, fmt.Errorf("claude get_usage: %s", msg.Response.Error)
			}
			for kind, raw := range msg.Response.Response.RateLimits {
				var w struct {
					Utilization *float64 `json:"utilization"`
					ResetsAt    string   `json:"resets_at"`
				}
				if json.Unmarshal(raw, &w) != nil || w.Utilization == nil || w.ResetsAt == "" {
					continue
				}
				reset, _ := time.Parse(time.RFC3339Nano, w.ResetsAt)
				out = append(out, harness.Window{Kind: kind, Utilization: *w.Utilization / 100, ResetsAt: reset.UTC()})
			}
			spending = parseClaudeExtraUsage(msg.Response.Response.RateLimits["extra_usage"])
			return true, nil
		})
	return harness.UsageReport{
		Windows:   kit.SortWindows(out),
		Spending:  spending,
		ManageURL: claudeUsageURL,
		CheckedAt: time.Now().UTC(),
	}, err
}

func parseClaudeExtraUsage(raw json.RawMessage) *harness.Reading[harness.CreditSpending] {
	var eu struct {
		Used     json.Number `json:"used_credits"`
		Limit    json.Number `json:"monthly_limit"`
		Currency string      `json:"currency"`
		Decimals *int        `json:"decimal_places"`
	}
	if json.Unmarshal(raw, &eu) != nil || strings.TrimSpace(eu.Currency) == "" || eu.Decimals == nil || *eu.Decimals < 0 || *eu.Decimals > 9 {
		return nil
	}
	amount := func(n json.Number) *harness.Amount {
		v, ok := new(big.Int).SetString(n.String(), 10)
		if !ok || v.Sign() < 0 {
			return nil
		}
		scale := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(*eu.Decimals)), nil)
		return &harness.Amount{Value: new(big.Rat).SetFrac(v, scale).FloatString(*eu.Decimals), Unit: strings.ToUpper(eu.Currency)}
	}
	sp := harness.CreditSpending{Used: amount(eu.Used), Limit: amount(eu.Limit)}
	if sp.Used == nil && sp.Limit == nil {
		return nil
	}
	return harness.AvailableReading(sp)
}
