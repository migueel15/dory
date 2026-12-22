// Package workspace holds everything Dory asks of git: worktrees, branches,
// diffs, pulls and the snapshots of a folder taken around each turn. It has no
// dependency on the runtime, the api or the database.
package workspace

import (
	"context"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
)

// nonInteractive keeps git from asking for credentials: nobody answers a
// fetch Dory runs in the background, and Git Credential Manager, the default
// helper on Windows, would open its sign-in window on screen.
var nonInteractive = []string{"GIT_TERMINAL_PROMPT=0", "GCM_INTERACTIVE=never"}

// gitCommand is git in dir without credential prompts.
func gitCommand(ctx context.Context, dir string, args ...string) *exec.Cmd {
	cmd := cmdexec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	// A hook or credential helper can inherit the output handles after git exits.
	cmd.WaitDelay = 3 * time.Second
	cmd.Env = append(os.Environ(), nonInteractive...)
	return cmd
}

// Run runs git in dir and returns its combined output.
func Run(ctx context.Context, dir string, args ...string) ([]byte, error) {
	return gitCommand(ctx, dir, args...).CombinedOutput()
}

// Output runs git in dir and returns its standard output, trimmed.
func Output(ctx context.Context, dir string, args ...string) (string, error) {
	out, err := gitCommand(ctx, dir, args...).Output()
	return strings.TrimSpace(string(out)), err
}

// ValidBranchName says whether git accepts name as a branch name.
func ValidBranchName(name string) bool {
	return cmdexec.CommandContext(context.Background(), "git", "check-ref-format", "--branch", name).Run() == nil
}

// Files lists the files of the repository at dir that git tracks or that are
// not ignored.
func Files(ctx context.Context, dir string) ([]string, error) {
	out, err := Output(ctx, dir, "ls-files", "--cached", "--others", "--exclude-standard")
	if err != nil {
		return nil, err
	}
	return strings.Split(out, "\n"), nil
}
