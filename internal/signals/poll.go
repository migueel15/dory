package signals

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	maxSeen  = 1500
	maxCache = 500
)

type cached struct {
	etag string
	body []byte
}

// get reads the API with ETags: an unchanged answer is served from memory, so
// a failed Sink can process it again at no cost.
func (s *Service) get(ctx context.Context, path string, out any) error {
	s.mu.Lock()
	prev := s.cache[path]
	s.mu.Unlock()
	r, err := s.opts.GitHub.Read(ctx, path, prev.etag)
	if err != nil {
		if r.RetryAfter > 0 {
			return &limited{wait: r.RetryAfter, err: err}
		}
		return err
	}
	body := r.Body
	if r.NotModified {
		body = prev.body
	} else {
		s.mu.Lock()
		if len(s.cache) >= maxCache {
			clear(s.cache)
		}
		s.cache[path] = cached{r.ETag, body}
		s.mu.Unlock()
	}
	return json.Unmarshal(body, out)
}

type limited struct {
	wait time.Duration
	err  error
}

func (l *limited) Error() string { return l.err.Error() }
func (l *limited) Unwrap() error { return l.err }

// cycle declares the interests and polls what is due.
func (s *Service) cycle(ctx context.Context) error {
	s.run.Lock()
	defer s.run.Unlock()
	if s.opts.Interests == nil {
		return nil
	}
	interests, err := s.opts.Interests(ctx)
	if err != nil {
		return err
	}
	list := s.webhooks(ctx)
	s.declare(ctx, interests, list)
	if !s.opts.Poll || s.opts.GitHub == nil || !s.opts.GitHub.Configured(ctx) {
		return nil
	}
	now := s.now()
	if now.Before(s.blocked) {
		return fmt.Errorf("signals: waiting for the GitHub rate limit until %s", s.blocked.Format(time.TimeOnly))
	}
	s.mu.Lock()
	force := s.force
	s.force = false
	s.mu.Unlock()

	byRepo := map[string][]Interest{}
	for _, i := range interests {
		if i.Repo != "" {
			repo := strings.ToLower(i.Repo)
			byRepo[repo] = append(byRepo[repo], i)
		}
	}
	s.prune(byRepo)
	var first error
	synced := false
	for repo, own := range byRepo {
		healthy := s.relayed(ctx, list, repo)
		interval := pollIdle
		if healthy {
			interval = pollRelayed
		}
		// Read marked commits first. A slow or broken issue/review feed
		// must not suppress a CI webhook or consume its wake-up.
		feedDue := force || now.Sub(s.feeds[repo]) >= interval
		var err error
		var l *limited
		ran := false
		if feedDue {
			err = s.discover(ctx, repo, own)
		}
		if !asLimited(err, &l) {
			var ciErr error
			ran, ciErr = s.pollCI(ctx, repo, own, healthy, force)
			err = errors.Join(err, ciErr)
		}
		if feedDue && !asLimited(err, &l) {
			s.feeds[repo], ran = now, true
			err = errors.Join(err, s.pollFeeds(ctx, repo, own))
		}
		s.mu.Lock()
		if err != nil {
			s.syncErr[repo] = err.Error()
		} else if ran {
			delete(s.syncErr, repo)
			s.lastSync[repo], synced = now.UTC(), true
		}
		s.mu.Unlock()
		if err == nil {
			continue
		}
		if first == nil {
			first = err
		}
		if asLimited(err, &l) {
			s.backoff = min(max(s.backoff*2, l.wait), max(maxBackoff, l.wait))
			s.blocked = now.Add(s.backoff)
			return first
		}
		log.Printf("signals: %s: %v", repo, err)
	}
	if first == nil {
		s.backoff = 0
	}
	if synced && force {
		s.notify()
	}
	return first
}

// wants reports whether some interest asked for this event, ignoring events
// older than the interest.
func wants(interests []Interest, e Event) bool {
	return slices.ContainsFunc(interests, func(i Interest) bool {
		return hasType(i, e.Type) &&
			(i.Number == 0 || e.Number == 0 || i.Number == e.Number) &&
			(i.Branch == "" || e.Branch == "" || i.Branch == e.Branch) &&
			!e.OccurredAt.Before(i.Since.Truncate(time.Second))
	})
}

func hasType(i Interest, types ...string) bool {
	return len(i.Types) == 0 || slices.ContainsFunc(types, func(t string) bool { return slices.Contains(i.Types, t) })
}

func wantsType(interests []Interest, types ...string) bool {
	return slices.ContainsFunc(interests, func(i Interest) bool { return hasType(i, types...) })
}

