//go:build linux

package devnode

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
	"golang.org/x/sys/unix"
)

const (
	defaultReadyTimeout = 90 * time.Second
	defaultStopTimeout  = 12 * time.Second
	defaultPollInterval = 200 * time.Millisecond
	defaultLogMaxBytes  = 20 * 1024 * 1024
	restartTimeout      = 5 * time.Minute
	staleFailedGrace    = 20 * time.Second
)

var (
	stopCommandTimeout        = 20 * time.Second
	stopAndroidCommandTimeout = 60 * time.Second
)

var strippedEnv = map[string]bool{
	"DORY_THREAD_TOKEN":  true,
	"DORY_API_URL":       true,
	"DORY_BIN":           true,
	"DORY_MCP_TOKEN":     true,
	"DORY_WEB_DIR":       true,
	"DORY_PUBLIC_ORIGIN": true,
	"DORY_INSTANCE":      true,
	"DORY_DEV_INSTANCE":  true,
}

// Command describes a program launched for one development instance.
type Command struct {
	Name  string
	Args  []string
	Dir   string
	Env   []string
	Stdin io.Reader
}

// Child is a running process in its own process group.
type Child interface {
	PID() int
	Signal(sig syscall.Signal) error
	Wait() error
}

// Runner starts the short commands and the long-running children of a supervisor.
type Runner interface {
	Run(ctx context.Context, cmd Command) (stdout, stderr []byte, err error)
	Start(cmd Command, stdout, stderr io.Writer) (Child, error)
}

type execRunner struct{}

func (execRunner) Run(ctx context.Context, cmd Command) ([]byte, []byte, error) {
	c := cmdexec.CommandContext(ctx, cmd.Name, cmd.Args...)
	c.Dir = cmd.Dir
	c.Env = cmd.Env
	c.Stdin = cmd.Stdin
	var stdout, stderr bytes.Buffer
	c.Stdout, c.Stderr = &stdout, &stderr
	err := c.Run()
	return stdout.Bytes(), stderr.Bytes(), err
}

func (execRunner) Start(cmd Command, stdout, stderr io.Writer) (Child, error) {
	c := cmdexec.Command(cmd.Name, cmd.Args...)
	c.Dir = cmd.Dir
	c.Env = cmd.Env
	c.Stdin = cmd.Stdin
	c.Stdout, c.Stderr = stdout, stderr
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	c.WaitDelay = 2 * time.Second
	if err := c.Start(); err != nil {
		return nil, err
	}
	return &execChild{cmd: c, pid: c.Process.Pid}, nil
}

type execChild struct {
	cmd *exec.Cmd
	pid int
}

func (c *execChild) PID() int { return c.pid }
func (c *execChild) Signal(sig syscall.Signal) error {
	err := syscall.Kill(-c.pid, sig)
	if errors.Is(err, syscall.ESRCH) {
		return nil
	}
	return err
}
func (c *execChild) Wait() error { return c.cmd.Wait() }

// Supervisor owns one worktree's development core and Vite server.
type Supervisor struct {
	Worktree     string
	Root         string
	ID           string
	DataDir      string
	ThreadsDir   string
	Branch       string
	Android      bool
	MemInfo      string
	KVM          string
	ProcRoot     string
	Runner       Runner
	Check        func(context.Context, Instance) bool
	Now          func() time.Time
	Seed         string
	ReadyTimeout time.Duration
	StopTimeout  time.Duration
	PollInterval time.Duration
	LogMaxBytes  int64
	stop         <-chan struct{}
}

// NewSupervisor builds the supervisor of a worktree with the default folders.
func NewSupervisor(worktree string) (*Supervisor, error) {
	abs, err := filepath.Abs(worktree)
	if err != nil {
		return nil, err
	}
	threads, err := ThreadsDir()
	if err != nil {
		return nil, err
	}
	abs = filepath.Clean(abs)
	id := InstanceID(abs)
	return &Supervisor{
		Worktree:     abs,
		Root:         abs,
		ID:           id,
		DataDir:      filepath.Join(threads, id),
		ThreadsDir:   threads,
		Runner:       execRunner{},
		Now:          time.Now,
		ReadyTimeout: defaultReadyTimeout,
		StopTimeout:  defaultStopTimeout,
		PollInterval: defaultPollInterval,
		LogMaxBytes:  defaultLogMaxBytes,
	}, nil
}

func (s *Supervisor) runner() Runner {
	if s.Runner == nil {
		return execRunner{}
	}
	return s.Runner
}

func (s *Supervisor) now() time.Time {
	if s.Now == nil {
		return time.Now()
	}
	return s.Now()
}

func (s *Supervisor) readyTimeout() time.Duration {
	if s.ReadyTimeout <= 0 {
		return defaultReadyTimeout
	}
	return s.ReadyTimeout
}

func (s *Supervisor) stopTimeout() time.Duration {
	if s.StopTimeout <= 0 {
		return defaultStopTimeout
	}
	return s.StopTimeout
}

func (s *Supervisor) pollInterval() time.Duration {
	if s.PollInterval <= 0 {
		return defaultPollInterval
	}
	return s.PollInterval
}

func (s *Supervisor) logMaxBytes() int64 {
	if s.LogMaxBytes <= 0 {
		return defaultLogMaxBytes
	}
	return s.LogMaxBytes
}

func (s *Supervisor) baseInstance(status string) Instance {
	logs := Logs{
		Core: filepath.Join(s.DataDir, "logs", "core.log"),
		Web:  filepath.Join(s.DataDir, "logs", "web.log"),
	}
	if s.Android {
		logs.WebBuild = filepath.Join(s.DataDir, "logs", "web-build.log")
		logs.Emulator = filepath.Join(s.DataDir, "logs", "emulator.log")
	}
	return Instance{
		ID:       s.ID,
		Worktree: s.Worktree,
		DataDir:  s.DataDir,
		Status:   status,
		Seed:     "empty",
		Logs:     logs,
	}
}

