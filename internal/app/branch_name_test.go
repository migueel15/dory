package app

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/mesh/peerapi"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/workspace"
)

type fakeBranchModel struct {
	model  runtime.TitleModel
	answer string
	err    error
	calls  int
	prompt string
}

func (f *fakeBranchModel) TitleModel() runtime.TitleModel { return f.model }
func (f *fakeBranchModel) OneShot(_ context.Context, _, _, prompt string) (string, error) {
	f.calls++
	f.prompt = prompt
	return f.answer, f.err
}

func TestSimpleBranch(t *testing.T) {
	got := SimpleBranch("Configuración rápida de árboles de trabajo y ramas extras")
	if got != "dory/configuracion-rapida-de-arboles-de-trabajo" {
		t.Fatalf("SimpleBranch = %q, want 6-word ascii kebab-case", got)
	}
	empty := SimpleBranch("!!!")
	if !strings.HasPrefix(empty, "dory/") || len(empty) != len("dory/")+8 {
		t.Fatalf("SimpleBranch empty = %q, want dory/<8 chars>", empty)
	}
}

func TestResolveBranchNameModes(t *testing.T) {
	ctx := context.Background()

	// Simple mode never calls the model.
	m := &fakeBranchModel{model: runtime.TitleModel{Provider: "p", Model: "m"}, answer: "feat/ignored"}
	namer := ModelBranchNamer{Runtime: m}
	got := ResolveBranchName(ctx, namer, BranchModeSimple, "", BranchContext{Title: "Añadir botón"}, nil)
	if got != "dory/anadir-boton" || m.calls != 0 {
		t.Fatalf("simple mode = %q (calls=%d), want dory/anadir-boton (calls=0)", got, m.calls)
	}

	// Conventional mode validates allowed types and falls back unknown type to feat.
	m = &fakeBranchModel{model: runtime.TitleModel{Provider: "p", Model: "m"}, answer: "fix/corregir-error"}
	got = ResolveBranchName(ctx, ModelBranchNamer{Runtime: m}, BranchModeConventional, "", BranchContext{Title: "Error"}, nil)
	if got != "fix/corregir-error" {
		t.Fatalf("conventional valid = %q, want fix/corregir-error", got)
	}
	m = &fakeBranchModel{model: runtime.TitleModel{Provider: "p", Model: "m"}, answer: "wip/algo-raro"}
	got = ResolveBranchName(ctx, ModelBranchNamer{Runtime: m}, BranchModeConventional, "", BranchContext{Title: "Algo"}, nil)
	if got != "feat/algo-raro" {
		t.Fatalf("conventional unknown type = %q, want feat/algo-raro", got)
	}

	// Custom mode passes issue number and instruction.
	m = &fakeBranchModel{model: runtime.TitleModel{Provider: "p", Model: "m"}, answer: "feat/42-mi-cambio"}
	got = ResolveBranchName(ctx, ModelBranchNamer{Runtime: m}, BranchModeCustom, "<tipo>/<id>-<slug>", BranchContext{
		Title: "Mi cambio", IssueNumber: 42, Description: "Detalles",
	}, nil)
	if got != "feat/42-mi-cambio" || !strings.Contains(m.prompt, "Issue: #42") || !strings.Contains(m.prompt, "<tipo>/<id>-<slug>") {
		t.Fatalf("custom mode = %q, prompt = %q", got, m.prompt)
	}

	// Model failure falls back to simple.
	m = &fakeBranchModel{model: runtime.TitleModel{Provider: "p", Model: "m"}, err: errors.New("boom")}
	got = ResolveBranchName(ctx, ModelBranchNamer{Runtime: m}, BranchModeConventional, "", BranchContext{Title: "Mi tarea"}, nil)
	if got != "dory/mi-tarea" || m.calls != 1 {
		t.Fatalf("fallback on error = %q (calls=%d), want dory/mi-tarea after one call", got, m.calls)
	}

	// Collisions append -2, -3.
	existing := map[string]bool{"dory/mi-tarea": true, "dory/mi-tarea-2": true}
	got = ResolveBranchName(ctx, nil, BranchModeSimple, "", BranchContext{Title: "Mi tarea"}, func(_ context.Context, name string) bool {
		return existing[name]
	})
	if got != "dory/mi-tarea-3" {
		t.Fatalf("collision = %q, want dory/mi-tarea-3", got)
	}
}

