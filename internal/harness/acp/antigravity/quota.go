package antigravity

import (
	"context"
	"encoding/json"
	"os/exec"
	"sort"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/harness"
)

// usageTimeout bounds one quota query, process start included.
const usageTimeout = 45 * time.Second

// quota asks the official agy binary for the quota of the signed-in account.
// Dory never reads Antigravity credentials nor calls Google directly: agy
// exposes a dedicated "usage --json" subcommand that avoids prompt mode.
func quota(ctx context.Context, bin string) ([]harness.Window, error) {
	bin, err := exec.LookPath(bin)
	if err != nil {
		return nil, harness.ErrNoUsage
	}
	ctx, cancel := context.WithTimeout(ctx, usageTimeout)
	defer cancel()
	out, err := cmdexec.CommandContext(ctx, bin, "usage", "--json").Output()
	if err != nil {
		return nil, harness.ErrNoUsage
	}
	windows := parseAgyQuota(out)
	if len(windows) == 0 {
		return nil, harness.ErrNoUsage
	}
	return windows, nil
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
