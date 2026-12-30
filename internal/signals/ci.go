package signals

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"time"
)

const maxFailed = 20

func asLimited(err error, l **limited) bool { return errors.As(err, l) }

// target is a pull request or branch whose CI somebody waits for.
type target struct {
	repo   string
	number int
	branch string // only for branch targets
	// wide targets come from a repository wide interest: old results are not
	// news to it.
	wide bool

	// Last reading.
	head    string // branch name of the commit
	sha     string
	running bool
	next    time.Time // zero means now
	marks   int       // deliveries seen, to not lose one during a reading
	// Recheck promptly if the API lags behind a completion webhook.
	retryUntil time.Time
	// A webhook may announce an attempt before Actions lists it.
	expectedSHA string
	expected    map[int64]int
	emitted     string
}

func (t *target) key() string {
	if t.number > 0 {
		return fmt.Sprintf("%s#%d", t.repo, t.number)
	}
	return t.repo + "@" + t.branch
}

func (t *target) label() string {
	if t.number > 0 {
		return fmt.Sprintf("#%d", t.number)
	}
	return "@" + t.branch
}

// mark schedules a reading of the targets a delivery talks about.
func (s *Service) mark(repo string, h ciHint) {
	s.mu.Lock()
	marked := false
	for _, t := range s.targets {
		if t.repo != repo {
			continue
		}
		branch := t.head
		if t.number == 0 {
			branch = t.branch
		}
		if t.sha == "" || t.sha == h.sha || t.number > 0 && slices.Contains(h.numbers, t.number) ||
			branch != "" && slices.Contains(h.branches, branch) {
			t.next, marked = time.Time{}, true
			t.marks++
			if h.runID != 0 && h.sha != "" && (t.sha == "" || t.sha == h.sha) {
				if h.sha != t.expectedSHA {
					t.expectedSHA, t.expected = h.sha, map[int64]int{}
				}
				t.expected[h.runID] = max(t.expected[h.runID], h.attempt, 1)
			}
			if h.completed {
				t.retryUntil = s.now().Add(pollRunning)
			}
		}
	}
	s.mu.Unlock()
	if marked {
		s.kick()
	}
}

// prune drops the targets nobody waits for.
func (s *Service) prune(byRepo map[string][]Interest) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, t := range s.targets {
		if !slices.ContainsFunc(byRepo[t.repo], func(i Interest) bool {
			return hasType(i, CIFinished, CheckFinished, StatusChanged) && (t.wide && i.Number == 0 && i.Branch == "" ||
				t.number > 0 && i.Number == t.number || t.number == 0 && t.branch != "" && i.Branch == t.branch)
		}) {
			delete(s.targets, key)
		}
	}
}

func (s *Service) addTarget(t target) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if old, ok := s.targets[t.key()]; ok {
		old.wide = old.wide && t.wide
		return
	}
	s.targets[t.key()] = &t
}

