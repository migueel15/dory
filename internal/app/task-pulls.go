package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/domain/cycle"
	"github.com/migueel15/dory/internal/github"
)

type pullKey struct{ repo, ref string }

func pullNumberKey(repo string, n int64) pullKey {
	return pullKey{strings.ToLower(repo), fmt.Sprintf("#%d", n)}
}

func pullBranchKey(repo, branch string) pullKey {
	return pullKey{strings.ToLower(repo), "branch:" + branch}
}

func taskPullKey(repo string, t data.Task) (pullKey, bool) {
	if repo == "" {
		return pullKey{}, false
	}
	if t.PRNumber != nil {
		return pullNumberKey(repo, *t.PRNumber), true
	}
	if t.Branch != "" {
		return pullBranchKey(repo, t.Branch), true
	}
	return pullKey{}, false
}

type cachedPull struct {
	head     string
	finished string
	number   int
	state    string
	raw      string
	at       time.Time
}

func (a *Tasks) cachedPulls(ctx context.Context) (map[pullKey]cachedPull, error) {
	rows, err := a.Store.LocalDB().QueryContext(ctx, `SELECT repo, ref, COALESCE(number, 0), state, data, updated_at, finished_at,head_ref FROM task_pulls`)
	if err != nil {
		return nil, err
	}
	return scanCachedPulls(rows)
}

func (a *Tasks) cachedPullsFor(ctx context.Context, keys []pullKey) (map[pullKey]cachedPull, error) {
	if len(keys) == 0 {
		return map[pullKey]cachedPull{}, nil
	}
	wanted := make([][2]string, 0, len(keys))
	seen := map[pullKey]bool{}
	for _, k := range keys {
		if seen[k] {
			continue
		}
		seen[k] = true
		wanted = append(wanted, [2]string{k.repo, k.ref})
	}
	arg, err := json.Marshal(wanted)
	if err != nil {
		return nil, err
	}
	rows, err := a.Store.LocalDB().QueryContext(ctx, `SELECT repo, ref, COALESCE(number, 0), state, data, updated_at, finished_at, head_ref
		FROM task_pulls
		WHERE EXISTS (
			SELECT 1 FROM json_each(?) AS wanted
			WHERE task_pulls.repo = json_extract(wanted.value, '$[0]')
			AND task_pulls.ref = json_extract(wanted.value, '$[1]')
		)`, string(arg))
	if err != nil {
		return nil, err
	}
	return scanCachedPulls(rows)
}

func scanCachedPulls(rows *sql.Rows) (map[pullKey]cachedPull, error) {
	defer rows.Close()
	out := map[pullKey]cachedPull{}
	for rows.Next() {
		var k pullKey
		var p cachedPull
		var at string
		if err := rows.Scan(&k.repo, &k.ref, &p.number, &p.state, &p.raw, &at, &p.finished, &p.head); err != nil {
			return nil, err
		}
		parsed, err := time.Parse(time.RFC3339Nano, at)
		if err != nil {
			return nil, err
		}
		p.at = parsed
		out[k] = p
	}
	return out, rows.Err()
}