func TestCombinedTitleAndBranch(t *testing.T) {
	ctx := context.Background()
	m := &fakeBranchModel{model: runtime.TitleModel{Provider: "p", Model: "m"}, answer: "{\"title\":\"Añadir caché\",\"branch\":\"feat/anadir-cache\"}"}
	title, branch, ok := ModelBranchNamer{Runtime: m}.Combined(ctx, BranchModeConventional, "", BranchContext{Title: "Añadir caché", Text: "Añadir caché al servidor"})
	if !ok || title != "Añadir caché" || branch != "feat/anadir-cache" || m.calls != 1 {
		t.Fatalf("combined = %q %q %v (calls=%d), prompt=%q", title, branch, ok, m.calls, m.prompt)
	}
	if !strings.Contains(m.prompt, `"title"`) || !strings.Contains(m.prompt, "feat, fix") {
		t.Fatalf("prompt misses title/branch rules: %q", m.prompt)
	}

	// A malformed answer asks the caller to fall back to separate calls.
	m = &fakeBranchModel{model: runtime.TitleModel{Provider: "p", Model: "m"}, answer: "feat/solo-rama"}
	if _, _, ok := (ModelBranchNamer{Runtime: m}).Combined(ctx, BranchModeConventional, "", BranchContext{Text: "x"}); ok {
		t.Fatal("malformed answer must not be accepted")
	}
}

func TestCreateCombinesTitleAndBranchOnce(t *testing.T) {
	patched := map[string]data.Fields{}
	model := &fakeBranchModel{model: runtime.TitleModel{Provider: "p", Model: "m"}, answer: "{\"title\":\"Añadir caché\",\"branch\":\"feat/anadir-cache\"}"}
	w := &testWorkspace{createdBranch: true}
	r := &testRuntime{}
	s := Threads{
		Node: "local-id", Store: testStore{parent: data.Thread{Title: "añadir caché"}, patched: patched},
		Workspace: w, Runtime: r, Namer: ModelBranchNamer{Runtime: model},
		Settings: testSettings{ThreadSettings{
			DefaultModel: ModelChoice{Provider: "p", Model: "m"},
			TitleModel:   ModelChoice{Provider: "p", Model: "m"},
			BranchMode:   BranchModeConventional,
		}},
	}
	yes := true
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{
		RepositoryID: "repo", Worktree: &yes, Text: "añadir caché",
	}})
	if err != nil {
		t.Fatal(err)
	}
	s.waitPendingNaming(th.ID)
	if model.calls != 1 {
		t.Fatalf("OneShot calls = %d, want 1 combined call", model.calls)
	}
	fields := patched[th.ID]
	if fields["title"] != "Añadir caché" {
		t.Fatalf("patched fields = %+v", fields)
	}
}

type existingBranchWorkspace struct {
	*testWorkspace
	existing map[string]bool
	branch   string
}

func (w *existingBranchWorkspace) BranchExists(_ context.Context, _, name string) bool {
	return w.existing[name]
}

func (w *existingBranchWorkspace) AddWorktree(_ context.Context, _, dir, branch, _ string, _ bool) (workspace.WorktreeResult, error) {
	w.added, w.branch = dir, branch
	return workspace.WorktreeResult{CreatedBranch: w.createdBranch}, w.addError
}

func TestCreateCombinedBranchCollisionGetsUniqueName(t *testing.T) {
	patched := map[string]data.Fields{}
	model := &fakeBranchModel{model: runtime.TitleModel{Provider: "p", Model: "m"}, answer: "{\"title\":\"Añadir caché\",\"branch\":\"feat/anadir-cache\"}"}
	w := &existingBranchWorkspace{
		testWorkspace: &testWorkspace{createdBranch: true},
		existing:      map[string]bool{"feat/anadir-cache": true},
	}
	r := &testRuntime{}
	s := Threads{
		Node: "local-id", Store: testStore{parent: data.Thread{Title: "añadir caché"}, patched: patched},
		Workspace: w, Runtime: r, Namer: ModelBranchNamer{Runtime: model},
		Settings: testSettings{ThreadSettings{
			DefaultModel: ModelChoice{Provider: "p", Model: "m"},
			TitleModel:   ModelChoice{Provider: "p", Model: "m"},
			BranchMode:   BranchModeConventional,
		}},
	}
	yes := true
	th, err := s.Create(t.Context(), CreateThread{CreateThreadRequest: peerapi.CreateThreadRequest{
		RepositoryID: "repo", Worktree: &yes, Text: "añadir caché",
	}})
	if err != nil {
		t.Fatal(err)
	}
	s.waitPendingNaming(th.ID)
	if !strings.HasPrefix(w.branch, "dory/anadir-cache-") && w.branch != "feat/anadir-cache-2" {
		t.Fatalf("AddWorktree branch = %q, want provisional or feat/anadir-cache-2", w.branch)
	}
	if got := uniqueBranch(t.Context(), func(ctx context.Context, name string) bool { return w.BranchExists(ctx, "repo", name) }, "feat/anadir-cache"); got != "feat/anadir-cache-2" {
		t.Fatalf("uniqueBranch = %q, want feat/anadir-cache-2", got)
	}
}
