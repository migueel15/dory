//go:build !windows

package shellenv

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// script writes an executable that stands in for the login shell. It receives
// the same arguments, so it can check them.
func script(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "fakesh")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+body+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestCommandRefreshesMissingTool(t *testing.T) {
	// The core is already running when the shell learns about a new folder.
	// Build commands without running them so the host's gh is never used.
	bin := t.TempDir()
	gh := filepath.Join(bin, "gh")
	if err := os.WriteFile(gh, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	base := t.TempDir()
	t.Setenv("PATH", base)
	t.Setenv("SHELL", script(t, "echo "+begin+"; echo \"$DORY_TEST_BIN\"; echo "+end))
	t.Setenv("DORY_TEST_BIN", base)
	old := process
	t.Cleanup(func() { process = old })
	Init(t.Context())
	t.Setenv("DORY_TEST_BIN", bin)

	if cmd := CommandContext(t.Context(), time.Minute, "gh"); cmd.Err == nil {
		t.Fatal("background lookup ignored the recent probe")
	}
	cmd := CommandContext(t.Context(), 0, "gh", "repo", "list")
	if cmd.Err != nil || cmd.Path != gh || strings.Join(cmd.Args, " ") != "gh repo list" {
		t.Fatalf("command after refresh = %q %q, err = %v", cmd.Path, cmd.Args, cmd.Err)
	}
	t.Setenv("DORY_TEST_BIN", t.TempDir())
	CommandContext(t.Context(), 0, "gh")
	if got := os.Getenv("PATH"); got != base+":"+bin {
		t.Fatalf("resolved command changed PATH to %q", got)
	}
}

func TestRunShell(t *testing.T) {
	ctx := context.Background()

	t.Run("runs as a login and interactive shell without a terminal", func(t *testing.T) {
		shell := script(t, `
[ "$1" = "-ilc" ] || exit 3
[ "$DORY_PATH_PROBE" = "1" ] || exit 4
[ -t 0 ] && exit 5
echo "motd: welcome"
case "$2" in *__DORY_PATH_BEGIN__*__DORY_PATH_END__*) ;; *) exit 6 ;; esac
echo __DORY_PATH_BEGIN__
echo /opt/homebrew/bin:/usr/bin
echo __DORY_PATH_END__
`)
		out, err := runShell(ctx, shell, 5*time.Second)
		if err != nil {
			t.Fatalf("%v; output %q", err, out)
		}
		got, err := parse(out)
		if err != nil || strings.Join(got, ":") != "/opt/homebrew/bin:/usr/bin" {
			t.Fatalf("parse = %q, %v; output %q", got, err, out)
		}
	})

	t.Run("a startup file that reads input does not hang", func(t *testing.T) {
		shell := script(t, `
read answer
echo __DORY_PATH_BEGIN__; echo /a; echo __DORY_PATH_END__
`)
		start := time.Now()
		out, err := runShell(ctx, shell, 5*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		if time.Since(start) > 3*time.Second {
			t.Errorf("it waited for input")
		}
		if _, err := parse(out); err != nil {
			t.Errorf("parse: %v", err)
		}
	})

	t.Run("gives up on a shell that does not answer", func(t *testing.T) {
		shell := script(t, `exec sleep 30`)
		start := time.Now()
		_, err := runShell(ctx, shell, 200*time.Millisecond)
		if err == nil || !strings.Contains(err.Error(), "no answer") {
			t.Fatalf("err = %v, want a timeout", err)
		}
		if elapsed := time.Since(start); elapsed > 3*time.Second {
			t.Errorf("took %s", elapsed)
		}
	})

	t.Run("does not wait for a process the shell left running", func(t *testing.T) {
		shell := script(t, `sleep 4 & wait`)
		start := time.Now()
		_, err := runShell(ctx, shell, 200*time.Millisecond)
		if err == nil {
			t.Fatal("want a timeout")
		}
		if elapsed := time.Since(start); elapsed > 3*time.Second {
			t.Errorf("took %s", elapsed)
		}
	})

	t.Run("keeps the output of a shell that fails at the end", func(t *testing.T) {
		shell := script(t, `
echo __DORY_PATH_BEGIN__; echo /a; echo __DORY_PATH_END__
exit 1
`)
		out, err := runShell(ctx, shell, 5*time.Second)
		if err == nil {
			t.Fatal("want the exit status")
		}
		if got, perr := parse(out); perr != nil || len(got) != 1 {
			t.Errorf("parse = %q, %v", got, perr)
		}
	})

	t.Run("a shell that does not exist is an error", func(t *testing.T) {
		if _, err := runShell(ctx, filepath.Join(t.TempDir(), "missing"), time.Second); err == nil {
			t.Fatal("want an error")
		}
	})
}

func TestUserShell(t *testing.T) {
	ctx := context.Background()
	shell := script(t, `exit 0`)

	t.Setenv("SHELL", shell)
	if got := userShell(ctx); got != shell {
		t.Errorf("userShell = %q, want the one in SHELL", got)
	}

	// A relative or missing SHELL is not trusted.
	t.Setenv("SHELL", "zsh")
	if got := userShell(ctx); got == "zsh" || !filepath.IsAbs(got) {
		t.Errorf("userShell = %q, want an absolute path", got)
	}
	t.Setenv("SHELL", filepath.Join(t.TempDir(), "missing"))
	if got := userShell(ctx); !filepath.IsAbs(got) {
		t.Errorf("userShell = %q, want an absolute path", got)
	}
}
