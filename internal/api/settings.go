package api

import (
	"context"
	"fmt"
	"log"
	"maps"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/imagegen"
	"github.com/migueel15/dory/internal/mcp/toolindex"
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
	// MCPDeferredTools sends only the core MCP tools to harnesses without
	// native tool search, which load the rest with tool_search on demand;
	// on by default.
	MCPDeferredTools bool `json:"mcp_deferred_tools"`
	// PromptSuggestions enables predicted next-prompt suggestions in the
	// composer after human turns. Disabled by default.
	PromptSuggestions bool `json:"prompt_suggestions"`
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
	// GitHub holds the GitHub integration choices of this node.
	GitHub GitHubSettings `json:"github"`
	// ImageGeneration holds the default provider and per-provider settings for
	// the generate_image MCP tool.
	ImageGeneration imagegen.Config `json:"image_generation"`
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

// DictationSettings holds the speech model a node uses; empty means none was
// chosen, and web and desktop never replace it with another installed model.
type DictationSettings struct {
	Model string `json:"model"`
}

var chordCode = regexp.MustCompile(`^(Key[A-Z]|Digit[0-9])$`)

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
	// IncludeIgnored copies the ignored files listed by .worktreeinclude from
	// the main checkout into a new worktree.
	IncludeIgnored bool `json:"include_ignored"`
}

// ModelChoice is a provider, model and reasoning effort; empty means unset.
type ModelChoice struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	Effort   string `json:"effort"`
}

// GitHubSettings are the GitHub integration choices of a node.
type GitHubSettings struct {
	// WatchPullsOnLink starts watching a pull request when link_pull links it.
	WatchPullsOnLink bool `json:"watch_pulls_on_link"`
}

// ThreadDefaults are what a new thread gets when the request does not say.
type ThreadDefaults struct {
	// DefaultModel is used for new threads; FallbackModel replaces it when the
	// selected provider is unavailable. ChatModel overrides DefaultModel for
	// chat-mode threads when it is set. TitleModel generates titles for new
	// threads in the background when set.
	DefaultModel  ModelChoice `json:"default_model"`
	FallbackModel ModelChoice `json:"fallback_model"`
	ChatModel     ModelChoice `json:"chat_model"`
	TitleModel    ModelChoice `json:"title_model"`
	// DefaultWorkspace is "checkout" (current branch, the default) or "worktree".
	DefaultWorkspace string `json:"default_workspace"`
}

// ThreadSettings supplies the application layer with the node's current defaults.
func (st *SettingsStore) ThreadSettings() app.ThreadSettings {
	s := st.Get()
	return app.ThreadSettings{
		DefaultModel: app.ModelChoice(s.Threads.DefaultModel), FallbackModel: app.ModelChoice(s.Threads.FallbackModel),
		ChatModel:        app.ModelChoice(s.Threads.ChatModel),
		TitleModel:       app.ModelChoice(s.Threads.TitleModel),
		DefaultWorkspace: s.Threads.DefaultWorkspace, WorktreeRoot: s.Worktrees.Location,
		SyncBase: s.Worktrees.SyncBase, BranchMode: s.Worktrees.BranchMode, BranchNaming: s.Worktrees.BranchNaming,
		AutoPull: s.SourceControl.AutoPull, RemoveWorktreeOnArchive: s.Worktrees.RemoveOnArchive,
		RemoveWorktreeOnMerge: s.Worktrees.RemoveOnMerge, IncludeIgnored: s.Worktrees.IncludeIgnored,
	}
}

// ProjectSettings supplies the application layer with the node's project choices.
func (st *SettingsStore) ProjectSettings() app.ProjectSettings {
	return app.ProjectSettings{Root: st.Get().Projects.Root}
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
	return v
}

func normalizeSettings(v Settings) Settings {
	v = cloneSettings(v)
	// Input stays nil until someone saves it, which lets the web app migrate the
	// choices it kept in the browser; once it exists, its shape is guaranteed so
	// the interface can destructure shortcuts and dictation safely.
	if v.Input != nil {
		if v.Input.Shortcuts == nil {
			v.Input.Shortcuts = map[string]Chord{}
		}
		v.Input.Dictation.Model = strings.TrimSpace(v.Input.Dictation.Model)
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
	v.ImageGeneration.DefaultProvider = strings.ToLower(strings.TrimSpace(v.ImageGeneration.DefaultProvider))
	if v.ImageGeneration.DefaultProvider == "" {
		v.ImageGeneration.DefaultProvider = imagegen.DefaultProvider
	}
	v.ImageGeneration.Codex.Model = strings.TrimSpace(v.ImageGeneration.Codex.Model)
	v.ImageGeneration.Gemini.APIKey = strings.TrimSpace(v.ImageGeneration.Gemini.APIKey)
	v.ImageGeneration.Gemini.Model = strings.TrimSpace(v.ImageGeneration.Gemini.Model)
	return v
}

// Get returns the current settings; without a store it returns the built-in defaults.
func (st *SettingsStore) Get() Settings {
	if st == nil {
		return normalizeSettings(Settings{
			MCPDeferredTools: true,
			Worktrees: WorktreeSettings{
				SyncBase: true, BranchMode: app.BranchModeConventional, RemoveOnArchive: true, RemoveOnMerge: true,
				IncludeIgnored: true,
			},
		})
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
	stats := func(w http.ResponseWriter, r *http.Request) {
		var res toolindex.ToolStats
		if s.MCPToolStats != nil {
			res = s.MCPToolStats(toolindex.ModeCode)
		}
		writeJSON(w, http.StatusOK, res)
	}
	mux.HandleFunc("GET /api/nodes/{node}/settings/mcp-tools", s.onNode(stats))
	// The local node answers without the node segment too, which is enough
	// while the interface shows the savings of the node it is connected to.
	mux.HandleFunc("GET /api/settings/mcp-tools", stats)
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
		prev := v.Input
		// Decode into a fresh Input: json merges into an existing pointer and map,
		// so a removed shortcut would survive and the stored settings would be mutated.
		v.Input = nil
		if !decode(w, r, &v) {
			return
		}
		if v.Input == nil {
			v.Input = prev
		}
		if s.Settings == nil {
			writeErr(w, r, apperr.New(apperr.Unavailable, "settings are not available"))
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
		if dp := strings.ToLower(strings.TrimSpace(v.ImageGeneration.DefaultProvider)); dp != "" && dp != imagegen.ProviderCodex && dp != imagegen.ProviderGemini {
			writeErr(w, r, apperr.New(apperr.Invalid, "invalid image generation provider"))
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