// discover finds the targets of the interests: the named ones and, for a
// repository wide interest, the open pull requests.
func (s *Service) discover(ctx context.Context, repo string, own []Interest) error {
	wide := false
	for _, i := range own {
		switch {
		case !hasType(i, CIFinished):
		case i.Number > 0:
			s.addTarget(target{repo: repo, number: i.Number})
		case i.Branch != "":
			s.addTarget(target{repo: repo, branch: i.Branch})
		default:
			wide = true
		}
	}
	if !wide {
		return nil
	}
	var pulls []ghItem
	if err := s.get(ctx, "/repos/"+repo+"/pulls?state=open&sort=updated&direction=desc&per_page=30", &pulls); err != nil {
		return err
	}
	open := map[int]bool{}
	for _, p := range pulls {
		open[p.Number] = true
		s.addTarget(target{repo: repo, number: p.Number, wide: true})
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, t := range s.targets {
		if t.repo == repo && t.wide && !t.running && !open[t.number] {
			delete(s.targets, key)
		}
	}
	return nil
}

// pollCI reads the due targets, and the check and status events of the named
// ones.
func (s *Service) pollCI(ctx context.Context, repo string, own []Interest, relayed, force bool) (bool, error) {
	// New interests are picked up without waiting for the next feed round.
	for _, i := range own {
		if hasType(i, CIFinished, CheckFinished, StatusChanged) && (i.Number > 0 || i.Branch != "") {
			t := target{repo: repo, number: i.Number}
			if i.Number == 0 {
				t.branch = i.Branch
			}
			s.addTarget(t)
		}
	}
	s.mu.Lock()
	due := []*target{}
	now := s.now()
	for _, t := range s.targets {
		if t.repo != repo {
			continue
		}
		if force {
			// Repeating an ID is harmless and reaches the new automations.
			t.emitted, t.next = "", time.Time{}
		}
		if !now.Before(t.next) {
			due = append(due, t)
		}
	}
	s.mu.Unlock()
	var failed error
	for _, t := range due {
		if err := s.check(ctx, t, own, relayed); err != nil {
			var l *limited
			if asLimited(err, &l) {
				return true, err
			}
			// One unreadable branch must not hold the others.
			s.mu.Lock()
			t.next = now.Add(pollIdle)
			if now.Before(t.retryUntil) {
				t.next = now.Add(tick)
			}
			s.mu.Unlock()
			failed = err
		}
	}
	return len(due) > 0, failed
}

type head struct {
	sha, branch, title, url string
}

func (s *Service) head(ctx context.Context, repo string, number int, branch string) (head, error) {
	if number > 0 {
		var p ghItem
		if err := s.get(ctx, fmt.Sprintf("/repos/%s/pulls/%d", repo, number), &p); err != nil {
			return head{}, err
		}
		return head{p.Head.SHA, p.Head.Ref, p.Title, p.HTMLURL}, nil
	}
	var b struct {
		Commit ghRef `json:"commit"`
	}
	if err := s.get(ctx, "/repos/"+repo+"/branches/"+url.PathEscape(branch), &b); err != nil {
		return head{}, err
	}
	return head{sha: b.Commit.SHA, branch: branch, url: "https://github.com/" + repo + "/commits/" + branch}, nil
}

// checks is the state of every check of a commit.
type checks struct {
	pending   int
	total     int
	result    string
	failed    []Failed
	print     string
	last      time.Time
	runs      []ghRun
	statuses  []ghStatus
	workflows []string
}

// pages reads a paginated list.
func pages[T any](ctx context.Context, s *Service, path string, field func([]byte) ([]T, int, error)) ([]T, error) {
	var out []T
	sep := "?"
	if strings.Contains(path, "?") {
		sep = "&"
	}
	for page := 1; page <= 10; page++ {
		var raw rawJSON
		if err := s.get(ctx, fmt.Sprintf("%s%sper_page=100&page=%d", path, sep, page), &raw); err != nil {
			return nil, err
		}
		items, total, err := field(raw)
		if err != nil {
			return nil, err
		}
		out = append(out, items...)
		if len(out) >= total {
			return out, nil
		}
		if len(items) == 0 {
			return nil, errors.New("signals: incomplete GitHub page")
		}
	}
	// Too many to prove that nothing is pending.
	return nil, errors.New("signals: too many checks in one commit")
}

func (s *Service) workflowRuns(ctx context.Context, repo, sha string) ([]ghRun, error) {
	return pages(ctx, s, "/repos/"+repo+"/actions/runs?head_sha="+url.QueryEscape(sha), list[ghRun]("workflow_runs"))
}

func (s *Service) checks(ctx context.Context, t *target, sha string) (checks, error) {
	repo := t.repo
	var c checks
	path := "/repos/" + repo + "/commits/" + sha
	runs, err := pages(ctx, s, path+"/check-runs", list[ghRun]("check_runs"))
	if err != nil {
		return c, err
	}
	suites, err := pages(ctx, s, path+"/check-suites", list[ghSuite]("check_suites"))
	if err != nil {
		return c, err
	}
	statuses, err := pages(ctx, s, path+"/status", list[ghStatus]("statuses"))
	if err != nil {
		return c, err
	}
	actions, err := s.workflowRuns(ctx, repo, sha)
	// A session without Actions access can still follow checks and suites.
	if err != nil && !strings.Contains(err.Error(), "returned 404") {
		return c, err
	}
	// Current also uses the live target so that activation and the last
	// check before delivery cannot race ahead of a known workflow.
	s.mu.Lock()
	if live := s.targets[t.key()]; live != nil && live.expectedSHA == sha {
		// Compare each snapshot independently, including concurrent reads.
		seen := map[int64]bool{}
		for _, r := range actions {
			if attempt := live.expected[r.ID]; attempt > 0 && max(r.RunAttempt, 1) >= attempt {
				seen[r.ID] = true
			}
		}
		c.pending += len(live.expected) - len(seen)
	}
	s.mu.Unlock()
	workflows := map[int64]string{}
	marks := []string{}
	cancelled, failure := false, false
	add := func(name, workflow, link, conclusionName, mark string, at time.Time) {
		if conclusionName != "skipped" && conclusionName != "neutral" {
			c.total++
		}
		marks = append(marks, mark+":"+conclusionName)
		if at.After(c.last) {
			c.last = at
		}
		switch conclusion(conclusionName) {
		case Cancelled:
			cancelled = true
		case Failure:
			failure = true
			if len(c.failed) < maxFailed {
				c.failed = append(c.failed, Failed{Name: clip(name, maxTitle), Workflow: clip(workflow, maxTitle), URL: link})
			}
		}
	}
	for _, r := range actions {
		workflows[r.CheckSuiteID] = r.Name
		if r.Status != "completed" || r.Conclusion == "" {
			c.pending++
			continue
		}
		marks = append(marks, fmt.Sprintf("w%d.%d", r.ID, r.RunAttempt))
		// Draft PRs may have a complete set of skipped jobs. This
		// is not a successful validation of the commit.
		if r.Conclusion == "skipped" || r.Conclusion == "neutral" {
			continue
		}
		c.workflows = append(c.workflows, r.Name)
		// A run can fail or be cancelled before it creates any jobs.
		c.total++
		if r.UpdatedAt.After(c.last) {
			c.last = r.UpdatedAt
		}
		switch conclusion(r.Conclusion) {
		case Failure:
			failure = true
		case Cancelled:
			cancelled = true
		}
	}
	slices.SortFunc(runs, func(a, b ghRun) int { return strings.Compare(a.Name, b.Name) })
	for _, r := range runs {
		if r.Status != "completed" || r.Conclusion == "" {
			c.pending++
			continue
		}
		add(r.Name, workflows[r.CheckSuite.ID], r.HTMLURL, r.Conclusion, fmt.Sprintf("c%d", r.ID), r.CompletedAt)
	}
	for _, q := range suites {
		switch {
		case q.Status != "completed" || q.Conclusion == "":
			// Apps without runs leave empty suites queued forever.
			if q.Runs > 0 || q.App.Slug == "github-actions" {
				c.pending++
			}
		case q.Conclusion != "stale" && conclusion(q.Conclusion) != Success && workflows[q.ID] == "":
			// A completed suite can report failure before its checks appear.
			add(q.App.Name, "", "", q.Conclusion, fmt.Sprintf("q%d", q.ID), q.UpdatedAt)
		}
	}
	for _, st := range statuses {
		switch st.State {
		case "pending", "":
			c.pending++
		default:
			state := st.State
			if state == "error" {
				state = "failure"
			}
			add(st.Context, "", st.TargetURL, state, fmt.Sprintf("t%d", st.ID), st.UpdatedAt)
		}
	}
	// Preserve per-job diagnostics and fall back to the failing run itself.
	if failure && len(c.failed) == 0 {
		for _, r := range actions {
			if r.Status == "completed" && conclusion(r.Conclusion) == Failure && len(c.failed) < maxFailed {
				c.failed = append(c.failed, Failed{Name: clip(r.Name, maxTitle), Workflow: clip(r.Name, maxTitle), URL: r.HTMLURL})
			}
		}
	}
	slices.Sort(marks)
	c.print = fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(marks, "|"))))[:16]
	switch {
	case failure:
		c.result = Failure
	case cancelled:
		c.result = Cancelled
	default:
		c.result = Success
	}
	c.runs, c.statuses = runs, statuses
	return c, nil
}

