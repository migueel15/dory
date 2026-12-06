// Package threadmode defines what a thread is for and the capabilities each
// mode unlocks. It is the only place that knows the names of the modes.
package threadmode

import "fmt"

// Mode is the purpose of a thread.
type Mode string

const (
	// Code is a thread that works on a repository, with a worktree and a
	// harness that can run commands and edit files.
	Code Mode = "code"
	// Chat is a general conversation: no workspace, no shell and no edits.
	Chat Mode = "chat"
)

// Parse reads a mode from its stored form. Empty means Code, and any other
// unknown value is an error.
func Parse(s string) (Mode, error) {
	switch Mode(s) {
	case "":
		return Code, nil
	case Code:
		return Code, nil
	case Chat:
		return Chat, nil
	default:
		return "", fmt.Errorf("unknown thread mode %q", s)
	}
}

// Of reads a mode from stored data, falling back to Code for empty or unknown
// values so an old row never breaks.
func Of(s string) Mode {
	if m, err := Parse(s); err == nil {
		return m
	}
	return Code
}

// ToolGroup is a group of Dory MCP tools a mode exposes.
type ToolGroup string

const (
	Tasks     ToolGroup = "tasks"
	Pulls     ToolGroup = "pulls"
	Plans     ToolGroup = "plans"
	Artifacts ToolGroup = "artifacts"
	Memories  ToolGroup = "memories"
	Skills    ToolGroup = "skills"
	UI        ToolGroup = "ui"
	Services  ToolGroup = "services"
	Threads   ToolGroup = "threads"
	Terminal  ToolGroup = "terminal"
	Browser   ToolGroup = "browser"
	Devices   ToolGroup = "devices"
)

// ConnectorScope is the scope of a connector a mode may use.
type ConnectorScope string

const (
	ConnectorPersonal ConnectorScope = "personal"
	ConnectorProject  ConnectorScope = "project"
)

// HarnessPolicy says what the harness of a thread may do.
type HarnessPolicy struct {
	Shell bool
	Edit  bool
}

// Profile is everything a mode unlocks.
type Profile struct {
	Mode       Mode
	Workspace  bool             // needs a repository, worktree and branch
	Harness    HarnessPolicy    // what the harness may do
	DoryTools  []ToolGroup      // Dory MCP groups exposed
	Connectors []ConnectorScope // connector scopes the mode may use
}

var (
	codeTools = []ToolGroup{
		Tasks, Pulls, Plans, Artifacts, Memories, Skills, UI, Services, Threads, Terminal, Browser, Devices,
	}
	chatTools = []ToolGroup{
		Artifacts, Memories, UI, Threads, Skills, Browser,
	}
)

// ProfileFor returns the profile of a mode. An unknown mode behaves like Code.
func ProfileFor(m Mode) Profile {
	switch m {
	case Chat:
		return Profile{
			Mode:       Chat,
			Workspace:  false,
			Harness:    HarnessPolicy{Shell: false, Edit: false},
			DoryTools:  append([]ToolGroup(nil), chatTools...),
			Connectors: []ConnectorScope{ConnectorPersonal},
		}
	default:
		return Profile{
			Mode:       Code,
			Workspace:  true,
			Harness:    HarnessPolicy{Shell: true, Edit: true},
			DoryTools:  append([]ToolGroup(nil), codeTools...),
			Connectors: []ConnectorScope{ConnectorProject},
		}
	}
}

// Allows says whether the profile exposes a tool group.
func (p Profile) Allows(g ToolGroup) bool {
	for _, group := range p.DoryTools {
		if group == g {
			return true
		}
	}
	return false
}
