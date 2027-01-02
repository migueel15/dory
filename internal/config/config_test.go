package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadMCPDeferredTools(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.toml")
	t.Setenv("DORY_CONFIG", path)
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}

	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Threads.MCPDeferredTools {
		t.Fatal("mcp_deferred_tools must default to true")
	}

	if err := os.WriteFile(path, []byte("[threads]\nmcp_deferred_tools = false\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Threads.MCPDeferredTools {
		t.Fatal("mcp_deferred_tools from the file was ignored")
	}
}

func TestLoadACPCatalog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.toml")
	t.Setenv("DORY_CONFIG", path)
	data := "[[acp]]\nid = \"replay\"\nname = \"Reproducción (dev)\"\ncommand = \"/bin/true\"\nargs = [\"replay-agent\"]\ncatalog = true\n"
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.ACP) != 1 || !cfg.ACP[0].Catalog || cfg.ACP[0].ID != "replay" {
		t.Fatalf("acp = %+v", cfg.ACP)
	}
}

func TestValidateOrigin(t *testing.T) {
	valid := []string{"https://dory.dorlab.net", "http://localhost:8080"}
	for _, o := range valid {
		if err := validateOrigin(o); err != nil {
			t.Errorf("validateOrigin(%q) returned %v", o, err)
		}
	}
	invalid := []string{"dory.dorlab.net", "ftp://dory.dorlab.net", "https://dory.dorlab.net/", "https://dory.dorlab.net/app", "https://u:p@dory.dorlab.net"}
	for _, o := range invalid {
		if err := validateOrigin(o); err == nil {
			t.Errorf("validateOrigin(%q) accepted an invalid origin", o)
		}
	}
}

func TestValidateACP(t *testing.T) {
	if err := validateACP([]ACPConfig{{ID: "gemini", Command: "gemini", Args: []string{"--acp"}, Env: []string{"A=b"}}}); err != nil {
		t.Fatal(err)
	}
	for _, list := range [][]ACPConfig{
		{{ID: "Gemini", Command: "gemini"}},
		{{ID: "claude", Command: "x"}},
		{{ID: "gemini"}},
		{{ID: "a", Command: "x"}, {ID: "a", Command: "y"}},
		{{ID: "a", Command: "x", Env: []string{"novalue"}}},
	} {
		if validateACP(list) == nil {
			t.Errorf("accepted %+v", list)
		}
	}
}

func TestLoadWatchPullsOnLink(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.toml")
	t.Setenv("DORY_CONFIG", path)
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}

	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.GitHub.WatchPullsOnLink {
		t.Fatal("watch_pulls_on_link must default to false")
	}

	if err := os.WriteFile(path, []byte("[github]\nwatch_pulls_on_link = true\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.GitHub.WatchPullsOnLink {
		t.Fatal("watch_pulls_on_link from the file was ignored")
	}
}
