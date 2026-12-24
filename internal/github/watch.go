package github

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"time"
)

const (
	// watchFast applies while a client shows branches or pull requests.
	watchFast = 5 * time.Second
	// watchSlow uses conditional ETag requests (304 costs no quota), keeping
	// external changes within ~10 seconds without burning rate limit.
	watchSlow = 10 * time.Second
	// beatTTL is how long a heartbeat keeps the fast pace.
	beatTTL = 45 * time.Second
)

type watchEntry struct {
	etag string
	// print is the last seen state of each listed pull request.
	print map[int]string
}

type watchedPull struct {
	Number    int     `json:"number"`
	State     string  `json:"state"`
	Draft     bool    `json:"draft"`
	ClosedAt  string  `json:"closed_at"`
	MergedAt  *string `json:"merged_at"`
	UpdatedAt string  `json:"updated_at"`
	Head      struct {
		Ref string `json:"ref"`
	} `json:"head"`
}

// Beat keeps the fast pace while a client shows branches or pull requests.
func (c *Client) Beat() {
	c.mu.Lock()
	c.beat = time.Now()
	c.mu.Unlock()
	c.Kick()
}

// Kick asks the watcher to check now, after an action from Dory.
func (c *Client) Kick() {
	select {
	case c.kick <- struct{}{}:
	default:
	}
}

// Watch polls the recently updated pull requests of every followed
// repository with one conditional request each. An unchanged list answers 304
// and costs no quota. When a pull request changes, it refreshes the caches
// and calls changed so clients refetch at once.
func (c *Client) Watch(ctx context.Context, changed func()) {
	var wait time.Duration
	for {
		select {
		case <-ctx.Done():
			return
		case <-c.kick:
		case <-time.After(wait):
		}
		backoff := c.watchOnce(ctx, changed)
		c.mu.Lock()
		wait = watchSlow
		if time.Since(c.beat) < beatTTL {
			wait = watchFast
		}
		c.mu.Unlock()
		wait = max(wait, backoff)
	}
}

func (c *Client) watchOnce(ctx context.Context, changed func()) time.Duration {
	// The token may be set later from the settings: keep waiting for it.
	if !c.Configured(ctx) {
		return 0
	}
	all, err := c.repos(ctx)
	if err != nil {
		return 0
	}
	var backoff time.Duration
	dirty := map[string]string{}
	repos := unique(all)
	for repo, project := range repos {
		ok, wait, err := c.pollRepo(ctx, repo)
		backoff = max(backoff, wait)
		if err != nil {
			log.Printf("github: watch %s: %v", repo, err)
			if wait > 0 {
				break
			}
			continue
		}
		if ok {
			dirty[repo] = project
		}
		if issOK, issWait, issErr := c.pollRepoIssues(ctx, repo); issErr != nil {
			log.Printf("github: watch issues %s: %v", repo, issErr)
			backoff = max(backoff, issWait)
			if issWait > 0 {
				break
			}
		} else {
			backoff = max(backoff, issWait)
			if issOK {
				dirty[repo] = project
			}
		}
	}
	// Deliveries of the relay mark repositories stale; refresh them at most
	// once per hotTTL.
	c.mu.Lock()
	for repo, project := range repos {
		if key := strings.ToLower(repo); c.stale[key] && time.Since(c.ciChecked[repo]) >= hotTTL {
			delete(c.stale, key)
			dirty[repo] = project
		}
	}
	c.mu.Unlock()
	notified := len(dirty) > 0
	for repo, project := range dirty {
		if data, err := c.fetchRepo(ctx, repo, project); err == nil {
			c.mu.Lock()
			c.byRepo[repo] = data
			c.ciChecked[repo] = time.Now()
			if c.fetched.IsZero() {
				c.fetched = time.Now()
			}
			c.mu.Unlock()
		}
	}
	// Refresh repos with pending CI checks even when pollRepo returns 304,
	// because GitHub Actions updates do not bump a pull request's updated_at.
	for repo, project := range repos {
		if _, already := dirty[repo]; already {
			continue
		}
		c.mu.Lock()
		prev := c.byRepo[repo]
		lastCheck := c.ciChecked[repo]
		c.mu.Unlock()
		if !hasPendingCI(prev.pulls) || time.Since(lastCheck) < hotTTL {
			continue
		}
		if data, err := c.fetchRepo(ctx, repo, project); err == nil {
			c.mu.Lock()
			c.byRepo[repo] = data
			c.ciChecked[repo] = time.Now()
			c.mu.Unlock()
			if ciFingerprint(prev.pulls) != ciFingerprint(data.pulls) {
				notified = true
			}
		}
	}
	// Run one initial sync after the first poll pass so tasks whose PR was
	// merged or closed while Dory was offline reconcile immediately.
	c.mu.Lock()
	firstSync := !c.initialSynced && len(repos) > 0
	if firstSync {
		c.initialSynced = true
	}
	c.mu.Unlock()
	if firstSync {
		for repo, project := range repos {
			if _, already := dirty[repo]; already {
				continue
			}
			c.mu.Lock()
			_, loaded := c.byRepo[repo]
			c.mu.Unlock()
			if loaded {
				continue
			}
			if data, err := c.fetchRepo(ctx, repo, project); err == nil {
				c.mu.Lock()
				c.byRepo[repo] = data
				c.ciChecked[repo] = time.Now()
				if c.fetched.IsZero() {
					c.fetched = time.Now()
				}
				c.mu.Unlock()
			}
		}
	}
	if notified || firstSync {
		changed()
	}
	return backoff
}