// Include events after activation even if they arrived before the first
// read. Without an activation time, the first page only primes the cursor.
func (s *Service) feed(ctx context.Context, key string, interests []Interest, events []Event) error {
	raw, primed, err := s.load(ctx, "seen:"+key)
	if err != nil {
		return err
	}
	var seen []string
	_ = json.Unmarshal([]byte(raw), &seen)
	known := make(map[string]bool, len(seen))
	for _, id := range seen {
		known[id] = true
	}
	slices.SortStableFunc(events, func(a, b Event) int { return a.OccurredAt.Compare(b.OccurredAt) })
	if !primed {
		interests = slices.DeleteFunc(slices.Clone(interests), func(i Interest) bool { return i.Since.IsZero() })
	}
	added := false
	for _, e := range events {
		if known[e.ID] {
			continue
		}
		if wants(interests, e) {
			e.Via = ViaPoll
			if err := s.emit(ctx, e); err != nil {
				return err
			}
		}
		known[e.ID], added = true, true
		seen = append(seen, e.ID)
	}
	if !added && primed {
		return nil
	}
	if len(seen) > maxSeen {
		seen = seen[len(seen)-maxSeen:]
	}
	out, err := json.Marshal(append([]string{}, seen...))
	if err != nil {
		return err
	}
	return s.save(ctx, "seen:"+key, string(out))
}

// moved emits an event when the commit of a branch or pull request changes.
// An unknown one is only recorded.
func (s *Service) moved(ctx context.Context, key string, interests []Interest, heads map[string]string, event func(name, sha string) Event) error {
	raw, _, err := s.load(ctx, "heads:"+key)
	if err != nil {
		return err
	}
	prev := map[string]string{}
	_ = json.Unmarshal([]byte(raw), &prev)
	changed := false
	for name, sha := range heads {
		if old, ok := prev[name]; ok && old != sha {
			if e := event(name, sha); wants(interests, e) {
				e.Via = ViaPoll
				if err := s.emit(ctx, e); err != nil {
					return err
				}
			}
		}
		changed = changed || prev[name] != sha
		prev[name] = sha
	}
	if !changed {
		return nil
	}
	out, err := json.Marshal(prev)
	if err != nil {
		return err
	}
	return s.save(ctx, "heads:"+key, string(out))
}

func numberOf(u string) int {
	n, _ := strconv.Atoi(u[strings.LastIndex(u, "/")+1:])
	return n
}

// pollFeeds covers the events the API keeps.
func (s *Service) pollFeeds(ctx context.Context, repo string, own []Interest) error {
	path := "/repos/" + repo
	if wantsType(own, IssueOpened) {
		var items []ghItem
		if err := s.get(ctx, path+"/issues?state=all&sort=created&direction=desc&per_page=30", &items); err != nil {
			return err
		}
		events := []Event{}
		for _, it := range items {
			if it.PullRequest == nil {
				events = append(events, itemEvent(IssueOpened, repo, it, "", it.User.Login, it.CreatedAt))
			}
		}
		if err := s.feed(ctx, repo+":issues", own, events); err != nil {
			return err
		}
	}
	if wantsType(own, IssueClosed, IssueReopened, IssueLabeled, PullLabeled, PullReady) {
		if err := s.pollHistory(ctx, repo, own); err != nil {
			return err
		}
	}
	var pulls []ghItem
	reviews := wantsType(own, ReviewSubmitted)
	if reviews || wantsType(own, PullOpened, PullUpdated, PullClosed, PullMerged) {
		if err := s.get(ctx, path+"/pulls?state=all&sort=updated&direction=desc&per_page=30", &pulls); err != nil {
			return err
		}
		events, heads, items := []Event{}, map[string]string{}, map[string]ghItem{}
		for _, p := range pulls {
			events = append(events, itemEvent(PullOpened, repo, p, "", p.User.Login, p.CreatedAt))
			switch {
			case p.MergedAt != nil:
				events = append(events, itemEvent(PullMerged, repo, p, "", "", *p.MergedAt))
			case p.ClosedAt != nil && p.State == "closed":
				events = append(events, itemEvent(PullClosed, repo, p, "", "", *p.ClosedAt))
			}
			key := strconv.Itoa(p.Number)
			heads[key], items[key] = p.Head.SHA, p
		}
		if err := s.feed(ctx, repo+":pulls", own, events); err != nil {
			return err
		}
		err := s.moved(ctx, repo+":pulls", own, heads, func(name, _ string) Event {
			p := items[name]
			return itemEvent(PullUpdated, repo, p, "", "", p.UpdatedAt)
		})
		if err != nil {
			return err
		}
	}
	if reviews {
		if err := s.pollReviews(ctx, repo, own, pulls); err != nil {
			return err
		}
	}
	if wantsType(own, CommentCreated) {
		for _, c := range []struct{ kind, path string }{{"comment", "/issues/comments"}, {"review_comment", "/pulls/comments"}} {
			var comments []ghComment
			if err := s.get(ctx, path+c.path+"?sort=created&direction=desc&per_page=50", &comments); err != nil {
				return err
			}
			events := []Event{}
			for _, m := range comments {
				number := numberOf(m.IssueURL)
				if c.kind == "review_comment" {
					number = numberOf(m.PullURL)
				}
				events = append(events, commentEvent(c.kind, repo, number, m))
			}
			if err := s.feed(ctx, repo+":"+c.kind, own, events); err != nil {
				return err
			}
		}
	}
	if wantsType(own, Push) {
		if err := s.pollPushes(ctx, repo, own); err != nil {
			return err
		}
	}
	if wantsType(own, WorkflowFinished, JobFinished) {
		return s.pollRuns(ctx, repo, own)
	}
	return nil
}

