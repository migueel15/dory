package connectors

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

// keySize is the length of the AES-256 key kept in connectors.key.
const keySize = 32

// LocalVault stores the credentials of this node encrypted with AES-256-GCM
// in the local connector_credentials table. It never touches the oplog.
type LocalVault struct {
	db   *sql.DB
	aead cipher.AEAD
}

var _ Vault = (*LocalVault)(nil)

// NewVault opens the key in dataDir/connectors.key, creating it with 0600
// permissions on first use.
func NewVault(db *sql.DB, dataDir string) (*LocalVault, error) {
	key, err := loadOrCreateKey(filepath.Join(dataDir, "connectors.key"))
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &LocalVault{db: db, aead: aead}, nil
}

// loadOrCreateKey reads the vault key or creates it atomically. An existing
// file must hold exactly 32 bytes; the mode is tightened to 0600.
func loadOrCreateKey(path string) ([]byte, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	if key, err := os.ReadFile(path); err == nil {
		return checkKey(path, key)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	key := make([]byte, keySize)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if errors.Is(err, fs.ErrExist) {
		// Another process won the race; read what it wrote.
		key, err = os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		return checkKey(path, key)
	}
	if err != nil {
		return nil, err
	}
	if _, err := f.Write(key); err != nil {
		f.Close()
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}
	return checkKey(path, key)
}

func checkKey(path string, key []byte) ([]byte, error) {
	if len(key) != keySize {
		return nil, fmt.Errorf("connectors: key %s must be %d bytes", path, keySize)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		return nil, err
	}
	return key, nil
}

// Put encrypts and stores the credentials of one connector.
func (v *LocalVault) Put(ctx context.Context, connectorID string, c Credential) error {
	if connectorID == "" {
		return ErrInvalid.Msgf("the connector id is required")
	}
	plain, err := json.Marshal(c)
	if err != nil {
		return err
	}
	nonce := make([]byte, v.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	sealed := v.aead.Seal(nil, nonce, plain, []byte(connectorID))
	_, err = v.db.ExecContext(ctx, `INSERT INTO connector_credentials(connector_id, nonce, ciphertext, updated_at)
		VALUES (?, ?, ?, ?) ON CONFLICT(connector_id) DO UPDATE SET
		nonce = excluded.nonce, ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
		connectorID, nonce, sealed, time.Now().UTC().Format(time.RFC3339Nano))
	return err
}

// Get decrypts the credentials of one connector. The boolean reports whether
// the connector has any stored credential.
func (v *LocalVault) Get(ctx context.Context, connectorID string) (Credential, bool, error) {
	var nonce, sealed []byte
	err := v.db.QueryRowContext(ctx,
		`SELECT nonce, ciphertext FROM connector_credentials WHERE connector_id = ?`, connectorID).
		Scan(&nonce, &sealed)
	if errors.Is(err, sql.ErrNoRows) {
		return Credential{}, false, nil
	}
	if err != nil {
		return Credential{}, false, err
	}
	plain, err := v.aead.Open(nil, nonce, sealed, []byte(connectorID))
	if err != nil {
		return Credential{}, false, fmt.Errorf("connectors: decrypt %s: %w", connectorID, err)
	}
	var c Credential
	if err := json.Unmarshal(plain, &c); err != nil {
		return Credential{}, false, err
	}
	return c, true, nil
}

// Delete forgets the credentials of one connector.
func (v *LocalVault) Delete(ctx context.Context, connectorID string) error {
	_, err := v.db.ExecContext(ctx, `DELETE FROM connector_credentials WHERE connector_id = ?`, connectorID)
	return err
}

// HasSecret reports whether the connector has stored credentials.
func (v *LocalVault) HasSecret(ctx context.Context, connectorID string) (bool, error) {
	var one int
	err := v.db.QueryRowContext(ctx,
		`SELECT 1 FROM connector_credentials WHERE connector_id = ?`, connectorID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}
