package antigravity

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
	"github.com/migueel15/dory/internal/harness"
)

// staleAfter keeps the sweep away from turns that may still be running, also
// those of another Dory on this machine.
const staleAfter = 10 * time.Minute

var (
	sessionID = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
	// oneShotDir matches the folder of a conversation when a one-shot turn made it.
	oneShotDir = regexp.MustCompile(`^file://[^\x00-\x20"]*/` + regexp.QuoteMeta(harness.OneShotPrefix) + `[0-9]+(?:[^0-9A-Za-z/._-]|$)`)
)

func cliRoot() (string, error) {
	home, err := os.UserHomeDir()
	return filepath.Join(home, ".gemini", "antigravity-cli"), err
}

// forget deletes a saved conversation. agy has no way to run a turn without
// saving it and its ACP server does not offer session/delete.
func forget(ctx context.Context, bin, session string) error {
	root, err := cliRoot()
	if err != nil {
		return err
	}
	return forgetIn(ctx, root, bin, session)
}

func forgetIn(ctx context.Context, root, bin, session string) error {
	// The id becomes part of a path that is removed.
	if !sessionID.MatchString(session) {
		return fmt.Errorf("agy: unexpected session id %q", session)
	}
	if _, err := os.Stat(filepath.Join(root, "conversations", session+".db")); err == nil {
		if out, err := cmdexec.CommandContext(ctx, bin, "conversations", "clean", "--yes", session).CombinedOutput(); err != nil {
			return fmt.Errorf("agy conversations clean: %w: %s", err, strings.TrimSpace(string(out)))
		}
	}
	// "clean" leaves this folder, which holds a transcript of the conversation.
	return os.RemoveAll(filepath.Join(root, "brain", session))
}

// forgetStale deletes the conversations of one-shot turns that nobody deleted,
// as when Dory stops in the middle of one.
func forgetStale(ctx context.Context, bin string) error {
	root, err := cliRoot()
	if err != nil {
		return err
	}
	return forgetStaleIn(ctx, root, bin, time.Now().Add(-staleAfter))
}

func forgetStaleIn(ctx context.Context, root, bin string, before time.Time) error {
	files, err := filepath.Glob(filepath.Join(root, "conversations", "*.db"))
	if err != nil {
		return err
	}
	var failed []error
	for _, path := range files {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		st, err := os.Stat(path)
		if err != nil || st.ModTime().After(before) || !isOneShot(path) {
			continue
		}
		if err := forgetIn(ctx, root, bin, strings.TrimSuffix(filepath.Base(path), ".db")); err != nil {
			failed = append(failed, err)
		}
	}
	return errors.Join(failed...)
}

// isOneShot looks only at the folder agy recorded for the conversation, its
// first URI, never at the messages: a user may well talk about these turns.
func isOneShot(path string) bool {
	slash := filepath.ToSlash(path)
	if !strings.HasPrefix(slash, "/") {
		slash = "/" + slash
	}
	uri := url.URL{Scheme: "file", Path: slash, RawQuery: "mode=ro&_pragma=busy_timeout(100)"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return false
	}
	defer db.Close()
	var blob []byte
	if db.QueryRow("SELECT data FROM trajectory_metadata_blob LIMIT 1").Scan(&blob) != nil {
		return false
	}
	at := strings.Index(string(blob), "file://")
	return at >= 0 && oneShotDir.Match(blob[at:])
}
