package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/api"
	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/mesh"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/oplog"
)

// The tools are a contract with the agents and the dory-workflow skill: the
// list changes only together with them.
func TestToolNames(t *testing.T) {
	want := strings.Split("add_task_dependency,artifact_create,artifact_diff,artifact_edit,artifact_history,artifact_link,artifact_list,artifact_pdf_goto,artifact_pdf_path,artifact_read,artifact_rename,artifact_unlink,artifact_whiteboard_apply,artifact_whiteboard_image,artifact_whiteboard_view,artifact_write,ask_user,browser_activate,browser_click,browser_close,browser_console,browser_key,browser_navigate,browser_open,browser_read,browser_resize,browser_screenshot,browser_scroll,browser_show,browser_tabs,browser_type,comment_task,create_issue,create_project,create_pull,delete_skill,ensure_thread_task,generate_image,get_pull,get_skill,get_task,get_thread,html_preview,import_skill,instructions_edit,instructions_read,instructions_write,link_pull,link_thread,list_environments,list_models,list_projects,list_pulls,list_services,list_skills,list_task_threads,list_tasks,list_threads,merge_pull,plan_edit,plan_read,plan_write,recall,remember,remove_task_dependency,render_html,request_secret,review_pull,save_skill,save_task,search,session_start,set_skill_enabled,set_task_project,set_task_state,show_image,skill_delete_file,skill_write_file,start_service,stop_service,subagent_cancel,subagent_spawn,subagent_status,terminal_close,terminal_list,terminal_open,terminal_read,terminal_rename,terminal_run,terminal_write,thread_archive,thread_configure,thread_create,thread_send,thread_stop,unlink_pull,unlink_thread,update_pull", ",")
	want = append(want, "dory_screenshot", "dory_diagnostics", "set_project_path", "get_project", "create_empty_project", "update_project", "archive_project", "restore_project", "link_project_repository", "list_project_folders", "get_project_checkout", "list_github_repositories", "set_repository_path")
	var got []string
	for name := range toolsOf(t, build(&Deps{}, false, true)) {
		got = append(got, name)
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("tools changed:\n got %v\nwant %v", got, want)
	}
}

type fakePeers []mesh.Peer

func (f fakePeers) Peers(context.Context) ([]mesh.Peer, error) { return f, nil }

func TestCreateProjectTool(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	db, err := localdb.Open(ctx, filepath.Join(dir, "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	state := nodestate.New(db)
	settings := api.NewSettingsStore(state, api.Settings{})
	if got := settings.Get().Projects.Root; got != "~/repos" {
		t.Fatalf("default projects.root = %q, want ~/repos", got)
	}
	root := filepath.Join(dir, "projects")
	if err := settings.Set(api.Settings{Projects: api.ProjectSettings{Root: root}}); err != nil {
		t.Fatal(err)
	}

	// Prepare a local bare git remote.
	bare := filepath.Join(dir, "demo.git")
	runGit := func(cwd string, args ...string) {
		cmd := exec.Command("git", args...)
		cmd.Dir = cwd
		cmd.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=Test", "GIT_AUTHOR_EMAIL=test@example.com",
			"GIT_COMMITTER_NAME=Test", "GIT_COMMITTER_EMAIL=test@example.com",
		)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	runGit(dir, "init", "--bare", "--initial-branch=main", bare)
	seed := filepath.Join(dir, "seed")
	runGit(dir, "clone", bare, seed)
	if err := os.WriteFile(filepath.Join(seed, "README.md"), []byte("ok\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(seed, "add", "README.md")
	runGit(seed, "commit", "-m", "init")
	runGit(seed, "push", "-u", "origin", "main")

	deps := &Deps{
		Store:    store,
		Node:     Node{ID: log.Node(), Name: "local-node"},
		Projects: &app.Projects{Store: store, Settings: settings, Node: log.Node()},
		Peers:    fakePeers{{ID: "peer-offline", Name: "infra", Connected: false}},
	}

	const secret = "test-agent-secret"
	handler := auth.Middleware(nil, config.Config{}, secret)(Handler(deps))
	call := func(name string, args map[string]any) (string, bool) {
		body, _ := json.Marshal(map[string]any{
			"jsonrpc": "2.0", "id": 1, "method": "tools/call",
			"params": map[string]any{"name": name, "arguments": args},
		})
		req := httptest.NewRequestWithContext(ctx, "POST", "/mcp?thread=th-1", strings.NewReader(string(body)))
		req.Header.Set("Accept", "application/json, text/event-stream")
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+auth.AgentMCPToken(secret, "th-1"))
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		var reply struct {
			Result struct {
				Content []struct{ Text string }
				IsError bool
			}
		}
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &reply) != nil || len(reply.Result.Content) != 1 {
			t.Fatalf("MCP response %d: %s", rec.Code, rec.Body)
		}
		return reply.Result.Content[0].Text, reply.Result.IsError
	}

	text, isErr := call("create_project", map[string]any{"remote_url": bare})
	if isErr {
		t.Fatalf("create_project failed: %s", text)
	}
	var res app.RegisterResult
	if err := json.Unmarshal([]byte(text), &res); err != nil {
		t.Fatal(err)
	}
	wantPath := filepath.Join(root, "demo")
	if !res.Created || !res.Cloned || res.Path != wantPath || res.Project.Slug != "demo" || res.Environment != log.Node() {
		t.Fatalf("unexpected result: %+v", res)
	}

	// Disconnected environment returns node_offline.
	errText, isErr := call("create_project", map[string]any{"remote_url": bare, "environment": "infra"})
	if !isErr || !strings.HasPrefix(errText, "node_offline:") {
		t.Fatalf("expected node_offline error, got isErr=%v text=%q", isErr, errText)
	}

	mustCall := func(name string, args map[string]any) string {
		t.Helper()
		out, failed := call(name, args)
		if failed {
			t.Fatalf("%s: %s", name, out)
		}
		return out
	}
	ref := map[string]any{"project_id": res.Project.ID}
	mustCall("update_project", map[string]any{"project_id": res.Project.ID, "name": "Nuevo", "icon": "ph:Rocket", "color": "blue"})
	if detail := mustCall("get_project", ref); !strings.Contains(detail, wantPath) || !strings.Contains(detail, "ph:Rocket") {
		t.Fatal(detail)
	}
	if _, failed := call("set_repository_path", map[string]any{"repository_id": res.Repository.ID}); !failed {
		t.Fatal("missing path should fail")
	}
	for _, path := range []string{"", wantPath} {
		mustCall("set_repository_path", map[string]any{"repository_id": res.Repository.ID, "path": path})
		if detail := mustCall("get_project", ref); strings.Contains(detail, wantPath) != (path != "") {
			t.Fatal(detail)
		}
	}
	mustCall("archive_project", ref)
	if _, failed := call("get_project", ref); !failed {
		t.Fatal("archived project still active")
	}
	mustCall("restore_project", ref)
	if p, err := store.Projects().Get(ctx, res.Project.ID); err != nil || p.Name != "Nuevo" || p.Slug != "demo" || p.Color != "blue" {
		t.Fatalf("restored project: %+v %v", p, err)
	}
}
