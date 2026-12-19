package runtime

import (
	"context"
	"github.com/migueel15/dory/internal/data"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRequestSecretSavesFilesByField(t *testing.T) {
	m, _ := manager(t)
	ctx := context.Background()
	th, err := registerTestThread(ctx, m, data.Thread{Provider: "replay", Title: "Secreto"})
	if err != nil {
		t.Fatal(err)
	}
	hidden := false
	p := SecretPrompt{Label: "Cuenta", Reason: "Desplegar", Fields: []SecretField{{Name: "account", Label: "ID", Secret: &hidden}, {Name: "token", Label: "Token"}, {Name: "pin", Label: "PIN"}}}
	got := make(chan SecretResult, 1)
	go func() {
		r, err := m.RequestSecret(ctx, th.ID, p, time.Minute)
		if err != nil {
			t.Error(err)
		}
		got <- r
	}()
	req := pendingRequest(t, m, th.ID)
	if req.Kind != "secret" || req.Secret == nil || len(req.Secret.Fields) != 3 {
		t.Fatalf("request %+v", req)
	}
	if err := m.AnswerSecret(ctx, th.ID, req.ID, map[string]string{"account": "acc-1"}, false); err != ErrSecretFields {
		t.Fatalf("missing fields: %v", err)
	}
	if err := m.AnswerSecret(ctx, th.ID, req.ID, map[string]string{"account": "a", "token": "b", "pin": "c", "extra": "d"}, false); err != ErrSecretFields {
		t.Fatalf("extra field: %v", err)
	}
	values := map[string]string{"account": "acc-1", "token": "tok-SECRETO", "pin": "4321"}
	if err := m.AnswerSecret(ctx, th.ID, req.ID, values, false); err != nil {
		t.Fatal(err)
	}
	r := receive(t, got)
	if r.Status != "saved" || len(r.Files) != 3 {
		t.Fatalf("result %+v", r)
	}
	for name, want := range values {
		path := r.Files[name]
		info, err := os.Stat(path)
		if err != nil || info.Mode().Perm() != 0o600 {
			t.Fatalf("%s: %v %v", name, info, err)
		}
		if b, err := os.ReadFile(path); err != nil || string(b) != want {
			t.Fatalf("incorrect file for %s: %v", name, err)
		}
	}
	if info, err := os.Stat(filepath.Dir(r.Files["token"])); err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("secret directory: %v %v", info, err)
	}
	for _, query := range []string{
		"SELECT count(*) FROM thread_requests WHERE instr(questions, ?)",
		"SELECT count(*) FROM thread_messages WHERE instr(text, ?1) OR instr(detail, ?1) OR instr(tool, ?1)",
		"SELECT count(*) FROM thread_events WHERE instr(payload, ?)",
	} {
		var hits int
		if err := m.db.QueryRowContext(ctx, query, values["token"]).Scan(&hits); err != nil || hits != 0 {
			t.Fatalf("secret check %q: hits=%d err=%v", query, hits, err)
		}
	}
	assertNoRequests(t, m, th.ID)
}

func TestRequestSecretDeclineAndTimeoutWriteNothing(t *testing.T) {
	m, _ := manager(t)
	ctx := context.Background()
	th, _ := registerTestThread(ctx, m, data.Thread{Provider: "replay", Title: "Secreto"})
	p := SecretPrompt{Label: "sudo", Reason: "Instalar"}
	got := make(chan SecretResult, 1)
	go func() { r, _ := m.RequestSecret(ctx, th.ID, p, time.Minute); got <- r }()
	req := pendingRequest(t, m, th.ID)
	if err := m.AnswerSecret(ctx, th.ID, req.ID, nil, true); err != nil {
		t.Fatal(err)
	}
	if r := receive(t, got); r.Status != "declined" {
		t.Fatalf("result %+v", r)
	}
	if r, _ := m.RequestSecret(ctx, th.ID, p, 20*time.Millisecond); r.Status != "timed_out" {
		t.Fatalf("result %+v", r)
	}
	assertNoRequests(t, m, th.ID)
	if entries, err := os.ReadDir(m.secretDir()); (err != nil && !os.IsNotExist(err)) || len(entries) != 0 {
		t.Fatalf("secret files: %v, err = %v", entries, err)
	}
}

func TestSweepSecretsRemovesOldFiles(t *testing.T) {
	m, _ := manager(t)
	r, err := m.SaveSecret("pegado")
	if err != nil || r.Status != "saved" {
		t.Fatal(r, err)
	}
	fresh, _ := m.SaveSecret("nuevo")
	old := time.Now().Add(-25 * time.Hour)
	os.Chtimes(r.File, old, old)
	m.sweepSecrets()
	if _, err := os.Stat(r.File); !os.IsNotExist(err) {
		t.Fatal("old secret kept")
	}
	if _, err := os.Stat(fresh.File); err != nil {
		t.Fatal("fresh secret removed")
	}
}

func TestSecretPromptValidate(t *testing.T) {
	for _, p := range []SecretPrompt{
		{Label: "x"},
		{Label: "x", Reason: "y", Fields: []SecretField{{Name: "1a"}}},
		{Label: "x", Reason: "y", Fields: []SecretField{{Name: "a"}, {Name: "a"}}},
	} {
		if p.Validate() == nil {
			t.Fatalf("accepted %+v", p)
		}
	}
}

func TestRedactSecretValue(t *testing.T) {
	msg := Message{Text: "x hunter2", Tool: &ToolCall{Name: "mcp__dory__request_secret", Input: `{"label":"a","value":"hunter2"}`}}
	redactSecret(&msg)
	if strings.Contains(msg.Tool.Input+msg.Text, "hunter2") {
		t.Fatalf("leaked: %+v %s", msg, msg.Tool.Input)
	}
}
