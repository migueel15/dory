package api

import (
	"context"
	"fmt"
	"log"
	"maps"
	"net/http"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/runtime"
)

// Settings are the choices of a node about how finished work is cleaned up.
// They belong to the node and are not replicated: config.toml gives the
// defaults and SQLite keeps what the user changes from the interface.
type Settings struct {
	ArchiveThreadsOnFinish bool `json:"archive_threads_on_finish"`
	StopServicesOnShutdown bool `json:"stop_services_on_shutdown"`
	// AgentsUseDevices lets the agents of this node drive Android devices
	// through the device_* tools; on by default.
	AgentsUseDevices bool `json:"agents_use_devices"`
	// AgentsUseBrowser lets the agents of this node use the thread's
	// browser through the browser_* tools; on by default.
	AgentsUseBrowser bool `json:"agents_use_browser"`
	// BrowserSearchEngine is the id of the engine the address bar of the
	// thread browser searches with (browser.SearchEngines); empty is Google.
	BrowserSearchEngine string `json:"browser_search_engine"`
	// BrowserTunnelDisabled keeps the desktop app from reaching the loopback
	// ports of this node through the browser of a thread.
	BrowserTunnelDisabled bool `json:"browser_tunnel_disabled"`
	// Input groups the keyboard and dictation choices of the interface. It is
	// nil until someone saves it: every node starts with the same defaults,
	// and the web app uses it to move the choices it kept in the browser.
	Input *InputSettings `json:"input,omitempty"`
	// Projects holds where this node clones projects when no path is given.
	Projects ProjectSettings `json:"projects"`
	// SourceControl and Worktrees group the version control settings.
	SourceControl SourceControlSettings `json:"source_control"`
	Worktrees     WorktreeSettings      `json:"worktrees"`
	// Threads holds the defaults for new threads of this node.
	Threads ThreadDefaults `json:"threads"`
	// MCPServers are external MCP servers of this node, run over stdio next
	// to Dory's own. They are local: their commands are local paths.
	MCPServers []harness.MCPServer `json:"mcp_servers"`
}

// InputSettings are the shortcuts and the dictation choices of a node.
type InputSettings struct {
	// Shortcuts maps a command id to its chord; a missing command uses its default.
	Shortcuts map[string]Chord  `json:"shortcuts"`
	Dictation DictationSettings `json:"dictation"`
}

// Chord is a keyboard shortcut: a physical key plus its modifiers.
type Chord struct {
	Code  string `json:"code"`
	Ctrl  bool   `json:"ctrl"`
	Alt   bool   `json:"alt"`
	Shift bool   `json:"shift"`
	Meta  bool   `json:"meta"`
}

// DictationSettings holds the speech model a node uses; empty picks the best installed one.
type DictationSettings struct {
	Model string `json:"model"`
}

var chordCode = regexp.MustCompile(`^(Key[A-Z]|Digit[0-9])$`)
var mcpName = regexp.MustCompile(`^[a-z0-9_-]+$`)

// validate rejects node MCP servers whose name a harness could not register
// or whose command is empty.
func (v Settings) validateMCPServers() error {
	seen := make(map[string]bool, len(v.MCPServers))
	for _, s := range v.MCPServers {
		if !mcpName.MatchString(s.Name) || s.Name == "dory" {
			return apperr.New(apperr.Invalid, "invalid MCP server name").With("reason", "mcp_name").With("name", s.Name)
		}
		if strings.TrimSpace(s.Command) == "" {
			return apperr.New(apperr.Invalid, "the MCP server needs a command").With("reason", "mcp_command").With("name", s.Name)
		}
		if seen[s.Name] {
			return apperr.New(apperr.Invalid, "duplicate MCP server name").With("reason", "mcp_duplicate").With("name", s.Name)
		}
		seen[s.Name] = true
	}
	return nil
}

// validate rejects chords that no keyboard event can produce.
func (in *InputSettings) validate() error {
	for id, c := range in.Shortcuts {
		if !chordCode.MatchString(c.Code) || !(c.Ctrl || c.Alt || c.Meta) {
			return fmt.Errorf("invalid shortcut for %q", id)
		}
	}
	return nil
}

// ProjectSettings are the project choices of a node.
type ProjectSettings struct {
	// Root is the base folder where new projects are cloned when no path is
	// given; defaults to "~/repos".
	Root string `json:"root"`
}

// SourceControlSettings are the version control choices of a node.
type SourceControlSettings struct {
	// AutoPull fast-forwards the branch of a thread from its remote while the
	// checkout has no uncommitted changes.
	AutoPull bool `json:"auto_pull"`
}

