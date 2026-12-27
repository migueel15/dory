//go:build linux

package devnode

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/migueel15/dory/internal/devices"
)

type scriptRunner struct {
	mu        sync.Mutex
	runs      []Command
	starts    []Command
	runFn     func(context.Context, Command) ([]byte, []byte, error)
	startFn   func(Command, io.Writer, io.Writer) (Child, error)
	testState *androidFakeState
}

func (r *scriptRunner) Run(ctx context.Context, cmd Command) ([]byte, []byte, error) {
	r.mu.Lock()
	r.runs = append(r.runs, cmd)
	fn := r.runFn
	r.mu.Unlock()
	if fn != nil {
		return fn(ctx, cmd)
	}
	return nil, nil, nil
}

func (r *scriptRunner) Start(cmd Command, stdout, stderr io.Writer) (Child, error) {
	r.mu.Lock()
	r.starts = append(r.starts, cmd)
	fn := r.startFn
	n := len(r.starts)
	r.mu.Unlock()
	if fn != nil {
		return fn(cmd, stdout, stderr)
	}
	return newFakeChild(100000 + n), nil
}

func (r *scriptRunner) runsCopy() []Command {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]Command(nil), r.runs...)
}

func (r *scriptRunner) startsCopy() []Command {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]Command(nil), r.starts...)
}

func writeTestFile(t *testing.T, path, content string, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
}

func TestFingerprintUsesMobilePathsAndContents(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "mobile", "a.txt"), "uno", 0o600)
	writeTestFile(t, filepath.Join(root, "web", "a.txt"), "web", 0o600)
	listed := []string{"mobile/a.txt"}
	runner := &scriptRunner{runFn: func(_ context.Context, cmd Command) ([]byte, []byte, error) {
		if cmd.Name != "git" {
			t.Fatalf("unexpected command %s", cmd.Name)
		}
		var b strings.Builder
		for _, p := range listed {
			b.WriteString(p + "\x00")
		}
		return []byte(b.String()), nil, nil
	}}
	ctx := context.Background()
	base, err := fingerprint(ctx, root, runner, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(root, "web", "b.txt"), "otro", 0o600)
	same, err := fingerprint(ctx, root, runner, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	if same != base {
		t.Fatal("web file changed the mobile fingerprint")
	}
	writeTestFile(t, filepath.Join(root, "mobile", "b.txt"), "nuevo", 0o600)
	listed = append(listed, "mobile/b.txt")
	changed, err := fingerprint(ctx, root, runner, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	if changed == base {
		t.Fatal("new mobile file did not change the fingerprint")
	}
	writeTestFile(t, filepath.Join(root, "mobile", "b.txt"), "nuevo2", 0o600)
	edited, err := fingerprint(ctx, root, runner, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	if edited == changed {
		t.Fatal("edited mobile content did not change the fingerprint")
	}
	listed = append(listed, "mobile/borrado.txt")
	missing, err := fingerprint(ctx, root, runner, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	if missing == edited {
		t.Fatal("missing listed file did not change the fingerprint")
	}
}

func setupBuildEnv(t *testing.T) (root string, runner *scriptRunner, compiles *int) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	root = t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "mobile", "node_modules"), 0o700); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(root, "mobile", "app.txt"), "app", 0o600)
	writeTestFile(t, filepath.Join(home, "jdk21", "bin", "java"), "", 0o700)
	if err := os.MkdirAll(filepath.Join(home, "Android", "Sdk"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("JAVA_HOME", filepath.Join(home, "jdk21"))
	t.Setenv("ANDROID_HOME", filepath.Join(home, "Android", "Sdk"))
	t.Setenv("ANDROID_SDK_ROOT", "")
	count := 0
	runner = &scriptRunner{}
	runner.runFn = func(_ context.Context, cmd Command) ([]byte, []byte, error) {
		switch {
		case cmd.Name == "git":
			return []byte("mobile/app.txt\x00"), nil, nil
		case cmd.Name == "node" && len(cmd.Args) > 0 && cmd.Args[0] == "-p":
			return []byte("22\n"), nil, nil
		case cmd.Name == "./gradlew":
			count++
			apk := filepath.Join(root, filepath.FromSlash(androidAPKSource))
			if err := os.MkdirAll(filepath.Dir(apk), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(apk, []byte("apk"), 0o600); err != nil {
				t.Fatal(err)
			}
			return nil, nil, nil
		}
		return nil, nil, nil
	}
	return root, runner, &count
}

func TestAPKCacheReuseAndRetention(t *testing.T) {
	root, runner, compiles := setupBuildEnv(t)
	ctx := context.Background()
	type built struct {
		res APKResult
		fp  string
	}
	var all []built
	for i := 0; i < 6; i++ {
		writeTestFile(t, filepath.Join(root, "mobile", "app.txt"), fmt.Sprintf("app-%d", i), 0o600)
		res, err := BuildAPK(ctx, root, runner)
		if err != nil {
			t.Fatal(err)
		}
		if res.Cached {
			t.Fatalf("build %d was cached", i)
		}
		if _, err := os.Stat(res.APK); err != nil {
			t.Fatal(err)
		}
		all = append(all, built{res: res, fp: res.Fingerprint})
	}
	if *compiles != 6 {
		t.Fatalf("compiled %d times, want 6", *compiles)
	}
	entries, err := os.ReadDir(filepath.Join(os.Getenv("HOME"), ".dory", "dev-cache", "apk"))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 5 {
		t.Fatalf("cache has %d files, want 5", len(entries))
	}
	if _, err := os.Stat(all[0].res.APK); !os.IsNotExist(err) {
		t.Fatalf("oldest APK survived: %v", err)
	}

	// Using a cached entry updates its mtime so it is kept ahead of another.
	old := time.Now().Add(-time.Hour)
	if err := os.Chtimes(all[1].res.APK, old, old); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(root, "mobile", "app.txt"), "app-1", 0o600)
	hit, err := BuildAPK(ctx, root, runner)
	if err != nil {
		t.Fatal(err)
	}
	if !hit.Cached || hit.Fingerprint != all[1].fp {
		t.Fatalf("expected cached hit for app-1, got %+v", hit)
	}
	if hit.APK != all[1].res.APK {
		t.Fatalf("APK path changed: %q != %q", hit.APK, all[1].res.APK)
	}
	if *compiles != 6 {
		t.Fatalf("cache hit compiled again: %d", *compiles)
	}
	writeTestFile(t, filepath.Join(root, "mobile", "app.txt"), "app-6", 0o600)
	if _, err := BuildAPK(ctx, root, runner); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(all[1].res.APK); err != nil {
		t.Fatalf("recently used APK was evicted: %v", err)
	}
	if _, err := os.Stat(all[2].res.APK); !os.IsNotExist(err) {
		t.Fatalf("second oldest APK survived: %v", err)
	}
}

func TestAPKFollowsAppKey(t *testing.T) {
	root, runner, compiles := setupBuildEnv(t)
	first, err := BuildAPK(context.Background(), root, runner)
	if err != nil {
		t.Fatal(err)
	}
	key, err := EnsureAppKey()
	if err != nil {
		t.Fatal(err)
	}
	if again, err := EnsureAppKey(); err != nil || again != key {
		t.Fatalf("the key changed: %v", err)
	}
	path, _ := appKeyPath()
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	second, err := BuildAPK(context.Background(), root, runner)
	if err != nil {
		t.Fatal(err)
	}
	if second.Fingerprint == first.Fingerprint || *compiles != 2 {
		t.Fatalf("a new key reused the old APK (%d builds)", *compiles)
	}
}

func TestAPKConcurrentSameFingerprintCompilesOnce(t *testing.T) {
	root, runner, compiles := setupBuildEnv(t)
	var mu sync.Mutex
	runner.runFn = func(_ context.Context, cmd Command) ([]byte, []byte, error) {
		switch {
		case cmd.Name == "git":
			return []byte("mobile/app.txt\x00"), nil, nil
		case cmd.Name == "node" && len(cmd.Args) > 0 && cmd.Args[0] == "-p":
			return []byte("22\n"), nil, nil
		case cmd.Name == "./gradlew":
			time.Sleep(150 * time.Millisecond)
			mu.Lock()
			*compiles++
			mu.Unlock()
			apk := filepath.Join(root, filepath.FromSlash(androidAPKSource))
			if err := os.MkdirAll(filepath.Dir(apk), 0o700); err != nil {
				t.Fatal(err)
			}
			return nil, nil, os.WriteFile(apk, []byte("apk"), 0o600)
		}
		return nil, nil, nil
	}
	var wg sync.WaitGroup
	results := make([]APKResult, 2)
	errs := make([]error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results[i], errs[i] = BuildAPK(context.Background(), root, runner)
		}(i)
	}
	wg.Wait()
	for i := range results {
		if errs[i] != nil {
			t.Fatalf("build %d: %v", i, errs[i])
		}
	}
	if *compiles != 1 {
		t.Fatalf("compiled %d times, want 1", *compiles)
	}
	if results[0].Fingerprint != results[1].Fingerprint {
		t.Fatal("concurrent builds used different fingerprints")
	}
	if results[0].Cached && results[1].Cached {
		t.Fatal("both concurrent builds reported cached")
	}
}

