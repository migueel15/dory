// Package shellenv completes the PATH of the core with the one of the user's
// login shell.
//
// An app opened from Finder or the Dock inherits the minimal PATH of launchd
// (/usr/bin:/bin:/usr/sbin:/sbin). It lacks the folders that Homebrew, nvm,
// pnpm, bun and the like add from the startup files of the shell, so the core
// cannot find gh nor the harnesses installed with them. Asking the login shell
// recovers exactly what each user configured, without knowing every manager.
package shellenv

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
)

const (
	// begin and end frame the PATH in the output of the shell, which may
	// print anything else before and after it (a banner, a prompt framework,
	// a warning from a startup file).
	begin = "__DORY_PATH_BEGIN__"
	end   = "__DORY_PATH_END__"

	// probeTimeout bounds the startup of the shell: nvm or a heavy prompt can
	// take a couple of seconds, and a startup file that waits for input must
	// not hold the core back.
	probeTimeout = 5 * time.Second

	// probeEnv is set in the shell that is asked for its PATH so a startup
	// file can skip what is slow or interactive.
	probeEnv = "DORY_PATH_PROBE"

	// defaultShell is the login shell of macOS since Catalina.
	defaultShell = "/bin/zsh"
)

// env is what extend needs from the process and the machine, so tests replace
// it.
type env struct {
	getenv func(string) string
	setenv func(string, string) error
	shell  func(context.Context) string
	probe  func(ctx context.Context, shell string) ([]byte, error)
	isDir  func(string) bool
}

func system() env {
	return env{
		getenv: os.Getenv,
		setenv: os.Setenv,
		shell:  userShell,
		probe: func(ctx context.Context, shell string) ([]byte, error) {
			return runShell(ctx, shell, probeTimeout)
		},
		isDir: func(dir string) bool {
			info, err := os.Stat(dir)
			return err == nil && info.IsDir()
		},
	}
}

// Extend appends to the PATH of the process the existing folders of the
// user's login shell that it lacks, and returns them. The folders the process
// already has keep their place and priority. If the shell does not answer,
// PATH is left as it was and the error says why.
func Extend(ctx context.Context) ([]string, error) {
	return extend(ctx, system())
}

func extend(ctx context.Context, e env) ([]string, error) {
	shell := e.shell(ctx)
	out, runErr := e.probe(ctx, shell)
	// A shell that prints its PATH and then exits with an error still
	// answered, so the output decides and the exit status only explains a
	// missing answer.
	login, err := parse(out)
	if err != nil {
		if runErr != nil {
			err = runErr
		}
		return nil, fmt.Errorf("shellenv: %s: %w", shell, err)
	}
	merged, added := merge(e.getenv("PATH"), login, e.isDir)
	if len(added) == 0 {
		return nil, nil
	}
	return added, e.setenv("PATH", merged)
}

// userShell is the login shell of the user. The environment of an app opened
// from Finder may not have SHELL, so it asks the directory service.
func userShell(ctx context.Context) string {
	if shell := os.Getenv("SHELL"); filepath.IsAbs(shell) && isExecutable(shell) {
		return shell
	}
	if shell := directoryShell(ctx); shell != "" && isExecutable(shell) {
		return shell
	}
	return defaultShell
}

func isExecutable(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir() && info.Mode().Perm()&0o111 != 0
}

// directoryShell reads the shell of the user from the macOS directory service.
func directoryShell(ctx context.Context) string {
	name := ""
	if u, err := user.Current(); err == nil {
		name = u.Username
	}
	if name == "" {
		if home, err := os.UserHomeDir(); err == nil {
			name = filepath.Base(home)
		}
	}
	if name == "" {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := cmdexec.CommandContext(ctx, "/usr/bin/dscl", ".", "-read", "/Users/"+name, "UserShell").Output()
	if err != nil {
		return ""
	}
	return parseDirectoryShell(out)
}

// parseDirectoryShell extracts the path from "UserShell: /bin/zsh".
func parseDirectoryShell(out []byte) string {
	_, shell, ok := strings.Cut(strings.TrimSpace(string(out)), ":")
	shell = strings.TrimSpace(shell)
	if !ok || !filepath.IsAbs(shell) {
		return ""
	}
	return shell
}

// runShell starts the shell as a login and interactive one, the way a
// terminal does, so it reads the same startup files, and returns what it
// printed. It has no terminal nor input: a startup file that waits for the
// user reads the end of the input instead of hanging.
func runShell(ctx context.Context, shell string, timeout time.Duration) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	// printenv reads the environment, where every shell, fish included,
	// keeps PATH as a list separated by colons.
	script := "echo " + begin + "; /usr/bin/printenv PATH; echo " + end
	cmd := cmdexec.CommandContext(ctx, shell, "-ilc", script)
	cmd.Env = append(os.Environ(), probeEnv+"=1")
	var out bytes.Buffer
	cmd.Stdout = &out
	// A process the startup files left running keeps the pipe open after the
	// shell is killed; do not wait for it.
	cmd.WaitDelay = time.Second
	err := cmd.Run()
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return out.Bytes(), fmt.Errorf("no answer after %s", timeout)
	}
	return out.Bytes(), err
}

// parse returns the folders between the markers. It takes the last start
// marker: a shell that echoes the command it runs prints it before the real
// answer.
func parse(out []byte) ([]string, error) {
	s := string(out)
	i := strings.LastIndex(s, begin)
	if i < 0 {
		return nil, errors.New("the shell did not print its PATH")
	}
	s = s[i+len(begin):]
	j := strings.Index(s, end)
	if j < 0 {
		return nil, errors.New("the shell did not finish printing its PATH")
	}
	value := strings.TrimSpace(s[:j])
	if value == "" {
		return nil, errors.New("the shell printed an empty PATH")
	}
	return filepath.SplitList(value), nil
}

// merge appends to current the folders of login that it lacks and that exist.
// current is kept as it is, in the same order, so what the process already
// resolves does not change. Relative, empty and repeated entries are dropped.
func merge(current string, login []string, isDir func(string) bool) (string, []string) {
	seen := map[string]bool{}
	for _, dir := range filepath.SplitList(current) {
		if dir != "" {
			seen[filepath.Clean(dir)] = true
		}
	}
	var added []string
	for _, dir := range login {
		if !filepath.IsAbs(dir) {
			continue
		}
		dir = filepath.Clean(dir)
		if seen[dir] || !isDir(dir) {
			continue
		}
		seen[dir] = true
		added = append(added, dir)
	}
	if len(added) == 0 {
		return current, nil
	}
	tail := strings.Join(added, string(os.PathListSeparator))
	if current == "" {
		return tail, added
	}
	return current + string(os.PathListSeparator) + tail, added
}
