package files

import (
	"strings"
	"testing"
)

func TestEolWarningFor(t *testing.T) {
	lf := []byte("{\n  \"name\": \"x\"\n}\n")
	crlf := []byte("{\r\n  \"name\": \"x\"\r\n}\r\n")
	for _, tc := range []struct {
		name     string
		content  []byte
		autocrlf string
		wantSub  string
	}{
		{"LF file with autocrlf true warns", lf, "true", "LF will be replaced by CRLF"},
		{"LF file with autocrlf input warns", lf, "input", "LF will be replaced by CRLF"},
		{"LF file without autocrlf is silent", lf, "false", ""},
		{"LF file with autocrlf unset is silent", lf, "", ""},
		{"CRLF file never warns", crlf, "true", ""},
		{"file without newlines never warns", []byte("one line"), "true", ""},
	} {
		got := eolWarningFor("package.json", tc.content, tc.autocrlf)
		if tc.wantSub == "" && got != "" {
			t.Errorf("%s: got %q, want empty", tc.name, got)
		}
		if tc.wantSub != "" && !strings.Contains(got, tc.wantSub) {
			t.Errorf("%s: got %q, want it to contain %q", tc.name, got, tc.wantSub)
		}
	}
}

func TestParsePorcelainV2(t *testing.T) {
	raw := "" +
		"1 .M N... 100644 100644 100644 abc def src/main.go\x00" +
		"1 A. N... 000000 100644 100644 000 abc new file with spaces.txt\x00" +
		"1 D. N... 100644 000000 000000 abc 000 deleted.go\x00" +
		"2 R. N... 100644 100644 100644 abc abc R100 dst/renamed.go\x00src/old.go\x00" +
		"u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.go\x00" +
		"? untracked/foo bar.md\x00"

	got := parsePorcelainV2([]byte(raw))
	want := []StatusEntry{
		{Path: "src/main.go", Code: "M"},
		{Path: "new file with spaces.txt", Code: "A"},
		{Path: "deleted.go", Code: "D"},
		{Path: "dst/renamed.go", From: "src/old.go", Code: "R"},
		{Path: "conflict.go", Code: "U"},
		{Path: "untracked/foo bar.md", Code: "?"},
	}

	if len(got) != len(want) {
		t.Fatalf("got %d entries, want %d: %+v", len(got), len(want), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("entry[%d] = %+v, want %+v", i, got[i], want[i])
		}
	}
}