// WorktreeSettings are the worktree choices of a node.
type WorktreeSettings struct {
	// Location is the absolute folder (or starting with ~) where new worktrees
	// are created; empty means the data directory of the node.
	Location string `json:"location"`
	// SyncBase fetches origin and starts new worktrees from origin/<base> when
	// the local base branch is behind.
	SyncBase bool `json:"sync_base"`
	// BranchMode chooses how new worktree and task branches are named:
	// "simple", "conventional" (default), or "custom".
	BranchMode string `json:"branch_mode"`
	// BranchNaming is a free-text instruction a small model follows to name
	// the branch when BranchMode is "custom".
	BranchNaming string `json:"branch_naming"`
	// RemoveOnArchive deletes the clean worktree of a thread when it is
	// archived or removed.
	RemoveOnArchive bool `json:"remove_on_archive"`
	// RemoveOnMerge deletes the clean worktree of a thread whose task pull
	// request was merged.
	RemoveOnMerge bool `json:"remove_on_merge"`
}

// ModelChoice is a provider, model and reasoning effort; empty means unset.
type ModelChoice struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	Effort   string `json:"effort"`
}

// ThreadDefaults are what a new thread gets when the request does not say.
type ThreadDefaults struct {
	// DefaultModel is used for new threads; FallbackModel replaces it when the
	// selected provider is unavailable.
	DefaultModel  ModelChoice `json:"default_model"`
	FallbackModel ModelChoice `json:"fallback_model"`
	// DefaultWorkspace is "checkout" (current branch, the default) or "worktree".
	DefaultWorkspace string `json:"default_workspace"`
}

// ThreadSettings supplies the application layer with the node's current defaults.
func (st *SettingsStore) ThreadSettings() app.ThreadSettings {
	s := st.Get()
	return app.ThreadSettings{
		DefaultModel: app.ModelChoice(s.Threads.DefaultModel), FallbackModel: app.ModelChoice(s.Threads.FallbackModel),
		DefaultWorkspace: s.Threads.DefaultWorkspace, WorktreeRoot: s.Worktrees.Location,
		SyncBase: s.Worktrees.SyncBase, BranchMode: s.Worktrees.BranchMode, BranchNaming: s.Worktrees.BranchNaming,
		AutoPull: s.SourceControl.AutoPull, RemoveWorktreeOnArchive: s.Worktrees.RemoveOnArchive,
		RemoveWorktreeOnMerge: s.Worktrees.RemoveOnMerge,
	}
}

// ProjectSettings supplies the application layer with the node's project choices.
func (st *SettingsStore) ProjectSettings() app.ProjectSettings {
	return app.ProjectSettings{Root: st.Get().Projects.Root}
}

// MCPServers returns the enabled external MCP servers of the node.
func (st *SettingsStore) MCPServers() []harness.MCPServer {
	if st == nil {
		return nil
	}
	var out []harness.MCPServer
	for _, s := range st.Get().MCPServers {
		if s.Enabled {
			out = append(out, s)
		}
	}
	return out
}

// SettingsStore reads and saves the Settings of a node.
type SettingsStore struct {
	value *nodestate.Value[Settings]
}

type legacySettings struct {
	RemoveWorktreeOnArchive *bool `json:"remove_worktree_on_archive"`
	Worktrees               *struct {
		BranchMode      *string `json:"branch_mode"`
		BranchNaming    *string `json:"branch_naming"`
		RemoveOnArchive *bool   `json:"remove_on_archive"`
	} `json:"worktrees"`
}

// NewSettingsStore starts from defaults and applies the saved settings.
func NewSettingsStore(store *nodestate.Store, defaults Settings) *SettingsStore {
	ctx := context.Background()
	value := nodestate.NewValue(store, nodestate.KeySettings, normalizeSettings(defaults))
	if err := value.Load(ctx); err != nil {
		log.Printf("api: load settings: %v", err)
	}
	if store != nil {
		var legacy legacySettings
		if found, err := store.Get(ctx, nodestate.KeySettings, &legacy); err == nil && found {
			cur := value.Get()
			migrated := false
			if legacy.Worktrees == nil || legacy.Worktrees.BranchMode == nil || strings.TrimSpace(*legacy.Worktrees.BranchMode) == "" {
				if strings.TrimSpace(cur.Worktrees.BranchNaming) != "" {
					cur.Worktrees.BranchMode = app.BranchModeCustom
				} else {
					cur.Worktrees.BranchMode = app.BranchModeConventional
				}
				migrated = true
			}
			if legacy.RemoveWorktreeOnArchive != nil && (legacy.Worktrees == nil || legacy.Worktrees.RemoveOnArchive == nil) {
				cur.Worktrees.RemoveOnArchive = *legacy.RemoveWorktreeOnArchive
				migrated = true
			}
			if migrated {
				if err := value.Set(ctx, normalizeSettings(cur)); err != nil {
					log.Printf("api: migrate settings: %v", err)
				}
			}
		}
	}
	return &SettingsStore{value: value}
}

func cloneSettings(v Settings) Settings {
	if v.Input != nil {
		input := *v.Input
		input.Shortcuts = maps.Clone(input.Shortcuts)
		v.Input = &input
	}
	if v.MCPServers != nil {
		servers := make([]harness.MCPServer, len(v.MCPServers))
		for i, s := range v.MCPServers {
			s.Args = slices.Clone(s.Args)
			s.Env = maps.Clone(s.Env)
			servers[i] = s
		}
		v.MCPServers = servers
	}
	return v
}

