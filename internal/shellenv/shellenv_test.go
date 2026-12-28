package shellenv

import (
	"context"
	"errors"
	"os"
	"reflect"
	"strings"
	"testing"
)

func TestParse(t *testing.T) {
	tests := []struct {
		name    string
		out     string
		want    []string
		wantErr string
	}{
		{name: "clean", out: begin + "\n/opt/homebrew/bin:/usr/bin\n" + end + "\n", want: []string{"/opt/homebrew/bin", "/usr/bin"}},
		{name: "noise around", out: "Last login: today\nwarning: slow plugin\n" + begin + "\n/a:/b\n" + end + "\n% \n", want: []string{"/a", "/b"}},
		{name: "echoed command first", out: "echo " + begin + "; printenv PATH; echo " + end + "\n" + begin + "\n/a\n" + end + "\n", want: []string{"/a"}},
		{name: "no start", out: "/a:/b\n", wantErr: "did not print"},
		{name: "no end", out: begin + "\n/a:/b\n", wantErr: "did not finish"},
		{name: "empty", out: begin + "\n" + end + "\n", wantErr: "empty PATH"},
		{name: "nothing", out: "", wantErr: "did not print"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := parse([]byte(tt.out))
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("err = %v, want it to contain %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("got %q, want %q", got, tt.want)
			}
		})
	}
}

func TestMerge(t *testing.T) {
	exists := map[string]bool{
		"/opt/homebrew/bin":     true,
		"/Users/a/.bun/bin":     true,
		"/Users/a/Library/pnpm": true,
		"/usr/bin":              true,
	}
	isDir := func(dir string) bool { return exists[dir] }
	tests := []struct {
		name      string
		current   string
		login     []string
		want      string
		wantAdded []string
	}{
		{
			name:      "appends after the current ones",
			current:   "/usr/bin:/bin",
			login:     []string{"/opt/homebrew/bin", "/usr/bin", "/Users/a/.bun/bin"},
			want:      "/usr/bin:/bin:/opt/homebrew/bin:/Users/a/.bun/bin",
			wantAdded: []string{"/opt/homebrew/bin", "/Users/a/.bun/bin"},
		},
		{
			name:      "keeps the order of the shell",
			current:   "/usr/bin",
			login:     []string{"/Users/a/Library/pnpm", "/opt/homebrew/bin"},
			want:      "/usr/bin:/Users/a/Library/pnpm:/opt/homebrew/bin",
			wantAdded: []string{"/Users/a/Library/pnpm", "/opt/homebrew/bin"},
		},
		{
			name:    "skips folders that do not exist",
			current: "/usr/bin",
			login:   []string{"/Users/a/.nvm/versions/node/old/bin", "/opt/homebrew/bin"},
			want:    "/usr/bin:/opt/homebrew/bin", wantAdded: []string{"/opt/homebrew/bin"},
		},
		{
			name:    "skips relative and empty entries",
			current: "/usr/bin",
			login:   []string{"", ".", "bin", "../bin", "/opt/homebrew/bin"},
			want:    "/usr/bin:/opt/homebrew/bin", wantAdded: []string{"/opt/homebrew/bin"},
		},
		{
			name:    "does not repeat what is there with another spelling",
			current: "/opt/homebrew/bin/:/usr/bin",
			login:   []string{"/opt/homebrew/bin", "/opt/homebrew//bin", "/Users/a/.bun/bin", "/Users/a/.bun/bin"},
			want:    "/opt/homebrew/bin/:/usr/bin:/Users/a/.bun/bin", wantAdded: []string{"/Users/a/.bun/bin"},
		},
		{
			name:    "keeps current entries even if they do not exist",
			current: "/gone:/usr/bin",
			login:   []string{"/opt/homebrew/bin"},
			want:    "/gone:/usr/bin:/opt/homebrew/bin", wantAdded: []string{"/opt/homebrew/bin"},
		},
		{
			name:      "empty current",
			current:   "",
			login:     []string{"/opt/homebrew/bin"},
			want:      "/opt/homebrew/bin",
			wantAdded: []string{"/opt/homebrew/bin"},
		},
		{name: "nothing to add", current: "/usr/bin", login: []string{"/usr/bin"}, want: "/usr/bin"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, added := merge(tt.current, tt.login, isDir)
			if got != tt.want {
				t.Errorf("PATH = %q, want %q", got, tt.want)
			}
			if !reflect.DeepEqual(added, tt.wantAdded) {
				t.Errorf("added = %q, want %q", added, tt.wantAdded)
			}
		})
	}
}