func (c checks) finished() bool { return c.pending == 0 && c.total > 0 }

func (s *Service) ciEvent(t *target, h head, c checks) Event {
	at := c.last
	if at.IsZero() {
		at = s.now()
	}
	e := base(CIFinished, t.repo, factID("ci", t.repo, t.label(), h.sha, c.result, c.print), at)
	e.Via, e.Number, e.Branch, e.SHA, e.Result = ViaPoll, t.number, h.branch, h.sha, c.result
	e.Title, e.URL, e.Failed = clip(h.title, maxTitle), h.url, c.failed
	e.workflows = c.workflows
	return e
}

// check reads one target and emits its result once nothing is pending.
func (s *Service) check(ctx context.Context, t *target, own []Interest, relayed bool) error {
	s.mu.Lock()
	marks := t.marks
	s.mu.Unlock()
	h, err := s.head(ctx, t.repo, t.number, t.branch)
	if err != nil || h.sha == "" {
		return err
	}
	c, err := s.checks(ctx, t, h.sha)
	if err != nil {
		return err
	}
	if !t.wide {
		if err := s.commitEvents(ctx, t, own, h, c); err != nil {
			return err
		}
	}
	now := s.now()
	interval := pollIdle
	if c.pending > 0 {
		interval = pollRunning
	}
	if relayed {
		interval = pollRelayed
	}
	s.mu.Lock()
	t.sha, t.head, t.running, t.next = h.sha, h.branch, c.pending > 0, now.Add(interval)
	if t.expectedSHA != h.sha {
		t.expectedSHA, t.expected = "", nil
	}
	key := h.sha + ":" + c.result + ":" + c.print
	emit := c.finished() && wantsType(own, CIFinished) && t.emitted != key
	if !c.finished() && now.Before(t.retryUntil) {
		t.next = now.Add(tick)
	}
	if t.marks != marks {
		t.next, emit = time.Time{}, false
	}
	s.mu.Unlock()
	if !emit {
		return nil
	}
	e := s.ciEvent(t, h, c)
	if t.wide && !wants(own, e) {
		return nil
	}
	// The commit may have moved while reading its checks.
	current, err := s.head(ctx, t.repo, t.number, t.branch)
	if err != nil {
		return err
	}
	s.mu.Lock()
	stale := current.sha != h.sha || marks != t.marks
	if stale {
		t.next = time.Time{}
	}
	s.mu.Unlock()
	if stale {
		return nil
	}
	if err := s.emit(ctx, e); err != nil {
		s.mu.Lock()
		t.next = time.Time{}
		s.mu.Unlock()
		return err
	}
	s.mu.Lock()
	t.emitted = key
	s.mu.Unlock()
	return nil
}

