//go:build linux

package devnode

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

type testProc struct {
	cmd  *exec.Cmd
	pid  int
	done chan struct{}
}

func startSleepProc(t *testing.T) *testProc {
	t.Helper()
	return startTestProc(t, exec.Command("/bin/sleep", "60"))
}

func startTermIgnoringProc(t *testing.T) *testProc {
	t.Helper()
	return startTestProc(t, exec.Command("/bin/sh", "-c", `trap "" TERM; exec /bin/sleep 60`))
}

func startTestProc(t *testing.T, cmd *exec.Cmd) *testProc {
	t.Helper()
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	p := &testProc{cmd: cmd, pid: cmd.Process.Pid, done: make(chan struct{})}
	go func() {
		_ = cmd.Wait()
		close(p.done)
	}()
	t.Cleanup(func() {
		_ = syscall.Kill(-p.pid, syscall.SIGKILL)
		select {
		case <-p.done:
		case <-time.After(time.Second):
		}
	})
	return p
}

func (p *testProc) alive() bool {
	err := syscall.Kill(p.pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

func (p *testProc) waitDead(d time.Duration) bool {
	select {
	case <-p.done:
		return true
	case <-time.After(d):
		return false
	}
}

func writeFakeProc(t *testing.T, root string, pid int, env, cmdline []string) {
	t.Helper()
	dir := filepath.Join(root, strconv.Itoa(pid))
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	envData := strings.Join(env, "\x00") + "\x00"
	cmdData := strings.Join(cmdline, "\x00") + "\x00"
	if err := os.WriteFile(filepath.Join(dir, "environ"), []byte(envData), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "cmdline"), []byte(cmdData), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestStopReservedEmulatorStopsOnlyMarkedProcesses(t *testing.T) {
	home := t.TempDir()
	sdk := filepath.Join(home, "Android", "Sdk")
	writeTestFile(t, filepath.Join(sdk, "platform-tools", "adb"), "", 0o700)
	t.Setenv("HOME", home)
	t.Setenv("ANDROID_HOME", sdk)
	t.Setenv("ANDROID_SDK_ROOT", "")
	t.Setenv("PATH", t.TempDir())

	threads := filepath.Join(home, ".dory", "dev-threads")
	instanceID := "inst-a"
	dataDir := filepath.Join(threads, instanceID)
	otherData := filepath.Join(threads, "inst-b")
	fakeProc := t.TempDir()

	marked := startSleepProc(t)
	otherInstance := startSleepProc(t)
	otherAVD := startSleepProc(t)
	onlyEnv := startSleepProc(t)
	writeFakeProc(t, fakeProc, marked.pid,
		[]string{"HOME=/tmp", "DORY_DEV_INSTANCE=" + dataDir},
		[]string{"emulator", "-avd", AVDOne, "-port", "5554"})
	writeFakeProc(t, fakeProc, otherInstance.pid,
		[]string{"DORY_DEV_INSTANCE=" + otherData},
		[]string{"emulator", "-avd", AVDOne})
	writeFakeProc(t, fakeProc, otherAVD.pid,
		[]string{"DORY_DEV_INSTANCE=" + dataDir},
		[]string{"emulator", "-avd", AVDTwo})
	writeFakeProc(t, fakeProc, onlyEnv.pid,
		[]string{"DORY_DEV_INSTANCE=" + dataDir},
		[]string{"qemu-system-x86_64", "-port", "5555"})

	runner := &scriptRunner{runFn: func(context.Context, Command) ([]byte, []byte, error) {
		return nil, nil, errors.New("adb sin respuesta")
	}}
	a := &androidEnv{
		ThreadsDir: threads, InstanceID: instanceID, DataDir: dataDir,
		Runner: runner, Home: home, Env: os.Environ(),
		ProcRoot: fakeProc, StopWait: 300 * time.Millisecond, PollInterval: 20 * time.Millisecond,
	}
	a.stopReservedEmulator(context.Background(), AVDReservation{
		AVD: AVDOne, InstanceID: instanceID, Worktree: "/wt/a", Serial: "emulator-5554",
	})
	if !marked.waitDead(2 * time.Second) {
		t.Fatalf("marked process %d survived", marked.pid)
	}
	for name, p := range map[string]*testProc{
		"other instance": otherInstance,
		"other AVD":      otherAVD,
		"only env":       onlyEnv,
	} {
		if !p.alive() {
			t.Errorf("%s process %d was stopped", name, p.pid)
		}
	}
}

func TestStopReservedEmulatorKillsWithSIGKILLAfterWait(t *testing.T) {
	if testing.Short() {
		t.Skip("uses signal timing")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("ANDROID_HOME", "")
	t.Setenv("ANDROID_SDK_ROOT", "")
	t.Setenv("PATH", t.TempDir())
	threads := filepath.Join(home, "dev-threads")
	dataDir := filepath.Join(threads, "inst-a")
	fakeProc := t.TempDir()
	marked := startTermIgnoringProc(t)
	writeFakeProc(t, fakeProc, marked.pid,
		[]string{"DORY_DEV_INSTANCE=" + dataDir},
		[]string{"emulator", "-avd", AVDOne})
	a := &androidEnv{
		ThreadsDir: threads, InstanceID: "inst-a", DataDir: dataDir,
		Runner: &scriptRunner{}, Home: home,
		Env:      []string{"HOME=" + home, "PATH=" + t.TempDir(), "ANDROID_HOME=", "ANDROID_SDK_ROOT="},
		ProcRoot: fakeProc, StopWait: 20 * time.Millisecond, PollInterval: 5 * time.Millisecond,
	}
	a.stopReservedEmulator(context.Background(), AVDReservation{
		AVD: AVDOne, InstanceID: "inst-a", Serial: "emulator-5554",
	})
	if !marked.waitDead(time.Second) {
		t.Fatalf("marked process %d survived SIGKILL", marked.pid)
	}
}

func TestCleanupStaleReservationUsesReservationFolder(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("ANDROID_HOME", "")
	t.Setenv("ANDROID_SDK_ROOT", "")
	t.Setenv("PATH", t.TempDir())
	threads := t.TempDir()
	oldDir := filepath.Join(threads, "old-instance")
	ownDir := filepath.Join(threads, "own-instance")
	fakeProc := t.TempDir()

	oldProc := startSleepProc(t)
	ownProc := startSleepProc(t)
	writeFakeProc(t, fakeProc, oldProc.pid,
		[]string{"DORY_DEV_INSTANCE=" + oldDir},
		[]string{"emulator", "-avd", AVDOne})
	writeFakeProc(t, fakeProc, ownProc.pid,
		[]string{"DORY_DEV_INSTANCE=" + ownDir},
		[]string{"emulator", "-avd", AVDOne})

	a := &androidEnv{
		ThreadsDir: threads, InstanceID: "own-instance", DataDir: ownDir,
		Runner: &scriptRunner{}, Home: home,
		Env:      []string{"HOME=" + home, "PATH=" + t.TempDir(), "ANDROID_HOME=", "ANDROID_SDK_ROOT="},
		ProcRoot: fakeProc, StopWait: 300 * time.Millisecond, PollInterval: 20 * time.Millisecond,
	}
	res := map[string]AVDReservation{
		AVDOne: {
			AVD: AVDOne, InstanceID: "old-instance", Worktree: "/wt/old",
			Serial: "emulator-5554", SupervisorPID: 99999999,
		},
	}
	if !a.cleanupStaleLocked(context.Background(), res, threads) {
		t.Fatal("stale reservation was not removed")
	}
	if len(res) != 0 {
		t.Fatalf("reservations left: %+v", res)
	}
	if !oldProc.waitDead(2 * time.Second) {
		t.Fatalf("old instance emulator process %d survived", oldProc.pid)
	}
	if !ownProc.alive() {
		t.Fatalf("own instance process %d was stopped by another reservation", ownProc.pid)
	}
}

func TestStopMarginForAndroid(t *testing.T) {
	if stopCommandTimeout != 20*time.Second || stopAndroidCommandTimeout != 60*time.Second {
		t.Fatalf("default Stop margins = %v/%v, want 20s/60s", stopCommandTimeout, stopAndroidCommandTimeout)
	}
	oldPlain, oldAndroid := stopCommandTimeout, stopAndroidCommandTimeout
	stopCommandTimeout, stopAndroidCommandTimeout = 150*time.Millisecond, 450*time.Millisecond
	t.Cleanup(func() {
		stopCommandTimeout, stopAndroidCommandTimeout = oldPlain, oldAndroid
	})

	run := func(android bool) time.Duration {
		dir := t.TempDir()
		lock, ok, err := acquireLock(dir)
		if err != nil || !ok {
			t.Fatalf("lock: ok=%v err=%v", ok, err)
		}
		defer releaseLock(lock)
		cmd := exec.Command("sh", "-c", `trap "" TERM; while :; do sleep 1; done`)
		cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		done := make(chan struct{})
		go func() {
			_ = cmd.Wait()
			close(done)
		}()
		defer func() {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
			select {
			case <-done:
			case <-time.After(time.Second):
			}
		}()
		if err := SaveInstance(dir, Instance{
			ID: "stop-margin", Worktree: dir, DataDir: dir,
			Status: StatusReady, Android: android, SupervisorPID: cmd.Process.Pid,
		}); err != nil {
			t.Fatal(err)
		}
		s := &Supervisor{ID: "stop-margin", DataDir: dir, ThreadsDir: dir}
		start := time.Now()
		err = s.Stop()
		elapsed := time.Since(start)
		if err == nil || !strings.Contains(err.Error(), "no se detuvo a tiempo") {
			t.Fatalf("Stop error = %v", err)
		}
		return elapsed
	}
	plain := run(false)
	android := run(true)
	if plain < 140*time.Millisecond || plain > 400*time.Millisecond {
		t.Fatalf("plain Stop waited %v", plain)
	}
	if android < 440*time.Millisecond || android > 900*time.Millisecond {
		t.Fatalf("android Stop waited %v", android)
	}
	if android < plain+200*time.Millisecond {
		t.Fatalf("android Stop (%v) did not wait longer than plain (%v)", android, plain)
	}
}