func (a *Tasks) ThreadPulls(ctx context.Context, threadIDs []string) ([]CardPull, error) {
	out := []CardPull{}
	if len(threadIDs) == 0 {
		return out, nil
	}
	links, err := a.Store.ThreadPulls().ListForThreads(ctx, threadIDs)
	if err != nil {
		return nil, err
	}
	if len(links) == 0 {
		return out, nil
	}
	repoIDs := make([]string, 0, len(links))
	seenRepo := map[string]bool{}
	for _, tp := range links {
		if !seenRepo[tp.RepositoryID] {
			seenRepo[tp.RepositoryID] = true
			repoIDs = append(repoIDs, tp.RepositoryID)
		}
	}
	names, err := a.repositoryNamesFor(ctx, repoIDs)
	if err != nil {
		return nil, err
	}
	type resolvedLink struct {
		tp   data.ThreadPull
		repo string
		key  pullKey
	}
	resolved := make([]resolvedLink, 0, len(links))
	keys := make([]pullKey, 0, len(links))
	for _, tp := range links {
		rName := names[tp.RepositoryID]
		if rName == "" {
			rName = tp.RepositoryID
		}
		key := pullNumberKey(rName, tp.Number)
		resolved = append(resolved, resolvedLink{tp: tp, repo: rName, key: key})
		keys = append(keys, key)
	}
	pulls, err := a.cachedPullsFor(ctx, keys)
	if err != nil {
		return nil, err
	}
	type prKey struct {
		repo   string
		number int
	}
	index := map[prKey]int{}
	for _, link := range resolved {
		tp, rName, key := link.tp, link.repo, link.key
		k := prKey{repo: key.repo, number: int(tp.Number)}
		if idx, ok := index[k]; ok {
			if !slices.Contains(out[idx].ThreadIDs, tp.ThreadID) {
				out[idx].ThreadIDs = append(out[idx].ThreadIDs, tp.ThreadID)
			}
			continue
		}
		cp := CardPull{
			Repo:         rName,
			RepositoryID: tp.RepositoryID,
			Number:       int(tp.Number),
			State:        "unknown",
			ThreadIDs:    []string{tp.ThreadID},
		}
		if p, ok := pulls[key]; ok {
			applyCachedPull(&cp, p)
		}
		index[k] = len(out)
		out = append(out, cp)
	}
	slices.SortStableFunc(out, func(x, y CardPull) int {
		if c := strings.Compare(strings.ToLower(x.Repo), strings.ToLower(y.Repo)); c != 0 {
			return c
		}
		if x.Number != y.Number {
			if x.Number < y.Number {
				return -1
			}
			return 1
		}
		return strings.Compare(x.RepositoryID, y.RepositoryID)
	})
	return out, nil
}

// applyCachedPull fills a card pull from the local PR cache and returns the
// cached full details when they are present.
func applyCachedPull(cp *CardPull, p cachedPull) *github.Pull {
	if p.state != "" {
		cp.State = p.state
	}
	if p.raw == "" || p.raw == "{}" {
		return nil
	}
	var full github.Pull
	if err := json.Unmarshal([]byte(p.raw), &full); err != nil {
		return nil
	}
	cp.Title = full.Title
	cp.URL = full.URL
	cp.CI = full.CI
	cp.CIPassed = full.CIPassed
	cp.CIPending = full.CIPending
	cp.CIFailed = full.CIFailed
	cp.Mergeable = full.Mergeable
	cp.ReviewDecision = full.ReviewDecision
	cp.ReviewRequests = full.ReviewRequests
	cp.UpdatedAt = full.UpdatedAt
	if full.Draft && cp.State == "open" {
		cp.State = "draft"
	}
	return &full
}

type TaskPullSource interface {
	Open(context.Context, bool) (*github.Overview, error)
	PullState(context.Context, string, *int64, string) (github.PullStatus, error)
}

type cachedPullStateSource interface {
	CachedPullState(repo string, number *int64, branch string) (github.PullStatus, bool)
}

const (
	taskPullLookups = 8
	taskPullTTL     = time.Hour
)