func (s *Supervisor) currentInstance() Instance {
	inst, err := LoadInstance(s.DataDir)
	if err != nil {
		return s.baseInstance(StatusStopped)
	}
	if (inst.Status == StatusStarting || inst.Status == StatusReady) &&
		!supervisorAlive(s.DataDir, inst.SupervisorPID) {
		inst.Status = StatusStopped
	}
	return inst
}

func (s *Supervisor) printStatus(inst Instance, out io.Writer) {
	data, err := StatusJSON(inst, s.DataDir)
	if err != nil {
		fmt.Fprintln(out, err)
		return
	}
	fmt.Fprintln(out, string(data))
}

// Status implements dory-dev status.
func (s *Supervisor) Status(wait bool, timeout time.Duration, out io.Writer) int {
	if !wait {
		inst := s.currentInstance()
		s.printStatus(inst, out)
		if inst.Status == StatusReady {
			return 0
		}
		return 1
	}
	deadline := time.Now().Add(timeout)
	inst := s.currentInstance()
	// A failed instance whose supervisor is gone may be the previous run.
	// Wait for the new run to publish a new started_at before accepting it.
	if inst.Status == StatusFailed && !supervisorAlive(s.DataDir, inst.SupervisorPID) {
		oldStarted := inst.StartedAt
		grace := time.Now().Add(staleFailedGrace)
		for inst.Status == StatusFailed && inst.StartedAt == oldStarted &&
			!supervisorAlive(s.DataDir, inst.SupervisorPID) &&
			time.Now().Before(grace) && time.Now().Before(deadline) {
			delay := s.pollInterval()
			if remaining := time.Until(grace); remaining < delay {
				delay = remaining
			}
			if remaining := time.Until(deadline); remaining < delay {
				delay = remaining
			}
			if delay > 0 {
				time.Sleep(delay)
			}
			inst = s.currentInstance()
		}
	}
	for {
		if inst.Status == StatusReady {
			s.printStatus(inst, out)
			return 0
		}
		if inst.Status == StatusFailed {
			s.printStatus(inst, out)
			return 1
		}
		if !time.Now().Before(deadline) {
			s.printStatus(inst, out)
			return 1
		}
		delay := s.pollInterval()
		if remaining := time.Until(deadline); remaining < delay {
			delay = remaining
		}
		if delay > 0 {
			time.Sleep(delay)
		}
		inst = s.currentInstance()
	}
}

// Stop asks the supervisor to stop and waits up to 20 seconds, or 60 for an
// android instance that also has to shut its emulator down.
func (s *Supervisor) Stop() error {
	inst, err := LoadInstance(s.DataDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	running := inst.SupervisorPID > 0 && checkSupervisor(s.DataDir, inst.SupervisorPID) == nil
	if running {
		if err := syscall.Kill(inst.SupervisorPID, syscall.SIGTERM); err != nil && !errors.Is(err, syscall.ESRCH) {
			return err
		}
		timeout := stopCommandTimeout
		if inst.Android {
			timeout = stopAndroidCommandTimeout
		}
		deadline := time.Now().Add(timeout)
		for time.Now().Before(deadline) && checkSupervisor(s.DataDir, inst.SupervisorPID) == nil {
			time.Sleep(100 * time.Millisecond)
		}
		if checkSupervisor(s.DataDir, inst.SupervisorPID) == nil {
			return errors.New("el supervisor no se detuvo a tiempo")
		}
	}
	s.cleanupOrphans(inst)
	cur, err := LoadInstance(s.DataDir)
	if err == nil {
		cur.Status = StatusStopped
		cur.Error = ""
		cur.SupervisorPID = 0
		cur.CorePID = 0
		cur.WebPID = 0
		cur.WebBuildPID = 0
		if err := SaveInstance(s.DataDir, cur); err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	return s.stopAndroidReserved(context.Background())
}

func (s *Supervisor) cleanupOrphans(inst Instance) {
	seen := map[int]bool{}
	for _, pid := range []int{inst.CorePID, inst.WebPID, inst.WebBuildPID} {
		if pid <= 0 || seen[pid] {
			continue
		}
		seen[pid] = true
		if !processHasInstance(pid, s.DataDir) {
			continue
		}
		stopGroupPID(pid, s.stopTimeout())
	}
}

func processHasInstance(pid int, dataDir string) bool {
	data, err := os.ReadFile(fmt.Sprintf("/proc/%d/environ", pid))
	if err != nil {
		return false
	}
	want := "DORY_DEV_INSTANCE=" + dataDir
	for _, entry := range strings.Split(string(data), "\x00") {
		if entry == want {
			return true
		}
	}
	return false
}

func groupAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(-pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

func stopGroupPID(pid int, timeout time.Duration) {
	if pid <= 0 || !groupAlive(pid) {
		return
	}
	_ = syscall.Kill(-pid, syscall.SIGTERM)
	deadline := time.Now().Add(timeout)
	for groupAlive(pid) && time.Now().Before(deadline) {
		delay := 50 * time.Millisecond
		if remaining := time.Until(deadline); remaining < delay {
			delay = remaining
		}
		if delay > 0 {
			time.Sleep(delay)
		}
	}
	if !groupAlive(pid) {
		return
	}
	_ = syscall.Kill(-pid, syscall.SIGKILL)
	deadline = time.Now().Add(2 * time.Second)
	for groupAlive(pid) && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
}

// Restart asks the supervisor to rebuild and restart only the core.
func (s *Supervisor) Restart() error {
	inst, err := LoadInstance(s.DataDir)
	if err != nil {
		return err
	}
	if err := checkSupervisor(s.DataDir, inst.SupervisorPID); err != nil {
		return errors.New("el supervisor no está en marcha")
	}
	before := inst.RestartSeq
	if err := syscall.Kill(inst.SupervisorPID, syscall.SIGUSR1); err != nil {
		return err
	}
	deadline := time.Now().Add(restartTimeout)
	for time.Now().Before(deadline) {
		cur, err := LoadInstance(s.DataDir)
		if err == nil && cur.RestartSeq > before {
			if cur.BuildError != "" {
				return errors.New(cur.BuildError)
			}
			if cur.Status == StatusFailed {
				if cur.Error != "" {
					return errors.New(cur.Error)
				}
				return errors.New("el reinicio falló")
			}
			return nil
		}
		if err == nil && !supervisorAlive(s.DataDir, cur.SupervisorPID) {
			return errors.New("el supervisor se detuvo durante el reinicio")
		}
		time.Sleep(100 * time.Millisecond)
	}
	return errors.New("el reinicio no terminó a tiempo")
}

func acquireLock(dataDir string) (*os.File, bool, error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, false, err
	}
	_ = os.Chmod(dataDir, 0o700)
	f, err := os.OpenFile(filepath.Join(dataDir, "lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, false, err
	}
	unix.CloseOnExec(int(f.Fd()))
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, unix.EWOULDBLOCK) || errors.Is(err, unix.EAGAIN) {
			return nil, false, nil
		}
		return nil, false, err
	}
	return f, true, nil
}

func releaseLock(f *os.File) {
	if f == nil {
		return
	}
	_ = unix.Flock(int(f.Fd()), unix.LOCK_UN)
	_ = f.Close()
}

func lockHeld(dataDir string) (bool, error) {
	f, err := os.OpenFile(filepath.Join(dataDir, "lock"), os.O_RDWR, 0)
	if err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, err
	}
	defer f.Close()
	err = unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB)
	if err == nil {
		_ = unix.Flock(int(f.Fd()), unix.LOCK_UN)
		return false, nil
	}
	if errors.Is(err, unix.EWOULDBLOCK) || errors.Is(err, unix.EAGAIN) {
		return true, nil
	}
	return false, err
}

