package app

import (
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func openAppStore(t *testing.T) *data.Store {
	t.Helper()
	store, _ := openAppStoreWithLog(t)
	return store
}

func openAppStoreWithLog(t *testing.T) (*data.Store, *oplog.Log) {
	t.Helper()
	db, err := localdb.Open(t.Context(), filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	return data.New(db, log), log
}