// RefreshPulls is called serially by the GitHub watcher. It commits a batch
// before reporting a change, so readers never see only one alias of a PR.
// more reports whether uncached tasks remain after this batch.
func (a *Tasks) RefreshPulls(ctx context.Context, source TaskPullSource) (changed, more bool, err error) {
	overview, err := source.Open(ctx, false)
	if err != nil {
		return false, false, err
	}
	existing, err := a.cachedPulls(ctx)
	if err != nil {
		return false, false, err
	}
	tasks, err := a.List(ctx, data.Filter{})
	if err != nil {
		return false, false, err
	}
	threadPulls, err := a.Store.ThreadPulls().ListAll(ctx, data.Filter{})
	if err != nil {
		return false, false, err
	}
	names, err := a.repositoryNames(ctx)
	if err != nil {
		return false, false, err
	}
	now := time.Now().UTC()
	updates := map[pullKey]cachedPull{}
	for _, p := range overview.Pulls {
		raw, err := json.Marshal(p)
		if err != nil {
			return false, false, err
		}
		info := cachedPull{head: p.HeadRef, number: p.Number, state: "open", raw: string(raw), at: now}
		if p.Draft {
			info.state = "draft"
		}
		updates[pullNumberKey(p.Repo, int64(p.Number))] = info
		if p.HeadRef != "" {
			key := pullBranchKey(p.Repo, p.HeadRef)
			if updates[key].number < p.Number {
				updates[key] = info
			}
		}
	}

	type pullTarget struct {
		key    pullKey
		repo   string
		number *int64
		branch string
	}
	var targets []pullTarget
	added := map[pullKey]bool{}
	threads, err := a.Store.Threads().ListAll(ctx, data.Filter{IncludeArchived: true})
	if err != nil {
		return false, false, err
	}
	starts := map[string]*string{}
	for _, th := range threads {
		starts[th.ID] = th.CycleStartedAt
	}
	for _, tp := range threadPulls {
		if !cycle.Current(starts[tp.ThreadID], tp.CreatedAt, "") {
			continue
		}
		repo := names[tp.RepositoryID]
		if repo == "" || tp.Number <= 0 {
			continue
		}
		n := tp.Number
		key := pullNumberKey(repo, n)
		if added[key] {
			continue
		}
		added[key] = true
		targets = append(targets, pullTarget{key: key, repo: repo, number: &n})
	}
	for _, t := range tasks {
		repo := taskRepo(t, names)
		key, ok := taskPullKey(repo, t)
		if !ok || added[key] {
			continue
		}
		added[key] = true
		targets = append(targets, pullTarget{key: key, repo: repo, number: t.PRNumber, branch: t.Branch})
	}

	recordResolved := func(target pullTarget, ref github.PullStatus) {
		info := cachedPull{number: ref.Number, state: ref.State, finished: ref.FinishedAt, raw: "{}", at: now}
		updates[target.key] = info
		if ref.Number != 0 {
			numKey := pullNumberKey(target.repo, int64(ref.Number))
			if updates[numKey].number == 0 {
				updates[numKey] = info
			}
		}
	}

	// Seed task_pulls from in-memory states already fetched by pollRepo
	// (state=all&per_page=30) without spending individual lookup quota.
	if cached, ok := source.(cachedPullStateSource); ok {
		for _, target := range targets {
			if updates[target.key].number != 0 {
				continue
			}
			p := existing[target.key]
			if p.state == "merged" && p.finished != "" {
				continue
			}
			if ref, ok := cached.CachedPullState(target.repo, target.number, target.branch); ok && ref.Number != 0 {
				recordResolved(target, ref)
			}
		}
	}

	// Rotate even when a lookup fails so inaccessible repositories cannot
	// starve later tasks. Successful misses are also cached for an hour.
	if len(targets) > 0 {
		start := a.pullCursor % len(targets)
		next := start
		remaining := taskPullLookups
		succeeded := 0
		scanned := 0
		for ; scanned < len(targets) && remaining > 0; scanned++ {
			target := targets[next]
			next = (next + 1) % len(targets)
			if updates[target.key].number != 0 {
				continue
			}
			p := existing[target.key]
			if (p.state == "merged" || p.state == "closed") && p.finished != "" {
				continue
			}
			// An open PR disappearing from the overview loses its known
			// status. Wait for the first overview if it is still loading.
			missing := p.raw != "" && p.raw != "{}" && !overview.Refreshing
			if !missing && now.Sub(p.at) < taskPullTTL {
				continue
			}
			remaining--
			ref, err := source.PullState(ctx, target.repo, target.number, target.branch)
			if err != nil {
				log.Printf("app: refresh pull %s %s: %v", target.key.repo, target.key.ref, err)
				continue
			}
			succeeded++
			recordResolved(target, ref)
		}
		a.pullCursor = next
		more = remaining == 0 && scanned < len(targets) && succeeded > 0
	}

	if len(updates) == 0 {
		return false, more, nil
	}
	changed, err = a.savePulls(ctx, updates, existing)
	return changed, more, err
}

