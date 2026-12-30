package signals

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/url"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/relay"
)

// ciHint says what to look at after a CI or push delivery.
type ciHint struct {
	completed bool
	runID     int64
	attempt   int
	numbers   []int
	branches  []string
	sha       string
}

type webhookBody struct {
	Action     string `json:"action"`
	Repository struct {
		FullName string `json:"full_name"`
	} `json:"repository"`
	Sender      ghUser     `json:"sender"`
	Label       ghLabel    `json:"label"`
	Issue       *ghItem    `json:"issue"`
	PullRequest *ghItem    `json:"pull_request"`
	Comment     *ghComment `json:"comment"`
	Review      *ghComment `json:"review"`
	WorkflowRun *ghRun     `json:"workflow_run"`
	WorkflowJob *ghRun     `json:"workflow_job"`
	CheckRun    *ghRun     `json:"check_run"`
	CheckSuite  *ghSuite   `json:"check_suite"`
	// push
	Ref        string `json:"ref"`
	After      string `json:"after"`
	Deleted    bool   `json:"deleted"`
	Compare    string `json:"compare"`
	HeadCommit *struct {
		Message string `json:"message"`
	} `json:"head_commit"`
	// status
	ID          int64     `json:"id"`
	SHA         string    `json:"sha"`
	Context     string    `json:"context"`
	State       string    `json:"state"`
	Description string    `json:"description"`
	TargetURL   string    `json:"target_url"`
	UpdatedAt   time.Time `json:"updated_at"`
	Branches    []struct {
		Name string `json:"name"`
	} `json:"branches"`
}

var errInvalidBody = errors.New("invalid body")

// jsonBody accepts both content types GitHub can send.
func jsonBody(contentType string, body []byte) []byte {
	if !strings.HasPrefix(contentType, "application/x-www-form-urlencoded") {
		return body
	}
	form, err := url.ParseQuery(string(body))
	if err != nil {
		return nil
	}
	return []byte(form.Get("payload"))
}

