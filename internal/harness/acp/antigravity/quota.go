package antigravity

import (
	"context"
	"encoding/json"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit"
)

// usageTimeout bounds one quota query, process start included.
const usageTimeout = 45 * time.Second

// minCreditsVersion is the earliest verified agy version supporting /credits JSON output.
const minCreditsVersion = "1.6.5"

// quota asks the official agy binary for the quota of the signed-in account.
// Dory never reads Antigravity credentials nor calls Google directly: agy
// exposes a dedicated "usage --json" subcommand that avoids prompt mode.
func quota(ctx context.Context, bin string) ([]harness.Window, error) {
	rep, err := usageReport(ctx, bin, harness.UsageQuery{})
	return rep.Windows, err
}

// usageReport reads quota windows via "agy usage --json" and, on compatible
// versions (>= 1.6.5), reads remaining credits via "agy -p /credits --output-format json".
// A credits error never discards the quota windows.
func usageReport(ctx context.Context, bin string, _ harness.UsageQuery) (harness.UsageReport, error) {
	bin, err := exec.LookPath(bin)
	if err != nil {
		return harness.UsageReport{}, harness.ErrNoUsage
	}
	qctx, cancel := context.WithTimeout(ctx, usageTimeout)
	defer cancel()
	out, err := cmdexec.CommandContext(qctx, bin, "usage", "--json").Output()
	if err != nil {
		return harness.UsageReport{}, harness.ErrNoUsage
	}
	windows := parseAgyQuota(out)
	if len(windows) == 0 {
		return harness.UsageReport{}, harness.ErrNoUsage
	}
	now := time.Now().UTC()
	rep := harness.UsageReport{
		Windows:   windows,
		CheckedAt: now,
	}
	if version, ok := kit.Detect(ctx, bin); ok && versionAtLeast(version, minCreditsVersion) {
		if bal := queryAgyCredits(ctx, bin); bal != nil {
			rep.Balance = bal
		}
	}
	return rep, nil
}

func queryAgyCredits(ctx context.Context, bin string) *harness.Reading[harness.Amount] {
	cctx, cancel := context.WithTimeout(ctx, usageTimeout)
	defer cancel()
	out, err := cmdexec.CommandContext(cctx, bin, "-p", "/credits", "--output-format", "json").Output()
	if err != nil {
		return &harness.Reading[harness.Amount]{CheckedAt: time.Now().UTC(), State: "error"}
	}
	bal, ok := parseAgyCredits(out)
	if !ok {
		return &harness.Reading[harness.Amount]{CheckedAt: time.Now().UTC(), State: "error"}
	}
	return harness.AvailableReading(bal)
}

func parseAgyCredits(raw []byte) (harness.Amount, bool) {
	var resp struct {
		Status  string `json:"status"`
		Command struct {
			Name string `json:"name"`
			Data struct {
				RemainingCredits json.Number `json:"remaining_credits"`
			} `json:"data"`
		} `json:"command"`
		Model  string `json:"model"`
		Models []any  `json:"models"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return harness.Amount{}, false
	}
	if resp.Status != "" && !strings.EqualFold(resp.Status, "SUCCESS") {
		return harness.Amount{}, false
	}
	if !strings.EqualFold(strings.TrimSpace(resp.Command.Name), "credits") {
		return harness.Amount{}, false
	}
	// Reject responses that unexpectedly invoke a model.
	if strings.TrimSpace(resp.Model) != "" || len(resp.Models) > 0 {
		return harness.Amount{}, false
	}
	val := strings.TrimSpace(resp.Command.Data.RemainingCredits.String())
	if val == "" {
		return harness.Amount{}, false
	}
	return harness.Amount{Value: val, Unit: "credits"}, true
}

func versionAtLeast(got, min string) bool {
	parse := func(v string) ([3]int, bool) {
		v = strings.TrimPrefix(strings.TrimSpace(v), "v")
		if i := strings.IndexAny(v, " -+"); i >= 0 {
			v = v[:i]
		}
		parts := strings.Split(v, ".")
		if len(parts) < 2 {
			return [3]int{}, false
		}
		var out [3]int
		for i := 0; i < len(parts) && i < 3; i++ {
			n, err := strconv.Atoi(parts[i])
			if err != nil {
				return [3]int{}, false
			}
			out[i] = n
		}
		return out, true
	}
	g, ok1 := parse(got)
	m, ok2 := parse(min)
	if !ok1 || !ok2 {
		return false
	}
	for i := 0; i < 3; i++ {
		if g[i] != m[i] {
			return g[i] > m[i]
		}
	}
	return true
}

type agyUsageResponse struct {
	Status  string `json:"status"`
	Command struct {
		Name string `json:"name"`
		Data struct {
			Groups []struct {
				Name    string `json:"name"`
				Buckets []struct {
					ID                string   `json:"id"`
					Name              string   `json:"name"`
					Window            string   `json:"window"`
					RemainingFraction *float64 `json:"remaining_fraction"`
					ResetTime         string   `json:"reset_time"`
				} `json:"buckets"`
			} `json:"groups"`
		} `json:"data"`
	} `json:"command"`
}

// parseAgyQuota reads the JSON payload returned by "agy usage --json".
// Unknown or malformed buckets are skipped instead of failing the whole query.
func parseAgyQuota(raw []byte) []harness.Window {
	var resp agyUsageResponse
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil
	}
	if resp.Status != "" && !strings.EqualFold(resp.Status, "SUCCESS") {
		return nil
	}
	seen := map[string]bool{}
	var out []harness.Window
	for _, group := range resp.Command.Data.Groups {
		groupName := strings.TrimSpace(group.Name)
		if groupName == "" {
			continue
		}
		for _, bucket := range group.Buckets {
			if bucket.RemainingFraction == nil {
				continue
			}
			rem := *bucket.RemainingFraction
			if rem < 0 || rem > 1 {
				continue
			}
			var reset time.Time
			if rawReset := strings.TrimSpace(bucket.ResetTime); rawReset != "" {
				if parsed, err := time.Parse(time.RFC3339Nano, rawReset); err == nil && parsed.Unix() > 0 {
					reset = parsed.UTC()
				}
			}
			suffix, name, minutes := agyWindowSpec(bucket.Window, bucket.Name, reset)
			kind := strings.Join(strings.Fields(strings.ToLower(groupName)), "-") + "-" + suffix
			if seen[kind] {
				continue
			}
			seen[kind] = true
			out = append(out, harness.Window{
				Kind:        kind,
				Label:       groupName + " · " + name,
				Minutes:     minutes,
				Utilization: 1 - rem,
				ResetsAt:    reset,
			})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		gi, gj := strings.Contains(out[i].Kind, "gemini"), strings.Contains(out[j].Kind, "gemini")
		if gi != gj {
			return gi
		}
		return out[i].Kind < out[j].Kind
	})
	return out
}

func agyWindowSpec(window, label string, reset time.Time) (suffix, name string, minutes int) {
	switch strings.ToLower(strings.TrimSpace(window)) {
	case "5h":
		return "5h", "5 horas", 5 * 60
	case "weekly":
		return "weekly", "Semanal", 7 * 24 * 60
	}
	lower := strings.ToLower(label)
	switch {
	case strings.Contains(lower, "five hour") || strings.Contains(lower, "5 hour"):
		return "5h", "5 horas", 5 * 60
	case strings.Contains(lower, "week"):
		return "weekly", "Semanal", 7 * 24 * 60
	case !reset.IsZero() && time.Until(reset) > 6*time.Hour:
		return "weekly", "Semanal", 7 * 24 * 60
	default:
		return "5h", "5 horas", 5 * 60
	}
}
