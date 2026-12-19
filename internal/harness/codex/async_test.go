package codex

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/harness"
)

func TestAsyncAgentMessageBecomesAQuestion(t *testing.T) {
	s := newCodexSession(harness.Turn{RunID: "r1"}, &buffer{})
	var events []harness.Event
	emit := func(e harness.Event) { events = append(events, e) }
	line := []byte(`{"method":"item/completed","params":{"item":{"type":"agentMessage","id":"call_60fps","delivery":"async","text":"¿Qué vía prefieres?\n- 1080p\n- 1440p","questions":[{"title":"¿Qué vía prefieres?","options":["1080p","1440p"]}]}}}`)
	s.handle(line, emit)
	s.handle(line, emit)
	if len(events) != 1 {
		t.Fatalf("events: %+v", events)
	}
	q, ok := events[0].(harness.AsyncQuestion)
	if !ok || q.ItemID != "r1:call_60fps" || len(q.Questions) != 1 ||
		q.Questions[0].Question != "¿Qué vía prefieres?" || len(q.Questions[0].Options) != 2 ||
		q.Questions[0].Options[0].Label != "1080p" || q.Questions[0].Options[1].Label != "1440p" {
		t.Fatalf("question: %+v", events[0])
	}
	events = nil
	s.handle([]byte(`{"method":"item/completed","params":{"item":{"type":"agentMessage","id":"m2","delivery":"async","text":"Aviso"}}}`), emit)
	if len(events) != 1 {
		t.Fatalf("plain: %+v", events)
	}
	if text, ok := events[0].(harness.TextDone); !ok || text.Text != "Aviso" {
		t.Fatalf("plain text changed: %+v", events[0])
	}
}

func TestSteerFailureOnlyRequeuesWhatWasNotTaken(t *testing.T) {
	for _, x := range []struct {
		code    int
		message string
		data    string
		want    harness.DeliveryStatus
	}{
		{-32600, "no active turn to steer", ``, harness.DeliveryNotAdmitted},
		{-32600, "expected active turn id `a` but found `b`", ``, harness.DeliveryNotAdmitted},
		{-32600, "cannot steer", `{"codexErrorInfo":{"activeTurnNotSteerable":{}}}`, harness.DeliveryNotAdmitted},
		{-32602, "input is too large", ``, harness.DeliveryRejected},
		{-32603, "internal error", ``, harness.DeliveryUnknown},
	} {
		if got := steerFailure(x.code, x.message, []byte(x.data)); got != x.want {
			t.Errorf("%s: %v", x.message, got)
		}
	}
}

func TestHistoryRebuildsAnAnsweredQuestionOnce(t *testing.T) {
	lines := []string{
		`{"timestamp":"2026-12-12T10:00:00Z","type":"response_item","payload":{"type":"function_call","name":"request_user_input_async","call_id":"call_1","arguments":"{}"}}`,
		`{"timestamp":"2026-12-12T10:00:01Z","type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","id":"call_1","delivery":"async","content":[{"type":"Text","text":"¿Cuál?\n- A"}],"questions":[{"title":"¿Cuál?","options":["A"]}]}}}`,
		`{"timestamp":"2026-12-12T10:00:02Z","type":"response_item","payload":{"type":"function_call_output","call_id":"call_1","output":"{\"accepted\":true}"}}`,
		`{"timestamp":"2026-12-12T10:00:03Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"text":"<send_user_message_question_reply>\n[{\"answer\":\"A\",\"question\":\"¿Cuál?\",\"questionItemId\":\"[\\\"request_user_input_async\\\",\\\"call_1\\\",0]\"}]\n</send_user_message_question_reply>"}]}}`,
	}
	path := filepath.Join(t.TempDir(), "rollout.jsonl")
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")), 0o600); err != nil {
		t.Fatal(err)
	}
	msgs, err := Codex{}.Read(t.Context(), harness.External{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 1 || msgs[0].Role != asyncRole || msgs[0].Params["state"] != "delivered" || msgs[0].Tool == nil {
		t.Fatalf("history: %+v", msgs)
	}
	if qs := msgs[0].Tool.Questions; len(qs) != 1 || !slices.Equal(qs[0].Answer, []string{"A"}) {
		t.Fatalf("questions: %+v", qs)
	}
}

func TestLateErrorOfAnEarlierTurnIsIgnored(t *testing.T) {
	// The previous turn used id 1. Each turn reserves a million call ids.
	second := newCodexSession(harness.Turn{RunID: "r2"}, &buffer{})
	second.next = 1_000_000
	if err := second.call("turn/start", nil); err != nil {
		t.Fatal(err)
	}
	var events []harness.Event
	emit := func(e harness.Event) { events = append(events, e) }
	second.handle([]byte(`{"id":1,"error":{"code":-32600,"message":"no active turn to steer"}}`), emit)
	if len(events) != 0 {
		t.Fatalf("the new turn ended: %+v", events)
	}
	second.handle([]byte(`{"id":1000001,"error":{"code":-32603,"message":"boom"}}`), emit)
	if len(events) == 0 {
		t.Fatal("current turn error was ignored")
	}
	if end, ok := events[len(events)-1].(harness.TurnEnded); !ok || end.NotSent {
		t.Fatalf("end: %+v", events)
	}
}