// pollHistory reads the issue events of the repository, pull requests included.
func (s *Service) pollHistory(ctx context.Context, repo string, own []Interest) error {
	var list []struct {
		Event     string    `json:"event"`
		CreatedAt time.Time `json:"created_at"`
		Actor     ghUser    `json:"actor"`
		Label     ghLabel   `json:"label"`
		Issue     ghItem    `json:"issue"`
	}
	if err := s.get(ctx, "/repos/"+repo+"/issues/events?per_page=50", &list); err != nil {
		return err
	}
	events := []Event{}
	for _, h := range list {
		pull := h.Issue.PullRequest != nil
		typ, at := "", h.CreatedAt
		switch {
		case h.Event == "closed" && !pull:
			typ = IssueClosed
			if c := h.Issue.ClosedAt; c != nil && c.Sub(at).Abs() < 5*time.Second {
				at = *c
			}
		case h.Event == "reopened" && !pull:
			typ = IssueReopened
		case h.Event == "labeled" && !pull:
			typ = IssueLabeled
		case h.Event == "labeled":
			typ = PullLabeled
		case h.Event == "ready_for_review" && pull:
			typ = PullReady
		}
		if typ != "" {
			events = append(events, itemEvent(typ, repo, h.Issue, h.Label.Name, h.Actor.Login, at))
		}
	}
	return s.feed(ctx, repo+":history", own, events)
}

// pollReviews reads the reviews of the pull requests of interest, or of the
// recently updated ones.
func (s *Service) pollReviews(ctx context.Context, repo string, own []Interest, pulls []ghItem) error {
	numbers := []int{}
	all := false
	for _, i := range own {
		switch {
		case !hasType(i, ReviewSubmitted):
		case i.Number > 0:
			numbers = append(numbers, i.Number)
		default:
			all = true
		}
	}
	if all {
		for _, p := range pulls {
			if p.State == "open" && len(numbers) < 20 {
				numbers = append(numbers, p.Number)
			}
		}
	}
	slices.Sort(numbers)
	for _, n := range slices.Compact(numbers) {
		var reviews []ghComment
		if err := s.get(ctx, fmt.Sprintf("/repos/%s/pulls/%d/reviews?per_page=100", repo, n), &reviews); err != nil {
			return err
		}
		events := []Event{}
		for _, r := range reviews {
			if r.State != "PENDING" && r.State != "DISMISSED" {
				events = append(events, reviewEvent(repo, n, r))
			}
		}
		if err := s.feed(ctx, fmt.Sprintf("%s:reviews:%d", repo, n), own, events); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) pollPushes(ctx context.Context, repo string, own []Interest) error {
	type branch struct {
		Name   string `json:"name"`
		Commit ghRef  `json:"commit"`
	}
	heads, all := map[string]string{}, false
	for _, i := range own {
		switch {
		case !hasType(i, Push):
		case i.Branch == "":
			all = true
		default:
			var b branch
			if err := s.get(ctx, "/repos/"+repo+"/branches/"+url.PathEscape(i.Branch), &b); err != nil {
				log.Printf("signals: branch of %s: %v", repo, err)
				continue
			}
			heads[i.Branch] = b.Commit.SHA
		}
	}
	if all {
		var list []branch
		if err := s.get(ctx, "/repos/"+repo+"/branches?per_page=100", &list); err != nil {
			return err
		}
		for _, b := range list {
			heads[b.Name] = b.Commit.SHA
		}
	}
	return s.moved(ctx, repo+":branches", own, heads, func(name, sha string) Event {
		return pushEvent(repo, name, sha, s.now())
	})
}

func (s *Service) pollRuns(ctx context.Context, repo string, own []Interest) error {
	var list struct {
		Runs []ghRun `json:"workflow_runs"`
	}
	if err := s.get(ctx, "/repos/"+repo+"/actions/runs?status=completed&per_page=30", &list); err != nil {
		return err
	}
	events := []Event{}
	for _, r := range list.Runs {
		if r.Status != "completed" || r.Conclusion == "" {
			continue
		}
		events = append(events, runEvent(WorkflowFinished, repo, r))
	}
	if err := s.feed(ctx, repo+":runs", own, events); err != nil {
		return err
	}
	if !wantsType(own, JobFinished) {
		return nil
	}
	events = []Event{}
	for _, r := range list.Runs[:min(len(list.Runs), 10)] {
		var jobs struct {
			Jobs []ghRun `json:"jobs"`
		}
		path := fmt.Sprintf("/repos/%s/actions/runs/%d/attempts/%d/jobs?per_page=100", repo, r.ID, max(r.RunAttempt, 1))
		if err := s.get(ctx, path, &jobs); err != nil {
			return err
		}
		for _, j := range jobs.Jobs {
			if j.Status == "completed" {
				j.PullRequests = r.PullRequests
				events = append(events, runEvent(JobFinished, repo, j))
			}
		}
	}
	return s.feed(ctx, repo+":jobs", own, events)
}
