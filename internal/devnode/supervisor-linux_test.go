//go:build linux

package devnode

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func TestCleanupStale(t *testing.T) {
	threads := t.TempDir()
	liveWT := filepath.Join(t.TempDir(), "live")
	if err := os.MkdirAll(liveWT, 0o700); err != nil {
		t.Fatal(err)
	}
	liveDir := filepath.Join(threads, "live-id")
	if err := os.MkdirAll(liveDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := SaveInstance(liveDir, Instance{ID: "live-id", Worktree: liveWT}); err != nil {
		t.Fatal(err)
	}

	goneWT := filepath.Join(t.TempDir(), "gone")
	goneDir := filepath.Join(threads, "gone-id")
	if err := os.MkdirAll(goneDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := SaveInstance(goneDir, Instance{ID: "gone-id", Worktree: goneWT}); err != nil {
		t.Fatal(err)
	}

	noInst := filepath.Join(threads, "no-instance")
	if err := os.MkdirAll(noInst, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(noInst, "keep"), []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}

	lockedGoneDir := filepath.Join(threads, "locked-id")
	if err := os.MkdirAll(lockedGoneDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := SaveInstance(lockedGoneDir, Instance{ID: "locked-id", Worktree: filepath.Join(t.TempDir(), "missing")}); err != nil {
		t.Fatal(err)
	}
	lock, ok, err := acquireLock(lockedGoneDir)
	if err != nil || !ok {
		t.Fatalf("acquireLock: ok=%v err=%v", ok, err)
	}
	defer releaseLock(lock)

	CleanupStale(threads)

	if _, err := os.Stat(liveDir); err != nil {
		t.Fatalf("live worktree folder was removed: %v", err)
	}
	if _, err := os.Stat(goneDir); !os.IsNotExist(err) {
		t.Fatalf("stale folder still exists: %v", err)
	}
	if _, err := os.Stat(noInst); err != nil {
		t.Fatalf("folder without instance.json was removed: %v", err)
	}
	if _, err := os.Stat(lockedGoneDir); err != nil {
		t.Fatalf("folder with live supervisor was removed: %v", err)
	}
}

func TestLineLogPrefixAndRotation(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "core.log")
	fixed := time.Date(2026, 12, 24, 10, 11, 12, 0, time.UTC)
	log, err := openLineLog(path, 120, func() time.Time { return fixed })
	if err != nil {
		t.Fatal(err)
	}
	prefix := fixed.Format(time.RFC3339) + " "
	if _, err := log.Write([]byte("primera\nsegunda\n")); err != nil {
		t.Fatal(err)
	}
	if _, err := log.Write([]byte("sin salto")); err != nil {
		t.Fatal(err)
	}
	if err := log.Flush(); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := log.Write([]byte("otra línea larga\n")); err != nil {
			t.Fatal(err)
		}
	}
	if err := log.Close(); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path + ".1"); err != nil {
		t.Fatalf("rotated log .1 missing: %v", err)
	}
	rotated, err := os.ReadFile(path + ".1")
	if err != nil {
		t.Fatal(err)
	}
	all := string(rotated) + string(data)
	for _, want := range []string{"primera", "segunda", "sin salto", "otra línea larga"} {
		if !strings.Contains(all, prefix+want) {
			t.Fatalf("missing prefixed line %q in %q", want, all)
		}
	}
	for _, line := range strings.Split(strings.TrimRight(all, "\n"), "\n") {
		if !strings.HasPrefix(line, prefix) {
			t.Fatalf("line without timestamp prefix: %q", line)
		}
	}
}

type fakeChild struct {
	pid     int
	mu      sync.Mutex
	signals []syscall.Signal
	err     error
	done    chan struct{}
	once    sync.Once
}

func newFakeChild(pid int) *fakeChild {
	return &fakeChild{pid: pid, done: make(chan struct{})}
}

func (c *fakeChild) PID() int { return c.pid }

func (c *fakeChild) Signal(sig syscall.Signal) error {
	c.mu.Lock()
	c.signals = append(c.signals, sig)
	c.mu.Unlock()
	if sig == syscall.SIGTERM || sig == syscall.SIGKILL {
		c.finish(nil)
	}
	return nil
}

func (c *fakeChild) Wait() error {
	<-c.done
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.err
}

