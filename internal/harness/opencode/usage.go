package opencode

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/harness"
	_ "modernc.org/sqlite"
)

// api asks the OpenCode background service through "opencode api".
func (o OpenCode) api(ctx context.Context, path string, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	raw, err := cmdexec.CommandContext(ctx, o.bin(), "api", "GET", path).Output()
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

// models lists the enabled models with their reasoning variants.
func (o OpenCode) models(ctx context.Context) []harness.Model {
	var res struct {
		Data []struct {
			ID         string `json:"id"`
			ProviderID string `json:"providerID"`
			Enabled    *bool  `json:"enabled"`
			Variants   []struct {
				ID string `json:"id"`
			} `json:"variants"`
		} `json:"data"`
	}
	// The background service may still be starting with Dory: retry.
	for try := 0; ; try++ {
		err := o.api(ctx, "/api/model", &res)
		if err == nil {
			break
		}
		if try == 2 || ctx.Err() != nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(2 * time.Second):
		}
	}
	var out []harness.Model
	for _, m := range res.Data {
		if m.ID == "" || m.ProviderID == "" || (m.Enabled != nil && !*m.Enabled) {
			continue
		}
		slug := m.ProviderID + "/" + m.ID
		model := harness.Model{Slug: slug, Name: slug}
		for _, v := range m.Variants {
			if v.ID != "" && v.ID != "default" {
				model.Efforts = append(model.Efforts, v.ID)
			}
		}
		out = append(out, model)
	}
	return out
}

type openCodeMeter struct {
	Percent  float64 `json:"percent"`
	ResetsAt int64   `json:"resetsAt"`
}

// Usage reads the OpenCode Go meters; other plans report no windows.
func (o OpenCode) Usage(ctx context.Context) ([]harness.Window, error) {
	rep, err := o.ReadUsage(ctx, harness.UsageQuery{})
	return rep.Windows, err
}

// ReadUsage reads the OpenCode Go meters and the validated workspace usage URL
// in a single CLI request.
func (o OpenCode) ReadUsage(ctx context.Context, _ harness.UsageQuery) (harness.UsageReport, error) {
	var res struct {
		Data *struct {
			Go *struct {
				Rolling *openCodeMeter `json:"rolling"`
				Weekly  *openCodeMeter `json:"weekly"`
				Monthly *openCodeMeter `json:"monthly"`
			} `json:"go"`
			Workspace *struct {
				UsageURL string `json:"usageURL"`
			} `json:"workspace"`
		} `json:"data"`
	}
	if o.api(ctx, "/api/experimental/usage/limits", &res) != nil || res.Data == nil {
		return harness.UsageReport{}, harness.ErrNoUsage
	}
	var windows []harness.Window
	if res.Data.Go != nil {
		windows = openCodeWindows(res.Data.Go.Rolling, res.Data.Go.Weekly, res.Data.Go.Monthly)
	}
	var manageURL string
	if res.Data.Workspace != nil {
		manageURL = validateOpenCodeURL(res.Data.Workspace.UsageURL)
	}
	if len(windows) == 0 && manageURL == "" {
		return harness.UsageReport{}, harness.ErrNoUsage
	}
	return harness.UsageReport{
		Windows:   windows,
		ManageURL: manageURL,
		CheckedAt: time.Now().UTC(),
	}, nil
}

func validateOpenCodeURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if host == "opencode.ai" || strings.HasSuffix(host, ".opencode.ai") {
		return u.String()
	}
	return ""
}

func openCodeWindows(rolling, weekly, monthly *openCodeMeter) []harness.Window {
	var out []harness.Window
	for _, w := range []struct {
		kind    string
		minutes int
		meter   *openCodeMeter
	}{{"five_hour", 5 * 60, rolling}, {"seven_day", 7 * 24 * 60, weekly}, {"monthly", 30 * 24 * 60, monthly}} {
		if w.meter == nil || w.meter.ResetsAt == 0 {
			continue
		}
		out = append(out, harness.Window{Kind: w.kind, Minutes: w.minutes, Utilization: w.meter.Percent / 100, ResetsAt: time.UnixMilli(w.meter.ResetsAt).UTC()})
	}
	return out
}

func openCodeDB(home, xdgData string) string {
	if !filepath.IsAbs(xdgData) {
		xdgData = filepath.Join(home, ".local", "share")
	}
	return filepath.Join(xdgData, "opencode", "opencode.db")
}

// UsageHistory reads the token counts of the assistant messages OpenCode
// keeps in its local database.
func (OpenCode) UsageHistory(p harness.Paths, from time.Time) []harness.UsageEvent {
	if p.Home == "" {
		return nil
	}
	return readOpenCodeUsage(openCodeDB(p.Home, os.Getenv("XDG_DATA_HOME")), from)
}

func readOpenCodeUsage(path string, from time.Time) []harness.UsageEvent {
	if _, err := os.Stat(path); err != nil {
		return nil
	}
	slash := filepath.ToSlash(path)
	if filepath.VolumeName(path) != "" && !strings.HasPrefix(slash, "/") {
		slash = "/" + slash
	}
	uri := url.URL{Scheme: "file", Path: slash, RawQuery: "mode=ro&_pragma=busy_timeout(100)"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil
	}
	defer db.Close()
	rows, err := db.Query("SELECT id, session_id, time_created, data FROM session_message WHERE type = 'assistant' AND time_created >= ?", from.UnixMilli())
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []harness.UsageEvent
	for rows.Next() {
		var id, session string
		var created int64
		var data []byte
		if rows.Scan(&id, &session, &created, &data) != nil {
			continue
		}
		var m struct {
			Model struct {
				ID         string `json:"id"`
				ProviderID string `json:"providerID"`
			} `json:"model"`
			Tokens *struct {
				Input     int64 `json:"input"`
				Output    int64 `json:"output"`
				Reasoning int64 `json:"reasoning"`
				Cache     struct {
					Read  int64 `json:"read"`
					Write int64 `json:"write"`
				} `json:"cache"`
			} `json:"tokens"`
		}
		if json.Unmarshal(data, &m) != nil || m.Tokens == nil || m.Model.ID == "" {
			continue
		}
		u := m.Tokens
		out = append(out, harness.UsageEvent{Time: time.UnixMilli(created), Provider: (OpenCode{}).ID(), Session: session,
			Model: m.Model.ProviderID + "/" + m.Model.ID, Key: "opencode:" + id, Reasoning: u.Reasoning,
			Tokens: harness.UsageTokens{Input: u.Input, Output: u.Output + u.Reasoning, CacheRead: u.Cache.Read, CacheWrite: u.Cache.Write}})
	}
	return out
}
