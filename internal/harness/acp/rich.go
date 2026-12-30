package acp

import (
	"context"
	"errors"
	"time"

	"github.com/migueel15/dory/internal/harness"
)

// The methods below are the optional interfaces of the harness package. A
// profile without the matching hook answers with the neutral value.

func (r rich) Session(ctx context.Context) (bool, string, error) {
	if !r.p.Sessions {
		return false, "", nil
	}
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	if r.p.Models != nil {
		if _, err := r.p.Models(ctx, r.bin()); errors.Is(err, ErrSignedOut) {
			return false, "", nil
		} else if err != nil {
			return false, "", err
		}
		return true, r.p.Account, nil
	}
	if _, err := r.list(ctx, 1); err != nil {
		return false, "", err
	}
	return true, r.p.Account, nil
}

func (r rich) LoginCommand() []string {
	if r.p.Login == nil {
		return nil
	}
	return append([]string{r.bin()}, r.p.Login...)
}

func (r rich) UpdateCommand() []string {
	if r.p.Update == nil {
		return nil
	}
	return append([]string{r.bin()}, r.p.Update...)
}

func (r rich) InstallCommand() []string { return r.p.Install }

func (r rich) Usage(ctx context.Context) ([]harness.Window, error) {
	rep, err := r.ReadUsage(ctx, harness.UsageQuery{})
	return rep.Windows, err
}

func (r rich) ReadUsage(ctx context.Context, q harness.UsageQuery) (harness.UsageReport, error) {
	if r.p.UsageReport != nil {
		return r.p.UsageReport(ctx, r.bin(), q)
	}
	if r.p.Usage == nil {
		return harness.UsageReport{}, harness.ErrNoUsage
	}
	windows, err := r.p.Usage(ctx, r.bin())
	if err != nil {
		return harness.UsageReport{}, err
	}
	return harness.UsageReport{
		Windows:   windows,
		CheckedAt: time.Now().UTC(),
	}, nil
}

func (r rich) UsageHistory(p harness.Paths, from time.Time) []harness.UsageEvent {
	if r.p.History == nil {
		return nil
	}
	return r.p.History(p, from)
}

func (r rich) LatestVersion(ctx context.Context) string {
	if r.p.LatestVersion == nil {
		return ""
	}
	return r.p.LatestVersion(ctx)
}

func (r rich) Commands(p harness.Paths, dir string) (commands, skills []harness.Entry) {
	if r.p.Commands == nil {
		return nil, nil
	}
	return r.p.Commands(p, dir)
}

func (r rich) SkillDir(p harness.Paths) harness.SkillLocation {
	if r.p.SkillDir == nil {
		return harness.SkillLocation{}
	}
	return r.p.SkillDir(p)
}

func (r rich) ForgetStale(ctx context.Context) error {
	if r.p.ForgetStale == nil {
		return nil
	}
	return r.p.ForgetStale(ctx, r.bin())
}