func TestBuildAPKErrorShowsLastLines(t *testing.T) {
	root, runner, _ := setupBuildEnv(t)
	runner.runFn = func(_ context.Context, cmd Command) ([]byte, []byte, error) {
		switch {
		case cmd.Name == "git":
			return []byte("mobile/app.txt\x00"), nil, nil
		case cmd.Name == "node":
			return []byte("22\n"), nil, nil
		case cmd.Name == "./gradlew":
			var lines []string
			for i := 0; i < 60; i++ {
				lines = append(lines, fmt.Sprintf("linea-%02d", i))
			}
			return nil, []byte(strings.Join(lines, "\n")), errors.New("falló gradle")
		}
		return nil, nil, nil
	}
	_, err := BuildAPK(context.Background(), root, runner)
	if err == nil {
		t.Fatal("build did not fail")
	}
	msg := err.Error()
	if !strings.Contains(msg, "linea-59") || !strings.Contains(msg, "linea-20") {
		t.Fatalf("missing tail output: %s", msg)
	}
	if strings.Contains(msg, "linea-19") {
		t.Fatalf("showed more than the last 40 lines: %s", msg)
	}
}

func TestAVDReservationsSlotsPreserveAndStale(t *testing.T) {
	threads := t.TempDir()
	makeLive := func(id, wt string) string {
		dir := filepath.Join(threads, id)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		lock, ok, err := acquireLock(dir)
		if err != nil || !ok {
			t.Fatalf("lock %s: ok=%v err=%v", id, ok, err)
		}
		t.Cleanup(func() { releaseLock(lock) })
		if err := SaveInstance(dir, Instance{ID: id, Worktree: wt, DataDir: dir, SupervisorPID: os.Getpid()}); err != nil {
			t.Fatal(err)
		}
		return dir
	}
	makeLive("inst-one", "/wt/uno")
	makeLive("inst-two", "/wt/dos")

	runner := &scriptRunner{}
	base := func(id, wt string) *androidEnv {
		return &androidEnv{
			ThreadsDir: threads, InstanceID: id, Worktree: wt,
			SupervisorPID: os.Getpid(), Runner: runner,
			StopWait: 20 * time.Millisecond, PollInterval: time.Millisecond,
			Sleep: func(time.Duration) {},
		}
	}
	a1, a2 := base("inst-one", "/wt/uno"), base("inst-two", "/wt/dos")
	r1, newly1, err := a1.reserveAVD(context.Background())
	if err != nil || !newly1 || r1.AVD != AVDOne {
		t.Fatalf("first reserve = %+v newly=%v err=%v", r1, newly1, err)
	}
	again, newly, err := a1.reserveAVD(context.Background())
	if err != nil || newly || again.AVD != r1.AVD || again.Serial != r1.Serial {
		t.Fatalf("existing reservation not preserved: %+v newly=%v err=%v", again, newly, err)
	}
	r2, newly2, err := a2.reserveAVD(context.Background())
	if err != nil || !newly2 || r2.AVD != AVDTwo {
		t.Fatalf("second reserve = %+v newly=%v err=%v", r2, newly2, err)
	}
	r3, _, err := base("inst-three", "/wt/tres").reserveAVD(context.Background())
	if err == nil {
		t.Fatalf("third reserve succeeded with %+v", r3)
	}
	if !strings.Contains(err.Error(), "Los dos emuladores están ocupados por") ||
		!strings.Contains(err.Error(), "/wt/uno") || !strings.Contains(err.Error(), "/wt/dos") {
		t.Fatalf("unexpected occupied error: %v", err)
	}

	// Killing the supervisor of one reservation releases it for a new instance.
	if err := os.Remove(filepath.Join(threads, "inst-one", "lock")); err != nil {
		t.Fatal(err)
	}
	// Remove the live lock by releasing the held lock file: use a fresh temp
	// folder is not possible once acquired, so simulate death by unlinking the
	// instance's lock file and creating another one without holding it.
	if err := os.WriteFile(filepath.Join(threads, "inst-one", "lock"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	a3 := base("inst-three", "/wt/tres")
	r3, newly3, err := a3.reserveAVD(context.Background())
	if err != nil || !newly3 || r3.AVD != AVDOne {
		t.Fatalf("stale reservation was not released: %+v newly=%v err=%v", r3, newly3, err)
	}
	res, err := loadAVDReservations(threads)
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 || res[AVDOne].InstanceID != "inst-three" || res[AVDTwo].InstanceID != "inst-two" {
		t.Fatalf("unexpected reservations: %+v", res)
	}
}

func TestAVDManagerRejectsXiaomiAndSetsRam(t *testing.T) {
	runner := &scriptRunner{}
	a := &androidEnv{Runner: runner, Worktree: t.TempDir()}
	if err := a.ensureAVD(context.Background(), devicesToolsForTest(t), "Xiaomi_14T_Pro"); err == nil {
		t.Fatal("Xiaomi_14T_Pro was accepted")
	}
	if len(runner.runsCopy()) != 0 {
		t.Fatalf("rejected AVD ran commands: %+v", runner.runsCopy())
	}
	if err := a.ensureAVD(context.Background(), devicesToolsForTest(t), "otro_avd"); err == nil {
		t.Fatal("unknown AVD was accepted")
	}
	home := t.TempDir()
	a.Home = home
	a.Env = []string{"HOME=" + home, "ANDROID_HOME=" + filepath.Join(home, "sdk"), "PATH=" + os.Getenv("PATH")}
	cfg := filepath.Join(home, ".android", "avd", "dory_dev_1.avd", "config.ini")
	writeTestFile(t, cfg, "avd.ini.displayname=dory\nhw.ramSize=2048\n", 0o600)
	runner2 := &scriptRunner{runFn: func(_ context.Context, cmd Command) ([]byte, []byte, error) {
		if strings.HasSuffix(cmd.Name, "emulator") {
			return []byte(""), nil, nil
		}
		if strings.Contains(cmd.Name, "avdmanager") {
			if cmd.Stdin == nil {
				t.Error("avdmanager did not receive stdin")
			} else {
				data, _ := io.ReadAll(cmd.Stdin)
				if strings.TrimSpace(string(data)) != "no" {
					t.Errorf("avdmanager stdin = %q, want no", data)
				}
			}
			return nil, nil, nil
		}
		return nil, nil, nil
	}}
	a.Runner = runner2
	sdk := filepath.Join(home, "sdk")
	writeTestFile(t, filepath.Join(sdk, "cmdline-tools", "latest", "bin", "avdmanager"), "", 0o700)
	tools := devicesToolsForTest(t)
	tools.SDK = sdk
	if err := a.ensureAVD(context.Background(), tools, AVDOne); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "hw.ramSize=3072") || strings.Contains(string(data), "hw.ramSize=2048") {
		t.Fatalf("config.ini not updated:\n%s", data)
	}
}

func devicesToolsForTest(t *testing.T) devices.Tools {
	t.Helper()
	return devices.Tools{ADB: "adb", Emulator: "emulator"}
}

func TestMemoryInsufficientReleasesReservation(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "mobile", "node_modules", ".keep"), "", 0o600)
	writeTestFile(t, filepath.Join(root, "mobile", "app.txt"), "app", 0o600)
	sdk := writeFakeSDK(t, home)
	runner := newAndroidTestRunner(t, root, home)
	s := newReadyAndroidSupervisor(t, root, runner)
	kvm := writeFileTemp(t, "kvm", "")
	mem := writeFileTemp(t, "meminfo", "MemTotal: 10000000 kB\nMemAvailable: 2097152 kB\n")
	s.KVM, s.MemInfo = kvm, mem
	t.Setenv("ANDROID_HOME", sdk)
	if _, err := s.AndroidInstall(context.Background()); err == nil || !strings.Contains(err.Error(), "memoria insuficiente") ||
		!strings.Contains(err.Error(), "2.0 GB") || !strings.Contains(err.Error(), "5 GB") {
		t.Fatalf("unexpected memory error: %v", err)
	}
	res, err := loadAVDReservations(filepath.Join(home, ".dory", "dev-threads"))
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 0 {
		t.Fatalf("reservation was not released: %+v", res)
	}
	for _, cmd := range runner.startsCopy() {
		if strings.Contains(cmd.Name, "emulator") {
			t.Fatalf("emulator started with low memory: %+v", cmd)
		}
	}
}

