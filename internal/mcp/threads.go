package mcp

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	"github.com/migueel15/dory/internal/mesh"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/runtime"
)

// resultChars caps each message an agent reads from another thread.
const resultChars = 4000

// caller is the thread whose agent makes the call, or "" outside a thread.
func caller(ctx context.Context) string {
	if id := auth.AgentThread(ctx); id != "" {
		return id
	}
	id, _ := ctx.Value(threadKey{}).(string)
	return id
}

// target is the thread a control tool acts on: any thread, this one by default.
func target(ctx context.Context, id string) (string, error) {
	if id = strings.TrimSpace(id); id != "" {
		return id, nil
	}
	if id = caller(ctx); id == "" {
		return "", apperr.New(apperr.Invalid, "thread_id is required outside a Dory thread")
	}
	return id, nil
}

type threadListInput struct {
	ProjectID       string `json:"project_id,omitempty"`
	TaskID          string `json:"task_id,omitempty"`
	ParentID        string `json:"parent_id,omitempty" jsonschema:"Only the children of this thread"`
	Status          string `json:"status,omitempty" jsonschema:"working, idle, waiting or error"`
	Query           string `json:"query,omitempty" jsonschema:"Words of the title"`
	IncludeArchived bool   `json:"include_archived,omitempty"`
	Limit           int    `json:"limit,omitempty" jsonschema:"Default 20"`
}

type threadConfigureInput struct {
	ThreadID     string  `json:"thread_id,omitempty" jsonschema:"Thread to change; empty for this conversation"`
	Provider     *string `json:"provider,omitempty" jsonschema:"Harness id from list_models, e.g. claude or codex; needs model"`
	Model        *string `json:"model,omitempty" jsonschema:"Model slug or name from list_models"`
	Effort       *string `json:"effort,omitempty" jsonschema:"Reasoning effort offered by the model"`
	ContinueWith string  `json:"continue_with,omitempty" jsonschema:"Message that starts the next turn with the new selection"`
}

type listModelsInput struct {
	Provider      string `json:"provider,omitempty" jsonschema:"Only this harness id, e.g. claude or codex"`
	Query         string `json:"query,omitempty" jsonschema:"Case-insensitive filter by model name, slug or provider"`
	FavoritesOnly bool   `json:"favorites_only,omitempty" jsonschema:"Only the user's favorite models"`
	Limit         int    `json:"limit,omitempty" jsonschema:"Max models per provider; default 50"`
}

// favoriteChecker answers whether a provider model is starred by the user.
func favoriteChecker(favs []data.FavoriteModel) func(providerID string, model harness.Model) bool {
	return func(providerID string, model harness.Model) bool {
		for _, fav := range favs {
			if fav.Provider != providerID {
				continue
			}
			if fav.Model == model.Slug || fav.Model == model.Name || (model.ResolvedModel != "" && fav.Model == model.ResolvedModel) {
				return true
			}
		}
		return false
	}
}

