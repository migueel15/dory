package devnode

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestReadLogsFiltersHistoryAndRotation(t *testing.T) {
	dir := t.TempDir()
	logs := filepath.Join(dir, "logs")
	if err := os.MkdirAll(logs, 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	line := func(ts time.Time, text string) string {
		return ts.UTC().Format(time.RFC3339) + " " + text + "\n"
	}
	old := now.Add(-10 * time.Minute)
	recent := now.Add(-2 * time.Minute)
	older := now.Add(-2 * time.Minute)
	rotated := line(old, "viejo error") + line(recent, "rotado bueno")
	current := line(older, "actual error") + line(now.Add(-time.Minute), "actual bueno")
	if err := os.WriteFile(filepath.Join(logs, "core.log.1"), []byte(rotated), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(logs, "core.log"), []byte(current), 0o600); err != nil {
		t.Fatal(err)
	}

	var out bytes.Buffer
	if err := ReadLogs(dir, "core", LogOptions{Since: 5 * time.Minute}, &out, now); err != nil {
		t.Fatal(err)
	}
	got := out.String()
	if strings.Contains(got, "viejo error") || !strings.Contains(got, "rotado bueno") || !strings.Contains(got, "actual error") || !strings.Contains(got, "actual bueno") {
		t.Fatalf("since output = %q", got)
	}
	if strings.Index(got, "rotado bueno") > strings.Index(got, "actual error") || strings.Index(got, "actual error") > strings.Index(got, "actual bueno") {
		t.Fatalf("since order wrong: %q", got)
	}

	out.Reset()
	if err := ReadLogs(dir, "core", LogOptions{Since: 5 * time.Minute, Grep: "error"}, &out, now); err != nil {
		t.Fatal(err)
	}
	if got := out.String(); !strings.Contains(got, "actual error") || strings.Contains(got, "viejo error") || strings.Contains(got, "bueno") {
		t.Fatalf("grep output = %q", got)
	}

	out.Reset()
	if err := ReadLogs(dir, "core", LogOptions{Lines: 2}, &out, now); err != nil {
		t.Fatal(err)
	}
	got = out.String()
	if strings.Contains(got, "viejo error") || !strings.Contains(got, "actual error") || !strings.Contains(got, "actual bueno") {
		t.Fatalf("lines output = %q", got)
	}
	if strings.Index(got, "actual error") > strings.Index(got, "actual bueno") {
		t.Fatalf("order wrong: %q", got)
	}
}

func TestReadLogsWebBuildAndEmulator(t *testing.T) {
	dir := t.TempDir()
	logs := filepath.Join(dir, "logs")
	if err := os.MkdirAll(logs, 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	prefix := now.Add(-time.Minute).UTC().Format(time.RFC3339) + " "
	if err := os.WriteFile(filepath.Join(logs, "web-build.log"), []byte(prefix+"built ok\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(logs, "emulator.log"), []byte("INFO emulator starting\nboot completed\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := ReadLogs(dir, "web-build", LogOptions{Since: 5 * time.Minute}, &out, now); err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(out.String()) != strings.TrimSpace(prefix+"built ok") {
		t.Fatalf("web-build output = %q", out.String())
	}
	out.Reset()
	if err := ReadLogs(dir, "emulator", LogOptions{Since: 5 * time.Minute, Grep: "boot"}, &out, now); err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(out.String()) != "boot completed" {
		t.Fatalf("emulator output = %q", out.String())
	}
}

func TestReadLogsLongLineAndStoppedInstance(t *testing.T) {
	dir := t.TempDir()
	logs := filepath.Join(dir, "logs")
	if err := os.MkdirAll(logs, 0o700); err != nil {
		t.Fatal(err)
	}
	long := strings.Repeat("x", 200_000)
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	content := now.Format(time.RFC3339) + " " + long + "\n" + now.Format(time.RFC3339) + " fin\n"
	if err := os.WriteFile(filepath.Join(logs, "web.log"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := ReadLogs(dir, "web", LogOptions{Lines: 2}, &out, now); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), long) || !strings.Contains(out.String(), " fin") {
		t.Fatalf("long line not read: len=%d", out.Len())
	}
	if err := ReadLogs(dir, "core", LogOptions{}, &out, now); err == nil {
		t.Fatal("missing log file did not error")
	}
	if err := ReadLogs(dir, "web", LogOptions{Grep: "["}, &out, now); err == nil {
		t.Fatal("invalid regexp did not error")
	}
}