// normalize turns a GitHub delivery into events and, for CI, a hint of what
// to read from the API. A CI result never comes from the body.
func normalize(event, repo string, body []byte, received time.Time) ([]Event, *ciHint, error) {
	var b webhookBody
	if err := json.Unmarshal(body, &b); err != nil {
		return nil, nil, errInvalidBody
	}
	if !strings.EqualFold(b.Repository.FullName, repo) || repo == "" {
		return nil, nil, errors.New("repository does not match the webhook")
	}
	repo = strings.ToLower(repo)
	at := func(t time.Time) time.Time {
		if t.IsZero() {
			return received
		}
		return t
	}
	var out []Event
	var hint *ciHint
	switch event {
	case "issues":
		if it := b.Issue; it != nil {
			typ, when := "", it.UpdatedAt
			switch b.Action {
			case "opened":
				typ, when = IssueOpened, it.CreatedAt
			case "closed":
				typ = IssueClosed
				if it.ClosedAt != nil {
					when = *it.ClosedAt
				}
			case "reopened":
				typ = IssueReopened
			case "labeled":
				typ = IssueLabeled
			}
			if typ != "" {
				out = append(out, itemEvent(typ, repo, *it, b.Label.Name, b.Sender.Login, at(when)))
			}
		}
	case "pull_request":
		if it := b.PullRequest; it != nil {
			typ, when := "", it.UpdatedAt
			switch b.Action {
			case "opened":
				typ, when = PullOpened, it.CreatedAt
			case "synchronize":
				typ = PullUpdated
				hint = &ciHint{numbers: []int{it.Number}, branches: []string{it.Head.Ref}, sha: it.Head.SHA}
			case "ready_for_review":
				typ = PullReady
			case "closed":
				typ = PullClosed
				if it.ClosedAt != nil {
					when = *it.ClosedAt
				}
				if it.Merged {
					typ = PullMerged
				}
			case "labeled":
				typ = PullLabeled
			}
			if typ != "" {
				out = append(out, itemEvent(typ, repo, *it, b.Label.Name, b.Sender.Login, at(when)))
			}
		}
	case "issue_comment":
		if b.Action == "created" && b.Issue != nil && b.Comment != nil {
			e := commentEvent("comment", repo, b.Issue.Number, *b.Comment)
			e.Title = clip(b.Issue.Title, maxTitle)
			out = append(out, e)
		}
	case "pull_request_review_comment":
		if b.Action == "created" && b.PullRequest != nil && b.Comment != nil {
			e := commentEvent("review_comment", repo, b.PullRequest.Number, *b.Comment)
			e.Title, e.Branch = clip(b.PullRequest.Title, maxTitle), b.PullRequest.Head.Ref
			out = append(out, e)
		}
	case "pull_request_review":
		if b.Action == "submitted" && b.PullRequest != nil && b.Review != nil {
			e := reviewEvent(repo, b.PullRequest.Number, *b.Review)
			e.Title, e.Branch = clip(b.PullRequest.Title, maxTitle), b.PullRequest.Head.Ref
			out = append(out, e)
		}
	case "push":
		branch, ok := strings.CutPrefix(b.Ref, "refs/heads/")
		if ok && !b.Deleted && b.After != "" {
			e := pushEvent(repo, branch, b.After, received)
			e.Actor, e.URL = b.Sender.Login, b.Compare
			if b.HeadCommit != nil {
				e.Title, e.Text = clip(strings.SplitN(b.HeadCommit.Message, "\n", 2)[0], maxTitle), clip(b.HeadCommit.Message, maxText)
			}
			out = append(out, e)
			hint = &ciHint{branches: []string{branch}, sha: b.After}
		}
	case "workflow_run", "workflow_job", "check_run":
		run, typ := b.WorkflowRun, WorkflowFinished
		if event == "workflow_job" {
			run, typ = b.WorkflowJob, JobFinished
		} else if event == "check_run" {
			run, typ = b.CheckRun, CheckFinished
		}
		if run != nil {
			e := runEvent(typ, repo, *run)
			e.OccurredAt = at(e.OccurredAt)
			hint = &ciHint{branches: []string{e.Branch}, sha: e.SHA}
			if typ == WorkflowFinished {
				hint.runID, hint.attempt = run.ID, run.RunAttempt
			}
			for _, p := range run.PullRequests {
				hint.numbers = append(hint.numbers, p.Number)
			}
			if b.Action == "completed" {
				out = append(out, e)
			}
		}
	case "check_suite":
		if s := b.CheckSuite; s != nil {
			hint = &ciHint{branches: []string{s.HeadBranch}, sha: s.HeadSHA}
			for _, p := range s.PullRequests {
				hint.numbers = append(hint.numbers, p.Number)
			}
		}
	case "status":
		hint = &ciHint{sha: b.SHA}
		branch := ""
		for _, br := range b.Branches {
			hint.branches = append(hint.branches, br.Name)
		}
		if len(b.Branches) == 1 {
			branch = b.Branches[0].Name
		}
		out = append(out, statusEvent(repo, b.SHA, branch, ghStatus{ID: b.ID, Context: b.Context, State: b.State,
			Description: b.Description, TargetURL: b.TargetURL, UpdatedAt: at(b.UpdatedAt)}))
	}
	if hint != nil {
		hint.completed = b.Action == "completed" || event == "status" && b.State != "pending"
	}
	return out, hint, nil
}

func genericEvent(d relay.Event) Event {
	e := Event{ID: "webhook:" + d.ID, Source: SourceWebhook, Type: WebhookReceived, Via: ViaRelay,
		WebhookID: d.WebhookID, Test: d.Test, OccurredAt: d.ReceivedAt.UTC()}
	var payload map[string]any
	dec := json.NewDecoder(bytes.NewReader(d.Body))
	dec.UseNumber()
	if dec.Decode(&payload) == nil && !dec.More() {
		e.Payload = payload
	}
	return e
}

// onEvent consumes a relay delivery. It only fails when retrying can help.
func (s *Service) onEvent(ctx context.Context, d relay.Event) error {
	if d.Kind != relay.KindGitHub {
		return s.emit(ctx, genericEvent(d))
	}
	events, hint, err := normalize(d.Headers["x-github-event"], d.Repo, jsonBody(d.ContentType, d.Body), d.ReceivedAt)
	if err != nil {
		log.Printf("signals: delivery %s of webhook %s discarded: %v", d.ID, d.WebhookID, err)
		return nil
	}
	// A delivery proves that a hand made hook is configured.
	if err := s.save(ctx, "hooked:"+d.WebhookID, "1"); err != nil {
		return err
	}
	for _, e := range events {
		e.Via, e.WebhookID, e.Test = ViaRelay, d.WebhookID, d.Test
		if err := s.emit(ctx, e); err != nil {
			return err
		}
	}
	if s.opts.GitHub != nil {
		s.opts.GitHub.Touch(d.Repo)
	}
	if hint != nil {
		s.mark(strings.ToLower(d.Repo), *hint)
	}
	return nil
}
