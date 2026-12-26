package relay

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

// local holds what never replicates: the credentials of this node, its setup
// state and the delivered events, encrypted with a key of its own.
type local struct {
	db  *sql.DB
	key []byte
}

func newLocal(db *sql.DB, dataDir string) (*local, error) {
	key, err := loadKey(filepath.Join(dataDir, "relay.key"))
	if err != nil {
		return nil, err
	}
	return &local{db: db, key: key}, nil
}

// loadKey reads the 32 byte key or creates it, always with 0600 permissions.
func loadKey(path string) ([]byte, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	switch {
	case err == nil:
		_, err = f.Write(randomBytes(32))
		if cerr := f.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			return nil, err
		}
	case !errors.Is(err, fs.ErrExist):
		return nil, err
	}
	key, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if len(key) != 32 {
		return nil, fmt.Errorf("relay: key %s must be 32 bytes", path)
	}
	return key, os.Chmod(path, 0o600)
}

func now() string { return time.Now().UTC().Format(time.RFC3339Nano) }

// Credential names of relay_credentials.
const (
	credAdmin = "admin"
	credNode  = "node"
)

type adminCredential struct {
	Token string `json:"token"`
	URL   string `json:"url"`
}

type nodeCredential struct {
	PrivateKey []byte `json:"private_key"`
	Token      string `json:"token"`
}

func (l *local) putCredential(ctx context.Context, name string, v any) error {
	plain, err := json.Marshal(v)
	if err != nil {
		return err
	}
	nonce, data, err := seal(l.key, plain, []byte("credential|"+name))
	if err != nil {
		return err
	}
	_, err = l.db.ExecContext(ctx, `INSERT INTO relay_credentials(name, nonce, ciphertext, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(name) DO UPDATE SET nonce = excluded.nonce, ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
		name, nonce, data, now())
	return err
}

func (l *local) credential(ctx context.Context, name string, v any) (bool, error) {
	var nonce, data []byte
	err := l.db.QueryRowContext(ctx, `SELECT nonce, ciphertext FROM relay_credentials WHERE name = ?`, name).Scan(&nonce, &data)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	plain, err := open(l.key, nonce, data, []byte("credential|"+name))
	if err != nil {
		return false, fmt.Errorf("relay: decrypt credential %s: %w", name, err)
	}
	return true, json.Unmarshal(plain, v)
}

func (l *local) deleteCredential(ctx context.Context, name string) error {
	_, err := l.db.ExecContext(ctx, `DELETE FROM relay_credentials WHERE name = ?`, name)
	return err
}

// Keys of relay_state.
const (
	stateAttempt      = "attempt"
	stateDisconnected = "disconnected"
)

// attempt is persisted before deploying so a retry reuses the same resource.
type attempt struct {
	ScriptName string `json:"script_name"`
	AccountID  string `json:"account_id"`
}

func (l *local) state(ctx context.Context, key string) (string, error) {
	var v string
	err := l.db.QueryRowContext(ctx, `SELECT value FROM relay_state WHERE key = ?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return v, err
}

// setState stores a value; an empty one removes it.
func (l *local) setState(ctx context.Context, key, value string) error {
	if value == "" {
		_, err := l.db.ExecContext(ctx, `DELETE FROM relay_state WHERE key = ?`, key)
		return err
	}
	_, err := l.db.ExecContext(ctx, `INSERT INTO relay_state(key, value) VALUES (?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}

func (l *local) hasEvent(ctx context.Context, id string) (bool, error) {
	var one int
	err := l.db.QueryRowContext(ctx, `SELECT 1 FROM relay_events WHERE id = ?`, id).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// storeEvent saves a verified delivery, its body encrypted; a repeated id is
// ignored.
func (l *local) storeEvent(ctx context.Context, e Event) error {
	headers, err := json.Marshal(e.Headers)
	if err != nil {
		return err
	}
	nonce, data, err := seal(l.key, e.Body, []byte(e.ID))
	if err != nil {
		return err
	}
	_, err = l.db.ExecContext(ctx, `INSERT INTO relay_events(id, webhook_id, kind, repo, content_type, headers, nonce, body, test, received_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
		e.ID, e.WebhookID, e.Kind, e.Repo, e.ContentType, string(headers), nonce, data, e.Test, e.ReceivedAt.UTC().Format(time.RFC3339Nano))
	return err
}

// reject records a delivery that must not be processed, without its content.
func (l *local) reject(ctx context.Context, e Envelope, reason string) error {
	_, err := l.db.ExecContext(ctx, `INSERT INTO relay_events(id, webhook_id, rejected, received_at, processed_at)
		VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
		e.ID, e.WebhookID, reason, e.ReceivedAt.UTC().Format(time.RFC3339Nano), now())
	return err
}

// pending returns the stored events that have not been processed yet.
func (l *local) pending(ctx context.Context, limit int) ([]Event, error) {
	rows, err := l.db.QueryContext(ctx, `SELECT id, webhook_id, kind, repo, content_type, headers, nonce, body, test, received_at
		FROM relay_events WHERE processed_at IS NULL ORDER BY received_at, id LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Event{}
	for rows.Next() {
		var e Event
		var nonce, data []byte
		var received, headers string
		if err := rows.Scan(&e.ID, &e.WebhookID, &e.Kind, &e.Repo, &e.ContentType, &headers, &nonce, &data, &e.Test, &received); err != nil {
			return nil, err
		}
		if e.Body, err = open(l.key, nonce, data, []byte(e.ID)); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(headers), &e.Headers); err != nil {
			return nil, err
		}
		e.ReceivedAt, _ = time.Parse(time.RFC3339Nano, received)
		out = append(out, e)
	}
	return out, rows.Err()
}

func (l *local) processed(ctx context.Context, id string) error {
	_, err := l.db.ExecContext(ctx, `UPDATE relay_events SET processed_at = ? WHERE id = ?`, now(), id)
	return err
}

// purge removes the events processed before cutoff.
func (l *local) purge(ctx context.Context, cutoff time.Time) error {
	_, err := l.db.ExecContext(ctx, `DELETE FROM relay_events WHERE processed_at IS NOT NULL AND processed_at < ?`,
		cutoff.UTC().Format(time.RFC3339Nano))
	return err
}

// history lists the deliveries stored in this node, newest first.
func (l *local) history(ctx context.Context, webhook string, limit int) ([]HistoryItem, error) {
	rows, err := l.db.QueryContext(ctx, `SELECT id, webhook_id, rejected, COALESCE(length(body), 0), test, received_at
		FROM relay_events WHERE ? = '' OR webhook_id = ? ORDER BY received_at DESC, id LIMIT ?`, webhook, webhook, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []HistoryItem{}
	for rows.Next() {
		h := HistoryItem{Status: "delivered"}
		var received string
		if err := rows.Scan(&h.ID, &h.WebhookID, &h.Reason, &h.Size, &h.Test, &received); err != nil {
			return nil, err
		}
		if h.Reason != "" {
			h.Status = "rejected"
		}
		h.ReceivedAt, _ = time.Parse(time.RFC3339Nano, received)
		out = append(out, h)
	}
	return out, rows.Err()
}