func writeFileTemp(t *testing.T, name, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func writeFakeSDK(t *testing.T, home string) string {
	t.Helper()
	sdk := filepath.Join(home, "Android", "Sdk")
	writeTestFile(t, filepath.Join(sdk, "platform-tools", "adb"), "", 0o700)
	writeTestFile(t, filepath.Join(sdk, "emulator", "emulator"), "", 0o700)
	writeTestFile(t, filepath.Join(sdk, "cmdline-tools", "latest", "bin", "avdmanager"), "", 0o700)
	writeTestFile(t, filepath.Join(sdk, "cmdline-tools", "latest", "bin", "sdkmanager"), "", 0o700)
	if err := os.MkdirAll(filepath.Join(sdk, "system-images", "android-36", "google_apis", "x86_64"), 0o700); err != nil {
		t.Fatal(err)
	}
	return sdk
}

type androidFakeState struct {
	mu       sync.Mutex
	running  bool
	killed   bool
	avdName  string
	override string
	pidOut   string
	logcat   string
}

func newAndroidTestRunner(t *testing.T, root, home string) *scriptRunner {
	t.Helper()
	state := &androidFakeState{avdName: AVDOne}
	runner := &scriptRunner{}
	runner.runFn = func(_ context.Context, cmd Command) ([]byte, []byte, error) {
		base := filepath.Base(cmd.Name)
		switch {
		case cmd.Name == "git":
			return []byte("mobile/app.txt\x00"), nil, nil
		case base == "node" && len(cmd.Args) > 0 && cmd.Args[0] == "-p":
			return []byte("22\n"), nil, nil
		case cmd.Name == "./gradlew":
			apk := filepath.Join(root, filepath.FromSlash(androidAPKSource))
			writeTestFile(t, apk, "apk", 0o600)
			return nil, nil, nil
		case base == "emulator" && len(cmd.Args) > 0 && cmd.Args[0] == "-list-avds":
			state.mu.Lock()
			defer state.mu.Unlock()
			if state.running {
				return []byte(state.avdName + "\n"), nil, nil
			}
			return nil, nil, nil
		case base == "avdmanager":
			return nil, nil, nil
		case base == "adb":
			if len(cmd.Args) < 2 || cmd.Args[0] != "-s" {
				t.Errorf("adb without -s: %+v", cmd.Args)
				return nil, nil, errors.New("adb sin serie")
			}
			rest := cmd.Args[2:]
			state.mu.Lock()
			defer state.mu.Unlock()
			switch {
			case len(rest) >= 3 && rest[0] == "emu" && rest[1] == "avd" && rest[2] == "name":
				if state.killed {
					return nil, nil, errors.New("offline")
				}
				if state.override != "" {
					return []byte(state.override + "\nOK\n"), nil, nil
				}
				if !state.running {
					return nil, nil, errors.New("device offline")
				}
				return []byte(state.avdName + "\nOK\n"), nil, nil
			case len(rest) >= 2 && rest[0] == "emu" && rest[1] == "kill":
				state.killed = true
				return []byte("OK\n"), nil, nil
			case len(rest) >= 3 && rest[0] == "shell" && rest[1] == "getprop" && rest[2] == "sys.boot_completed":
				return []byte("1\n"), nil, nil
			case len(rest) >= 1 && rest[0] == "install":
				return []byte("Success\n"), nil, nil
			case len(rest) >= 5 && rest[0] == "shell" && rest[1] == "am" && rest[2] == "start":
				return []byte("Starting\n"), nil, nil
			case len(rest) >= 3 && rest[0] == "shell" && rest[1] == "pidof":
				if state.pidOut == "" {
					return nil, nil, errors.New("exit status 1")
				}
				return []byte(state.pidOut + "\n"), nil, nil
			case len(rest) >= 1 && rest[0] == "logcat":
				return []byte(state.logcat), nil, nil
			}
			return nil, nil, nil
		}
		return nil, nil, nil
	}
	runner.startFn = func(cmd Command, stdout, stderr io.Writer) (Child, error) {
		if strings.HasSuffix(cmd.Name, "emulator") {
			fmt.Fprintln(stdout, "emulador listo")
			state.mu.Lock()
			state.running = true
			state.avdName = cmd.Args[1]
			state.mu.Unlock()
			return newFakeChild(200001), nil
		}
		return newFakeChild(300001), nil
	}
	runner.testState = state
	return runner
}

func newReadyAndroidSupervisor(t *testing.T, root string, runner *scriptRunner) *Supervisor {
	t.Helper()
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	threads := filepath.Join(home, ".dory", "dev-threads")
	id := InstanceID(root)
	dir := filepath.Join(threads, id)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	lock, ok, err := acquireLock(dir)
	if err != nil || !ok {
		t.Fatalf("lock: ok=%v err=%v", ok, err)
	}
	t.Cleanup(func() { releaseLock(lock) })
	if err := SaveInstance(dir, Instance{
		ID: id, Worktree: root, DataDir: dir, Status: StatusReady,
		Android: true, SupervisorPID: os.Getpid(), CorePort: 19000, WebPort: 19001, MeshPort: 19002,
	}); err != nil {
		t.Fatal(err)
	}
	return &Supervisor{
		Worktree: root, Root: root, ID: id, DataDir: dir, ThreadsDir: threads,
		Branch: "test", Runner: runner, Now: time.Now,
		ReadyTimeout: 2 * time.Second, StopTimeout: 300 * time.Millisecond,
		PollInterval: 10 * time.Millisecond, LogMaxBytes: 1 << 20,
	}
}

func newAndroidInstallFixture(t *testing.T) (*Supervisor, *scriptRunner) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "mobile", "node_modules", ".keep"), "", 0o600)
	writeTestFile(t, filepath.Join(root, "mobile", "app.txt"), "app", 0o600)
	sdk := writeFakeSDK(t, home)
	t.Setenv("ANDROID_HOME", sdk)
	runner := newAndroidTestRunner(t, root, home)
	s := newReadyAndroidSupervisor(t, root, runner)
	s.KVM = writeFileTemp(t, "kvm", "")
	s.MemInfo = writeFileTemp(t, "meminfo", "MemAvailable: 8000000 kB\n")
	return s, runner
}

