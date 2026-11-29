package mcp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func TestParseClosingIssues(t *testing.T) {
	body := "Fixes #12, closes: org/demo#34, resolves #12, closes other/repo#99, Resolved #56."
	got := parseClosingIssues(body, "org/demo")
	want := []int64{12, 34, 56}
	if !slices.Equal(got, want) {
		t.Fatalf("parseClosingIssues = %v, want %v", got, want)
	}
}

func setupIssueLinkEnv(t *testing.T, ghHandler http.HandlerFunc) (*data.Store, *app.Tasks, *github.Client, data.Project, data.Repository, data.Thread) {
	t.Helper()
	ctx := t.Context()
	db, err := localdb.Open(ctx, filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	p, err := store.Projects().Create(ctx, data.Project{Slug: "demo", Name: "Demo"})
	if err != nil {
		t.Fatal(err)
	}
	r, err := store.Repositories().Create(ctx, data.Repository{
		ProjectID:     p.ID,
		RemoteURL:     "https://github.com/org/demo.git",
		DefaultBranch: "main",
	})
	if err != nil {
		t.Fatal(err)
	}
	th, err := store.Threads().Create(ctx, data.Thread{
		ProjectID: &p.ID,
		Title:     "Test thread",
		Branch:    "feat/test",
	})
	if err != nil {
		t.Fatal(err)
	}
	var gh *github.Client
	if ghHandler != nil {
		srv := httptest.NewServer(ghHandler)
		t.Cleanup(srv.Close)
		t.Setenv("DORY_GITHUB_TOKEN", "test-token")
		gh = github.New(nil, &github.Auth{})
		gh.Base = srv.URL
	}
	tasks := &app.Tasks{
		Store:  store,
		GitHub: gh,
		Providers: []app.TaskProvider{
			&app.InternalProvider{Store: store},
			&app.GitHubProvider{Store: store, GitHub: gh},
		},
	}
	return store, tasks, gh, p, r, th
}

func callMCPTool(t *testing.T, deps *Deps, threadID, name string, args map[string]any) map[string]any {
	t.Helper()
	secret := "test-secret-0123456789abcdef"
	h := auth.Middleware(nil, config.Config{}, secret)(Handler(deps))
	body, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      name,
			"arguments": args,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/mcp?thread="+threadID, strings.NewReader(string(body)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	req.Header.Set("Authorization", "Bearer "+auth.AgentMCPToken(secret, threadID))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("tool %s HTTP %d: %s", name, rec.Code, rec.Body.String())
	}
	var rpc struct {
		Result struct {
			IsError bool `json:"isError"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &rpc); err != nil {
		t.Fatalf("unmarshal rpc: %v (%s)", err, rec.Body.String())
	}
	if rpc.Result.IsError {
		t.Fatalf("tool %s error: %v", name, rpc.Result.Content)
	}
	var out map[string]any
	if len(rpc.Result.Content) > 0 {
		_ = json.Unmarshal([]byte(rpc.Result.Content[0].Text), &out)
	}
	return out
}

func TestCreateIssueAtomicLink(t *testing.T) {
	ctx := t.Context()
	store, tasks, gh, _, _, th := setupIssueLinkEnv(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/repos/org/demo/issues" {
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"number":   42,
				"node_id":  "I_kwDO42",
				"title":    "Fix bug",
				"body":     "Details",
				"state":    "open",
				"html_url": "https://github.com/org/demo/issues/42",
			})
			return
		}
		http.NotFound(w, r)
	})
	deps := &Deps{Store: store, Tasks: tasks, GitHub: gh}

	res := callMCPTool(t, deps, th.ID, "create_issue", map[string]any{
		"title": "Fix bug",
		"body":  "Details",
	})
	if int(res["number"].(float64)) != 42 {
		t.Fatalf("unexpected number: %v", res)
	}
	taskID, _ := res["task_id"].(string)
	if taskID == "" {
		t.Fatalf("missing task_id: %v", res)
	}

	// Only one task exists, it is source=github, and the thread is linked to it.
	all, err := store.Tasks().ListAll(ctx, data.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 1 || all[0].Source != "github" || all[0].Number == nil || *all[0].Number != 42 {
		t.Fatalf("expected single github task #42, got %+v", all)
	}
	gotTh, err := store.Threads().Get(ctx, th.ID)
	if err != nil || gotTh.TaskID == nil || *gotTh.TaskID != taskID {
		t.Fatalf("thread not linked to %s: %+v", taskID, gotTh.TaskID)
	}
}

func TestCreatePullAutoLinksClosingIssue(t *testing.T) {
	ctx := t.Context()
	store, tasks, gh, p, repo, th := setupIssueLinkEnv(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/repos/org/demo/pulls":
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"number":   77,
				"title":    "Fix #123",
				"state":    "open",
				"html_url": "https://github.com/org/demo/pull/77",
				"head":     map[string]any{"ref": "feat/test"},
				"base":     map[string]any{"ref": "main"},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/repos/org/demo/issues/123":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"number":   123,
				"node_id":  "I_kwDO123",
				"title":    "Original issue",
				"state":    "open",
				"html_url": "https://github.com/org/demo/issues/123",
			})
		default:
			http.NotFound(w, r)
		}
	})
	deps := &Deps{Store: store, Tasks: tasks, GitHub: gh}

	// Case A: thread has an internal task without issue_number -> promoted & linked to PR.
	internalTask, err := store.EnsureThreadTask(ctx, th.ID, "Work in progress", "")
	if err != nil {
		t.Fatal(err)
	}
	callMCPTool(t, deps, th.ID, "create_pull", map[string]any{
		"title": "Fix #123",
		"body":  "Closes #123",
	})
	updated, err := store.Tasks().Get(ctx, internalTask.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Source != "github" || updated.Number == nil || *updated.Number != 123 {
		t.Fatalf("expected task promoted to issue #123, got %+v", updated)
	}
	if updated.PRNumber == nil || *updated.PRNumber != 77 {
		t.Fatalf("expected pr_number=77, got %+v", updated.PRNumber)
	}

	// Case B: thread with no task -> reuses existing task for #123.
	th2, err := store.Threads().Create(ctx, data.Thread{ProjectID: &p.ID, Title: "Second thread", Branch: "feat/test2"})
	if err != nil {
		t.Fatal(err)
	}
	callMCPTool(t, deps, th2.ID, "create_pull", map[string]any{
		"title": "Another PR",
		"body":  "Fixes org/demo#123",
	})
	gotTh2, err := store.Threads().Get(ctx, th2.ID)
	if err != nil || gotTh2.TaskID == nil || *gotTh2.TaskID != internalTask.ID {
		t.Fatalf("expected th2 linked to %s, got %+v", internalTask.ID, gotTh2.TaskID)
	}

	// Case C: thread whose task already has another issue_number -> not overwritten.
	th3, err := store.Threads().Create(ctx, data.Thread{ProjectID: &p.ID, Title: "Third thread", Branch: "feat/test3"})
	if err != nil {
		t.Fatal(err)
	}
	otherTask, err := store.EnsureThreadTaskWith(ctx, th3.ID, data.EnsureTaskInput{
		Title:        "Other issue",
		RepositoryID: repo.ID,
		IssueNumber:  999,
	})
	if err != nil {
		t.Fatal(err)
	}
	callMCPTool(t, deps, th3.ID, "create_pull", map[string]any{
		"title": "PR mentioning 123",
		"body":  "Closes #123",
	})
	stillOther, err := store.Tasks().Get(ctx, otherTask.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stillOther.IssueNumber == nil || *stillOther.IssueNumber != 999 {
		t.Fatalf("issue_number was overwritten: %+v", stillOther)
	}
}

func TestEnsureThreadTaskWithIssueNumber(t *testing.T) {
	ctx := t.Context()
	store, tasks, gh, p, repo, th := setupIssueLinkEnv(t, nil)
	deps := &Deps{Store: store, Tasks: tasks, GitHub: gh}

	// 1. Reuses a cached GitHub issue in one call.
	err := app.UpsertExternalTaskCache(ctx, store.LocalDB(), repo.ID, "org/demo", github.Issue{
		NodeID: "I_kwDO55",
		Number: 55,
		Title:  "Cached issue",
		State:  "open",
		URL:    "https://github.com/org/demo/issues/55",
	}, "Cached body")
	if err != nil {
		t.Fatal(err)
	}
	res := callMCPTool(t, deps, th.ID, "ensure_thread_task", map[string]any{
		"issue_number": 55,
		"pr_number":    88,
	})
	if res["source"] != "github" || int(res["number"].(float64)) != 55 || int(res["pr_number"].(float64)) != 88 {
		t.Fatalf("expected adopted cached issue #55 with pr #88, got %v", res)
	}

	// 2. When not cached and GitHub is unconfigured, creates task directly with issue_number & pr_number.
	th2, err := store.Threads().Create(ctx, data.Thread{ProjectID: &p.ID, Title: "Uncached thread"})
	if err != nil {
		t.Fatal(err)
	}
	res2 := callMCPTool(t, deps, th2.ID, "ensure_thread_task", map[string]any{
		"title":        "New task with issue",
		"issue_number": 77,
		"pr_number":    99,
	})
	if int(res2["issue_number"].(float64)) != 77 || int(res2["pr_number"].(float64)) != 99 {
		t.Fatalf("expected task created directly with issue_number=77 & pr_number=99, got %v", res2)
	}
}
