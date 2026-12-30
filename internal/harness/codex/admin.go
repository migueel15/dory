package codex

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit"
)

func (c Codex) Session(ctx context.Context) (bool, string, error) {
	out, err := kit.WithEnv(cmdexec.CommandContext(ctx, c.bin(), "login", "status"), c.Environ()).CombinedOutput()
	text := strings.TrimSpace(string(out))
	if strings.Contains(text, "Not logged in") {
		return false, "", nil
	}
	if err != nil {
		return false, "", err
	}
	// The status command signals success with its exit code. Keep only the
	// account line, never unrelated warnings or masked API key fragments.
	for _, line := range strings.Split(text, "\n") {
		if strings.HasPrefix(line, "Logged in using ChatGPT") {
			return true, "ChatGPT", nil
		}
	}
	return true, "", nil
}
func (c Codex) LoginCommand() []string  { return []string{c.bin(), "login", "--device-auth"} }
func (c Codex) LogoutCommand() []string { return []string{c.bin(), "logout"} }
func (c Codex) UpdateCommand() []string { return []string{c.bin(), "update"} }

func (Codex) InstallCommand() []string {
	return kit.ShellInstall("https://chatgpt.com/codex/install.sh", "https://chatgpt.com/codex/install.ps1")
}

// Usage reads the account rate limits from codex app-server.
func (c Codex) Usage(ctx context.Context) ([]harness.Window, error) {
	rep, err := c.ReadUsage(ctx, harness.UsageQuery{})
	return rep.Windows, err
}

// ReadUsage reads rate limits, reset credits and credit balance from a single
// codex app-server account/rateLimits/read request.
func (c Codex) ReadUsage(ctx context.Context, _ harness.UsageQuery) (harness.UsageReport, error) {
	c.renew(ctx)
	return c.readUsageReport(ctx)
}

type codexRateLimitsResult struct {
	AccountID  string `json:"accountId"`
	RateLimits struct {
		Primary *struct {
			UsedPercent        float64 `json:"usedPercent"`
			WindowDurationMins int     `json:"windowDurationMins"`
			ResetsAt           int64   `json:"resetsAt"`
		} `json:"primary"`
		Secondary *struct {
			UsedPercent        float64 `json:"usedPercent"`
			WindowDurationMins int     `json:"windowDurationMins"`
			ResetsAt           int64   `json:"resetsAt"`
		} `json:"secondary"`
		Credits *struct {
			HasCredits *bool   `json:"hasCredits"`
			Balance    *string `json:"balance"`
			Unlimited  *bool   `json:"unlimited"`
		} `json:"credits"`
	} `json:"rateLimits"`
	RateLimitResetCredits *struct {
		AvailableCount *int `json:"availableCount"`
		Credits        []struct {
			ID          string `json:"id"`
			ResetType   string `json:"resetType"`
			Status      string `json:"status"`
			Title       string `json:"title"`
			Description string `json:"description"`
			ExpiresAt   *int64 `json:"expiresAt"`
		} `json:"credits"`
	} `json:"rateLimitResetCredits"`
}

func (c Codex) readUsageReport(ctx context.Context) (harness.UsageReport, error) {
	requests := []string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"dory","title":"Dory","version":"2"}}}`,
		`{"jsonrpc":"2.0","method":"initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"account/rateLimits/read"}`,
	}
	var rep harness.UsageReport
	err := kit.Ask(ctx, kit.WithEnv(cmdexec.Command(c.bin(), "app-server"), c.Environ()), requests, func(line []byte) (bool, error) {
		var msg struct {
			ID     int                       `json:"id"`
			Error  *struct{ Message string } `json:"error"`
			Result codexRateLimitsResult     `json:"result"`
		}
		if json.Unmarshal(line, &msg) != nil || msg.ID != 2 {
			return false, nil
		}
		if msg.Error != nil {
			return true, fmt.Errorf("codex account/rateLimits/read: %s", msg.Error.Message)
		}
		rep = buildCodexUsageReport(msg.Result)
		return true, nil
	})
	return rep, err
}

func buildCodexUsageReport(res codexRateLimitsResult) harness.UsageReport {
	now := time.Now().UTC()
	var windows []harness.Window
	if w := res.RateLimits.Primary; w != nil {
		windows = append(windows, harness.Window{Kind: kit.WindowKind(w.WindowDurationMins), Utilization: w.UsedPercent / 100, ResetsAt: time.Unix(w.ResetsAt, 0).UTC()})
	}
	if w := res.RateLimits.Secondary; w != nil {
		windows = append(windows, harness.Window{Kind: kit.WindowKind(w.WindowDurationMins), Utilization: w.UsedPercent / 100, ResetsAt: time.Unix(w.ResetsAt, 0).UTC()})
	}
	rep := harness.UsageReport{
		AccountRef: strings.TrimSpace(res.AccountID),
		Windows:    kit.SortWindows(windows),
		CheckedAt:  now,
	}
	if cr := res.RateLimits.Credits; cr != nil {
		switch {
		case cr.Unlimited != nil && *cr.Unlimited:
			rep.Balance = harness.AvailableReading(harness.Amount{Unit: "credits", Unlimited: true})
		case cr.Balance != nil && strings.TrimSpace(*cr.Balance) != "":
			rep.Balance = harness.AvailableReading(harness.Amount{Value: strings.TrimSpace(*cr.Balance), Unit: "credits"})
		default:
			rep.Balance = &harness.Reading[harness.Amount]{CheckedAt: now, State: "unknown"}
		}
	}
	if rc := res.RateLimitResetCredits; rc != nil && rc.AvailableCount != nil {
		inv := harness.ResetInventory{Available: *rc.AvailableCount}
		for _, item := range rc.Credits {
			q := harness.QuotaReset{
				ID:          item.ID,
				Title:       item.Title,
				Description: item.Description,
				Status:      item.Status,
			}
			if item.ExpiresAt != nil && *item.ExpiresAt > 0 {
				t := time.Unix(*item.ExpiresAt, 0).UTC()
				q.ExpiresAt = &t
			}
			inv.Items = append(inv.Items, q)
		}
		rep.Resets = harness.AvailableReading(inv)
		rep.CanRedeem = rep.AccountRef != "" && inv.Available > 0
	}
	return rep
}