// RecordPullState updates the local pull request cache immediately after a
// local GitHub action (such as merge or close), updating both the #number key
// and any branch alias pointing to the same pull request.
func (a *Tasks) RecordPullState(ctx context.Context, repo string, number int, state string) error {
	if repo == "" || number <= 0 || state == "" {
		return nil
	}
	now := time.Now().UTC()
	repoKey := strings.ToLower(repo)
	existing, err := a.cachedPulls(ctx)
	if err != nil {
		return err
	}
	finished := ""
	if state == "merged" || state == "closed" {
		finished = now.Format(time.RFC3339Nano)
	}
	updates := map[pullKey]cachedPull{
		pullNumberKey(repo, int64(number)): {number: number, state: state, finished: finished, raw: "{}", at: now},
	}
	for k, p := range existing {
		if k.repo == repoKey && p.number == number {
			updates[k] = cachedPull{number: number, state: state, finished: finished, raw: "{}", at: now}
		}
	}
	_, err = a.savePulls(ctx, updates, existing)
	return err
}

func (a *Tasks) savePulls(ctx context.Context, updates, existing map[pullKey]cachedPull) (bool, error) {
	tx, err := a.Store.LocalDB().BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	changed := false
	seenFinished := map[pullNumberRef]bool{}
	var finished []pullNumberRef
	for k, p := range updates {
		old := existing[k]
		// A stale overview must never undo a confirmed merge.
		if old.number == p.number && old.state == "merged" && p.state != "merged" {
			continue
		}
		if p.number > 0 && (p.state == "merged" || p.state == "closed") && old.state != p.state {
			ref := pullNumberRef{repo: k.repo, number: p.number}
			if !seenFinished[ref] {
				seenFinished[ref] = true
				finished = append(finished, ref)
			}
		}
		if old.number != p.number || old.state != p.state || old.raw != p.raw && p.number != 0 {
			changed = true
		}
		// Limit timestamp-only writes to keep the cache fresh on disk.
		if old.number == p.number && old.state == p.state && old.raw == p.raw && old.finished == p.finished && p.at.Sub(old.at) < taskPullTTL/2 && old.head == p.head {
			continue
		}
		var details github.Pull
		if err := json.Unmarshal([]byte(p.raw), &details); err != nil {
			return false, err
		}
		reviews, err := json.Marshal(details.ReviewRequests)
		if err != nil {
			return false, err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO task_pulls
			(repo, ref, number, state, draft, ci, review_decision, review_requests, data, updated_at, finished_at, head_ref)
			VALUES (?, ?, NULLIF(?, 0), ?, ?, ?, ?, COALESCE(NULLIF(?, 'null'), '[]'), ?, ?, ?, ?)
			ON CONFLICT (repo, ref) DO UPDATE SET number=excluded.number, state=excluded.state,
			draft=excluded.draft, ci=excluded.ci, review_decision=excluded.review_decision,
			review_requests=excluded.review_requests, data=excluded.data, updated_at=excluded.updated_at,
			finished_at=excluded.finished_at, head_ref=excluded.head_ref
			WHERE task_pulls.number IS NOT excluded.number OR task_pulls.state != 'merged' OR excluded.state = 'merged'`,
			k.repo, k.ref, p.number, p.state, p.state == "draft", details.CI, details.ReviewDecision,
			string(reviews), p.raw, p.at.Format(time.RFC3339Nano), p.finished, details.HeadRef)
		if err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	if len(finished) > 0 {
		a.reconcileFinishedPulls(ctx, finished)
	}
	return changed, nil
}

func (a *Tasks) repoName(ctx context.Context, t data.Task) (string, error) {
	if t.RepositoryID == nil {
		return "", nil
	}
	r, err := a.Store.Repositories().Get(ctx, *t.RepositoryID)
	if errors.Is(err, data.ErrNotFound) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	name, _ := github.ParseRemote(r.RemoteURL)
	return name, nil
}