func normalizeSettings(v Settings) Settings {
	v = cloneSettings(v)
	for i := range v.MCPServers {
		v.MCPServers[i].Name = strings.TrimSpace(v.MCPServers[i].Name)
		v.MCPServers[i].Command = strings.TrimSpace(v.MCPServers[i].Command)
	}
	v.Projects.Root = strings.TrimSpace(v.Projects.Root)
	if v.Projects.Root == "" {
		v.Projects.Root = app.DefaultProjectsRoot
	}
	v.Worktrees.Location = strings.TrimSpace(v.Worktrees.Location)
	switch strings.TrimSpace(v.Worktrees.BranchMode) {
	case app.BranchModeSimple, app.BranchModeConventional, app.BranchModeCustom:
		v.Worktrees.BranchMode = strings.TrimSpace(v.Worktrees.BranchMode)
	default:
		v.Worktrees.BranchMode = app.BranchModeConventional
	}
	return v
}

// Get returns the current settings; without a store it returns the built-in defaults.
func (st *SettingsStore) Get() Settings {
	if st == nil {
		return normalizeSettings(Settings{Worktrees: WorktreeSettings{
			SyncBase: true, BranchMode: app.BranchModeConventional, RemoveOnArchive: true, RemoveOnMerge: true,
		}})
	}
	return normalizeSettings(st.value.Get())
}

// Set saves the settings.
func (st *SettingsStore) Set(v Settings) error {
	return st.value.Set(context.Background(), normalizeSettings(v))
}

type NodeDefaults struct {
	runtime.Defaults
	ClaudeHome string `json:"claude_home"`
	CodexHome  string `json:"codex_home"`
}

func (s *Server) mountSettings(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/nodes/{node}/settings", s.onNode(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, s.Settings.Get())
	}))
	mux.HandleFunc("GET /api/nodes/{node}/defaults", s.onNode(func(w http.ResponseWriter, r *http.Request) {
		defaults := s.Runtime.Defaults()
		writeJSON(w, http.StatusOK, NodeDefaults{
			Defaults:   defaults,
			ClaudeHome: harness.DefaultConfigDir(defaults.Home, "claude"),
			CodexHome:  harness.DefaultConfigDir(defaults.Home, "codex"),
		})
	}))
	mux.HandleFunc("PUT /api/nodes/{node}/settings", s.onNode(func(w http.ResponseWriter, r *http.Request) {
		v := s.Settings.Get()
		prevInput, prevServers := v.Input, v.MCPServers
		// Decode into a fresh Input: json merges into an existing pointer and map,
		// so a removed shortcut would survive and the stored settings would be mutated.
		v.Input = nil
		if !decode(w, r, &v) {
			return
		}
		if v.Input == nil {
			v.Input = prevInput
		}
		if s.Settings == nil {
			writeErr(w, r, apperr.New(apperr.Unavailable, "settings are not available"))
			return
		}
		if !slices.EqualFunc(prevServers, v.MCPServers, func(a, b harness.MCPServer) bool { return reflect.DeepEqual(a, b) }) &&
			!auth.Allowed(r.Context(), "admin") {
			writeErr(w, r, apperr.New(apperr.Forbidden, "changing the node MCP servers needs admin").With("reason", "mcp_servers_admin"))
			return
		}
		if err := v.validateMCPServers(); err != nil {
			writeErr(w, r, err)
			return
		}
		if v.Input != nil {
			if v.Input.Shortcuts == nil {
				v.Input.Shortcuts = map[string]Chord{}
			}
			if err := v.Input.validate(); err != nil {
				writeErr(w, r, apperr.New(apperr.Invalid, err.Error()))
				return
			}
		}
		if loc := strings.TrimSpace(v.Worktrees.Location); loc != "" && loc != "~" && !strings.HasPrefix(loc, "~/") && !strings.HasPrefix(loc, `~\`) && !filepath.IsAbs(loc) {
			writeErr(w, r, apperr.New(apperr.Invalid, "the worktree location must be an absolute path or start with ~").With("reason", "worktree_root_not_absolute"))
			return
		}
		if mode := strings.TrimSpace(v.Worktrees.BranchMode); mode != "" && mode != app.BranchModeSimple && mode != app.BranchModeConventional && mode != app.BranchModeCustom {
			writeErr(w, r, apperr.New(apperr.Invalid, "invalid branch naming mode"))
			return
		}
		if root := strings.TrimSpace(v.Projects.Root); root != "" && root != "~" && !strings.HasPrefix(root, "~/") && !strings.HasPrefix(root, `~\`) && !filepath.IsAbs(root) {
			writeErr(w, r, apperr.New(apperr.Invalid, "the projects folder must be an absolute path or start with ~").With("reason", "projects_root_not_absolute"))
			return
		}
		v = normalizeSettings(v)
		if err := s.Settings.Set(v); err != nil {
			writeErr(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, v)
	}))
}
