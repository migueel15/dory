package devnode

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/acp"
	"github.com/migueel15/dory/internal/harness/procpool"
)

func TestMain(m *testing.M) {
	if os.Getenv("DORY_REPLAY_AGENT_TEST") == "1" {
		if err := RunReplayAgent(os.Stdin, os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func replayProfile(t *testing.T, speed string) acp.Profile {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return acp.Declared("replay", "Reproducción (dev)", exe, []string{"replay-agent"},
		[]string{"DORY_REPLAY_AGENT_TEST=1", "DORY_REPLAY_SPEED=" + speed}, true)
}

type replayResult struct {
	assistant  string
	reasoning  string
	tools      map[string]harness.ToolCall
	done       []harness.ToolDone
	requestIDs []string
	ended      *harness.TurnEnded
	sessions   []string
}

func collectTurn(t *testing.T, sess harness.Session, respond bool) replayResult {
	t.Helper()
	res := replayResult{tools: map[string]harness.ToolCall{}}
	for e := range sess.Events() {
		switch e := e.(type) {
		case harness.TextDone:
			if e.Kind == harness.Reasoning {
				res.reasoning += e.Text
			} else {
				res.assistant += e.Text
			}
		case harness.ToolStarted:
			res.tools[e.ItemID] = e.Call
		case harness.ToolUpdated:
			if e.Call != nil {
				res.tools[e.ItemID] = *e.Call
			}
		case harness.ToolDone:
			if e.Update != nil && e.Update.Call != nil {
				res.tools[e.ItemID] = *e.Update.Call
			}
			if e.Call != nil {
				res.tools[e.ItemID] = *e.Call
			}
			res.done = append(res.done, e)
		case harness.RequestOpened:
			res.requestIDs = append(res.requestIDs, e.Request.ID)
			if respond {
				answers := make([][]string, len(e.Request.Questions))
				for i, q := range e.Request.Questions {
					if len(q.Options) > 0 {
						answers[i] = []string{q.Options[0].Label}
					} else {
						answers[i] = []string{"Respuesta de ejemplo"}
					}
				}
				if err := sess.Respond(e.Request.ID, answers); err != nil {
					t.Fatal(err)
				}
			}
		case harness.SessionBound:
			res.sessions = append(res.sessions, e.ID)
		case harness.TurnEnded:
			ended := e
			res.ended = &ended
		}
	}
	return res
}

func startReplayTurn(t *testing.T, d harness.Driver, model string, full bool, thread string, ctx context.Context) harness.Session {
	t.Helper()
	sess, err := d.Start(ctx, harness.Turn{
		ThreadID: thread, RunID: "run-" + model, Dir: t.TempDir(), Text: "Hola", Model: model, FullAccess: full,
	})
	if err != nil {
		t.Fatal(err)
	}
	return sess
}

func TestReplayScenariosParse(t *testing.T) {
	scenarios, err := loadReplayScenarios()
	if err != nil {
		t.Fatal(err)
	}
	if len(scenarios) != len(replayScenarioOrder) {
		t.Fatalf("loaded %d scenarios, want %d", len(scenarios), len(replayScenarioOrder))
	}
	for _, name := range replayScenarioOrder {
		scenario, ok := scenarios[name]
		if !ok || len(scenario.Turns) == 0 {
			t.Fatalf("scenario %q missing or empty", name)
		}
		for i, actions := range scenario.Turns {
			if len(actions) == 0 {
				t.Fatalf("%s turn %d has no actions", name, i+1)
			}
		}
	}
	if turns := scenarios["turnos"].Turns; len(turns) != 3 {
		t.Fatalf("turnos has %d turns, want 3", len(turns))
	}
}

func TestReplayAllScenariosFinish(t *testing.T) {
	d := acp.New(replayProfile(t, "0"), nil)
	for _, name := range replayScenarioOrder {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			sess := startReplayTurn(t, d, name, name != "permiso", "", ctx)
			res := collectTurn(t, sess, true)
			if res.ended == nil {
				t.Fatal("scenario did not emit TurnEnded")
			}
			if name == "error" {
				if res.ended.Reason != harness.Failed || !strings.Contains(res.ended.Error, "No se pudo completar") {
					t.Fatalf("error turn ended %+v", res.ended)
				}
				return
			}
			if res.ended.Reason != harness.Completed {
				t.Fatalf("turn ended %+v", res.ended)
			}
			if strings.TrimSpace(res.assistant) == "" {
				t.Fatal("scenario produced no assistant text")
			}
		})
	}
}

func TestReplayGeneralPermissionAndErrorEvents(t *testing.T) {
	d := acp.New(replayProfile(t, "0"), nil)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()

	general := collectTurn(t, startReplayTurn(t, d, "general", true, "", ctx), true)
	if general.ended == nil || general.ended.Reason != harness.Completed {
		t.Fatalf("general ended %+v", general.ended)
	}
	if !strings.Contains(general.reasoning, "revisar") || !strings.Contains(general.assistant, "saludo") {
		t.Fatalf("general text: reasoning %q assistant %q", general.reasoning, general.assistant)
	}
	foundCommand, foundDiff := false, false
	for _, done := range general.done {
		call := general.tools[done.ItemID]
		if call.Kind == "command" && strings.Contains(call.Command, "go test") && done.Status == "completed" {
			foundCommand = true
		}
		for _, file := range call.Files {
			if strings.Contains(file.Diff, "+func Saludo") && strings.Contains(file.Diff, "Hola, mundo") {
				foundDiff = true
			}
		}
	}
	if !foundCommand || !foundDiff {
		t.Fatalf("general tools: command=%v diff=%v tools=%+v", foundCommand, foundDiff, general.tools)
	}

	permiso := collectTurn(t, startReplayTurn(t, d, "permiso", false, "", ctx), true)
	if permiso.ended == nil || permiso.ended.Reason != harness.Completed {
		t.Fatalf("permiso ended %+v", permiso.ended)
	}
	if len(permiso.requestIDs) != 0 {
		t.Fatalf("permiso opened unexpected request %v", permiso.requestIDs)
	}
	editCompleted := false
	for _, done := range permiso.done {
		call := permiso.tools[done.ItemID]
		if done.Status == "completed" && len(call.Files) > 0 {
			editCompleted = true
		}
	}
	if !editCompleted || !strings.Contains(permiso.assistant, "permiso") {
		t.Fatalf("permiso result: %+v", permiso)
	}

	failure := collectTurn(t, startReplayTurn(t, d, "error", true, "", ctx), true)
	if failure.ended == nil || failure.ended.Reason != harness.Failed || !strings.Contains(failure.ended.Error, "No se pudo completar") {
		t.Fatalf("error ended %+v", failure.ended)
	}
}

func TestReplayCatalog(t *testing.T) {
	d := acp.New(replayProfile(t, "0"), nil)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	status := d.Detect(ctx)
	if !status.Installed {
		t.Fatalf("status %+v", status)
	}
	if len(status.Models) != len(replayScenarioOrder)+1 {
		t.Fatalf("models = %+v", status.Models)
	}
	for i, name := range replayScenarioOrder {
		if got := status.Models[i+1]; got.Slug != name {
			t.Fatalf("model %d = %+v, want %q", i+1, got, name)
		}
	}
	if status.Models[1].Name != "Muestra general" {
		t.Fatalf("first catalog model name = %q", status.Models[1].Name)
	}
}

func TestReplayCancellationReusesSession(t *testing.T) {
	profile := replayProfile(t, "1")
	pool := procpool.New(func(string) bool { return false })
	d := acp.New(profile, pool)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()

	turnCtx, stopTurn := context.WithCancel(ctx)
	defer stopTurn()
	first := startReplayTurn(t, d, "general", true, "cancel-thread", turnCtx)
	var firstSession string
	started := time.Now()
	for e := range first.Events() {
		if _, ok := e.(harness.TextDelta); ok {
			stopTurn()
		}
		if bound, ok := e.(harness.SessionBound); ok {
			firstSession = bound.ID
		}
		if ended, ok := e.(harness.TurnEnded); ok {
			if ended.Reason != harness.Failed || !strings.Contains(ended.Error, "context canceled") {
				t.Fatalf("cancel ended %+v", ended)
			}
		}
	}
	if firstSession == "" {
		t.Fatal("first turn did not bind a session")
	}
	if elapsed := time.Since(started); elapsed > 3*time.Second {
		t.Fatalf("cancellation took %v", elapsed)
	}

	second := collectTurn(t, startReplayTurn(t, d, "plan", true, "cancel-thread", ctx), true)
	if second.ended == nil || second.ended.Reason != harness.Completed {
		t.Fatalf("turn after cancel ended %+v", second.ended)
	}
	if len(second.sessions) != 1 || second.sessions[0] != firstSession || !strings.Contains(second.assistant, "plan de ejemplo") {
		t.Fatalf("turn after cancel reused wrong session: first=%q second=%v text=%q", firstSession, second.sessions, second.assistant)
	}
	pool.CloseAll()
}
