package files

import (
	"testing"
)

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
