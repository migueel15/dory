package connectors

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/localdb"
)

func openTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := localdb.Open(t.Context(), ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func TestVaultRoundTrip(t *testing.T) {
	db := openTestDB(t)
	dir := t.TempDir()
	vault, err := NewVault(db, dir)
	if err != nil {
		t.Fatal(err)
	}

	want := Credential{
		ClientID:     "client",
		ClientSecret: "secret",
		AccessToken:  "access",
		RefreshToken: "refresh",
		Expiry:       time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC),
		TokenType:    "Bearer",
		BearerToken:  "static",
	}
	if err := vault.Put(t.Context(), "c1", want); err != nil {
		t.Fatal(err)
	}
	got, ok, err := vault.Get(t.Context(), "c1")
	if err != nil {
		t.Fatal(err)
	}
	if !ok {
		t.Fatal("credentials not found after Put")
	}
	if got.ClientID != want.ClientID || got.ClientSecret != want.ClientSecret ||
		got.AccessToken != want.AccessToken || got.RefreshToken != want.RefreshToken ||
		got.TokenType != want.TokenType || got.BearerToken != want.BearerToken ||
		!got.Expiry.Equal(want.Expiry) {
		t.Fatalf("round trip mismatch: %+v", got)
	}

	has, err := vault.HasSecret(t.Context(), "c1")
	if err != nil || !has {
		t.Fatalf("HasSecret = %v, %v", has, err)
	}
	if err := vault.Delete(t.Context(), "c1"); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := vault.Get(t.Context(), "c1"); err != nil || ok {
		t.Fatalf("after Delete Get = %v, %v", ok, err)
	}
	if has, err := vault.HasSecret(t.Context(), "c1"); err != nil || has {
		t.Fatalf("after Delete HasSecret = %v, %v", has, err)
	}
}

func TestVaultRejectsWrongAAD(t *testing.T) {
	db := openTestDB(t)
	vault, err := NewVault(db, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := vault.Put(t.Context(), "owner", Credential{AccessToken: "token"}); err != nil {
		t.Fatal(err)
	}
	// Move the sealed row to another id: the AAD no longer matches.
	if _, err := db.Exec(`UPDATE connector_credentials SET connector_id = 'thief'`); err != nil {
		t.Fatal(err)
	}
	if _, _, err := vault.Get(t.Context(), "thief"); err == nil {
		t.Fatal("Get with a different connector id must fail")
	}
}

func TestVaultKeyFile(t *testing.T) {
	db := openTestDB(t)
	dir := t.TempDir()
	if _, err := NewVault(db, dir); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "connectors.key")
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("key mode = %o, want 600", info.Mode().Perm())
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) != keySize {
		t.Fatalf("key length = %d, want %d", len(raw), keySize)
	}

	// Opening again reuses the same key.
	if _, err := NewVault(db, dir); err != nil {
		t.Fatal(err)
	}
	again, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(again) != string(raw) {
		t.Fatal("reopening the vault rewrote the key")
	}
}

func TestVaultMkdir(t *testing.T) {
	db := openTestDB(t)
	dir := filepath.Join(t.TempDir(), "nested", "data")
	if _, err := NewVault(db, dir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "connectors.key")); err != nil {
		t.Fatal(err)
	}
}