func setAndroidCore(t *testing.T, s *Supervisor, port int, token string) {
	t.Helper()
	inst, err := LoadInstance(s.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	inst.CorePort = port
	if err := SaveInstance(s.DataDir, inst); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(s.DataDir, "control.token"), token+"\n", 0o600)
}

func startPairCodeServer(t *testing.T, s *Supervisor, token string, status int, body string, onRequest func(*http.Request)) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if onRequest != nil {
			onRequest(r)
		}
		w.WriteHeader(status)
		fmt.Fprint(w, body)
	}))
	t.Cleanup(server.Close)
	u, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}
	setAndroidCore(t, s, port, token)
	return server
}

func TestAndroidInstallLogsAndStop(t *testing.T) {
	s, runner := newAndroidInstallFixture(t)
	startPairCodeServer(t, s, "control-token", http.StatusOK, `{"code":"1234-5678"}`, nil)

	res, err := s.AndroidInstall(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if res.Package != "net.dorlab.dory.dev" || res.AVD != AVDOne || !strings.HasPrefix(res.Serial, "emulator-") {
		t.Fatalf("unexpected install result: %+v", res)
	}
	var emulatorStart *Command
	for _, cmd := range runner.startsCopy() {
		if strings.HasSuffix(cmd.Name, "emulator") {
			c := cmd
			emulatorStart = &c
		}
	}
	if emulatorStart == nil {
		t.Fatal("emulator was not started")
	}
	args := strings.Join(emulatorStart.Args, " ")
	for _, want := range []string{"-avd " + AVDOne, "-port ", "-no-window", "-no-audio", "-no-boot-anim", "-no-snapshot-save", "-memory 3072"} {
		if !strings.Contains(args, want) {
			t.Errorf("emulator args missing %q: %s", want, args)
		}
	}
	if !containsEnv(emulatorStart.Env, "DORY_DEV_INSTANCE="+s.DataDir) {
		t.Errorf("emulator env missing instance mark: %+v", emulatorStart.Env)
	}
	if _, err := os.Stat(filepath.Join(s.DataDir, "logs", "emulator.log")); err != nil {
		t.Fatalf("emulator log missing: %v", err)
	}
	foundInstall, foundStart := false, false
	for _, cmd := range runner.runsCopy() {
		if filepath.Base(cmd.Name) == "adb" {
			if len(cmd.Args) < 2 || cmd.Args[0] != "-s" {
				t.Fatalf("adb without -s: %+v", cmd.Args)
			}
		}
		joined := strings.Join(cmd.Args, " ")
		if strings.Contains(joined, "install -r") {
			foundInstall = true
		}
		if strings.Contains(joined, "shell am start -a android.intent.action.VIEW -n net.dorlab.dory.dev/net.dorlab.dory.MainActivity") {
			foundStart = true
		}
	}
	if !foundInstall || !foundStart {
		t.Fatalf("install=%v start=%v runs=%+v", foundInstall, foundStart, runner.runsCopy())
	}
	starts := runner.startsCopy()
	if len(starts) != 1 || !strings.HasSuffix(starts[0].Name, "emulator") {
		t.Fatalf("unexpected started commands: %+v", starts)
	}

	// Logs android filters logcat by time, grep and lines.
	state := runner.testState
	state.mu.Lock()
	state.pidOut = "4321"
	state.logcat = "12-24 11:40:00.000  4321  4321 I Tag: viejo\n" +
		"12-24 11:59:00.000  4321  4321 E Tag: nuevo error\n" +
		"12-24 11:59:30.000  4321  4321 E Tag: nuevo aviso\n"
	state.mu.Unlock()
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	var out bytes.Buffer
	if err := s.AndroidLogs(context.Background(), LogOptions{Since: 5 * time.Minute, Grep: "nuevo", Lines: 1}, &out, now); err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(out.String()) != "12-24 11:59:30.000  4321  4321 E Tag: nuevo aviso" {
		t.Fatalf("unexpected filtered logcat: %q", out.String())
	}
	for _, cmd := range runner.runsCopy() {
		if filepath.Base(cmd.Name) == "adb" && strings.Contains(strings.Join(cmd.Args, " "), "logcat") {
			want := "-s " + res.Serial + " logcat -d -v threadtime --pid=4321"
			if got := strings.Join(cmd.Args, " "); got != want {
				t.Fatalf("logcat args = %q, want %q", got, want)
			}
		}
	}
	state.mu.Lock()
	state.pidOut = ""
	state.mu.Unlock()
	if err := s.AndroidLogs(context.Background(), LogOptions{}, io.Discard, now); err == nil ||
		!strings.Contains(err.Error(), "no está en marcha") {
		t.Fatalf("missing app error = %v", err)
	}

	// Stop does not kill an emulator that answers another AVD.
	state.mu.Lock()
	state.override = "otro_avd"
	state.mu.Unlock()
	before := len(runner.runsCopy())
	if err := s.stopAndroidReserved(context.Background()); err != nil {
		t.Fatal(err)
	}
	for _, cmd := range runner.runsCopy()[before:] {
		if filepath.Base(cmd.Name) == "adb" && strings.Contains(strings.Join(cmd.Args, " "), "emu kill") {
			t.Fatalf("stop killed a foreign emulator: %+v", cmd.Args)
		}
	}
	// Reserve again and stop our own emulator.
	state.mu.Lock()
	state.override = ""
	state.killed = false
	state.running = true
	state.avdName = AVDOne
	state.mu.Unlock()
	if _, _, err := newAndroidEnv(s).reserveAVD(context.Background()); err != nil {
		t.Fatal(err)
	}
	before = len(runner.runsCopy())
	if err := s.stopAndroidReserved(context.Background()); err != nil {
		t.Fatal(err)
	}
	killed := false
	for _, cmd := range runner.runsCopy()[before:] {
		if filepath.Base(cmd.Name) == "adb" {
			if len(cmd.Args) < 2 || cmd.Args[0] != "-s" {
				t.Fatalf("adb without -s: %+v", cmd.Args)
			}
			if strings.Contains(strings.Join(cmd.Args, " "), "emu kill") {
				killed = true
			}
		}
	}
	if !killed {
		t.Fatal("stop did not kill its own emulator")
	}
	if res, _ := loadAVDReservations(s.ThreadsDir); len(res) != 0 {
		t.Fatalf("reservation not released: %+v", res)
	}

	// Stop without reservation makes no adb call at all.
	before = len(runner.runsCopy())
	if err := s.stopAndroidReserved(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(runner.runsCopy()) != before {
		t.Fatalf("stop without reservation called commands: %+v", runner.runsCopy()[before:])
	}
}

func TestAndroidInstallPairsWithCode(t *testing.T) {
	s, runner := newAndroidInstallFixture(t)
	const controlToken = "token-de-control"
	const pairCode = "1234-5678"
	var mu sync.Mutex
	var events []string
	var gotMethod, gotPath, gotAuth, gotBody string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		events = append(events, "code")
		gotMethod, gotPath, gotAuth, gotBody = r.Method, r.URL.Path, r.Header.Get("Authorization"), string(body)
		mu.Unlock()
		fmt.Fprintf(w, `{"code":%q}`, pairCode)
	}))
	t.Cleanup(server.Close)
	u, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}
	setAndroidCore(t, s, port, controlToken)
	baseRun := runner.runFn
	runner.runFn = func(ctx context.Context, cmd Command) ([]byte, []byte, error) {
		if filepath.Base(cmd.Name) == "adb" {
			joined := strings.Join(cmd.Args, " ")
			event := ""
			if strings.Contains(joined, " install -r ") {
				event = "install"
			}
			if strings.Contains(joined, " shell am start ") {
				event = "open"
			}
			if event != "" {
				mu.Lock()
				events = append(events, event)
				mu.Unlock()
			}
		}
		return baseRun(ctx, cmd)
	}
	res, err := s.AndroidInstall(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(fmt.Sprint(res), pairCode) {
		t.Fatalf("install result leaks the code: %+v", res)
	}
	mu.Lock()
	order := strings.Join(events, ",")
	method, path, auth, body := gotMethod, gotPath, gotAuth, gotBody
	mu.Unlock()
	if order != "install,code,open" {
		t.Fatalf("order = %s, want install,code,open", order)
	}
	if method != http.MethodPost || path != "/api/mesh/pair/code" || auth != "Bearer "+controlToken || body != "{}" {
		t.Fatalf("pair code request = %s %s auth=%q body=%q", method, path, auth, body)
	}
	var openArgs []string
	for _, cmd := range runner.runsCopy() {
		if filepath.Base(cmd.Name) == "adb" && strings.Contains(strings.Join(cmd.Args, " "), "shell am start") {
			openArgs = append([]string(nil), cmd.Args...)
		}
	}
	want := []string{
		"-s", res.Serial, "shell", "am", "start", "-a", "android.intent.action.VIEW",
		"-n", androidActivity, "-d", "'dorydev://pair?address=10.0.2.2:19002&code=" + pairCode + "'",
	}
	if strings.Join(openArgs, "\x00") != strings.Join(want, "\x00") {
		t.Fatalf("open args = %q, want %q", openArgs, want)
	}
}

