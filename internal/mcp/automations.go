package mcp

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/automation"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	"github.com/migueel15/dory/internal/runtime"
)

type automationCreateInput struct {
	Name     string              `json:"name" jsonschema:"Short name the user will see"`
	Trigger  automation.Trigger  `json:"trigger" jsonschema:"source github, webhook or schedule; types such as ci.finished, pull.merged, review.submitted, comment.created, webhook.received, schedule.due. github needs repo as owner/name; ci.finished waits for all checks of the current commit. Use number for PR validation or branch for post-merge CI. Optional workflow must participate in that CI. Use workflow.finished for a single workflow. Omit sha to follow a moving branch"`
	Actions  []automation.Action `json:"actions" jsonschema:"In order. kind notify, thread (send instructions to the thread) or new_thread; results limits an action to success, failure, etc.; finish ends the rule afterwards"`
	Limits   automation.Limits   `json:"limits,omitempty"`
	ThreadID *string             `json:"thread_id,omitempty" jsonschema:"Omit to subscribe this thread. Empty string creates a rule not bound to a thread (implied when an action is new_thread)"`
}

type automationUpdateInput struct {
	ID      string              `json:"id"`
	Name    *string             `json:"name,omitempty"`
	Trigger *automation.Trigger `json:"trigger,omitempty" jsonschema:"Replaces the whole trigger"`
	Actions []automation.Action `json:"actions,omitempty" jsonschema:"Replaces all actions"`
	Limits  *automation.Limits  `json:"limits,omitempty"`
}

type automationIDInput struct {
	ID string `json:"id"`
}

type automationListInput struct{}

func addAutomationTools(ts *toolset, s *Deps) {
	ts.group("automations", toolindex.ScopeAll)
	agent := func(ctx context.Context) (automation.Actor, error) {
		if s.Automations == nil {
			return automation.Actor{}, apperr.New(apperr.Unavailable, "automations are not available on this node")
		}
		thread, err := threadID(ctx, "")
		return automation.Actor{Agent: true, Thread: thread}, err
	}
	add(ts, "automation_create", "Subscribe this thread to an event (CI, pull request, webhook, schedule), or create a rule that notifies or starts threads. Use proactively for temporary CI/PR waits needed to complete the user's request (and end your turn instead of leaving gh watch, polling loops or sleeps waiting); create permanent rules only when the user asks.", func(ctx context.Context, in automationCreateInput) (any, error) {
		actor, err := agent(ctx)
		if err != nil {
			return nil, err
		}
		thread := actor.Thread
		if in.ThreadID != nil {
			thread = *in.ThreadID
		} else if slices.ContainsFunc(in.Actions, func(a automation.Action) bool { return a.Kind == automation.ActionNewThread }) {
			thread = ""
		}
		if in.Trigger.Source == "github" && in.Trigger.Repo != "" && s.Signals != nil && s.Runtime != nil && actor.Thread != "" && s.Signals.NeedsWebhook(ctx, in.Trigger.Repo) {
			answers, askErr := s.Runtime.Ask(ctx, actor.Thread, []runtime.Question{{
				Header:   "Webhook de GitHub",
				Question: fmt.Sprintf("Activar webhook de GitHub para %s", in.Trigger.Repo),
				Options: []harness.Option{
					{Label: "Permitir"},
					{Label: "No"},
				},
			}})
			if askErr == nil && len(answers) > 0 && len(answers[0]) > 0 {
				ans := strings.ToLower(strings.TrimSpace(answers[0][0]))
				if ans == "a" || strings.HasPrefix(ans, "permitir") || strings.HasPrefix(ans, "aceptar") {
					_, _ = s.Signals.ConnectRepo(ctx, in.Trigger.Repo)
				}
			}
		}
		return s.Automations.Create(ctx, actor, automation.Input{Name: in.Name, ThreadID: thread, Trigger: in.Trigger, Actions: in.Actions, Limits: in.Limits})
	})
	add(ts, "automation_list", "List the automations of this thread and the ones it created, with their state and why one would not work. Only when the user asks about them.", func(ctx context.Context, _ automationListInput) (any, error) {
		actor, err := agent(ctx)
		if err != nil {
			return nil, err
		}
		return s.Automations.List(ctx, actor, "")
	})
	add(ts, "automation_update", "Change an automation of this thread. Only when the user asks. Omitted fields are kept.", func(ctx context.Context, in automationUpdateInput) (any, error) {
		actor, err := agent(ctx)
		if err != nil {
			return nil, err
		}
		a, err := s.Automations.Get(ctx, actor, in.ID)
		if err != nil {
			return nil, err
		}
		next := automation.Input{Name: a.Name, ThreadID: a.ThreadID, NodeID: a.NodeID, Trigger: a.Trigger, Actions: a.Actions, Limits: a.Limits}
		if in.Name != nil {
			next.Name = *in.Name
		}
		if in.Trigger != nil {
			next.Trigger = *in.Trigger
		}
		if in.Actions != nil {
			next.Actions = in.Actions
		}
		if in.Limits != nil {
			next.Limits = *in.Limits
		}
		return s.Automations.Update(ctx, actor, in.ID, next)
	})
	change := func(name, description string, fn func(context.Context, automation.Actor, string) (any, error)) {
		add(ts, name, description, func(ctx context.Context, in automationIDInput) (any, error) {
			actor, err := agent(ctx)
			if err != nil {
				return nil, err
			}
			return fn(ctx, actor, in.ID)
		})
	}
	change("automation_pause", "Pause an automation and cancel what it has waiting. Only when the user asks.", func(ctx context.Context, actor automation.Actor, id string) (any, error) {
		return s.Automations.Pause(ctx, actor, id)
	})
	change("automation_resume", "Resume a paused or finished automation. Only when the user asks.", func(ctx context.Context, actor automation.Actor, id string) (any, error) {
		return s.Automations.Resume(ctx, actor, id)
	})
	change("automation_delete", "Delete an automation. Only when the user asks.", func(ctx context.Context, actor automation.Actor, id string) (any, error) {
		return map[string]any{"deleted": id}, s.Automations.Delete(ctx, actor, id)
	})
	add(ts, "automation_runs", "List the recent runs of an automation and why one failed or waits. Only when the user asks.", func(ctx context.Context, in automationIDInput) (any, error) {
		actor, err := agent(ctx)
		if err != nil {
			return nil, err
		}
		return s.Automations.Runs(ctx, actor, in.ID)
	})
}