// commitEvents polls check.finished and status.changed of the head commit.
func (s *Service) commitEvents(ctx context.Context, t *target, own []Interest, h head, c checks) error {
	if wantsType(own, CheckFinished) {
		events := []Event{}
		for _, r := range c.runs {
			if r.Status == "completed" && r.Conclusion != "" {
				e := runEvent(CheckFinished, t.repo, r)
				e.Number, e.Branch = t.number, h.branch
				events = append(events, e)
			}
		}
		if err := s.feed(ctx, "checks:"+t.key(), own, events); err != nil {
			return err
		}
	}
	if !wantsType(own, StatusChanged) {
		return nil
	}
	events := []Event{}
	for _, st := range c.statuses {
		e := statusEvent(t.repo, h.sha, h.branch, st)
		e.Number = t.number
		events = append(events, e)
	}
	return s.feed(ctx, "statuses:"+t.key(), own, events)
}

// Current returns the ci.finished of a pull request or branch, if it has
// already ended, including immediately after a completion webhook.
func (s *Service) Current(ctx context.Context, i Interest) ([]Event, error) {
	if !s.opts.Poll || s.opts.GitHub == nil || i.Repo == "" || i.Number == 0 && i.Branch == "" || !hasType(i, CIFinished) {
		return nil, nil
	}
	t := &target{repo: strings.ToLower(i.Repo), number: i.Number}
	if i.Number == 0 {
		t.branch = i.Branch
	}
	h, err := s.head(ctx, t.repo, t.number, t.branch)
	if err != nil || h.sha == "" {
		return nil, err
	}
	c, err := s.checks(ctx, t, h.sha)
	if err != nil || !c.finished() {
		return nil, err
	}
	current, err := s.head(ctx, t.repo, t.number, t.branch)
	if err != nil || current.sha != h.sha {
		return nil, err
	}
	return []Event{s.ciEvent(t, h, c)}, nil
}
