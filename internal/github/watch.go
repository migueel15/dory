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
		SHA string `json:"sha"`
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

// Watch polls pull requests and issues with conditional requests. It
// publishes each repository on its first successful load and on changes.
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
	repos := unique(all)
	c.mu.Lock()
	for repo := range c.lastWatchFetch {
		if _, followed := repos[repo]; !followed {
			delete(c.lastWatchFetch, repo)
		}
	}
	c.mu.Unlock()

	notify := false
	for repo, project := range repos {
		pullsChanged, wait, err := c.pollRepo(ctx, repo)
		backoff = max(backoff, wait)
		if err != nil {
			log.Printf("github: watch %s: %v", repo, err)
			if wait > 0 {
				break
			}
			continue
		}
		issuesChanged, wait, err := c.pollRepoIssues(ctx, repo)
		backoff = max(backoff, wait)
		if err != nil {
			log.Printf("github: watch issues %s: %v", repo, err)
		}

		// REST has already saved the ETags. Keep the overview pending until
		// GraphQL succeeds, even if the next polls both return 304.
		c.mu.Lock()
		prev, loaded := c.byRepo[repo]
		if !loaded || pullsChanged || issuesChanged {
			delete(c.lastWatchFetch, repo)
		}
		// Deliveries of the relay mark repositories stale; refresh them right
		// away so PR state, reviews, conflicts and CI update immediately.
		fromRelay := false
		if key := strings.ToLower(repo); c.stale[key] {
			delete(c.stale, key)
			delete(c.lastWatchFetch, repo)
			fromRelay = true
		}
		lastFetch := c.lastWatchFetch[repo]
		visible := time.Since(c.beat) < beatTTL
		c.mu.Unlock()
		if wait > 0 {
			break
		}
		// CI can change without bumping a pull request's updated_at.
		// Also rediscover retries and delayed starts after an idle result.
		ttl := cacheTTL
		if visible || hasPendingCI(prev.pulls) {
			ttl = hotTTL
		}
		if !lastFetch.IsZero() && (len(prev.pulls) == 0 || time.Since(lastFetch) < ttl) {
			continue
		}
		data, err := c.fetchRepo(ctx, repo, project)
		if err != nil {
			log.Printf("github: watch overview %s: %v", repo, err)
			continue
		}
		c.mu.Lock()
		ciChanged := c.storeRepo(repo, data)
		c.lastWatchFetch[repo] = time.Now()
		if c.fetched.IsZero() {
			c.fetched = c.lastWatchFetch[repo]
		}
		c.mu.Unlock()
		if fromRelay || lastFetch.IsZero() || ciChanged {
			notify = true
		}
	}
	// Open can observe the last check before us. Publish that snapshot even
	// if every REST poll returned 304 and no further checks are pending.
	c.mu.Lock()
	notify = notify || c.ciChanged
	c.ciChanged = false
	c.mu.Unlock()
	if notify {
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
	var b strings.Builder
	for _, p := range pulls {
		fmt.Fprintf(&b, "%d:%s:%s:%d/%d/%d;", p.Number, p.ciRef, p.CI, p.CIPassed, p.CIFailed, p.CIPending)
	}
	return b.String()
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
		next.print[p.Number] = state + "@" + p.UpdatedAt + "@" + p.Head.SHA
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