func TestAndroidInstallHidesPairCodeOnErrors(t *testing.T) {
	const pairCode = "1234-5678"
	cases := []struct {
		name string
		run  func() ([]byte, []byte, error)
	}{
		{
			name: "adb failure",
			run: func() ([]byte, []byte, error) {
				return []byte("Starting " + pairCode + "\n"),
					[]byte("dorydev://pair?address=10.0.2.2:19002&code=" + pairCode),
					errors.New("exit status 1")
			},
		},
		{
			name: "Error with status zero",
			run: func() ([]byte, []byte, error) {
				return []byte("Starting: Intent { dat=dorydev://pair?address=10.0.2.2:19002&code=" + pairCode + " }\nError: Activity not started\n"), nil, nil
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s, runner := newAndroidInstallFixture(t)
			startPairCodeServer(t, s, "control-token", http.StatusOK, `{"code":"`+pairCode+`"}`, nil)
			baseRun := runner.runFn
			runner.runFn = func(ctx context.Context, cmd Command) ([]byte, []byte, error) {
				if filepath.Base(cmd.Name) == "adb" && strings.Contains(strings.Join(cmd.Args, " "), "shell am start") {
					return tc.run()
				}
				return baseRun(ctx, cmd)
			}
			_, err := s.AndroidInstall(context.Background())
			if err == nil {
				t.Fatal("install did not fail")
			}
			if strings.Contains(err.Error(), pairCode) || strings.Contains(err.Error(), "dorydev://pair") {
				t.Fatalf("error leaks the link or code: %v", err)
			}
			if !strings.Contains(err.Error(), "no se pudo abrir la app") {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}

func TestAndroidInstallRejectsBadPairCodeResponse(t *testing.T) {
	cases := []struct {
		name   string
		status int
		body   string
		secret string
	}{
		{name: "invalid format", status: http.StatusOK, body: `{"code":"1234-567"}`, secret: "1234-567"},
		{name: "server error", status: http.StatusInternalServerError, body: `{"code":"8765-4321"}`, secret: "8765-4321"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s, runner := newAndroidInstallFixture(t)
			startPairCodeServer(t, s, "control-token", tc.status, tc.body, nil)
			_, err := s.AndroidInstall(context.Background())
			if err == nil || !strings.Contains(err.Error(), "código de emparejamiento") {
				t.Fatalf("unexpected error: %v", err)
			}
			if strings.Contains(err.Error(), tc.secret) {
				t.Fatalf("error leaks the code: %v", err)
			}
			for _, cmd := range runner.runsCopy() {
				if filepath.Base(cmd.Name) == "adb" && strings.Contains(strings.Join(cmd.Args, " "), "shell am start") {
					t.Fatalf("app was opened after a bad code: %+v", cmd.Args)
				}
			}
		})
	}
}

func TestAndroidInstallRequiresMeshPort(t *testing.T) {
	s, _ := newAndroidInstallFixture(t)
	inst, err := LoadInstance(s.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	inst.MeshPort = 0
	if err := SaveInstance(s.DataDir, inst); err != nil {
		t.Fatal(err)
	}
	_, err = s.AndroidInstall(context.Background())
	if err == nil || !strings.Contains(err.Error(), "malla") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestAndroidLogsHidesSecrets(t *testing.T) {
	s, runner := newAndroidInstallFixture(t)
	startPairCodeServer(t, s, "control-secret", http.StatusOK, `{"code":"1234-5678"}`, nil)
	if _, err := s.AndroidInstall(context.Background()); err != nil {
		t.Fatal(err)
	}
	state := runner.testState
	state.mu.Lock()
	state.pidOut = "4321"
	state.logcat = strings.Join([]string{
		`12-24 11:59:00.000  4321  4321 I Capacitor: {"token":"tok-plano","pin":"pin-plano\/con+barra=","code":"1234-5678"}`,
		`12-24 11:59:01.000  4321  4321 I Capacitor: {\"token\":\"tok-escapado\",\"pin\":\"pin-escapado\",\"code\":\"12345678\"}`,
		`12-24 11:59:02.000  4321  4321 I Dory: am start -d 'dorydev://pair?address=10.0.2.2:19002&code=1234-5678'`,
		`12-24 11:59:03.000  4321  4321 I Dory: Authorization: Bearer secreto-bearer`,
		`12-24 11:59:04.000  4321  4321 E Dory: {"code":"permission","message":"falta permiso"}`,
	}, "\n")
	state.mu.Unlock()
	var out bytes.Buffer
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)
	if err := s.AndroidLogs(context.Background(), LogOptions{}, &out, now); err != nil {
		t.Fatal(err)
	}
	got := out.String()
	for _, secret := range []string{
		"tok-plano", "pin-plano", "con+barra", "1234-5678",
		"tok-escapado", "pin-escapado", "12345678",
		"10.0.2.2:19002&code", "secreto-bearer",
	} {
		if strings.Contains(got, secret) {
			t.Fatalf("logs leak %q:\n%s", secret, got)
		}
	}
	if !strings.Contains(got, "[oculto]") {
		t.Fatalf("logs were not redacted:\n%s", got)
	}
	if !strings.Contains(got, `"code":"permission"`) {
		t.Fatalf("useful code was redacted:\n%s", got)
	}
	out.Reset()
	if err := s.AndroidLogs(context.Background(), LogOptions{Grep: "1234-5678"}, &out, now); err != nil {
		t.Fatal(err)
	}
	if out.Len() != 0 {
		t.Fatalf("grep matched a hidden code: %s", out.String())
	}
}

func TestPreflightMissingToolsMessages(t *testing.T) {
	setup := func(t *testing.T) (home, sdk string) {
		home = t.TempDir()
		t.Setenv("HOME", home)
		t.Setenv("ANDROID_HOME", "")
		t.Setenv("ANDROID_SDK_ROOT", "")
		sdk = writeFakeSDK(t, home)
		return home, sdk
	}
	t.Run("emulator", func(t *testing.T) {
		home, sdk := setup(t)
		if err := os.Remove(filepath.Join(sdk, "emulator", "emulator")); err != nil {
			t.Fatal(err)
		}
		t.Setenv("PATH", filepath.Join(home, "empty"))
		a := &androidEnv{Home: home, Env: os.Environ(), KVM: writeFileTemp(t, "kvm", "")}
		_, err := a.preflight()
		if err == nil || !strings.Contains(err.Error(), "paquete emulator") || !strings.Contains(err.Error(), `"emulator"`) {
			t.Fatalf("emulator message = %v", err)
		}
	})
	t.Run("image", func(t *testing.T) {
		home, sdk := setup(t)
		if err := os.RemoveAll(filepath.Join(sdk, "system-images")); err != nil {
			t.Fatal(err)
		}
		a := &androidEnv{Home: home, Env: os.Environ(), KVM: writeFileTemp(t, "kvm", "")}
		_, err := a.preflight()
		if err == nil || !strings.Contains(err.Error(), "system-images;android-36;google_apis;x86_64") ||
			!strings.Contains(err.Error(), "sdkmanager") {
			t.Fatalf("image message = %v", err)
		}
	})
	t.Run("kvm", func(t *testing.T) {
		home, _ := setup(t)
		a := &androidEnv{Home: home, Env: os.Environ(), KVM: filepath.Join(t.TempDir(), "missing-kvm")}
		_, err := a.preflight()
		if err == nil || !strings.Contains(err.Error(), "sudo usermod -aG kvm $USER") ||
			!strings.Contains(err.Error(), "iniciar sesión") {
			t.Fatalf("kvm message = %v", err)
		}
	})
}

type runTestChildren struct {
	mu       sync.Mutex
	core     *fakeChild
	web      *fakeChild
	webBuild *fakeChild
}

func newRunTestRunner(t *testing.T) (*scriptRunner, *runTestChildren) {
	t.Helper()
	children := &runTestChildren{}
	runner := &scriptRunner{}
	runner.runFn = func(ctx context.Context, cmd Command) ([]byte, []byte, error) {
		switch {
		case cmd.Name == "git":
			return []byte("test\n"), nil, nil
		case cmd.Name == "go":
			for i, arg := range cmd.Args {
				if arg == "-o" && i+1 < len(cmd.Args) {
					out := cmd.Args[i+1]
					if err := os.MkdirAll(filepath.Dir(out), 0o700); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(out, []byte("bin"), 0o700); err != nil {
						t.Fatal(err)
					}
				}
			}
			return nil, nil, nil
		case strings.HasSuffix(cmd.Name, filepath.Join("bin", "dory")) && len(cmd.Args) > 0 && cmd.Args[0] == "user":
			return []byte("user\n"), nil, nil
		case strings.HasSuffix(cmd.Name, filepath.Join("bin", "dory")) && len(cmd.Args) > 0 && cmd.Args[0] == "token":
			return []byte("tok\n"), nil, nil
		}
		return nil, nil, nil
	}
	runner.startFn = func(cmd Command, stdout, stderr io.Writer) (Child, error) {
		children.mu.Lock()
		defer children.mu.Unlock()
		if strings.Contains(cmd.Name, "vite") && strings.Contains(strings.Join(cmd.Args, " "), "build") {
			children.webBuild = newFakeChild(400003)
			fmt.Fprintln(stdout, "web-build listo")
			return children.webBuild, nil
		}
		if strings.Contains(cmd.Name, "vite") {
			children.web = newFakeChild(400002)
			fmt.Fprintln(stdout, "vite listo")
			return children.web, nil
		}
		children.core = newFakeChild(400001)
		fmt.Fprintln(stdout, "núcleo listo")
		return children.core, nil
	}
	return runner, children
}

func newRunTestSupervisor(t *testing.T, runner *scriptRunner) *Supervisor {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "web", "node_modules"), 0o700); err != nil {
		t.Fatal(err)
	}
	s, err := NewSupervisor(root)
	if err != nil {
		t.Fatal(err)
	}
	s.Runner = runner
	s.Check = func(context.Context, Instance) bool { return true }
	s.ReadyTimeout = 2 * time.Second
	s.StopTimeout = 300 * time.Millisecond
	s.PollInterval = 10 * time.Millisecond
	s.LogMaxBytes = 1 << 20
	return s
}

func TestRunServesPhone(t *testing.T) {
	runner, children := newRunTestRunner(t)
	s := newRunTestSupervisor(t, runner)
	stop := make(chan struct{})
	s.stop = stop
	done := make(chan int, 1)
	go func() { done <- s.Run() }()
	inst := waitStatus(t, s, StatusReady)
	starts := runner.startsCopy()
	if len(starts) != 3 {
		t.Fatalf("started %d children, want 3", len(starts))
	}
	if inst.Android || inst.MeshPort == 0 || strings.Contains(string(mustInstanceJSON(t, s)), `"android"`) {
		t.Fatalf("unexpected android fields: %+v", inst)
	}
	key, err := appKeyPath()
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"DORY_MESH_PORT=" + fmt.Sprint(inst.MeshPort), "DORY_WEB_DIR=" + filepath.Join(s.DataDir, "web"), "DORY_DEV_APP_KEY_FILE=" + key} {
		if !containsEnv(starts[0].Env, want) {
			t.Fatalf("core env missing %s: %+v", want, starts[0].Env)
		}
	}
	if st, err := os.Stat(key); err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("app key = %v, %v", st, err)
	}
	// Ready must not wait for the build of the phone.
	for _, cmd := range runner.runsCopy() {
		if strings.Contains(cmd.Name, "vite") {
			t.Fatalf("plain run started a vite command: %+v", cmd)
		}
	}
	close(stop)
	if code := waitRun(t, done); code != 0 {
		t.Fatalf("Run returned %d", code)
	}
	_ = children
}