func (c *fakeChild) finish(err error) {
	c.once.Do(func() {
		c.mu.Lock()
		c.err = err
		c.mu.Unlock()
		close(c.done)
	})
}

func (c *fakeChild) crash(err error) { c.finish(err) }

func (c *fakeChild) signalList() []syscall.Signal {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]syscall.Signal(nil), c.signals...)
}

type fakeRunner struct {
	mu          sync.Mutex
	buildErr    error
	buildOutput string
	runs        []Command
	starts      []Command
	core        *fakeChild
	web         *fakeChild
	nextPID     int
}

func (r *fakeRunner) Run(ctx context.Context, cmd Command) ([]byte, []byte, error) {
	r.mu.Lock()
	r.runs = append(r.runs, cmd)
	buildErr := r.buildErr
	buildOutput := r.buildOutput
	r.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	switch {
	case cmd.Name == "git":
		return []byte("test\n"), nil, nil
	case cmd.Name == "go":
		if buildErr != nil {
			return nil, []byte(buildOutput), buildErr
		}
		for i, arg := range cmd.Args {
			if arg == "-o" && i+1 < len(cmd.Args) {
				output := cmd.Args[i+1]
				if err := os.MkdirAll(filepath.Dir(output), 0o700); err != nil {
					return nil, nil, err
				}
				if err := os.WriteFile(output, []byte("fake-bin"), 0o700); err != nil {
					return nil, nil, err
				}
			}
		}
		return []byte(buildOutput), nil, nil
	case strings.HasSuffix(cmd.Name, filepath.Join("bin", "dory")):
		if len(cmd.Args) > 0 && cmd.Args[0] == "token" {
			return []byte("tok-123\n"), nil, nil
		}
		return []byte("user-1\n"), nil, nil
	default:
		return nil, nil, nil
	}
}

func (r *fakeRunner) Start(cmd Command, stdout, stderr io.Writer) (Child, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.starts = append(r.starts, cmd)
	if r.nextPID == 0 {
		r.nextPID = 900000
	}
	r.nextPID++
	child := newFakeChild(r.nextPID)
	if strings.Contains(cmd.Name, "vite") && len(cmd.Args) > 0 && cmd.Args[0] == "build" {
		fmt.Fprintln(stdout, "web-build listo")
	} else if strings.Contains(cmd.Name, "vite") {
		r.web = child
		fmt.Fprintln(stdout, "vite listo")
	} else {
		r.core = child
		fmt.Fprintln(stdout, "núcleo listo")
	}
	return child, nil
}

func (r *fakeRunner) setBuild(err error, output string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.buildErr = err
	r.buildOutput = output
}

func (r *fakeRunner) runsCopy() []Command {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]Command(nil), r.runs...)
}

func (r *fakeRunner) startsCopy() []Command {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]Command(nil), r.starts...)
}

func (r *fakeRunner) children() (*fakeChild, *fakeChild) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.core, r.web
}

func newTestSupervisor(t *testing.T, runner *fakeRunner) *Supervisor {
	t.Helper()
	t.Setenv("HOME", t.TempDir())
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "web", "node_modules"), 0o700); err != nil {
		t.Fatal(err)
	}
	threads := t.TempDir()
	id := InstanceID(root)
	return &Supervisor{
		Worktree:     root,
		Root:         root,
		ID:           id,
		DataDir:      filepath.Join(threads, id),
		ThreadsDir:   threads,
		Branch:       "test",
		Runner:       runner,
		Check:        func(context.Context, Instance) bool { return true },
		Now:          time.Now,
		ReadyTimeout: 2 * time.Second,
		StopTimeout:  300 * time.Millisecond,
		PollInterval: 10 * time.Millisecond,
		LogMaxBytes:  1 << 20,
	}
}

func waitStatus(t *testing.T, s *Supervisor, want string) Instance {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		inst, err := LoadInstance(s.DataDir)
		if err == nil && inst.Status == want {
			return inst
		}
		time.Sleep(5 * time.Millisecond)
	}
	inst, err := LoadInstance(s.DataDir)
	t.Fatalf("status never became %q (last %+v, err=%v)", want, inst, err)
	return Instance{}
}

func waitRun(t *testing.T, done <-chan int) int {
	t.Helper()
	select {
	case code := <-done:
		return code
	case <-time.After(4 * time.Second):
		t.Fatal("supervisor did not return")
		return -1
	}
}