func supervisorAlive(dataDir string, pid int) bool {
	if pid <= 0 {
		return false
	}
	if err := syscall.Kill(pid, 0); err != nil && !errors.Is(err, syscall.EPERM) {
		return false
	}
	held, err := lockHeld(dataDir)
	return err == nil && held
}

func checkSupervisor(dataDir string, pid int) error {
	if pid <= 0 {
		return errors.New("el supervisor no está en marcha")
	}
	held, err := lockHeld(dataDir)
	if err != nil {
		return err
	}
	if !held {
		return errors.New("el supervisor no está en marcha")
	}
	if err := syscall.Kill(pid, 0); err != nil && !errors.Is(err, syscall.EPERM) {
		return errors.New("el supervisor ya no vive")
	}
	return nil
}

// CleanupStale removes instance folders whose worktree is gone and whose
// supervisor is not running. Folders without a readable instance.json stay.
func CleanupStale(threadsDir string) {
	entries, err := os.ReadDir(threadsDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		if strings.HasSuffix(entry.Name(), ".seeding") {
			continue
		}
		dir := filepath.Join(threadsDir, entry.Name())
		inst, err := LoadInstance(dir)
		if err != nil || inst.Worktree == "" {
			continue
		}
		if _, err := os.Stat(inst.Worktree); err == nil || !os.IsNotExist(err) {
			continue
		}
		held, err := lockHeld(dir)
		if err != nil || held {
			continue
		}
		_ = os.RemoveAll(dir)
	}
}

func cleanEnv(base []string) []string {
	out := make([]string, 0, len(base))
	for _, entry := range base {
		key, _, _ := strings.Cut(entry, "=")
		if strippedEnv[key] {
			continue
		}
		out = append(out, entry)
	}
	return out
}

func withEnv(env []string, pairs ...string) []string {
	out := append([]string(nil), env...)
	for _, pair := range pairs {
		key, _, _ := strings.Cut(pair, "=")
		next := out[:0]
		for _, entry := range out {
			if k, _, _ := strings.Cut(entry, "="); k == key {
				continue
			}
			next = append(next, entry)
		}
		out = append(next, pair)
	}
	return out
}

func (s *Supervisor) detectBranch(ctx context.Context) string {
	if s.Branch != "" {
		return s.Branch
	}
	stdout, _, err := s.runner().Run(ctx, Command{
		Name: "git",
		Args: []string{"rev-parse", "--abbrev-ref", "HEAD"},
		Dir:  s.Worktree,
		Env:  cleanEnv(os.Environ()),
	})
	if err != nil {
		return "dev"
	}
	branch := strings.TrimSpace(string(stdout))
	if branch == "" {
		return "dev"
	}
	return branch
}

func combineOutput(stdout, stderr []byte) []byte {
	if len(stdout) == 0 {
		return append([]byte(nil), stderr...)
	}
	if len(stderr) == 0 {
		return append([]byte(nil), stdout...)
	}
	out := append([]byte(nil), stdout...)
	if out[len(out)-1] != '\n' {
		out = append(out, '\n')
	}
	out = append(out, stderr...)
	return out
}

func commandError(err error, stdout, stderr []byte) string {
	out := strings.TrimSpace(string(combineOutput(stdout, stderr)))
	if out == "" {
		return err.Error()
	}
	return err.Error() + ":\n" + lastLines(out, 40)
}

