package opencode

import (
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

func TestOpenCodeWindows(t *testing.T) {
	ws := openCodeWindows(&openCodeMeter{Percent: 25, ResetsAt: 1796374561000}, &openCodeMeter{Percent: 0, ResetsAt: 1796601600000}, nil)
	if len(ws) != 2 || ws[0].Kind != "five_hour" || ws[0].Minutes != 300 || ws[0].Utilization != 0.25 || ws[1].Kind != "seven_day" || ws[1].ResetsAt.UnixMilli() != 1796601600000 {
		t.Fatalf("windows = %+v", ws)
	}
}

func TestOpenCodeDB(t *testing.T) {
	if got := openCodeDB("/h", ""); got != filepath.Join("/h", ".local", "share", "opencode", "opencode.db") {
		t.Fatal(got)
	}
	if got := openCodeDB("/h", "/x"); got != filepath.Join("/x", "opencode", "opencode.db") {
		t.Fatal(got)
	}
}

func TestOpenCodeUsageHistory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "opencode.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE session_message (id text, session_id text, type text, seq integer, time_created integer, time_updated integer, data text);
INSERT INTO session_message VALUES
 ('msg_old','ses_a','assistant',1,1000,1000,'{"model":{"id":"m","providerID":"p"},"tokens":{"input":1,"output":1,"reasoning":0,"cache":{"read":0,"write":0}}}'),
 ('msg_1','ses_a','assistant',2,1796357000145,0,'{"model":{"id":"deepseek-v4.1-flash","providerID":"opencode-go","variant":"default"},"tokens":{"input":7646,"output":1105,"reasoning":1348,"cache":{"read":62464,"write":0}}}'),
 ('msg_2','ses_a','user',3,1796357000146,0,'{"text":"hi"}')`)
	db.Close()
	if err != nil {
		t.Fatal(err)
	}
	ev := readOpenCodeUsage(path, time.UnixMilli(1796357000000))
	if len(ev) != 1 {
		t.Fatalf("events = %+v", ev)
	}
	e := ev[0]
	if e.Provider != "opencode" || e.Session != "ses_a" || e.Model != "opencode-go/deepseek-v4.1-flash" || e.Key != "opencode:msg_1" ||
		e.Tokens.Input != 7646 || e.Tokens.Output != 2453 || e.Reasoning != 1348 || e.Tokens.CacheRead != 62464 {
		t.Fatalf("event = %+v", e)
	}
}