func TestParseDirectoryShell(t *testing.T) {
	tests := []struct{ out, want string }{
		{"UserShell: /bin/zsh\n", "/bin/zsh"},
		{"UserShell: /opt/homebrew/bin/fish", "/opt/homebrew/bin/fish"},
		{"UserShell:/bin/bash\n", "/bin/bash"},
		{"UserShell: zsh\n", ""},
		{"UserShell:\n", ""},
		{"no such key", ""},
		{"", ""},
	}
	for _, tt := range tests {
		if got := parseDirectoryShell([]byte(tt.out)); got != tt.want {
			t.Errorf("parseDirectoryShell(%q) = %q, want %q", tt.out, got, tt.want)
		}
	}
}

// fakeEnv is a process with the minimal PATH of launchd whose shell prints
// out, and fails with err.
func fakeEnv(path, out string, err error) (env, *string, *int) {
	current := path
	sets := 0
	return env{
		getenv: func(key string) string {
			if key != "PATH" {
				return ""
			}
			return current
		},
		setenv: func(key, value string) error {
			if key == "PATH" {
				current = value
				sets++
			}
			return nil
		},
		shell: func(context.Context) string { return "/bin/fakesh" },
		probe: func(_ context.Context, shell string) ([]byte, error) {
			if shell != "/bin/fakesh" {
				return nil, errors.New("asked another shell: " + shell)
			}
			return []byte(out), err
		},
		isDir: func(string) bool { return true },
	}, &current, &sets
}

func TestRefreshAfterFailedProbe(t *testing.T) {
	base, bin := t.TempDir(), t.TempDir()
	e, path, sets := fakeEnv(base, "", errors.New("profile failed"))
	r := refresher{env: e}
	r.refresh(t.Context(), 0)
	if *sets != 0 || *path != base {
		t.Fatalf("failed probe changed PATH to %q", *path)
	}
	r.env.probe = func(context.Context, string) ([]byte, error) {
		return []byte(begin + "\n" + bin + "\n" + end), nil
	}
	r.refresh(t.Context(), 0)
	r.refresh(t.Context(), 0)
	if *sets != 1 || *path != base+string(os.PathListSeparator)+bin {
		t.Fatalf("PATH = %q after %d writes", *path, *sets)
	}
}

func TestExtend(t *testing.T) {
	ctx := context.Background()
	const minimal = "/usr/bin:/bin:/usr/sbin:/sbin"

	t.Run("completes the PATH", func(t *testing.T) {
		e, path, _ := fakeEnv(minimal, begin+"\n/opt/homebrew/bin:/usr/bin:/Users/a/.bun/bin\n"+end+"\n", nil)
		added, err := extend(ctx, e)
		if err != nil {
			t.Fatal(err)
		}
		if want := []string{"/opt/homebrew/bin", "/Users/a/.bun/bin"}; !reflect.DeepEqual(added, want) {
			t.Errorf("added = %q, want %q", added, want)
		}
		if want := minimal + ":/opt/homebrew/bin:/Users/a/.bun/bin"; *path != want {
			t.Errorf("PATH = %q, want %q", *path, want)
		}
	})

	t.Run("does not touch the PATH when it is complete", func(t *testing.T) {
		e, path, sets := fakeEnv(minimal, begin+"\n/usr/bin:/bin\n"+end+"\n", nil)
		added, err := extend(ctx, e)
		if err != nil || len(added) != 0 {
			t.Fatalf("added = %q, err = %v", added, err)
		}
		if *sets != 0 || *path != minimal {
			t.Errorf("PATH changed to %q in %d sets", *path, *sets)
		}
	})

	t.Run("a failing shell leaves the PATH as it was", func(t *testing.T) {
		e, path, sets := fakeEnv(minimal, "", errors.New("no answer after 5s"))
		if _, err := extend(ctx, e); err == nil || !strings.Contains(err.Error(), "no answer") {
			t.Fatalf("err = %v, want the failure of the shell", err)
		}
		if *sets != 0 || *path != minimal {
			t.Errorf("PATH changed to %q", *path)
		}
	})

	t.Run("a shell without markers is an error", func(t *testing.T) {
		e, path, _ := fakeEnv(minimal, "/opt/homebrew/bin\n", nil)
		if _, err := extend(ctx, e); err == nil || !strings.Contains(err.Error(), "did not print") {
			t.Fatalf("err = %v", err)
		}
		if *path != minimal {
			t.Errorf("PATH changed to %q", *path)
		}
	})

	t.Run("a shell that answers and then fails still counts", func(t *testing.T) {
		e, path, _ := fakeEnv(minimal, begin+"\n/opt/homebrew/bin\n"+end+"\n", errors.New("exit status 1"))
		added, err := extend(ctx, e)
		if err != nil || len(added) != 1 {
			t.Fatalf("added = %q, err = %v", added, err)
		}
		if want := minimal + ":/opt/homebrew/bin"; *path != want {
			t.Errorf("PATH = %q, want %q", *path, want)
		}
	})
}