func TestRunAndroidAndWebBuildChild(t *testing.T) {
	runner, children := newRunTestRunner(t)
	s := newRunTestSupervisor(t, runner)
	s.Android = true
	stop := make(chan struct{})
	s.stop = stop
	done := make(chan int, 1)
	go func() { done <- s.Run() }()
	inst := waitStatus(t, s, StatusReady)
	if !inst.Android || inst.MeshPort == 0 || IsReservedPort(inst.MeshPort) ||
		inst.MeshPort == inst.CorePort || inst.MeshPort == inst.WebPort {
		t.Fatalf("bad android instance: %+v", inst)
	}
	if !strings.Contains(string(mustInstanceJSON(t, s)), `"android":true`) {
		t.Fatal("instance.json missing android:true")
	}
	starts := runner.startsCopy()
	if len(starts) != 3 {
		t.Fatalf("started %d children, want 3: %+v", len(starts), starts)
	}
	core, web, build := starts[0], starts[1], starts[2]
	if !containsEnv(core.Env, "DORY_MESH_PORT="+fmt.Sprint(inst.MeshPort)) ||
		!containsEnv(core.Env, "DORY_WEB_DIR="+filepath.Join(s.DataDir, "web")) {
		t.Fatalf("core env missing mesh/web dir: %+v", core.Env)
	}
	if !containsEnv(web.Env, "DORY_DEV_API=http://127.0.0.1:"+fmt.Sprint(inst.CorePort)) {
		t.Fatalf("web env changed: %+v", web.Env)
	}
	if !containsEnv(build.Env, "DORY_DEV_INSTANCE="+s.DataDir) {
		t.Fatalf("web-build env missing instance mark: %+v", build.Env)
	}
	buildArgs := strings.Join(build.Args, " ")
	if !strings.Contains(buildArgs, "build --watch") || !strings.Contains(buildArgs, "--outDir "+filepath.Join(s.DataDir, "web")) {
		t.Fatalf("unexpected web-build args: %q", buildArgs)
	}
	buildOnce := false
	for _, cmd := range runner.runsCopy() {
		if strings.Contains(cmd.Name, "vite") {
			args := strings.Join(cmd.Args, " ")
			want := "build --outDir " + filepath.Join(s.DataDir, "web") + " --emptyOutDir"
			if args != want {
				t.Fatalf("vite build args = %q, want %q", args, want)
			}
			buildOnce = true
		}
	}
	if !buildOnce {
		t.Fatal("initial vite build was not run")
	}
	close(stop)
	if code := waitRun(t, done); code != 0 {
		t.Fatalf("Run returned %d", code)
	}
	if signals := children.webBuild.signalList(); len(signals) == 0 || signals[0] != syscall.SIGTERM {
		t.Fatalf("web-build signals = %v", signals)
	}
	stopped, err := LoadInstance(s.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	if stopped.Status != StatusStopped || stopped.WebBuildPID != 0 {
		t.Fatalf("stopped instance = %+v", stopped)
	}
}

func TestRunAndroidWebBuildDies(t *testing.T) {
	runner, children := newRunTestRunner(t)
	s := newRunTestSupervisor(t, runner)
	s.Android = true
	stop := make(chan struct{})
	s.stop = stop
	done := make(chan int, 1)
	go func() { done <- s.Run() }()
	waitStatus(t, s, StatusReady)
	children.webBuild.crash(errors.New("build roto"))
	if code := waitRun(t, done); code != 1 {
		t.Fatalf("Run returned %d, want 1", code)
	}
	inst, err := LoadInstance(s.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	if inst.Status != StatusFailed || !strings.Contains(inst.Error, "web-build") {
		t.Fatalf("instance after web-build death: %+v", inst)
	}
	close(stop)
}

func mustInstanceJSON(t *testing.T, s *Supervisor) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(s.DataDir, "instance.json"))
	if err != nil {
		t.Fatal(err)
	}
	var raw map[string]any
	if err := json.Unmarshal(data, &raw); err != nil {
		t.Fatal(err)
	}
	return data
}