// RedeemReset verifies the account and reset availability in the same
// codex app-server process immediately before calling consume, preventing
// credential switches between check and redemption.
func (c Codex) RedeemReset(ctx context.Context, req harness.ResetRequest) (harness.ResetOutcome, error) {
	if strings.TrimSpace(req.AccountRef) == "" || strings.TrimSpace(req.ResetID) == "" || strings.TrimSpace(req.IdempotencyKey) == "" {
		return "", fmt.Errorf("codex redeem reset: missing account, reset id, or idempotency key")
	}
	c.renew(ctx)
	cmd := kit.WithEnv(cmdexec.CommandContext(ctx, c.bin(), "app-server"), c.Environ())
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return "", err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return "", err
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return "", err
	}
	defer func() {
		_ = stdin.Close()
		_ = cmd.Wait()
	}()

	writeLine := func(v any) error {
		b, err := json.Marshal(v)
		if err != nil {
			return err
		}
		_, err = io.WriteString(stdin, string(b)+"\n")
		return err
	}
	if err := writeLine(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "initialize",
		"params": map[string]any{"clientInfo": map[string]any{"name": "dory", "title": "Dory", "version": "2"}},
	}); err != nil {
		return "", err
	}
	if err := writeLine(map[string]any{"jsonrpc": "2.0", "method": "initialized"}); err != nil {
		return "", err
	}
	if err := writeLine(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read"}); err != nil {
		return "", err
	}

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	verified := false
	for scanner.Scan() {
		var msg struct {
			ID     int                       `json:"id"`
			Error  *struct{ Message string } `json:"error"`
			Result json.RawMessage           `json:"result"`
		}
		if json.Unmarshal(scanner.Bytes(), &msg) != nil {
			continue
		}
		if msg.ID == 2 {
			if msg.Error != nil {
				return "", fmt.Errorf("codex account/rateLimits/read: %s", msg.Error.Message)
			}
			var res codexRateLimitsResult
			if err := json.Unmarshal(msg.Result, &res); err != nil {
				return "", err
			}
			if strings.TrimSpace(res.AccountID) != strings.TrimSpace(req.AccountRef) {
				return "", fmt.Errorf("codex redeem reset: account mismatch")
			}
			if !codexResetAvailable(res, req.ResetID) {
				return harness.ResetUnavailable, nil
			}
			verified = true
			if err := writeLine(map[string]any{
				"jsonrpc": "2.0", "id": 3, "method": "account/rateLimitResetCredit/consume",
				"params": map[string]any{"creditId": req.ResetID, "idempotencyKey": req.IdempotencyKey},
			}); err != nil {
				return "", err
			}
			continue
		}
		if msg.ID == 3 && verified {
			if msg.Error != nil {
				return "", fmt.Errorf("codex account/rateLimitResetCredit/consume: %s", msg.Error.Message)
			}
			var out struct {
				Outcome string `json:"outcome"`
			}
			if err := json.Unmarshal(msg.Result, &out); err != nil {
				return "", err
			}
			switch harness.ResetOutcome(strings.TrimSpace(out.Outcome)) {
			case harness.ResetApplied, harness.ResetAlreadyRedeemed, harness.ResetUnavailable, harness.ResetNotNeeded:
				return harness.ResetOutcome(strings.TrimSpace(out.Outcome)), nil
			default:
				return "", fmt.Errorf("codex account/rateLimitResetCredit/consume: unknown outcome %q", out.Outcome)
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return "", err
	}
	return "", fmt.Errorf("codex redeem reset: unexpected EOF")
}

func codexResetAvailable(res codexRateLimitsResult, resetID string) bool {
	rc := res.RateLimitResetCredits
	if rc == nil || rc.AvailableCount == nil || *rc.AvailableCount <= 0 {
		return false
	}
	now := time.Now().UTC()
	for _, item := range rc.Credits {
		if item.ID != resetID {
			continue
		}
		if item.ExpiresAt != nil && *item.ExpiresAt > 0 && !time.Unix(*item.ExpiresAt, 0).UTC().After(now) {
			return false
		}
		st := strings.ToLower(strings.TrimSpace(item.Status))
		return st == "available"
	}
	return false
}