func hasPendingCI(pulls []Pull) bool {
	for _, p := range pulls {
		if p.CIPending > 0 || p.CI == "PENDING" || p.CI == "EXPECTED" {
			return true
		}
	}
	return false
}

func ciFingerprint(pulls []Pull) string {
	var b string
	for _, p := range pulls {
		b += fmt.Sprintf("%d:%s:%d/%d/%d;", p.Number, p.CI, p.CIPassed, p.CIFailed, p.CIPending)
	}
	return b
}

// pollRepo reports whether any listed pull request changed since the last
// poll. The first poll of a repository only records the list.
func (c *Client) pollRepo(ctx context.Context, repo string) (bool, time.Duration, error) {
	c.mu.Lock()
	prev, seen := c.watched[repo]
	c.mu.Unlock()
	path := "/repos/" + repo + "/pulls?state=all&sort=updated&direction=desc&per_page=30"
	r, err := c.getTagged(ctx, path, "application/vnd.github+json", prev.etag)
	if err != nil || r.notModified {
		return false, r.retryAfter, err
	}
	var pulls []watchedPull
	if err := json.Unmarshal(r.body, &pulls); err != nil {
		return false, 0, err
	}
	next := watchEntry{etag: r.etag, print: map[int]string{}}
	diff := false
	for _, p := range pulls {
		state := finalState(p.State, p.Draft, p.MergedAt != nil)
		next.print[p.Number] = state + "@" + p.UpdatedAt
		if prev.print[p.Number] != next.print[p.Number] {
			diff = true
			storeState(repo, p, state)
		}
	}
	c.mu.Lock()
	c.watched[repo] = next
	c.mu.Unlock()
	return seen && diff, 0, nil
}

type watchedIssue struct {
	Number      int       `json:"number"`
	State       string    `json:"state"`
	UpdatedAt   string    `json:"updated_at"`
	PullRequest *struct{} `json:"pull_request"`
}

// pollRepoIssues reports whether any issue (excluding PRs) changed since the
// last poll using conditional ETag requests (304 Not Modified costs no quota).
func (c *Client) pollRepoIssues(ctx context.Context, repo string) (bool, time.Duration, error) {
	key := "issues:" + repo
	c.mu.Lock()
	prev, seen := c.watched[key]
	c.mu.Unlock()
	path := "/repos/" + repo + "/issues?state=all&sort=updated&direction=desc&per_page=30"
	r, err := c.getTagged(ctx, path, "application/vnd.github+json", prev.etag)
	if err != nil || r.notModified {
		return false, r.retryAfter, err
	}
	var issues []watchedIssue
	if err := json.Unmarshal(r.body, &issues); err != nil {
		return false, 0, err
	}
	next := watchEntry{etag: r.etag, print: map[int]string{}}
	diff := false
	for _, iss := range issues {
		if iss.PullRequest != nil {
			continue
		}
		next.print[iss.Number] = iss.State + "@" + iss.UpdatedAt
		if prev.print[iss.Number] != next.print[iss.Number] {
			diff = true
		}
	}
	c.mu.Lock()
	c.watched[key] = next
	c.mu.Unlock()
	return seen && diff, 0, nil
}

// storeState updates the PullState cache by number and by head branch, so a
// task linked either way sees the change. The newest pull request of a
// branch comes first in the list, so an older one never overwrites it.
func storeState(repo string, p watchedPull, state string) {
	now := time.Now()
	ref := PullStatus{Number: p.Number, State: state, FinishedAt: p.ClosedAt}
	if p.MergedAt != nil {
		ref.FinishedAt = *p.MergedAt
	}
	states.Store(fmt.Sprintf("%s#%d", repo, p.Number), stateEntry{ref, now})
	if p.Head.Ref == "" {
		return
	}
	key := repo + "#" + p.Head.Ref
	if e, ok := states.Load(key); ok && e.(stateEntry).ref.Number > p.Number {
		return
	}
	states.Store(key, stateEntry{ref, now})
}