func addThreadTools(ts *toolset, s *Deps) {
	ts.group("threads", toolindex.ScopeAll)
	m := s.Runtime
	add(ts, "list_models", "List installed providers and their models compactly. Filter with query (name, slug or provider), favorites_only or limit. Use it only when you need to discover a provider or model: subagent_spawn and thread_create accept a fuzzy model name without provider.", func(ctx context.Context, in listModelsInput) (any, error) {
		favs, _ := s.Store.FavoriteModels(ctx)
		isFavorite := favoriteChecker(favs)
		type listedModel struct {
			Slug          string   `json:"slug"`
			Name          string   `json:"name,omitempty"`
			Efforts       []string `json:"efforts,omitempty"`
			ResolvedModel string   `json:"resolved_model,omitempty"`
			Favorite      bool     `json:"favorite,omitempty"`
		}
		type listedProvider struct {
			Provider  string        `json:"provider"`
			Name      string        `json:"name,omitempty"`
			Enabled   bool          `json:"enabled"`
			LoggedIn  bool          `json:"logged_in,omitempty"`
			Models    []listedModel `json:"models"`
			Truncated bool          `json:"truncated,omitempty"`
			More      int           `json:"more,omitempty"`
		}
		query := strings.ToLower(strings.TrimSpace(in.Query))
		providerFilter := strings.ToLower(strings.TrimSpace(in.Provider))
		limit := in.Limit
		if limit <= 0 {
			limit = 50
		}
		all := []listedProvider{}
		for _, st := range m.Providers(ctx) {
			if !st.Installed || (providerFilter != "" && strings.ToLower(st.ID) != providerFilter) {
				continue
			}
			providerMatch := query != "" && (strings.Contains(strings.ToLower(st.ID), query) || strings.Contains(strings.ToLower(st.Name), query))
			models := []listedModel{}
			for _, model := range st.Models {
				fav := isFavorite(st.ID, model)
				if in.FavoritesOnly && !fav {
					continue
				}
				if query != "" && !providerMatch && matchModelScore(model, in.Query) < 0 {
					continue
				}
				listed := listedModel{Slug: model.Slug, Name: model.Name, Efforts: model.Efforts, ResolvedModel: model.ResolvedModel, Favorite: fav}
				if listed.Name == listed.Slug {
					listed.Name = ""
				}
				models = append(models, listed)
			}
			if len(models) == 0 {
				continue
			}
			item := listedProvider{Provider: st.ID, Name: st.Name, Enabled: st.Enabled, LoggedIn: st.LoggedIn, Models: models}
			if item.Name == item.Provider {
				item.Name = ""
			}
			all = append(all, item)
		}
		out := []listedProvider{}
		for _, item := range all {
			if len(item.Models) > limit {
				item.More = len(item.Models) - limit
				item.Models = item.Models[:limit]
				item.Truncated = true
			}
			out = append(out, item)
		}
		return out, nil
	})
	add(ts, "thread_groups", groupHelp, func(ctx context.Context, in groupInput) (any, error) {
		return manageThreadGroups(ctx, s, in)
	})
	add(ts, "list_threads", "Find threads by project, task, parent, status or title words. Use it when the user names another thread. Returns threads plus truncated and more when the default limit cuts results.", func(ctx context.Context, in threadListInput) (any, error) {
		fields := map[string]any{}
		for k, v := range map[string]string{"project_id": in.ProjectID, "task_id": in.TaskID, "parent_id": in.ParentID, "status": in.Status} {
			if v != "" {
				fields[k] = v
			}
		}
		threads, err := s.Store.Threads().ListAll(ctx, data.Filter{Fields: fields, IncludeArchived: in.IncludeArchived})
		if err != nil {
			return nil, err
		}
		words := strings.Fields(strings.ToLower(in.Query))
		threads = slices.DeleteFunc(threads, func(t data.Thread) bool {
			title := strings.ToLower(t.Title)
			for _, w := range words {
				if !strings.Contains(title, w) {
					return true
				}
			}
			return false
		})
		slices.SortFunc(threads, func(a, b data.Thread) int { return strings.Compare(activity(b), activity(a)) })
		limit := in.Limit
		if limit <= 0 {
			limit = 20
		}
		if limit > 50 {
			limit = 50
		}
		out := []map[string]any{}
		for _, t := range threads[:min(limit, len(threads))] {
			out = append(out, threadSummary(ctx, m, t))
		}
		res := map[string]any{"threads": out}
		if len(threads) > limit {
			res["truncated"] = true
			res["more"] = len(threads) - limit
		}
		return res, nil
	})
	add(ts, "get_thread", "Read a thread (this one by default): model, status, queue, children and last messages.", func(ctx context.Context, in struct {
		ThreadID string `json:"thread_id,omitempty"`
		Messages int    `json:"messages,omitempty" jsonschema:"Last visible messages to return; default 5"`
	}) (any, error) {
		id, err := target(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		t, err := s.Store.Threads().Get(ctx, id)
		if err != nil {
			return nil, err
		}
		out := threadSummary(ctx, m, t)
		children, _ := s.Store.Threads().List(ctx, data.Filter{Fields: map[string]any{"parent_id": id}, Limit: 100})
		kids := make([]map[string]any, len(children))
		for i, c := range children {
			kids[i] = threadSummary(ctx, m, c)
		}
		out["children"] = kids
		if t.NodeID != s.Node.ID {
			out["messages"] = []any{}
			return out, nil
		}
		out["running"], out["queue_length"], out["pending_settings"] = m.Running(id), len(m.Queue(id)), m.Pending(id)
		msgs, err := m.Messages(ctx, id)
		if err != nil {
			return nil, err
		}
		n := in.Messages
		if n <= 0 {
			n = 5
		}
		visible := []map[string]any{}
		for _, msg := range msgs {
			if msg.Role != "user" && msg.Role != "assistant" {
				continue
			}
			visible = append(visible, map[string]any{"role": msg.Role, "text": clip(msg.Text), "created_at": msg.CreatedAt})
			if msg.Role == "assistant" {
				out["last_result"] = clip(msg.Text)
			}
		}
		out["messages"] = visible[max(0, len(visible)-n):]
		return out, nil
	})
	add(ts, "thread_configure", "Read or change a thread's provider, model or effort (this one by default), e.g. \"cámbiate a haiku\". Your own change applies after this turn; continue_with starts the next one.", func(ctx context.Context, in threadConfigureInput) (any, error) {
		id, err := target(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		settings := runtime.ThreadSettings{Provider: in.Provider, Model: in.Model, Effort: in.Effort}
		if in.Provider == nil && in.Model == nil && in.Effort == nil {
			if in.ContinueWith != "" {
				return nil, apperr.New(apperr.Invalid, "continue_with needs a provider, model or effort to change; use thread_send to message another thread")
			}
			t, err := s.Store.Threads().Get(ctx, id)
			if err != nil {
				return nil, err
			}
			return map[string]any{"thread": threadSummary(ctx, m, t), "pending_settings": m.Pending(id)}, nil
		}
		t, applied, err := m.ConfigureThread(ctx, id, settings)
		if err != nil {
			return nil, err
		}
		out := map[string]any{"thread_id": id, "applied": applied}
		if applied == runtime.AppliedNow {
			out["provider"], out["model"], out["effort"] = t.Provider, t.Model, t.Effort
		} else {
			out["pending_settings"] = m.Pending(id)
		}
		if in.ContinueWith != "" {
			if err = m.Send(ctx, id, in.ContinueWith); err != nil {
				return nil, err
			}
			out["continued"] = true
		}
		if applied == runtime.AppliedAfterTurn && id == caller(ctx) {
			out["next"] = "End your turn now; the next one runs with the new selection."
		}
		return out, nil
	})
	add(ts, "thread_rename", "Rename a thread (this one by default). Use it when the user asks to rename the conversation or give it a clearer title.", func(ctx context.Context, in struct {
		ThreadID string `json:"thread_id,omitempty" jsonschema:"Thread to rename; empty for this conversation"`
		Title    string `json:"title" jsonschema:"New short descriptive title for the thread"`
	}) (any, error) {
		id, err := target(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		title := strings.TrimSpace(in.Title)
		if title == "" {
			return nil, apperr.New(apperr.Invalid, "title is required")
		}
		t, err := s.Store.Threads().Patch(ctx, id, data.Fields{"title": title})
		if err != nil {
			return nil, err
		}
		return map[string]any{"thread_id": t.ID, "title": t.Title}, nil
	})
	add(ts, "thread_send", "Send a message to another thread, as the user would; it queues while that thread works. A message headed «Mensaje del chat lateral» comes from a side chat of this thread: answer that id only when the user asks or you need a clarification, never automatically.", func(ctx context.Context, in struct {
		ThreadID string `json:"thread_id"`
		Text     string `json:"text"`
	}) (any, error) {
		from := caller(ctx)
		if in.ThreadID == "" || in.ThreadID == from {
			return nil, apperr.New(apperr.Invalid, "thread_send needs another thread; to continue this one use thread_configure with continue_with")
		}
		if strings.TrimSpace(in.Text) == "" {
			return nil, apperr.New(apperr.Invalid, "thread_send needs text")
		}
		text := in.Text
		if from != "" {
			title, origin := from, "hilo"
			if t, err := s.Store.Threads().Get(ctx, from); err == nil {
				if t.Title != "" {
					title = t.Title
				}
				if t.SideOf != nil {
					origin = "chat lateral"
				}
			}
			text = fmt.Sprintf("[Mensaje del %s «%s» (%s)]\n\n%s", origin, title, from, in.Text)
		}
		if err := m.SendFrom(ctx, in.ThreadID, from, text); err != nil {
			return nil, err
		}
		return map[string]any{"thread_id": in.ThreadID, "sent": true, "queued": len(m.Queue(in.ThreadID)) > 0}, nil
	})
	add(ts, "thread_create", "Create a new chat in the user's thread list (\"créame un hilo nuevo\"), only when the user asks for a new thread, chat or continuing in another project, here or in another project or environment. Model accepts a fuzzy name without provider (e.g. \"Astra 6.3\"); provider is inferred. To switch projects, provide project, mode code and a summary in prompt; leave the original thread, task and working tree intact. Not for subagents: use subagent_spawn.", func(ctx context.Context, in newThreadInput) (any, error) {
		var base data.Thread
		var origin *string
		if id := caller(ctx); id != "" {
			base, _ = s.Store.Threads().Get(ctx, id)
			origin = &id
		}
		req, err := threadInput(ctx, s, in, base.NodeID, base.ProjectID, base.Provider)
		if err != nil {
			return nil, err
		}
		req.Inherit, req.OriginID = &base, origin
		t, err := s.Threads.Create(ctx, req)
		if err != nil {
			return nil, err
		}
		return map[string]any{"thread_id": t.ID, "title": t.Title, "provider": t.Provider, "model": t.Model,
			"project_id": t.ProjectID, "environment": t.NodeID, "started": strings.TrimSpace(in.Prompt) != ""}, nil
	})
	add(ts, "list_environments", "List environments (this node and its peers) and whether they are connected.", func(ctx context.Context, _ struct{}) (any, error) {
		out := []map[string]any{{"id": s.Node.ID, "name": s.Node.Name, "connected": true, "this_node": true}}
		if peers := s.Peers; peers != nil {
			list, err := peers.Peers(ctx)
			if err != nil {
				return nil, err
			}
			for _, p := range list {
				if !p.Revoked {
					out = append(out, map[string]any{"id": p.ID, "name": p.Name, "connected": p.Connected})
				}
			}
		}
		return out, nil
	})
	add(ts, "subagent_spawn", "Launch a subagent (\"lanza un subagente…\", \"delega…\"): a hidden child thread whose result comes back here. Use it instead of your native subagent tool (Agent, Task, spawn_agent) so the user can follow the child in Dory. Runs in its own isolated git worktree by default (pass workspace:\"inherit\" to share the parent's folder and branch). Same project, environment and model by default; task_id is optional and independent from the parent. Model accepts a fuzzy name or display name without provider (e.g. \"Astra 6.3\", \"Haiku\"); favorites and the current thread's provider break ties. Not for a new chat: use thread_create. As a subagent, do the work yourself and start no subagents unless your task says to.", func(ctx context.Context, in newThreadInput) (any, error) {
		id := caller(ctx)
		if id == "" {
			return nil, apperr.New(apperr.Invalid, "subagent_spawn only works inside a Dory thread")
		}
		if strings.TrimSpace(in.Prompt) == "" {
			return nil, apperr.New(apperr.Invalid, "subagent_spawn needs a prompt")
		}
		parent, err := s.Store.Threads().Get(ctx, id)
		if err != nil {
			return nil, err
		}
		req, err := threadInput(ctx, s, in, parent.NodeID, parent.ProjectID, parent.Provider)
		if err != nil {
			return nil, err
		}
		switch strings.ToLower(strings.TrimSpace(in.Workspace)) {
		case "":
			// Default: isolated worktree for code threads with a repo, handled in prepareWorkspaceMode.
		case "worktree":
			wt := true
			req.Worktree = &wt
		case "inherit":
			wt := false
			req.Worktree = &wt
		default:
			return nil, apperr.New(apperr.Invalid, "workspace must be \"worktree\" or \"inherit\"")
		}
		child, task, err := s.Threads.Spawn(ctx, id, req)
		if err != nil {
			return nil, err
		}
		return map[string]any{"task_id": task.ID, "thread_id": child.ID, "title": child.Title, "provider": child.Provider, "model": child.Model, "effort": child.Effort,
			"environment": child.NodeID, "status": task.Status, "next": "Its result will arrive here as a message when it finishes. Do not poll it; continue with other work or end your turn."}, nil
	})
	add(ts, "subagent_status", "Read a delegated task by task_id (status and result), or list this thread's tasks. Do not poll subagent_status, sleep or loop: the child's end wakes you.", func(ctx context.Context, in struct {
		TaskID string `json:"task_id,omitempty"`
	}) (any, error) {
		id := caller(ctx)
		if in.TaskID == "" {
			if id == "" {
				return nil, apperr.New(apperr.Invalid, "subagent_status needs task_id outside a Dory thread")
			}
			return m.Delegations(ctx, id)
		}
		d, err := m.Delegation(ctx, in.TaskID, true)
		if err != nil {
			return nil, err
		}
		out := map[string]any{"task": d}
		if child, err := s.Store.Threads().Get(ctx, d.ChildThreadID); err == nil {
			out["child"] = threadSummary(ctx, m, child)
		}
		return out, nil
	})
	add(ts, "subagent_cancel", "Cancel a delegated task by task_id and archive its child; use it to cancel a child you no longer need. If the child is still working, ask the user before stopping it; without confirmation the turn keeps running.", func(ctx context.Context, in struct {
		TaskID string `json:"task_id"`
	}) (any, error) {
		if strings.TrimSpace(in.TaskID) == "" {
			return nil, apperr.New(apperr.Invalid, "subagent_cancel needs task_id")
		}
		d, err := m.CancelDelegation(ctx, in.TaskID)
		if err != nil {
			return nil, err
		}
		out := map[string]any{"task_id": d.ID, "status": d.Status, "archived": false, "interrupted": false}
		if d.Status != "cancelled" {
			out["next"] = "The task had already ended; its child keeps its result and its thread."
			return out, nil
		}
		// A stale cancellation must not touch a later turn the child started
		// after this delegation ended.
		latest, err := m.IsLatestDelegation(ctx, d.ParentThreadID, d.ChildThreadID, d.ID)
		if err != nil {
			return nil, err
		}
		if !latest {
			out["next"] = "A newer delegation of this child exists; its turn was not touched."
			return out, nil
		}
		child, err := s.Store.ThreadIncludingArchived(ctx, d.ChildThreadID)
		if err != nil {
			return nil, err
		}
		if child.ArchivedAt != nil {
			out["archived"] = true
			return out, nil
		}
		active := child.Status == "working" || (child.NodeID == s.Node.ID && m.Running(child.ID))
		if active {
			ok, how := confirmInterrupt(ctx, s, "Subagente en marcha", fmt.Sprintf("«%s» (%s) sigue trabajando. ¿Detener su turno y archivar el subagente? La cancelación ya está registrada.", child.Title, child.ID))
			out["confirmation"] = how
			if !ok {
				out["next"] = "The cancellation is kept; the child was neither stopped nor archived."
				return out, nil
			}
		}
		if err := s.Threads.Archive(ctx, d.ChildThreadID, app.ArchiveOptions{KeepWorktree: true, StrictInterrupt: true}); err != nil {
			out["error"] = err.Error()
			out["next"] = "The cancellation is kept; the child could not be archived."
			return out, nil
		}
		out["archived"], out["interrupted"] = true, active
		return out, nil
	})
	add(ts, "thread_archive", "Archive a thread with its subagents (\"archiva este hilo\") and keep their folders. Stopping a running turn needs the user's confirmation. Archiving this thread runs after this turn ends. To archive several threads use one call, without listing them first: thread_ids, or a selection with projects, environments and providers (any value of each list, all the lists given), or all. A batch never stops running turns and returns archived, skipped (already archived or active) and failed with their reasons.", func(ctx context.Context, in threadArchiveInput) (any, error) {
		if in.batch() {
			return archiveBatch(ctx, s, in)
		}
		id, err := target(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		scope := app.ArchiveScope(strings.TrimSpace(in.Scope))
		if scope == "" {
			scope = app.ArchiveScopeThread
		}
		if scope != app.ArchiveScopeThread && scope != app.ArchiveScopeSubagents {
			return nil, apperr.New(apperr.Invalid, "scope must be thread or subagents")
		}
		callerID := caller(ctx)
		// Archiving the calling thread cannot happen during its own turn: that
		// turn is excluded now and the archival is deferred until it ends.
		includesCaller := scope == app.ArchiveScopeThread && id == callerID
		bg := context.WithoutCancel(ctx)
		req := app.ArchiveGroupRequest{ThreadID: id, Scope: scope, KeepWorktree: true}
		if includesCaller {
			req.ExcludeActiveID = callerID
		}
		res, err := s.Threads.ArchiveGroup(bg, req)
		if err != nil {
			return nil, err
		}
		out := archiveResult(res)
		if res.NeedsConfirmation {
			ok, how := confirmInterrupt(ctx, s, "Archivar con turnos en marcha", archiveQuestion(id, scope, res))
			out["confirmation"] = how
			if !ok {
				return out, nil
			}
		}
		if includesCaller {
			confirmed, expected := res.NeedsConfirmation, res.ActiveIDs
			m.DeferAfterTurn(callerID, func() { archiveAfterTurn(bg, s, id, scope, confirmed, expected) })
			out["scheduled"] = true
			out["next"] = "End your turn now: the archival runs when this turn ends and its reply is saved."
			return out, nil
		}
		if res.NeedsConfirmation {
			res, err = s.Threads.ArchiveGroup(bg, app.ArchiveGroupRequest{
				ThreadID: id, Scope: scope, KeepWorktree: true,
				AllowInterrupt: true, ExpectedActiveIDs: res.ActiveIDs,
			})
			if err != nil {
				return nil, err
			}
			out = archiveResult(res)
		}
		out["scheduled"] = false
		return out, nil
	})
	add(ts, "thread_stop", "Stop a thread's running turn and drop its queue.", func(ctx context.Context, in struct {
		ThreadID string `json:"thread_id"`
	}) (any, error) {
		if in.ThreadID == "" {
			return nil, apperr.New(apperr.Invalid, "thread_stop needs thread_id")
		}
		if err := m.Interrupt(ctx, in.ThreadID); err != nil {
			return nil, err
		}
		return map[string]any{"thread_id": in.ThreadID, "stopped": true}, nil
	})
	add(ts, "thread_migrate", "Migrate a thread (this one by default) to another connected node without creating a new thread, preserving its history, native session and git state. Use list_environments to discover nodes. Clones the repository on the target node if missing by default. Migrating this thread runs after this turn ends.", func(ctx context.Context, in threadMigrateInput) (any, error) {
		id, err := target(ctx, in.ThreadID)
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(in.Environment) == "" {
			return nil, apperr.New(apperr.Invalid, "environment is required")
		}
		targetNodeID, err := findEnvironment(ctx, s, in.Environment)
		if err != nil {
			return nil, err
		}
		t, err := s.Store.Threads().Get(ctx, id)
		if err != nil {
			return nil, err
		}
		var peers app.MigratePeerClient
		if s.PeerClient != nil {
			peers = s.PeerClient
		}
		deps := app.MigrateDeps{
			Store:   s.Store,
			Runtime: s.Runtime,
			Peers:   peers,
			NodeID:  s.Node.ID,
		}
		if err := app.ValidateMigrateThread(ctx, deps, t, targetNodeID); err != nil {
			return nil, err
		}
		cloneIfMissing := true
		if in.CloneIfMissing != nil {
			cloneIfMissing = *in.CloneIfMissing
		}
		req := app.MigrateThreadRequest{
			ThreadID:       id,
			TargetNodeID:   targetNodeID,
			CloneIfMissing: cloneIfMissing,
			BranchConflict: strings.TrimSpace(in.BranchConflict),
		}
		if id == caller(ctx) && t.NodeID == s.Node.ID && m.Running(id) {
			bg := context.WithoutCancel(ctx)
			m.DeferAfterTurn(id, func() { migrateAfterTurn(bg, s, deps, req) })
			return map[string]any{
				"thread_id":      id,
				"target_node_id": targetNodeID,
				"scheduled":      true,
				"next":           "End your turn now: the migration runs when this turn ends and its reply is saved.",
			}, nil
		}
		res, err := app.MigrateThread(ctx, deps, req)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"thread_id":             res.Thread.ID,
			"node_id":               res.Thread.NodeID,
			"branch":                res.Thread.Branch,
			"worktree_path":         res.WorktreePath,
			"isolated_due_to_dirty": res.IsolatedDueToDirty,
			"derived_branch":        res.DerivedBranch,
			"native_session":        res.NativeSession,
			"cloned_repo":           res.ClonedRepo,
			"scheduled":             false,
		}, nil
	})
}

type threadMigrateInput struct {
	ThreadID       string `json:"thread_id,omitempty" jsonschema:"Thread to migrate; this one by default"`
	Environment    string `json:"environment" jsonschema:"Target node id or name from list_environments"`
	CloneIfMissing *bool  `json:"clone_if_missing,omitempty" jsonschema:"Clone the repository on the target node if missing; default true"`
	BranchConflict string `json:"branch_conflict,omitempty" jsonschema:"How to handle a branch conflict on the target node: new_branch or remove_worktree"`
}

type threadArchiveInput struct {
	ThreadID     string   `json:"thread_id,omitempty" jsonschema:"Thread to archive; this one by default"`
	ThreadIDs    []string `json:"thread_ids,omitempty" jsonschema:"Several threads to archive with their subagents, instead of thread_id and scope"`
	Projects     []string `json:"projects,omitempty" jsonschema:"Archive the threads of any of these projects (id, slug or name)"`
	Environments []string `json:"environments,omitempty" jsonschema:"Archive the threads of any of these nodes (id or name)"`
	Providers    []string `json:"providers,omitempty" jsonschema:"Archive the threads that use any of these harness ids, e.g. claude or codex"`
	All          bool     `json:"all,omitempty" jsonschema:"Archive every thread; only when the user asks for all of them"`
	Scope        string   `json:"scope,omitempty" jsonschema:"thread (default) archives the thread and its subagents; subagents archives only its subagents"`
}

// batch reports whether the call selects several threads. An empty list counts,
// so it is rejected later instead of archiving the calling thread.
func (in threadArchiveInput) batch() bool { return in.ThreadIDs != nil || in.filtered() || in.All }

func (in threadArchiveInput) filtered() bool {
	return in.Projects != nil || in.Environments != nil || in.Providers != nil
}

const (
	confirmInterruptLabel = "Sí, detener el turno y archivar"
	declineInterruptLabel = "No, dejarlo como está"
)

// confirmInterrupt asks the user in the calling thread. An agent cannot
// authorize stopping work by itself, so a missing thread, a refusal and an
// unanswered question all mean no.
func confirmInterrupt(ctx context.Context, s *Deps, header, question string) (bool, string) {
	id := caller(ctx)
	if id == "" {
		return false, "no_thread"
	}
	answers, err := s.Runtime.Ask(ctx, id, []runtime.Question{{
		Header:   header,
		Question: question,
		Options:  []runtime.Option{{Label: confirmInterruptLabel}, {Label: declineInterruptLabel}},
	}})
	if err != nil || len(answers) == 0 {
		return false, "not_confirmed"
	}
	for _, a := range answers[0] {
		switch strings.ToLower(strings.TrimSpace(a)) {
		case strings.ToLower(confirmInterruptLabel), "sí", "si", "yes":
			return true, "confirmed"
		}
	}
	return false, "declined"
}

// archiveResult is what both thread_archive paths return about the group.
func archiveResult(res app.ArchiveGroupResult) map[string]any {
	return map[string]any{
		"scope": string(res.Scope), "thread_id": res.ThreadID,
		"archived": res.Archived, "skipped": res.Skipped, "pending": res.Pending, "failed": res.Failed,
		"needs_confirmation": res.NeedsConfirmation, "active_ids": res.ActiveIDs, "active_count": res.ActiveCount,
	}
}

// archiveBatch archives the selected threads and reports each one. The calling
// thread is archived once its turn ends, and only when listed by id.
func archiveBatch(ctx context.Context, s *Deps, in threadArchiveInput) (any, error) {
	if strings.TrimSpace(in.ThreadID) != "" || strings.TrimSpace(in.Scope) != "" {
		return nil, apperr.New(apperr.Invalid, "thread_id and scope cannot be combined with a selection of several threads")
	}
	if (in.ThreadIDs != nil && (in.filtered() || in.All)) || (in.All && in.filtered()) {
		return nil, apperr.New(apperr.Invalid, "use only one of thread_ids, all, or projects/environments/providers")
	}
	for name, list := range map[string][]string{"thread_ids": in.ThreadIDs, "projects": in.Projects, "environments": in.Environments, "providers": in.Providers} {
		if list == nil {
			continue
		}
		if len(list) == 0 || slices.ContainsFunc(list, func(v string) bool { return strings.TrimSpace(v) == "" }) {
			return nil, apperr.Newf(apperr.Invalid, "%s is empty or contains an empty value", name)
		}
	}
	callerID, includesCaller := caller(ctx), false
	selected := in.ThreadIDs
	if selected == nil {
		var err error
		if selected, err = selectThreads(ctx, s, in); err != nil {
			return nil, err
		}
	}
	ids := make([]string, 0, len(selected))
	for _, id := range selected {
		id = strings.TrimSpace(id)
		if id == callerID {
			includesCaller = in.ThreadIDs != nil
			continue
		}
		ids = append(ids, id)
	}
	bg := context.WithoutCancel(ctx)
	res := s.Threads.ArchiveBatch(bg, ids)
	out := map[string]any{"archived": res.Archived, "skipped": res.Skipped, "failed": res.Failed, "scheduled": includesCaller}
	if includesCaller {
		s.Runtime.DeferAfterTurn(callerID, func() { archiveAfterTurn(bg, s, callerID, app.ArchiveScopeThread, false, nil) })
		out["next"] = "End your turn now: this thread is archived when this turn ends and its reply is saved."
	}
	return out, nil
}

// selectThreads lists the unarchived threads that match every filter given.
// Subagents follow their parent, so one is selected on its own only when its
// parent is already archived.
func selectThreads(ctx context.Context, s *Deps, in threadArchiveInput) ([]string, error) {
	projects, nodes, providers := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, name := range in.Projects {
		p, err := findProjectByName(ctx, s.Store, strings.TrimSpace(name))
		if err != nil {
			return nil, err
		}
		projects[p.ID] = true
	}
	for _, name := range in.Environments {
		// The threads of a disconnected node are reported one by one as failed.
		id, _, err := lookupEnvironment(ctx, s, name)
		if err != nil {
			return nil, err
		}
		nodes[id] = true
	}
	if in.Providers != nil {
		known := s.Runtime.Providers(ctx)
		for _, name := range in.Providers {
			name = strings.ToLower(strings.TrimSpace(name))
			if !slices.ContainsFunc(known, func(st runtime.Status) bool { return st.ID == name }) {
				return nil, apperr.Newf(apperr.NotFound, "unknown provider %q; use list_models", name)
			}
			providers[name] = true
		}
	}
	threads, err := s.Store.Threads().ListAll(ctx, data.Filter{})
	if err != nil {
		return nil, err
	}
	open := map[string]bool{}
	for _, t := range threads {
		open[t.ID] = true
	}
	var ids []string
	for _, t := range threads {
		switch {
		case t.ParentID != nil && open[*t.ParentID]:
		case in.Projects != nil && (t.ProjectID == nil || !projects[*t.ProjectID]):
		case in.Environments != nil && !nodes[t.NodeID]:
		case in.Providers != nil && !providers[t.Provider]:
		default:
			ids = append(ids, t.ID)
		}
	}
	return ids, nil
}

// archiveQuestion says what stopping the turn of each active target means.
func archiveQuestion(id string, scope app.ArchiveScope, res app.ArchiveGroupResult) string {
	what := "el hilo y sus subagentes"
	if scope == app.ArchiveScopeSubagents {
		what = "los subagentes"
	}
	return fmt.Sprintf("Archivar %s de %s detendrá %d turno(s) en marcha (%s). ¿Continuar?",
		what, id, res.ActiveCount, strings.Join(res.ActiveIDs, ", "))
}

// migrateAfterTurn runs a deferred migration once the calling thread's turn ends.
func migrateAfterTurn(ctx context.Context, s *Deps, deps app.MigrateDeps, req app.MigrateThreadRequest) {
	if _, err := app.MigrateThread(ctx, deps, req); err != nil {
		s.Runtime.Note(ctx, req.ThreadID, fmt.Sprintf("No se pudo migrar el hilo: %v", err))
	}
}

// archiveAfterTurn revalidates the group once the calling thread's turn ended.
// Work that appeared meanwhile needs a new authorization, so it is never
// stopped behind the user's back; the failure stays visible in the thread.
func archiveAfterTurn(ctx context.Context, s *Deps, id string, scope app.ArchiveScope, confirmed bool, expected []string) {
	res, err := s.Threads.ArchiveGroup(ctx, app.ArchiveGroupRequest{
		ThreadID: id, Scope: scope, KeepWorktree: true,
		AllowInterrupt: confirmed, ExpectedActiveIDs: expected,
	})
	switch {
	case err != nil:
		s.Runtime.Note(ctx, id, fmt.Sprintf("No se pudo archivar el hilo: %v", err))
	case res.NeedsConfirmation:
		s.Runtime.Note(ctx, id, fmt.Sprintf("El archivado quedó pendiente: hay %d turno(s) nuevo(s) en marcha (%s). Repite thread_archive si quieres detenerlos.",
			res.ActiveCount, strings.Join(res.ActiveIDs, ", ")))
	case len(res.Failed) > 0:
		var parts []string
		for _, f := range res.Failed {
			parts = append(parts, fmt.Sprintf("%s (%s): %s", f.Title, f.ThreadID, f.Error))
		}
		s.Runtime.Note(ctx, id, "El archivado terminó con fallos: "+strings.Join(parts, "; "))
	}
}

func threadSummary(ctx context.Context, m *runtime.Manager, t data.Thread) map[string]any {
	out := map[string]any{"id": t.ID, "title": t.Title, "provider": t.Provider, "model": t.Model, "effort": t.Effort,
		"status": t.Status, "parent_id": t.ParentID, "side_of": t.SideOf, "task_id": t.TaskID, "project_id": t.ProjectID, "node_id": t.NodeID,
		"last_activity_at": t.LastActivityAt, "unread": t.Unread, "state_stale": t.StateStale, "archived": t.ArchivedAt != nil}
	if reqs, err := m.Requests(ctx, t.ID); err == nil {
		out["pending_requests"] = len(reqs)
	}
	return out
}

func activity(t data.Thread) string {
	if t.LastActivityAt != nil {
		return *t.LastActivityAt
	}
	return t.CreatedAt
}

// PeerLister lists the nodes of the mesh.
type PeerLister interface {
	Peers(context.Context) ([]mesh.Peer, error)
}

// findEnvironment resolves a node id or name; empty is this node.
func findEnvironment(ctx context.Context, s *Deps, name string) (string, error) {
	id, connected, err := lookupEnvironment(ctx, s, name)
	if err == nil && !connected {
		return "", apperr.Newf(apperr.NodeOffline, "the environment %s is not connected", strings.TrimSpace(name))
	}
	return id, err
}

// lookupEnvironment resolves a node even when it is not connected.
func lookupEnvironment(ctx context.Context, s *Deps, name string) (id string, connected bool, err error) {
	name = strings.TrimSpace(name)
	if name == "" || name == "local" || name == s.Node.ID || strings.EqualFold(name, s.Node.Name) {
		return s.Node.ID, true, nil
	}
	if peers := s.Peers; peers != nil {
		list, err := peers.Peers(ctx)
		if err != nil {
			return "", false, err
		}
		for _, p := range list {
			if !p.Revoked && (p.ID == name || strings.EqualFold(p.Name, name)) {
				return p.ID, p.Connected, nil
			}
		}
	}
	return "", false, apperr.Newf(apperr.NotFound, "unknown environment %q; use list_environments", name)
}

// findProjectByName resolves a project id, slug or name.
func findProjectByName(ctx context.Context, store *data.Store, name string) (data.Project, error) {
	projects, err := store.Projects().ListAll(ctx, data.Filter{})
	if err != nil {
		return data.Project{}, err
	}
	for _, p := range projects {
		if p.ID == name || strings.EqualFold(p.Slug, name) || strings.EqualFold(p.Name, name) {
			return p, nil
		}
	}
	return data.Project{}, apperr.Newf(apperr.NotFound, "unknown project %q; use list_projects", name)
}

type newThreadInput struct {
	Prompt      string `json:"prompt,omitempty" jsonschema:"First message; a subagent needs it and gets nothing else from this conversation"`
	Title       string `json:"title,omitempty"`
	Provider    string `json:"provider,omitempty" jsonschema:"Harness id from list_models; optional when model can be resolved from the node catalog"`
	Model       string `json:"model,omitempty" jsonschema:"Model slug, display name or fuzzy name (e.g. Astra 6.3); provider is inferred when omitted"`
	Effort      string `json:"effort,omitempty"`
	Project     string `json:"project,omitempty" jsonschema:"Project id, slug or name; this thread's by default"`
	Environment string `json:"environment,omitempty" jsonschema:"Node id or name to run on (list_environments); this thread's by default"`
	TaskID      string `json:"task_id,omitempty" jsonschema:"Task to link the new thread to"`
	Mode        string `json:"mode,omitempty" jsonschema:"code or chat; inherits this thread's mode by default"`
	Workspace   string `json:"workspace,omitempty" jsonschema:"For subagent_spawn: worktree (default, isolated git worktree) or inherit (share the parent's folder and branch)"`
}

// modelMatchKey folds a model name or id so display names and slugs compare
// alike: "Astra 6.3", "astra-6-3" and "astra-v6.3" all become "astra-6-3".
func modelMatchKey(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	s = strings.TrimPrefix(s, "claude-")
	parts := strings.FieldsFunc(s, func(r rune) bool {
		return r == ' ' || r == '-' || r == '.' || r == '_'
	})
	for i, p := range parts {
		if len(p) >= 2 && p[0] == 'v' && p[1] >= '0' && p[1] <= '9' {
			parts[i] = p[1:]
		}
	}
	return strings.Join(parts, "-")
}

// matchModelScore ranks how a catalog model matches a fuzzy query: 0 exact
// slug/name/resolved id, 1 normalized equal, 2 partial contained, -1 none.
func matchModelScore(model harness.Model, query string) int {
	query = strings.TrimSpace(query)
	if query == "" {
		return -1
	}
	fields := []string{model.Slug, model.Name, model.ResolvedModel}
	for _, field := range fields {
		if field != "" && strings.EqualFold(field, query) {
			return 0
		}
	}
	want := modelMatchKey(query)
	if want != "" {
		for _, field := range fields {
			if field == "" {
				continue
			}
			if modelMatchKey(field) == want {
				return 1
			}
			if idx := strings.LastIndex(field, "/"); idx >= 0 && modelMatchKey(field[idx+1:]) == want {
				return 1
			}
		}
	}
	lower := strings.ToLower(query)
	for _, field := range fields {
		if field == "" {
			continue
		}
		if strings.Contains(strings.ToLower(field), lower) || (want != "" && strings.Contains(modelMatchKey(field), want)) {
			return 2
		}
	}
	return -1
}

type modelCandidate struct {
	provider string
	model    harness.Model
	favorite bool
	score    int
}

// pickModelCandidate chooses one match: best match tier first, then favorite,
// then the current thread's provider; remaining ties are a clear ambiguity.
func pickModelCandidate(candidates []modelCandidate, currentProvider, query string) (modelCandidate, error) {
	best := candidates[0].score
	var top []modelCandidate
	for _, c := range candidates {
		switch {
		case c.score < best:
			best, top = c.score, []modelCandidate{c}
		case c.score == best:
			top = append(top, c)
		}
	}
	if len(top) > 1 {
		if favs := slices.DeleteFunc(slices.Clone(top), func(c modelCandidate) bool { return !c.favorite }); len(favs) > 0 {
			top = favs
		}
	}
	if len(top) > 1 && currentProvider != "" {
		if current := slices.DeleteFunc(slices.Clone(top), func(c modelCandidate) bool { return c.provider != currentProvider }); len(current) > 0 {
			top = current
		}
	}
	if len(top) == 1 {
		return top[0], nil
	}
	slices.SortFunc(top, func(a, b modelCandidate) int {
		if n := strings.Compare(a.provider, b.provider); n != 0 {
			return n
		}
		return strings.Compare(a.model.Slug, b.model.Slug)
	})
	options := make([]string, 0, min(len(top), 3))
	for _, c := range top[:min(len(top), 3)] {
		label := c.provider + "/" + c.model.Slug
		if c.model.Name != "" && !strings.EqualFold(c.model.Name, c.model.Slug) {
			label += " (" + c.model.Name + ")"
		}
		options = append(options, label)
	}
	if len(top) > 3 {
		options = append(options, fmt.Sprintf("and %d more", len(top)-3))
	}
	return modelCandidate{}, apperr.Newf(apperr.Invalid, "model %q is ambiguous; pass provider: %s", query, strings.Join(options, ", "))
}

// resolveModelChoice resolves a fuzzy model name to a provider and canonical
// slug. With provider present it only normalizes within that provider and
// leaves unknown names for the runtime fallback; without provider it searches
// the installed catalog and breaks ties by favorite and current provider.
func resolveModelChoice(ctx context.Context, s *Deps, provider, model, currentProvider string) (string, string, error) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	model = strings.TrimSpace(model)
	if model == "" || s.Runtime == nil {
		return provider, model, nil
	}
	statuses := s.Runtime.Providers(ctx)
	favs, _ := s.Store.FavoriteModels(ctx)
	isFavorite := favoriteChecker(favs)
	if provider != "" {
		var candidates []modelCandidate
		for _, st := range statuses {
			if st.ID != provider || !st.Installed || !st.Enabled {
				continue
			}
			for _, md := range st.Models {
				if score := matchModelScore(md, model); score >= 0 {
					candidates = append(candidates, modelCandidate{provider: st.ID, model: md, favorite: isFavorite(st.ID, md), score: score})
				}
			}
		}
		if len(candidates) == 0 {
			return provider, model, nil
		}
		chosen, err := pickModelCandidate(candidates, provider, model)
		if err != nil {
			return "", "", err
		}
		return chosen.provider, chosen.model.Slug, nil
	}
	var candidates []modelCandidate
	for _, st := range statuses {
		if !st.Installed || !st.Enabled {
			continue
		}
		for _, md := range st.Models {
			if score := matchModelScore(md, model); score >= 0 {
				candidates = append(candidates, modelCandidate{provider: st.ID, model: md, favorite: isFavorite(st.ID, md), score: score})
			}
		}
	}
	if len(candidates) == 0 {
		return "", "", apperr.Newf(apperr.Invalid, "model %q is not offered by an installed provider; use list_models", model)
	}
	chosen, err := pickModelCandidate(candidates, currentProvider, model)
	if err != nil {
		return "", "", err
	}
	return chosen.provider, chosen.model.Slug, nil
}

// threadInput resolves the names accepted by MCP before calling the application.
func threadInput(ctx context.Context, s *Deps, in newThreadInput, node string, project *string, currentProvider string) (app.CreateThread, error) {
	if in.Environment != "" {
		node = in.Environment
	}
	node, err := findEnvironment(ctx, s, node)
	if err != nil {
		return app.CreateThread{}, err
	}
	if in.Project != "" {
		p, err := findProjectByName(ctx, s.Store, in.Project)
		if err != nil {
			return app.CreateThread{}, err
		}
		project = &p.ID
	}
	var provider, model string
	if node != "" && s.Node.ID != "" && node != s.Node.ID {
		// A remote node can have its own providers and models, so the local
		// catalog cannot validate the choice.
		provider, model = in.Provider, in.Model
	} else {
		provider, model, err = resolveModelChoice(ctx, s, in.Provider, in.Model, currentProvider)
		if err != nil {
			return app.CreateThread{}, err
		}
	}
	req := app.CreateThread{Node: node, CreateThreadRequest: peerapi.CreateThreadRequest{
		ProjectID: project, Provider: provider, Model: model, Effort: in.Effort, Title: in.Title, Text: in.Prompt,
		Mode: in.Mode,
	}}
	if in.TaskID != "" {
		req.TaskID = &in.TaskID
	}
	return req, nil
}

func clip(text string) string {
	if r := []rune(text); len(r) > resultChars {
		return string(r[:resultChars]) + "…"
	}
	return text
}