func tomlQuote(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch r {
		case '\\':
			b.WriteString(`\\`)
		case '"':
			b.WriteString(`\"`)
		case '\b':
			b.WriteString(`\b`)
		case '\t':
			b.WriteString(`\t`)
		case '\n':
			b.WriteString(`\n`)
		case '\f':
			b.WriteString(`\f`)
		case '\r':
			b.WriteString(`\r`)
		default:
			if r < 0x20 || r == 0x7f {
				fmt.Fprintf(&b, `\u%04X`, r)
			} else {
				b.WriteRune(r)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}

func replayConfig(agentPath string) []byte {
	return []byte("[[acp]]\n" +
		"id = \"replay\"\n" +
		"name = \"Reproducción (dev)\"\n" +
		"command = " + tomlQuote(agentPath) + "\n" +
		"args = [\"replay-agent\"]\n" +
		"catalog = true\n")
}

func installReplayAgent(dataDir string) (string, error) {
	self, err := os.Executable()
	if err != nil {
		return "", err
	}
	src, err := os.Open(self)
	if err != nil {
		return "", err
	}
	defer src.Close()
	binDir := filepath.Join(dataDir, "bin")
	if err := os.MkdirAll(binDir, 0o700); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(binDir, ".dory-dev.*")
	if err != nil {
		return "", err
	}
	name := tmp.Name()
	defer os.Remove(name)
	if err := tmp.Chmod(0o700); err != nil {
		tmp.Close()
		return "", err
	}
	if _, err := io.Copy(tmp, src); err != nil {
		tmp.Close()
		return "", err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	dest := filepath.Join(binDir, "dory-dev")
	if err := os.Rename(name, dest); err != nil {
		return "", err
	}
	return dest, nil
}

func buildParallelism() string {
	if raw := strings.TrimSpace(os.Getenv("DORY_DEV_BUILD_P")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			return strconv.Itoa(n)
		}
	}
	n := runtime.NumCPU()
	if n > 4 {
		n = 4
	}
	if n < 2 {
		n = 2
	}
	return strconv.Itoa(n)
}

func (s *Supervisor) build(ctx context.Context, output string) ([]byte, error) {
	if err := os.MkdirAll(filepath.Dir(output), 0o700); err != nil {
		return nil, err
	}
	tmpDir := filepath.Join(s.DataDir, "tmp")
	if err := os.MkdirAll(tmpDir, 0o700); err != nil {
		return nil, err
	}
	_ = os.Chmod(tmpDir, 0o700)
	stdout, stderr, err := s.runner().Run(ctx, Command{
		Name: "go",
		Args: []string{"build", "-p", buildParallelism(), "-tags", "dorydev", "-o", output, "./cmd/dory"},
		Dir:  s.Worktree,
		Env:  withEnv(cleanEnv(os.Environ()), "GOTMPDIR="+tmpDir),
	})
	combined := combineOutput(stdout, stderr)
	if err != nil && strings.TrimSpace(string(combined)) == "" {
		combined = []byte(err.Error())
	}
	return combined, err
}

func (s *Supervisor) ensureCredentials(ctx context.Context) error {
	if _, err := os.Stat(CredentialsPath(s.DataDir)); err == nil {
		return nil
	} else if !os.IsNotExist(err) {
		return err
	}
	password, err := NewSecret(32)
	if err != nil {
		return err
	}
	env := withEnv(cleanEnv(os.Environ()),
		"DORY_DATA_DIR="+s.DataDir,
		"DORY_CONFIG="+filepath.Join(s.DataDir, "config.toml"),
		"DORY_PASSWORD="+password,
	)
	bin := filepath.Join(s.DataDir, "bin", "dory")
	stdout, stderr, err := s.runner().Run(ctx, Command{
		Name: bin,
		Args: []string{"user", "create", "--username", "dev"},
		Dir:  s.Worktree,
		Env:  env,
	})
	if err != nil {
		return fmt.Errorf("crear usuario dev: %s", commandError(err, stdout, stderr))
	}
	stdout, stderr, err = s.runner().Run(ctx, Command{
		Name: bin,
		Args: []string{"token", "create", "--username", "dev", "--name", "dory-dev", "--scopes", "read,write,admin"},
		Dir:  s.Worktree,
		Env:  env,
	})
	if err != nil {
		return fmt.Errorf("crear token: %s", commandError(err, stdout, stderr))
	}
	token := lastNonEmptyLine(string(stdout))
	if token == "" {
		return errors.New("token create no devolvió ningún token")
	}
	return SaveCredentials(s.DataDir, Credentials{Username: "dev", Password: password, Token: token})
}

func (s *Supervisor) ensureNodeModules(ctx context.Context) error {
	webDir := filepath.Join(s.Worktree, "web")
	if _, err := os.Stat(filepath.Join(webDir, "node_modules")); err == nil {
		return nil
	} else if !os.IsNotExist(err) {
		return err
	}
	if trySymlinkMainNodeModules(s.Worktree, webDir) {
		return nil
	}
	stdout, stderr, err := s.runner().Run(ctx, Command{
		Name: "npm",
		Args: []string{"ci", "--include=dev"},
		Dir:  webDir,
		Env:  cleanEnv(os.Environ()),
	})
	if err != nil {
		return fmt.Errorf("instalar node_modules: %s", commandError(err, stdout, stderr))
	}
	return nil
}

// trySymlinkMainNodeModules symlinks web/node_modules from the main git
// checkout when worktree is a git worktree whose web/package-lock.json matches
// the main checkout's lockfile byte-for-byte.
func trySymlinkMainNodeModules(worktree, webDir string) bool {
	mainRepo := mainCheckoutDir(worktree)
	if mainRepo == "" || mainRepo == worktree {
		return false
	}
	mainModules := filepath.Join(mainRepo, "web", "node_modules")
	info, err := os.Stat(mainModules)
	if err != nil || !info.IsDir() {
		return false
	}
	wtLock, err := os.ReadFile(filepath.Join(webDir, "package-lock.json"))
	if err != nil || len(wtLock) == 0 {
		return false
	}
	mainLock, err := os.ReadFile(filepath.Join(mainRepo, "web", "package-lock.json"))
	if err != nil || !bytes.Equal(wtLock, mainLock) {
		return false
	}
	return os.Symlink(mainModules, filepath.Join(webDir, "node_modules")) == nil
}

func mainCheckoutDir(worktree string) string {
	raw, err := os.ReadFile(filepath.Join(worktree, ".git"))
	if err != nil {
		return ""
	}
	line := strings.TrimSpace(string(raw))
	if !strings.HasPrefix(line, "gitdir:") {
		return ""
	}
	gitDir := strings.TrimSpace(strings.TrimPrefix(line, "gitdir:"))
	if !filepath.IsAbs(gitDir) {
		gitDir = filepath.Join(worktree, gitDir)
	}
	commonRaw, err := os.ReadFile(filepath.Join(gitDir, "commondir"))
	if err != nil {
		return ""
	}
	commonDir := strings.TrimSpace(string(commonRaw))
	if !filepath.IsAbs(commonDir) {
		commonDir = filepath.Clean(filepath.Join(gitDir, commonDir))
	}
	if filepath.Base(commonDir) != ".git" {
		return ""
	}
	return filepath.Dir(commonDir)
}

func coreCommand(inst Instance) Command {
	pairs := []string{
		"DORY_ISOLATED=1",
		"DORY_DATA_DIR=" + inst.DataDir,
		"DORY_CONFIG=" + filepath.Join(inst.DataDir, "config.toml"),
		"DORY_LISTEN=127.0.0.1:" + strconv.Itoa(inst.CorePort),
		"DORY_MESH_PORT=0",
		"DORY_NODE_NAME=dev-" + inst.Branch,
		"DORY_DEV_INSTANCE=" + inst.DataDir,
	}
	if inst.Android {
		pairs[4] = "DORY_MESH_PORT=" + strconv.Itoa(inst.MeshPort)
		pairs = append(pairs, "DORY_WEB_DIR="+filepath.Join(inst.DataDir, "web"))
	}
	env := withEnv(cleanEnv(os.Environ()), pairs...)
	return Command{
		Name: filepath.Join(inst.DataDir, "bin", "dory"),
		Args: []string{"serve"},
		Dir:  inst.Worktree,
		Env:  env,
	}
}

func webCommand(inst Instance) Command {
	env := withEnv(cleanEnv(os.Environ()),
		"DORY_DEV_API=http://127.0.0.1:"+strconv.Itoa(inst.CorePort),
		"DORY_DEV_INSTANCE="+inst.DataDir,
	)
	return Command{
		Name: filepath.Join("node_modules", ".bin", "vite"),
		Args: []string{"--host", "127.0.0.1", "--port", strconv.Itoa(inst.WebPort), "--strictPort"},
		Dir:  filepath.Join(inst.Worktree, "web"),
		Env:  env,
	}
}

func webBuildCommand(inst Instance) Command {
	env := withEnv(cleanEnv(os.Environ()),
		"DORY_DEV_INSTANCE="+inst.DataDir,
	)
	return Command{
		Name: filepath.Join("node_modules", ".bin", "vite"),
		Args: []string{"build", "--watch", "--outDir", filepath.Join(inst.DataDir, "web")},
		Dir:  filepath.Join(inst.Worktree, "web"),
		Env:  env,
	}
}

func (s *Supervisor) buildWebOnce(ctx context.Context, inst Instance) error {
	stdout, stderr, err := s.runner().Run(ctx, Command{
		Name: filepath.Join("node_modules", ".bin", "vite"),
		Args: []string{"build", "--outDir", filepath.Join(inst.DataDir, "web"), "--emptyOutDir"},
		Dir:  filepath.Join(inst.Worktree, "web"),
		Env:  withEnv(cleanEnv(os.Environ()), "DORY_DEV_INSTANCE="+inst.DataDir),
	})
	if err != nil {
		return fmt.Errorf("vite build: %s", commandError(err, stdout, stderr))
	}
	return nil
}

type lineLog struct {
	mu      sync.Mutex
	path    string
	max     int64
	now     func() time.Time
	f       *os.File
	size    int64
	pending []byte
}

func openLineLog(path string, max int64, now func() time.Time) (*lineLog, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	info, _ := f.Stat()
	var size int64
	if info != nil {
		size = info.Size()
	}
	if now == nil {
		now = time.Now
	}
	return &lineLog{path: path, max: max, now: now, f: f, size: size}, nil
}

func (l *lineLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.f == nil {
		return 0, os.ErrClosed
	}
	l.pending = append(l.pending, p...)
	for {
		i := bytes.IndexByte(l.pending, '\n')
		if i < 0 {
			break
		}
		line := append([]byte(nil), l.pending[:i+1]...)
		l.pending = l.pending[i+1:]
		if err := l.writeLineLocked(line); err != nil {
			return 0, err
		}
	}
	return len(p), nil
}

func (l *lineLog) writeLineLocked(line []byte) error {
	prefix := l.now().UTC().Format(time.RFC3339) + " "
	if l.max > 0 && l.size > 0 && l.size+int64(len(prefix)+len(line)) > l.max {
		if err := l.rotateLocked(); err != nil {
			return err
		}
	}
	buf := make([]byte, 0, len(prefix)+len(line))
	buf = append(buf, prefix...)
	buf = append(buf, line...)
	n, err := l.f.Write(buf)
	l.size += int64(n)
	return err
}

func (l *lineLog) rotateLocked() error {
	if err := l.f.Close(); err != nil {
		return err
	}
	l.f = nil
	if err := os.Rename(l.path, l.path+".1"); err != nil && !os.IsNotExist(err) {
		f, _ := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
		l.f = f
		return err
	}
	f, err := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	l.f = f
	l.size = 0
	return nil
}

func (l *lineLog) flushLocked() error {
	if len(l.pending) == 0 || l.f == nil {
		return nil
	}
	line := append(append([]byte(nil), l.pending...), '\n')
	l.pending = nil
	return l.writeLineLocked(line)
}

func (l *lineLog) Flush() error {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.flushLocked()
}

func (l *lineLog) Close() error {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.f == nil {
		return nil
	}
	_ = l.flushLocked()
	err := l.f.Close()
	l.f = nil
	return err
}

type runningProcess struct {
	name  string
	child Child
	done  chan struct{}
	err   error
	log   *lineLog
}

func startRunning(name string, child Child, log *lineLog) *runningProcess {
	p := &runningProcess{name: name, child: child, done: make(chan struct{}), log: log}
	go func() {
		p.err = child.Wait()
		close(p.done)
	}()
	return p
}

func (p *runningProcess) pid() int {
	if p == nil || p.child == nil {
		return 0
	}
	return p.child.PID()
}

func (p *runningProcess) exited() bool {
	if p == nil {
		return true
	}
	select {
	case <-p.done:
		return true
	default:
		return false
	}
}

func stopProcesses(procs []*runningProcess, timeout time.Duration) {
	seen := map[*runningProcess]bool{}
	var targets []*runningProcess
	for _, p := range procs {
		if p == nil || seen[p] {
			continue
		}
		seen[p] = true
		pid := p.pid()
		if pid <= 0 {
			continue
		}
		if !p.exited() || groupAlive(pid) {
			targets = append(targets, p)
		}
	}
	if len(targets) == 0 {
		return
	}
	for _, p := range targets {
		_ = p.child.Signal(syscall.SIGTERM)
	}
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		remaining := false
		for _, p := range targets {
			if !p.exited() || groupAlive(p.pid()) {
				remaining = true
				break
			}
		}
		if !remaining {
			return
		}
		delay := 50 * time.Millisecond
		if rem := time.Until(deadline); rem < delay {
			delay = rem
		}
		if delay > 0 {
			time.Sleep(delay)
		}
	}
	var stubborn []*runningProcess
	for _, p := range targets {
		if !p.exited() || groupAlive(p.pid()) {
			stubborn = append(stubborn, p)
		}
	}
	if len(stubborn) == 0 {
		return
	}
	for _, p := range stubborn {
		_ = p.child.Signal(syscall.SIGKILL)
	}
	killDeadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(killDeadline) {
		remaining := false
		for _, p := range stubborn {
			if !p.exited() || groupAlive(p.pid()) {
				remaining = true
				break
			}
		}
		if !remaining {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
}
func (s *Supervisor) startProcess(name string, cmd Command, log *lineLog) (*runningProcess, error) {
	child, err := s.runner().Start(cmd, log, log)
	if err != nil {
		return nil, err
	}
	return startRunning(name, child, log), nil
}

func readLogTail(log *lineLog, n int) string {
	if log == nil {
		return ""
	}
	_ = log.Flush()
	data, err := os.ReadFile(log.path)
	if err != nil {
		return ""
	}
	return lastLines(string(data), n)
}

func (s *Supervisor) finishStopped(inst *Instance, procs ...*runningProcess) int {
	stopProcesses(procs, s.stopTimeout())
	inst.Status = StatusStopped
	inst.Error = ""
	inst.SupervisorPID = 0
	inst.CorePID = 0
	inst.WebPID = 0
	inst.WebBuildPID = 0
	_ = SaveInstance(s.DataDir, *inst)
	return 0
}

func (s *Supervisor) finishFailed(inst *Instance, procs []*runningProcess, message string) int {
	stopProcesses(procs, s.stopTimeout())
	inst.Status = StatusFailed
	inst.Error = message
	_ = SaveInstance(s.DataDir, *inst)
	return 1
}

func (s *Supervisor) failChild(inst *Instance, name string, log *lineLog, others ...*runningProcess) int {
	message := name + " terminó inesperadamente"
	if tail := readLogTail(log, 20); tail != "" {
		message += ":\n" + tail
	}
	return s.finishFailed(inst, others, message)
}

func (s *Supervisor) checkReady(ctx context.Context, inst Instance) bool {
	if s.Check != nil {
		return s.Check(ctx, inst)
	}
	client := &http.Client{Timeout: 700 * time.Millisecond}
	urls := []string{
		"http://127.0.0.1:" + strconv.Itoa(inst.CorePort) + "/api/health",
		"http://127.0.0.1:" + strconv.Itoa(inst.WebPort) + "/",
	}
	for _, url := range urls {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return false
		}
		resp, err := client.Do(req)
		if err != nil {
			return false
		}
		resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return false
		}
	}
	return true
}

type waitOutcome int

const (
	waitReadyOK waitOutcome = iota
	waitStopped
	waitFailed
	waitTimeout
)

func (s *Supervisor) waitReady(ctx context.Context, inst *Instance, core, web, webBuild *runningProcess) (waitOutcome, string, *lineLog) {
	deadline := time.NewTimer(s.readyTimeout())
	defer deadline.Stop()
	ticker := time.NewTicker(s.pollInterval())
	defer ticker.Stop()
	var webBuildDone <-chan struct{}
	if webBuild != nil {
		webBuildDone = webBuild.done
	}
	for {
		checkCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		ready := s.checkReady(checkCtx, *inst)
		cancel()
		if ready {
			return waitReadyOK, "", nil
		}
		select {
		case <-ctx.Done():
			return waitStopped, "", nil
		case <-core.done:
			return waitFailed, "core", core.log
		case <-web.done:
			return waitFailed, "web", web.log
		case <-webBuildDone:
			return waitFailed, "web-build", webBuild.log
		case <-deadline.C:
			return waitTimeout, "", nil
		case <-ticker.C:
		}
	}
}

func (s *Supervisor) waitFailureMessage(name string, log *lineLog) string {
	message := name + " terminó inesperadamente"
	if tail := readLogTail(log, 20); tail != "" {
		message += ":\n" + tail
	}
	return message
}

func (s *Supervisor) handleRestart(ctx context.Context, inst *Instance, core, web, webBuild *runningProcess, coreLog, webLog *lineLog) (*runningProcess, bool, int) {
	newPath := filepath.Join(s.DataDir, "bin", "dory.new")
	_ = os.Remove(newPath)
	buildOut, err := s.build(ctx, newPath)
	if ctx.Err() != nil {
		return core, false, 0
	}
	if err != nil {
		inst.BuildError = lastLines(string(buildOut), 40)
		if strings.TrimSpace(inst.BuildError) == "" {
			inst.BuildError = err.Error()
		}
		inst.RestartSeq++
		_ = SaveInstance(s.DataDir, *inst)
		return core, false, 0
	}
	inst.BuildError = ""
	stopProcesses([]*runningProcess{core}, s.stopTimeout())
	if ctx.Err() != nil {
		return nil, false, 0
	}
	doryPath := filepath.Join(s.DataDir, "bin", "dory")
	if err := os.Rename(newPath, doryPath); err != nil {
		stopProcesses([]*runningProcess{web, webBuild}, s.stopTimeout())
		inst.Status = StatusFailed
		inst.Error = "renombrar bin/dory: " + err.Error()
		inst.RestartSeq++
		_ = SaveInstance(s.DataDir, *inst)
		return nil, true, 1
	}
	inst.Status = StatusStarting
	inst.Error = ""
	inst.CorePID = 0
	_ = SaveInstance(s.DataDir, *inst)
	newCore, err := s.startProcess("core", coreCommand(*inst), coreLog)
	if err != nil {
		if ctx.Err() != nil {
			return nil, false, 0
		}
		stopProcesses([]*runningProcess{web, webBuild}, s.stopTimeout())
		inst.Status = StatusFailed
		inst.Error = "core: " + err.Error()
		inst.RestartSeq++
		_ = SaveInstance(s.DataDir, *inst)
		return nil, true, 1
	}
	inst.CorePID = newCore.pid()
	_ = SaveInstance(s.DataDir, *inst)
	outcome, name, failedLog := s.waitReady(ctx, inst, newCore, web, webBuild)
	switch outcome {
	case waitStopped:
		return newCore, false, 0
	case waitReadyOK:
		inst.Status = StatusReady
		inst.Error = ""
		inst.CorePID = newCore.pid()
		inst.RestartSeq++
		_ = SaveInstance(s.DataDir, *inst)
		return newCore, false, 0
	case waitFailed:
		message := s.waitFailureMessage(name, failedLog)
		stopProcesses([]*runningProcess{newCore, web, webBuild}, s.stopTimeout())
		inst.Status = StatusFailed
		inst.Error = message
		inst.RestartSeq++
		_ = SaveInstance(s.DataDir, *inst)
		return nil, true, 1
	default:
		stopProcesses([]*runningProcess{newCore, web, webBuild}, s.stopTimeout())
		inst.Status = StatusFailed
		inst.Error = "core: no respondió a tiempo"
		inst.RestartSeq++
		_ = SaveInstance(s.DataDir, *inst)
		return nil, true, 1
	}
}

func (s *Supervisor) supervise(ctx context.Context, usrCh <-chan struct{}, inst *Instance, core, web, webBuild *runningProcess, coreLog, webLog *lineLog) int {
	var webBuildDone <-chan struct{}
	if webBuild != nil {
		webBuildDone = webBuild.done
	}
	for {
		select {
		case <-ctx.Done():
			return s.finishStopped(inst, core, web, webBuild)
		case <-usrCh:
			newCore, terminal, code := s.handleRestart(ctx, inst, core, web, webBuild, coreLog, webLog)
			if ctx.Err() != nil {
				core = newCore
				return s.finishStopped(inst, core, web, webBuild)
			}
			if terminal {
				return code
			}
			core = newCore
		case <-core.done:
			if ctx.Err() != nil {
				return s.finishStopped(inst, core, web, webBuild)
			}
			return s.failChild(inst, "core", core.log, web, webBuild)
		case <-web.done:
			if ctx.Err() != nil {
				return s.finishStopped(inst, core, web, webBuild)
			}
			return s.failChild(inst, "web", web.log, core, webBuild)
		case <-webBuildDone:
			if ctx.Err() != nil {
				return s.finishStopped(inst, core, web, webBuild)
			}
			return s.failChild(inst, "web-build", webBuild.log, core, web)
		}
	}
}

func (s *Supervisor) signalContext() (context.Context, context.CancelFunc, <-chan struct{}, func()) {
	ctx, cancel := context.WithCancel(context.Background())
	sigCh := make(chan os.Signal, 16)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP, syscall.SIGUSR1)
	usr := make(chan struct{}, 1)
	done := make(chan struct{})
	go func() {
		for {
			select {
			case sig := <-sigCh:
				if sig == syscall.SIGUSR1 {
					select {
					case usr <- struct{}{}:
					default:
					}
					continue
				}
				cancel()
			case <-s.stop:
				cancel()
			case <-done:
				return
			}
		}
	}()
	cleanup := func() {
		close(done)
		signal.Stop(sigCh)
	}
	return ctx, cancel, usr, cleanup
}

