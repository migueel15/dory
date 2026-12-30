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
	// confirm is the success waiting for a second reading.
	confirm   string
	confirmAt time.Time
	emitted   string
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
	pending  int
	total    int
	result   string
	failed   []Failed
	print    string
	last     time.Time
	runs     []ghRun
	statuses []ghStatus
}

// pages reads a paginated list.
func pages[T any](ctx context.Context, s *Service, path string, field func([]byte) ([]T, int, error)) ([]T, error) {
	var out []T
	for page := 1; page <= 10; page++ {
		var raw rawJSON
		if err := s.get(ctx, fmt.Sprintf("%s?per_page=100&page=%d", path, page), &raw); err != nil {
			return nil, err
		}
		items, total, err := field(raw)
		if err != nil {
			return nil, err
		}
		out = append(out, items...)
		if len(items) == 0 || len(out) >= total {
			return out, nil
		}
	}
	// Too many to prove that nothing is pending.
	return nil, errors.New("signals: too many checks in one commit")
}

func (s *Service) checks(ctx context.Context, repo, sha string) (checks, error) {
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
	// Workflow names and attempts; a session without Actions access still works.
	var actions struct {
		Runs []ghRun `json:"workflow_runs"`
	}
	if err := s.get(ctx, "/repos/"+repo+"/actions/runs?per_page=100&head_sha="+sha, &actions); err != nil {
		var l *limited
		if asLimited(err, &l) {
			return c, err
		}
	}
	workflows := map[int64]string{}
	marks := []string{}
	cancelled, failure := false, false
	add := func(name, workflow, link, conclusionName, mark string, at time.Time) {
		c.total++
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
	for _, r := range actions.Runs {
		workflows[r.CheckSuiteID] = r.Name
		if r.Status != "completed" {
			c.pending++
			continue
		}
		marks = append(marks, fmt.Sprintf("w%d.%d", r.ID, r.RunAttempt))
		// A workflow that failed to start has no check runs.
		if r.Conclusion == "startup_failure" {
			add(r.Name, r.Name, r.HTMLURL, r.Conclusion, fmt.Sprintf("s%d", r.ID), r.UpdatedAt)
		}
	}
	slices.SortFunc(runs, func(a, b ghRun) int { return strings.Compare(a.Name, b.Name) })
	for _, r := range runs {
		if r.Status != "completed" {
			c.pending++
			continue
		}
		add(r.Name, workflows[r.CheckSuite.ID], r.HTMLURL, r.Conclusion, fmt.Sprintf("c%d", r.ID), r.CompletedAt)
	}
	for _, q := range suites {
		switch {
		case q.Status != "completed":
			// Apps without runs leave empty suites queued forever.
			if q.Runs > 0 || q.App.Slug == "github-actions" {
				c.pending++
			}
		case q.Runs == 0 && workflows[q.ID] == "" && conclusion(q.Conclusion) == Failure && q.Conclusion != "stale":
			add(q.App.Name, "", "", q.Conclusion, fmt.Sprintf("q%d", q.ID), q.UpdatedAt)
		}
	}
	for _, st := range statuses {
		switch st.State {
		case "pending":
			c.pending++
		default:
			state := st.State
			if state == "error" {
				state = "failure"
			}
			add(st.Context, "", st.TargetURL, state, fmt.Sprintf("t%d", st.ID), st.UpdatedAt)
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
	c, err := s.checks(ctx, t.repo, h.sha)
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
	key := h.sha + ":" + c.print
	emit := c.finished() && wantsType(own, CIFinished)
	if emit && c.result == Success && t.emitted != key {
		if t.confirm != key {
			t.confirm, t.confirmAt = key, now
		}
		if now.Sub(t.confirmAt) < confirmAfter {
			emit, t.next = false, t.confirmAt.Add(confirmAfter)
		}
	}
	if !c.finished() {
		t.confirm = ""
	}
	emit = emit && t.emitted != key
	if t.marks != marks {
		t.next = time.Time{}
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
	if current.sha != h.sha {
		s.mu.Lock()
		t.next = time.Time{}
		s.mu.Unlock()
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
			if r.Status == "completed" {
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
// already ended. A success too recent to be trusted is left to the polling.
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
	c, err := s.checks(ctx, t.repo, h.sha)
	if err != nil || !c.finished() || c.result == Success && s.now().Sub(c.last) < settled {
		return nil, err
	}
	current, err := s.head(ctx, t.repo, t.number, t.branch)
	if err != nil || current.sha != h.sha {
		return nil, err
	}
	return []Event{s.ciEvent(t, h, c)}, nil
}