func TestSupervisorStartupAndStop(t *testing.T) {
	t.Setenv("DORY_THREAD_ID", "thread-1")
	t.Setenv("DORY_SERVICE", "1")
	t.Setenv("DORY_THREAD_TOKEN", "secret-token")
	t.Setenv("DORY_API_URL", "http://127.0.0.1:1")
	t.Setenv("DORY_BIN", "/bad/bin")
	t.Setenv("DORY_MCP_TOKEN", "bad-mcp")
	t.Setenv("DORY_WEB_DIR", "/bad/web")
	t.Setenv("DORY_PUBLIC_ORIGIN", "http://bad.example")
	t.Setenv("DORY_INSTANCE", "/bad/instance")

	runner := &fakeRunner{}
	s := newTestSupervisor(t, runner)
	stop := make(chan struct{})
	s.stop = stop
	done := make(chan int, 1)
	go func() { done <- s.Run() }()

	inst := waitStatus(t, s, StatusReady)
	if inst.Protocol != DevProtocol {
		t.Fatalf("protocol = %d, want %d", inst.Protocol, DevProtocol)
	}
	if inst.Branch != "test" || inst.URL == "" || inst.MCPURL == "" || inst.Seed != "empty" {
		t.Fatalf("unexpected instance: %+v", inst)
	}
	if inst.CorePort == inst.WebPort || IsReservedPort(inst.CorePort) || IsReservedPort(inst.WebPort) {
		t.Fatalf("bad ports core=%d web=%d", inst.CorePort, inst.WebPort)
	}
	if inst.SupervisorPID != os.Getpid() || inst.CorePID == 0 || inst.WebPID == 0 {
		t.Fatalf("missing pids: %+v", inst)
	}
	info, err := os.Stat(filepath.Join(s.DataDir, "credentials.json"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("credentials permissions = %o", info.Mode().Perm())
	}
	creds, err := LoadCredentials(s.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	if creds.Username != "dev" || creds.Password == "" || creds.Token != "tok-123" {
		t.Fatalf("unexpected credentials: %+v", creds)
	}
	cfgPath := filepath.Join(s.DataDir, "config.toml")
	cfgData, err := os.ReadFile(cfgPath)
	if err != nil {
		t.Fatalf("config.toml missing: %v", err)
	}
	agentPath := filepath.Join(s.DataDir, "bin", "dory-dev")
	for _, want := range []string{
		"[[acp]]", `id = "replay"`, `name = "Reproducción (dev)"`,
		`command = "` + agentPath + `"`, `args = ["replay-agent"]`, "catalog = true",
	} {
		if !strings.Contains(string(cfgData), want) {
			t.Errorf("config.toml missing %q:\n%s", want, cfgData)
		}
	}
	if info, err := os.Stat(agentPath); err != nil || info.Mode().Perm()&0o111 == 0 {
		t.Fatalf("replay agent executable missing or not executable: %v %v", info, err)
	}

	runs := runner.runsCopy()
	foundBuild := false
	for i := range runs {
		if runs[i].Name == "go" {
			foundBuild = true
			if !containsEnv(runs[i].Env, "GOTMPDIR="+filepath.Join(s.DataDir, "tmp")) {
				t.Errorf("build env missing GOTMPDIR: %+v", runs[i].Env)
			}
		}
	}
	if !foundBuild {
		t.Fatal("no build command was run")
	}
	if info, err := os.Stat(filepath.Join(s.DataDir, "tmp")); err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("tmp folder missing or bad permissions: %v %v", info, err)
	}
	var userCmd, tokenCmd *Command
	for i := range runs {
		switch {
		case runs[i].Name != "go" && strings.HasSuffix(runs[i].Name, filepath.Join("bin", "dory")) && len(runs[i].Args) >= 2 && runs[i].Args[0] == "user":
			userCmd = &runs[i]
		case len(runs[i].Args) >= 2 && runs[i].Args[0] == "token":
			tokenCmd = &runs[i]
		}
	}
	if userCmd == nil || tokenCmd == nil {
		t.Fatalf("missing credential commands: %+v", runs)
	}
	for _, env := range append(userCmd.Env, tokenCmd.Env...) {
		for _, stripped := range []string{"DORY_THREAD_TOKEN=", "DORY_API_URL=", "DORY_BIN=", "DORY_MCP_TOKEN=", "DORY_WEB_DIR=", "DORY_PUBLIC_ORIGIN=", "DORY_INSTANCE="} {
			if strings.HasPrefix(env, stripped) {
				t.Fatalf("credential command kept %q", env)
			}
		}
	}
	if !containsEnv(userCmd.Env, "DORY_PASSWORD=") || !containsEnv(tokenCmd.Env, "DORY_DATA_DIR="+s.DataDir) {
		t.Fatalf("credential commands missing required env: %+v", userCmd.Env)
	}

	starts := runner.startsCopy()
	if len(starts) != 2 {
		t.Fatalf("started %d children, want 2", len(starts))
	}
	coreCmd, webCmd := starts[0], starts[1]
	for _, want := range []string{"DORY_ISOLATED=1", "DORY_DATA_DIR=" + s.DataDir, "DORY_CONFIG=" + filepath.Join(s.DataDir, "config.toml"), "DORY_LISTEN=127.0.0.1:" + fmt.Sprint(inst.CorePort), "DORY_MESH_PORT=" + fmt.Sprint(inst.MeshPort), "DORY_WEB_PROXY=http://127.0.0.1:" + fmt.Sprint(inst.WebPort), "DORY_NODE_NAME=dev-test", "DORY_DEV_INSTANCE=" + s.DataDir, "DORY_THREAD_ID=thread-1", "DORY_SERVICE=1"} {
		if !containsEnv(coreCmd.Env, want) {
			t.Errorf("core env missing %q", want)
		}
	}
	for _, env := range coreCmd.Env {
		for _, stripped := range []string{"DORY_THREAD_TOKEN=", "DORY_API_URL=", "DORY_BIN=", "DORY_MCP_TOKEN=", "DORY_WEB_DIR=", "DORY_PUBLIC_ORIGIN=", "DORY_INSTANCE="} {
			if strings.HasPrefix(env, stripped) {
				t.Errorf("core env kept %q", env)
			}
		}
	}
	if !containsEnv(webCmd.Env, "DORY_DEV_API=http://127.0.0.1:"+fmt.Sprint(inst.CorePort)) {
		t.Errorf("web env missing DORY_DEV_API: %+v", webCmd.Env)
	}
	if !containsEnv(webCmd.Env, "DORY_DEV_INSTANCE="+s.DataDir) {
		t.Errorf("web env missing DORY_DEV_INSTANCE: %+v", webCmd.Env)
	}
	if webCmd.Dir != filepath.Join(s.Worktree, "web") {
		t.Errorf("web dir = %q", webCmd.Dir)
	}

	close(stop)
	if code := waitRun(t, done); code != 0 {
		t.Fatalf("Run returned %d, want 0", code)
	}
	stopped, err := LoadInstance(s.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	if stopped.Status != StatusStopped {
		t.Fatalf("status = %q, want stopped", stopped.Status)
	}
	core, web := runner.children()
	for name, child := range map[string]*fakeChild{"core": core, "web": web} {
		signals := child.signalList()
		if len(signals) == 0 || signals[0] != syscall.SIGTERM {
			t.Errorf("%s signals = %v, want SIGTERM first", name, signals)
		}
	}
}

func TestReplayConfigQuotesPath(t *testing.T) {
	cfg := string(replayConfig("/tmp/dir \"raro\"\\ruta\nfinal"))
	if !strings.Contains(cfg, `command = "/tmp/dir \"raro\"\\ruta\nfinal"`) {
		t.Fatalf("escaped config:\n%s", cfg)
	}
}

func TestSupervisorFailsWhenChildDies(t *testing.T) {
	runner := &fakeRunner{}
	s := newTestSupervisor(t, runner)
	stop := make(chan struct{})
	s.stop = stop
	done := make(chan int, 1)
	go func() { done <- s.Run() }()

	waitStatus(t, s, StatusReady)
	core, web := runner.children()
	core.crash(errors.New("boom"))
	if code := waitRun(t, done); code != 1 {
		t.Fatalf("Run returned %d, want 1", code)
	}
	inst, err := LoadInstance(s.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	if inst.Status != StatusFailed {
		t.Fatalf("status = %q, want failed", inst.Status)
	}
	if !strings.Contains(inst.Error, "core") || !strings.Contains(inst.Error, "núcleo listo") {
		t.Fatalf("error does not name core and its log: %q", inst.Error)
	}
	signals := web.signalList()
	if len(signals) == 0 || signals[0] != syscall.SIGTERM {
		t.Fatalf("web signals = %v, want SIGTERM", signals)
	}
}

func TestSupervisorRestartSuccessAndBuildError(t *testing.T) {
	runner := &fakeRunner{}
	s := newTestSupervisor(t, runner)
	stop := make(chan struct{})
	s.stop = stop
	done := make(chan int, 1)
	go func() { done <- s.Run() }()

	first := waitStatus(t, s, StatusReady)
	oldCore, oldWeb := runner.children()
	oldCorePID, oldWebPID := oldCore.pid, oldWeb.pid

	if err := s.Restart(); err != nil {
		t.Fatalf("restart failed: %v", err)
	}
	afterRestart := waitStatus(t, s, StatusReady)
	if afterRestart.RestartSeq != first.RestartSeq+1 {
		t.Fatalf("restart seq = %d, want %d", afterRestart.RestartSeq, first.RestartSeq+1)
	}
	if afterRestart.CorePID == oldCorePID || afterRestart.WebPID != oldWebPID {
		t.Fatalf("unexpected pids after restart: %+v", afterRestart)
	}
	if signals := oldCore.signalList(); len(signals) == 0 || signals[0] != syscall.SIGTERM {
		t.Fatalf("old core signals = %v, want SIGTERM", signals)
	}
	if signals := oldWeb.signalList(); len(signals) != 0 {
		t.Fatalf("web was touched during restart: %v", signals)
	}

	runner.setBuild(nil, "")
	runner.setBuild(errors.New("fallo de compilación"), "fallo de compilación\nlínea 1\nlínea 2")
	if err := s.Restart(); err == nil || !strings.Contains(err.Error(), "fallo de compilación") {
		t.Fatalf("restart error = %v, want compile failure", err)
	}
	afterFailure, err := LoadInstance(s.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	if afterFailure.Status != StatusReady {
		t.Fatalf("status after failed build = %q, want ready", afterFailure.Status)
	}
	if afterFailure.CorePID != afterRestart.CorePID || afterFailure.SupervisorPID != afterRestart.SupervisorPID {
		t.Fatalf("core changed after failed build: %+v", afterFailure)
	}
	if !strings.Contains(afterFailure.BuildError, "fallo de compilación") || !strings.Contains(afterFailure.BuildError, "línea 2") {
		t.Fatalf("build_error = %q", afterFailure.BuildError)
	}
	if afterFailure.RestartSeq != afterRestart.RestartSeq+1 {
		t.Fatalf("restart seq = %d, want %d", afterFailure.RestartSeq, afterRestart.RestartSeq+1)
	}

	close(stop)
	if code := waitRun(t, done); code != 0 {
		t.Fatalf("Run returned %d, want 0", code)
	}
}

func TestExecChildLeavesGrandchildDetectedAndStopped(t *testing.T) {
	dir := t.TempDir()
	log, err := openLineLog(filepath.Join(dir, "core.log"), 1<<20, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	pidFile := filepath.Join(dir, "sleep.pid")
	child, err := (execRunner{}).Start(Command{
		Name: "sh",
		Args: []string{"-c", `sleep 60 & echo $! > "$1"; exit 0`, "sh", pidFile},
	}, log, log)
	if err != nil {
		t.Fatal(err)
	}
	groupPID := child.PID()
	t.Cleanup(func() { _ = syscall.Kill(-groupPID, syscall.SIGKILL) })

	var grandchild int
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		data, err := os.ReadFile(pidFile)
		if err == nil {
			if pid, perr := strconv.Atoi(strings.TrimSpace(string(data))); perr == nil && pid > 0 {
				grandchild = pid
				break
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	if grandchild == 0 {
		t.Fatal("grandchild pid was not written")
	}
	p := startRunning("core", child, log)
	select {
	case <-p.done:
	case <-time.After(5 * time.Second):
		t.Fatal("child Wait did not return while grandchild kept output open")
	}
	if !groupAlive(groupPID) {
		t.Fatal("grandchild did not stay alive in the child group")
	}
	if err := syscall.Kill(grandchild, 0); err != nil {
		t.Fatalf("grandchild %d is not alive: %v", grandchild, err)
	}
	stopProcesses([]*runningProcess{p}, 500*time.Millisecond)
	if groupAlive(groupPID) {
		t.Fatalf("process group %d survived stopProcesses", groupPID)
	}
	if err := syscall.Kill(grandchild, 0); err == nil {
		t.Fatalf("grandchild %d survived process group cleanup", grandchild)
	}
}

func TestStopStopsMatchingOrphansOnly(t *testing.T) {
	threads := t.TempDir()
	s := &Supervisor{
		ID:          "orphan-test",
		DataDir:     filepath.Join(threads, "orphan-test"),
		ThreadsDir:  threads,
		StopTimeout: 500 * time.Millisecond,
	}
	if err := os.MkdirAll(s.DataDir, 0o700); err != nil {
		t.Fatal(err)
	}
	otherDir := filepath.Join(threads, "other")
	start := func(instanceDir string) *exec.Cmd {
		cmd := exec.Command("sh", "-c", "sleep 60")
		var env []string
		for _, entry := range os.Environ() {
			if !strings.HasPrefix(entry, "DORY_DEV_INSTANCE=") {
				env = append(env, entry)
			}
		}
		cmd.Env = append(env, "DORY_DEV_INSTANCE="+instanceDir)
		cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		go cmd.Wait()
		return cmd
	}
	matching := start(s.DataDir)
	other := start(otherDir)
	t.Cleanup(func() {
		_ = syscall.Kill(-matching.Process.Pid, syscall.SIGKILL)
		_ = syscall.Kill(-other.Process.Pid, syscall.SIGKILL)
	})
	if err := SaveInstance(s.DataDir, Instance{
		ID: s.ID, DataDir: s.DataDir, Status: StatusReady,
		SupervisorPID: 0, CorePID: matching.Process.Pid, WebPID: other.Process.Pid,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.Stop(); err != nil {
		t.Fatal(err)
	}
	if groupAlive(matching.Process.Pid) {
		t.Fatalf("matching orphan group %d survived stop", matching.Process.Pid)
	}
	if err := syscall.Kill(other.Process.Pid, 0); err != nil {
		t.Fatalf("process with another data folder was stopped: %v", err)
	}
	inst, err := LoadInstance(s.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	if inst.Status != StatusStopped || inst.SupervisorPID != 0 || inst.CorePID != 0 || inst.WebPID != 0 {
		t.Fatalf("instance after stop = %+v", inst)
	}
}

func TestStatusWaitIgnoresStaleFailed(t *testing.T) {
	s := newTestSupervisor(t, &fakeRunner{})
	lock, ok, err := acquireLock(s.DataDir)
	if err != nil || !ok {
		t.Fatalf("acquireLock: ok=%v err=%v", ok, err)
	}
	defer releaseLock(lock)
	if err := SaveInstance(s.DataDir, Instance{
		ID: s.ID, Worktree: s.Worktree, DataDir: s.DataDir,
		Status: StatusFailed, Error: "fallo anterior", StartedAt: "old", SupervisorPID: 0,
	}); err != nil {
		t.Fatal(err)
	}
	go func() {
		time.Sleep(120 * time.Millisecond)
		inst, err := LoadInstance(s.DataDir)
		if err != nil {
			return
		}
		inst.Status = StatusReady
		inst.Error = ""
		inst.StartedAt = "new"
		inst.SupervisorPID = os.Getpid()
		_ = SaveInstance(s.DataDir, inst)
	}()
	start := time.Now()
	if code := s.Status(true, 2*time.Second, io.Discard); code != 0 {
		t.Fatalf("status --wait returned %d, want 0 after new run", code)
	}
	if elapsed := time.Since(start); elapsed < 100*time.Millisecond {
		t.Fatalf("status --wait returned too early (%v) for stale failed instance", elapsed)
	}

	if err := SaveInstance(s.DataDir, Instance{
		ID: s.ID, Worktree: s.Worktree, DataDir: s.DataDir,
		Status: StatusFailed, Error: "fallo anterior", StartedAt: "old-2", SupervisorPID: 0,
	}); err != nil {
		t.Fatal(err)
	}
	start = time.Now()
	if code := s.Status(true, 250*time.Millisecond, io.Discard); code != 1 {
		t.Fatalf("status --wait returned %d, want 1", code)
	}
	if elapsed := time.Since(start); elapsed < 200*time.Millisecond {
		t.Fatalf("status --wait gave up stale failed after %v", elapsed)
	}
}

func containsEnv(env []string, prefix string) bool {
	for _, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			return true
		}
	}
	return false
}
