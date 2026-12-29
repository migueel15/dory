package antigravity

import (
	"database/sql"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

const (
	staleID  = "11111111-1111-4111-8111-111111111111"
	recentID = "22222222-2222-4222-8222-222222222222"
	userID   = "33333333-3333-4333-8333-333333333333"
)

// saveConversation writes what agy keeps of a conversation started in dir.
func saveConversation(t *testing.T, root, id, dir, extra string, age time.Duration) {
	t.Helper()
	path := filepath.Join(root, "conversations", id+".db")
	for _, d := range []string{filepath.Dir(path), filepath.Join(root, "brain", id, "logs")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec("CREATE TABLE trajectory_metadata_blob (id text, data blob)"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO trajectory_metadata_blob VALUES ('main', ?)", []byte("\x0a\x20file://"+dir+"\x12\x03"+extra)); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	at := time.Now().Add(-age)
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
}

func fakeAgy(t *testing.T, root string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake agy is a shell script")
	}
	bin := filepath.Join(t.TempDir(), "agy")
	script := "#!/bin/sh\n[ \"$1 $2 $3\" = 'conversations clean --yes' ] || exit 1\nrm '" + root + "/conversations/'\"$4\".db\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin
}

func saved(root, id string) bool {
	_, db := os.Stat(filepath.Join(root, "conversations", id+".db"))
	_, brain := os.Stat(filepath.Join(root, "brain", id))
	return db == nil || brain == nil
}

func TestForgetStaleKeepsUserConversations(t *testing.T) {
	root := t.TempDir()
	saveConversation(t, root, staleID, "/tmp/dory-oneshot-123", "", time.Hour)
	saveConversation(t, root, recentID, "/tmp/dory-oneshot-456", "", time.Minute)
	// A conversation about one-shot turns, in a folder of the user.
	saveConversation(t, root, userID, "/home/me/repo", "file:///tmp/dory-oneshot-123 ", time.Hour)
	if err := forgetStaleIn(t.Context(), root, fakeAgy(t, root), time.Now().Add(-staleAfter)); err != nil {
		t.Fatal(err)
	}
	if saved(root, staleID) {
		t.Error("the stale one-shot conversation is still there")
	}
	if !saved(root, recentID) {
		t.Error("deleted a one-shot turn that may still be running")
	}
	if !saved(root, userID) {
		t.Error("deleted a conversation of the user")
	}
}

func TestForgetRefusesOtherPaths(t *testing.T) {
	root := t.TempDir()
	saveConversation(t, root, userID, "/home/me/repo", "", time.Hour)
	for _, id := range []string{"", ".", "..", "../brain", userID + "/..", strings.ToUpper("abc")} {
		if err := forgetIn(t.Context(), root, "/no/such/agy", id); err == nil {
			t.Errorf("accepted %q", id)
		}
	}
	if !saved(root, userID) {
		t.Fatal("deleted a conversation of the user")
	}
}
