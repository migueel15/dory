package agentinstructions

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/oplog"
)

func testStore(t *testing.T) (*Store, *data.Store) {
	t.Helper()
	ctx := context.Background()
	db, err := localdb.Open(ctx, filepath.Join(t.TempDir(), "dory.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	log, err := oplog.Open(ctx, db)
	if err != nil {
		t.Fatal(err)
	}
	store := data.New(db, log)
	return New(store), store
}

func TestStoreStartsEmptyAndBumpsVersions(t *testing.T) {
	ctx := context.Background()
	s, _ := testStore(t)
	docs, err := s.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if docs.General.Version != 0 || docs.Code.Version != 0 || docs.General.BodyMD != "" {
		t.Fatalf("a new store must be empty: %+v", docs)
	}
	if s.General(ctx) != "" {
		t.Fatal("general must be empty")
	}

	general, err := s.Save(ctx, General, "Sé breve.", 0)
	if err != nil || general.Version != 1 || general.BodyMD != "Sé breve." {
		t.Fatalf("save general: %+v %v", general, err)
	}
	if _, err = s.Save(ctx, General, "otra", 0); !errors.Is(err, data.ErrRevisionConflict) && apperr.CodeOf(err) != apperr.RevisionConflict {
		t.Fatalf("a stale version must conflict, got %v", err)
	}
	general, err = s.Save(ctx, General, "Sé muy breve.", 1)
	if err != nil || general.Version != 2 {
		t.Fatalf("second save: %+v %v", general, err)
	}
	code, err := s.Save(ctx, Code, "Usa tests.", 0)
	if err != nil || code.Version != 1 {
		t.Fatalf("save code: %+v %v", code, err)
	}
	docs, err = s.Get(ctx)
	if err != nil || docs.General.BodyMD != "Sé muy breve." || docs.Code.BodyMD != "Usa tests." || docs.Code.Version != 1 {
		t.Fatalf("docs after saves: %+v %v", docs, err)
	}
	if s.General(ctx) != "Sé muy breve." {
		t.Fatalf("General = %q", s.General(ctx))
	}
	if _, err = s.Save(ctx, "otro", "", 0); err == nil {
		t.Fatal("an unknown document must be rejected")
	}
}
