// Package harness defines the contract between Dory and its agent adapters.
package harness

import (
	"context"
	"errors"
	"path/filepath"
	"time"

	"github.com/migueel15/dory/internal/harness/procpool"
)

// ErrNoUsage is what Usage returns when a harness does not report its usage.
var ErrNoUsage = errors.New("runtime: provider does not report usage")

type Driver interface {
	Info() Info
	Detect(context.Context) Status
	Start(context.Context, Turn) (Session, error)
}

type Session interface {
	Events() <-chan Event
	Respond(requestID string, answers [][]string) error
}

type Info struct {
	ID, Driver, Name string
	Order            int
	Capabilities     Capabilities
}

type Capabilities struct {
	Resume, MidTurnRequests, UsageReport, UsageSnapshot, SystemPrompt  bool
	DeferredTools, LoginCode, InteractiveLogin, Effort, OfflineHistory bool
	// ToolPolicy says the driver honors Turn.Tools.
	ToolPolicy bool
}

func (c Capabilities) Names() []string {
	names := []string{"interrupt"}
	for _, feature := range []struct {
		enabled bool
		name    string
	}{
		{c.Resume, "resume"}, {c.MidTurnRequests, "mid_turn_requests"},
		{c.UsageReport, "usage"}, {c.Effort, "effort"}, {c.UsageSnapshot, "usage_snapshot"},
		{c.SystemPrompt, "system_prompt"}, {c.LoginCode, "login_code"},
		{c.ToolPolicy, "tool_policy"},
	} {
		if feature.enabled {
			names = append(names, feature.name)
		}
	}
	return names
}

type Usage interface {
	Usage(context.Context) ([]Window, error)
}

type Admin interface {
	Session(context.Context) (bool, string, error)
	LoginCommand() []string
	UpdateCommand() []string
	InstallCommand() []string
}

type LogoutAdmin interface {
	LogoutCommand() []string
}

type ExternalSessions interface {
	List(context.Context, Paths) []External
	Read(context.Context, External) ([]Message, error)
	SessionFile(Paths, string) string
}

// SessionPackage is an exported native agent session ready to be imported on
// another node.
type SessionPackage struct {
	SessionID string `json:"session_id"`
	RelPath   string `json:"rel_path"`
	Data      []byte `json:"data"`
}

// SessionTransfer is implemented by harnesses that can export and import their
// native on-disk session files across nodes.
type SessionTransfer interface {
	ExportSession(p Paths, sessionID string) (*SessionPackage, error)
	ImportSession(p Paths, pkg *SessionPackage, srcWorktree, dstWorktree string) (string, error)
}

type Commands interface {
	Commands(Paths, string) (commands, skills []Entry)
	SkillDir(Paths) SkillLocation
}

type AccountSupport interface {
	WithAccount(Account) Driver
	ConfigEnv() string
	DefaultHome(home string) string
	AccountHome() string
	Environ() []string
}

type HistorySource interface {
	UsageHistory(Paths, time.Time) []UsageEvent
}

// StaleTurns is implemented by harnesses that save every session, so the ones
// of one-shot turns may be left behind when Dory stops before deleting them.
type StaleTurns interface {
	ForgetStale(context.Context) error
}

type LatestVersion interface {
	LatestVersion(context.Context) string
}

type controlProcess interface{ IsControlProcess(string) bool }

type processNames interface{ ProcessNames() []string }
type pooled interface{ WithPool(*procpool.Pool) Driver }

type EntryPoint struct {
	Driver
	Reader         UsageReader
	Redeemer       ResetRedeemer
	Usage          Usage
	Admin          Admin
	External       ExternalSessions
	Commands       Commands
	Accounts       AccountSupport
	Versions       LatestVersion
	History        HistorySource
	Stale          StaleTurns
	ProcessNames   []string
	ControlProcess func(string) bool
}

func entry(d Driver) EntryPoint {
	e := EntryPoint{Driver: d}
	e.Reader, _ = d.(UsageReader)
	e.Redeemer, _ = d.(ResetRedeemer)
	e.Usage, _ = d.(Usage)
	e.Admin, _ = d.(Admin)
	e.External, _ = d.(ExternalSessions)
	e.Commands, _ = d.(Commands)
	e.Accounts, _ = d.(AccountSupport)
	e.Versions, _ = d.(LatestVersion)
	e.History, _ = d.(HistorySource)
	e.Stale, _ = d.(StaleTurns)
	if p, ok := d.(processNames); ok {
		e.ProcessNames = p.ProcessNames()
	}
	if p, ok := d.(controlProcess); ok {
		e.ControlProcess = p.IsControlProcess
	}
	return e
}

type Paths struct {
	Home   string
	Config func(driver string) string
}

func (p Paths) Dir(driver string) string {
	if p.Config != nil {
		if dir := p.Config(driver); dir != "" {
			return dir
		}
	}
	return DefaultConfigDir(p.Home, driver)
}

func DefaultConfigDir(home, driver string) string {
	return filepath.Join(home, "."+driver)
}

// SkillLocation describes where the catalog installs a driver’s skills.
type SkillLocation struct{ Dir, ManagedSubdir string }

// InstructionsTarget is implemented by the drivers that accept the user's
// agent instructions as one managed markdown file. The reconciler writes it
// only when Dory wrote the file last, so a foreign file or link is never
// overwritten without an explicit restore.
type InstructionsTarget interface {
	InstructionsFile(Paths) string
}