// Run starts the supervisor in the foreground and blocks until it stops.
func (s *Supervisor) Run() int {
	if err := os.MkdirAll(s.DataDir, 0o700); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	_ = os.Chmod(s.DataDir, 0o700)
	lock, ok, err := acquireLock(s.DataDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if !ok {
		s.printStatus(s.currentInstance(), os.Stdout)
		return 0
	}
	defer releaseLock(lock)
	defer s.stopAndroidReserved(context.Background())
	ctx, cancel, usrCh, cleanupSignals := s.signalContext()
	defer cancel()
	defer cleanupSignals()

	old, _ := LoadInstance(s.DataDir)
	seedMode := s.Seed
	if seedMode == SeedAuto {
		if _, err := os.Stat(filepath.Join(s.DataDir, "dory.db")); err == nil {
			seedMode = ""
		} else if os.IsNotExist(err) {
			seedMode = SeedCopy
		} else {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
	}
	if seedMode != "" && !validSeedMode(seedMode) {
		fmt.Fprintf(os.Stderr, "semilla desconocida: %s\n", seedMode)
		return 1
	}
	s.cleanupOrphans(old)
	if s.ThreadsDir != "" {
		CleanupStale(s.ThreadsDir)
	}
	if seedMode != "" {
		// Browsers cache the previous data per origin; a new port discards it.
		old.WebPort = 0
	}
	s.cleanupStaleAndroid(ctx)
	var corePort, webPort, meshPort int
	if s.Android {
		corePort, webPort, meshPort, err = AllocateAndroidPorts(old.CorePort, old.WebPort, old.MeshPort)
	} else {
		corePort, webPort, err = AllocatePorts(old.CorePort, old.WebPort)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	branch := s.detectBranch(ctx)
	inst := s.baseInstance(StatusStarting)
	inst.Branch = branch
	inst.SupervisorPID = os.Getpid()
	inst.CorePort = corePort
	inst.WebPort = webPort
	inst.MeshPort = meshPort
	inst.Android = s.Android
	inst.URL = "http://127.0.0.1:" + strconv.Itoa(webPort)
	inst.MCPURL = "http://127.0.0.1:" + strconv.Itoa(corePort) + "/mcp"
	inst.Seed = old.Seed
	if inst.Seed == "" {
		inst.Seed = "empty"
	}
	inst.StartedAt = s.now().UTC().Format(time.RFC3339)
	if err := SaveInstance(s.DataDir, inst); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if seedMode != "" {
		result, err := seedWithLock(ctx, s.DataDir, seedMode, DefaultSeedProjects, DefaultSeedThreads, os.Stderr)
		if err != nil {
			if ctx.Err() != nil {
				return s.finishStopped(&inst)
			}
			return s.finishFailed(&inst, nil, "semilla: "+err.Error())
		}
		inst.Seed = result.Seed
		if err := SaveInstance(s.DataDir, inst); err != nil {
			return s.finishFailed(&inst, nil, "instance.json: "+err.Error())
		}
	}
	if ctx.Err() != nil {
		return s.finishStopped(&inst)
	}

	doryPath := filepath.Join(s.DataDir, "bin", "dory")
	buildOut, err := s.build(ctx, doryPath)
	if ctx.Err() != nil {
		return s.finishStopped(&inst)
	}
	if err != nil {
		message := lastLines(string(buildOut), 40)
		if strings.TrimSpace(message) == "" {
			message = err.Error()
		}
		return s.finishFailed(&inst, nil, message)
	}
	agentPath, err := installReplayAgent(s.DataDir)
	if err != nil {
		return s.finishFailed(&inst, nil, "agente de reproducción: "+err.Error())
	}
	if err := writeFileAtomic(filepath.Join(s.DataDir, "config.toml"), replayConfig(agentPath), 0o600); err != nil {
		return s.finishFailed(&inst, nil, "config.toml: "+err.Error())
	}
	if ctx.Err() != nil {
		return s.finishStopped(&inst)
	}

	coreLog, err := openLineLog(inst.Logs.Core, s.logMaxBytes(), s.Now)
	if err != nil {
		return s.finishFailed(&inst, nil, "log core: "+err.Error())
	}
	defer coreLog.Close()
	webLog, err := openLineLog(inst.Logs.Web, s.logMaxBytes(), s.Now)
	if err != nil {
		return s.finishFailed(&inst, nil, "log web: "+err.Error())
	}
	defer webLog.Close()

	if err := s.ensureCredentials(ctx); err != nil {
		if ctx.Err() != nil {
			return s.finishStopped(&inst)
		}
		return s.finishFailed(&inst, nil, err.Error())
	}
	if ctx.Err() != nil {
		return s.finishStopped(&inst)
	}

	if inst.Android {
		if err := s.ensureNodeModules(ctx); err != nil {
			if ctx.Err() != nil {
				return s.finishStopped(&inst)
			}
			return s.finishFailed(&inst, nil, err.Error())
		}
		if err := s.buildWebOnce(ctx, inst); err != nil {
			if ctx.Err() != nil {
				return s.finishStopped(&inst)
			}
			return s.finishFailed(&inst, nil, err.Error())
		}
	}
	core, err := s.startProcess("core", coreCommand(inst), coreLog)
	if err != nil {
		if ctx.Err() != nil {
			return s.finishStopped(&inst)
		}
		return s.finishFailed(&inst, nil, "core: "+err.Error())
	}
	inst.CorePID = core.pid()
	_ = SaveInstance(s.DataDir, inst)
	if !inst.Android {
		if err := s.ensureNodeModules(ctx); err != nil {
			if ctx.Err() != nil {
				return s.finishStopped(&inst, core)
			}
			return s.finishFailed(&inst, []*runningProcess{core}, err.Error())
		}
	}
	if ctx.Err() != nil {
		return s.finishStopped(&inst, core)
	}
	web, err := s.startProcess("web", webCommand(inst), webLog)
	if err != nil {
		if ctx.Err() != nil {
			return s.finishStopped(&inst, core)
		}
		return s.finishFailed(&inst, []*runningProcess{core}, "web: "+err.Error())
	}
	inst.WebPID = web.pid()
	_ = SaveInstance(s.DataDir, inst)
	var webBuild *runningProcess
	var webBuildLog *lineLog
	if inst.Android {
		webBuildLog, err = openLineLog(inst.Logs.WebBuild, s.logMaxBytes(), s.Now)
		if err != nil {
			return s.finishFailed(&inst, []*runningProcess{core, web}, "log web-build: "+err.Error())
		}
		defer webBuildLog.Close()
		webBuild, err = s.startProcess("web-build", webBuildCommand(inst), webBuildLog)
		if err != nil {
			if ctx.Err() != nil {
				return s.finishStopped(&inst, core, web)
			}
			return s.finishFailed(&inst, []*runningProcess{core, web}, "web-build: "+err.Error())
		}
		inst.WebBuildPID = webBuild.pid()
		_ = SaveInstance(s.DataDir, inst)
	}
	if ctx.Err() != nil {
		return s.finishStopped(&inst, core, web, webBuild)
	}

	procs := []*runningProcess{core, web, webBuild}
	outcome, name, failedLog := s.waitReady(ctx, &inst, core, web, webBuild)
	switch outcome {
	case waitStopped:
		return s.finishStopped(&inst, procs...)
	case waitFailed:
		return s.finishFailed(&inst, procs, s.waitFailureMessage(name, failedLog))
	case waitTimeout:
		return s.finishFailed(&inst, procs, "core y web no respondieron a tiempo")
	}
	inst.Status = StatusReady
	inst.Error = ""
	if err := SaveInstance(s.DataDir, inst); err != nil {
		return s.finishFailed(&inst, procs, err.Error())
	}
	return s.supervise(ctx, usrCh, &inst, core, web, webBuild, coreLog, webLog)
}
