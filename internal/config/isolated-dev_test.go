//go:build dorydev

package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestIsolatedWithTag(t *testing.T) {
	t.Setenv("DORY_ISOLATED", "1")
	path := filepath.Join(t.TempDir(), "config.toml")
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DORY_CONFIG", path)
	t.Setenv("DORY_DATA_DIR", t.TempDir())
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Isolated {
		t.Fatal("isolated mode missing with the dorydev tag")
	}
}
