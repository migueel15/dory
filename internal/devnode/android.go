//go:build linux

package devnode

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/devices"
	"golang.org/x/sys/unix"
)

const (
	AndroidPackage  = "net.dorlab.dory.dev"
	androidActivity = "net.dorlab.dory.dev/net.dorlab.dory.MainActivity"
)

// AndroidResult is the installed app's emulator and package.
type AndroidResult struct {
	Serial  string `json:"serial"`
	AVD     string `json:"avd"`
	Package string `json:"package"`
}

type androidEnv struct {
	Worktree      string
	DataDir       string
	ThreadsDir    string
	InstanceID    string
	SupervisorPID int
	Runner        Runner
	Home          string
	Env           []string
	MemInfo       string
	KVM           string
	ProcRoot      string
	Now           func() time.Time
	Sleep         func(time.Duration)
	BootTimeout   time.Duration
	PollInterval  time.Duration
	StopWait      time.Duration
}

func newAndroidEnv(s *Supervisor) *androidEnv {
	return &androidEnv{
		Worktree:     s.Worktree,
		DataDir:      s.DataDir,
		ThreadsDir:   s.ThreadsDir,
		InstanceID:   s.ID,
		Runner:       s.runner(),
		MemInfo:      s.MemInfo,
		KVM:          s.KVM,
		ProcRoot:     s.ProcRoot,
		Now:          s.now,
		BootTimeout:  androidBootTimeout,
		PollInterval: androidPollInterval,
		StopWait:     androidStopWait,
	}
}

func (a *androidEnv) runner() Runner {
	if a.Runner != nil {
		return a.Runner
	}
	return execRunner{}
}

func (a *androidEnv) now() time.Time {
	if a.Now != nil {
		return a.Now()
	}
	return time.Now()
}

func (a *androidEnv) sleep(d time.Duration) {
	if d <= 0 {
		return
	}
	if a.Sleep != nil {
		a.Sleep(d)
		return
	}
	time.Sleep(d)
}

func (a *androidEnv) home() string {
	if a.Home != "" {
		return a.Home
	}
	h, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return h
}

func (a *androidEnv) env() []string {
	if a.Env != nil {
		return a.Env
	}
	return os.Environ()
}

// findTools delegates to devices.FindTools after resolving the lowercase SDK
// folder that FindTools does not know.
func (a *androidEnv) findTools() devices.Tools {
	env := a.env()
	sdk := envValue(env, "ANDROID_HOME")
	if sdk == "" {
		sdk = envValue(env, "ANDROID_SDK_ROOT")
	}
	if sdk == "" {
		low := filepath.Join(a.home(), "Android", "sdk")
		if st, err := os.Stat(low); err == nil && st.IsDir() {
			sdk = low
		}
	}
	if sdk != "" {
		old, had := os.LookupEnv("ANDROID_HOME")
		_ = os.Setenv("ANDROID_HOME", sdk)
		defer func() {
			if had {
				_ = os.Setenv("ANDROID_HOME", old)
			} else {
				_ = os.Unsetenv("ANDROID_HOME")
			}
		}()
	}
	return devices.FindTools()
}

func (a *androidEnv) sdkManagerPath(sdk string) string {
	p := filepath.Join(sdk, "cmdline-tools", "latest", "bin", "sdkmanager")
	if st, err := os.Stat(p); err == nil && !st.IsDir() {
		return p
	}
	return "sdkmanager"
}

func (a *androidEnv) preflight() (devices.Tools, error) {
	tools := a.findTools()
	sdk := tools.SDK
	if sdk == "" {
		sdk = findAndroidSDK(a.env(), a.home())
	}
	sdkmanager := a.sdkManagerPath(sdk)
	if tools.ADB == "" {
		return tools, fmt.Errorf("falta adb (platform-tools); instálalo con: %s \"platform-tools\"", sdkmanager)
	}
	if tools.Emulator == "" {
		return tools, fmt.Errorf("falta el paquete emulator; instálalo con: %s \"emulator\"", sdkmanager)
	}
	imageDir := filepath.Join(sdk, "system-images", "android-36", "google_apis", "x86_64")
	if st, err := os.Stat(imageDir); err != nil || !st.IsDir() {
		return tools, fmt.Errorf("falta la imagen de sistema %s; instálala con: %s \"%s\"", androidSystemImage, sdkmanager, androidSystemImage)
	}
	avdmanager := filepath.Join(sdk, "cmdline-tools", "latest", "bin", "avdmanager")
	if st, err := os.Stat(avdmanager); err != nil || st.IsDir() {
		return tools, fmt.Errorf("falta avdmanager; instálalo con: %s \"cmdline-tools;latest\"", sdkmanager)
	}
	kvm := a.KVM
	if kvm == "" {
		kvm = "/dev/kvm"
	}
	if err := unix.Access(kvm, unix.R_OK|unix.W_OK); err != nil {
		return tools, fmt.Errorf("sin acceso de lectura y escritura a %s; añade tu usuario al grupo kvm con: sudo usermod -aG kvm $USER y vuelve a iniciar sesión", kvm)
	}
	return tools, nil
}

func (s *Supervisor) requireAndroidInstance() (Instance, error) {
	inst, err := LoadInstance(s.DataDir)
	if err != nil || inst.Status != StatusReady || !inst.Android ||
		!supervisorAlive(s.DataDir, inst.SupervisorPID) {
		return inst, errors.New("no hay una instancia ready con --android en este worktree; arranca con: dory-dev run --android")
	}
	return inst, nil
}

// AndroidInstall builds the app, starts or reuses this instance's emulator,
// installs the dev APK and opens it.
func (s *Supervisor) AndroidInstall(ctx context.Context) (AndroidResult, error) {
	inst, err := s.requireAndroidInstance()
	if err != nil {
		return AndroidResult{}, err
	}
	a := newAndroidEnv(s)
	a.SupervisorPID = inst.SupervisorPID
	tools, err := a.preflight()
	if err != nil {
		return AndroidResult{}, err
	}
	apk, err := a.buildAPK(ctx)
	if err != nil {
		return AndroidResult{}, err
	}
	reservation, newly, err := a.reserveAVD(ctx)
	if err != nil {
		return AndroidResult{}, err
	}
	res := &reservation
	runningName, nameErr := a.emulatorAVDName(ctx, tools.ADB, res.Serial)
	if nameErr == nil && runningName == res.AVD {
		if err := a.ensureBooted(ctx, tools.ADB, res.Serial, a.emulatorLogPath()); err != nil {
			a.stopReservedEmulator(ctx, *res)
			_ = a.releaseReservation(*res)
			return AndroidResult{}, err
		}
	} else {
		if err := a.checkMemory(); err != nil {
			if newly {
				_ = a.releaseReservation(*res)
			}
			return AndroidResult{}, err
		}
		if err := a.ensureAVD(ctx, tools, res.AVD); err != nil {
			if newly {
				_ = a.releaseReservation(*res)
			}
			return AndroidResult{}, err
		}
		if err := a.startEmulator(ctx, tools, res); err != nil {
			a.stopReservedEmulator(ctx, *res)
			_ = a.releaseReservation(*res)
			return AndroidResult{}, err
		}
	}
	if _, err := a.adbRun(ctx, tools.ADB, res.Serial, androidInstallTimeout, "install", "-r", apk.APK); err != nil {
		return AndroidResult{}, fmt.Errorf("instalar %s: %w", apk.APK, err)
	}
	if _, err := a.adbRun(ctx, tools.ADB, res.Serial, 30*time.Second, "shell", "am", "start", "-n", androidActivity); err != nil {
		return AndroidResult{}, fmt.Errorf("abrir %s: %w", AndroidPackage, err)
	}
	// Siguiente pieza: emparejar la app con la instancia por la malla en
	// 10.0.2.2:<mesh_port> justo aquí, después de abrir la app.
	return AndroidResult{Serial: res.Serial, AVD: res.AVD, Package: AndroidPackage}, nil
}

// AndroidLogs prints logcat lines of the running app on this instance's emulator.
func (s *Supervisor) AndroidLogs(ctx context.Context, opts LogOptions, out io.Writer, now time.Time) error {
	if _, err := s.requireAndroidInstance(); err != nil {
		return err
	}
	if opts.Since < 0 {
		return errors.New("--since no puede ser negativo")
	}
	if opts.Lines < 0 {
		return errors.New("--lines no puede ser negativo")
	}
	var re *regexp.Regexp
	if opts.Grep != "" {
		var err error
		re, err = regexp.Compile(opts.Grep)
		if err != nil {
			return fmt.Errorf("expresión regular inválida: %w", err)
		}
	}
	a := newAndroidEnv(s)
	res, ok, err := a.findReservation()
	if err != nil {
		return err
	}
	if !ok {
		return errors.New("no hay emulador reservado para esta instancia")
	}
	tools := a.findTools()
	if tools.ADB == "" {
		return errors.New("falta adb (platform-tools)")
	}
	pidOut, err := a.adbRun(ctx, tools.ADB, res.Serial, 10*time.Second, "shell", "pidof", AndroidPackage)
	if err != nil || strings.TrimSpace(string(pidOut)) == "" {
		return fmt.Errorf("la app %s no está en marcha en %s", AndroidPackage, res.Serial)
	}
	fields := strings.Fields(string(pidOut))
	if len(fields) == 0 {
		return fmt.Errorf("la app %s no está en marcha en %s", AndroidPackage, res.Serial)
	}
	pid := fields[0]
	logOut, err := a.adbRun(ctx, tools.ADB, res.Serial, 30*time.Second, "logcat", "-d", "-v", "threadtime", "--pid="+pid)
	if err != nil {
		return err
	}
	limit := opts.Lines
	if limit == 0 {
		limit = 100
	}
	cutoff := now.Add(-opts.Since)
	hasSince := opts.Since > 0
	ring := make([]string, 0, limit)
	next := 0
	for _, line := range strings.Split(strings.TrimRight(string(logOut), "\n"), "\n") {
		if line == "" {
			continue
		}
		if hasSince {
			ts, ok := parseThreadtime(line, now)
			if !ok || ts.Before(cutoff) {
				continue
			}
		}
		if re != nil && !re.MatchString(line) {
			continue
		}
		if len(ring) < limit {
			ring = append(ring, line)
			continue
		}
		ring[next] = line
		next = (next + 1) % limit
	}
	if len(ring) < limit {
		for _, line := range ring {
			fmt.Fprintln(out, line)
		}
		return nil
	}
	for i := 0; i < len(ring); i++ {
		fmt.Fprintln(out, ring[(next+i)%len(ring)])
	}
	return nil
}

func parseThreadtime(line string, now time.Time) (time.Time, bool) {
	fields := strings.Fields(line)
	if len(fields) < 2 {
		return time.Time{}, false
	}
	ts, err := time.Parse("01-02 15:04:05.000", fields[0]+" "+fields[1])
	if err != nil {
		return time.Time{}, false
	}
	ts = time.Date(now.Year(), ts.Month(), ts.Day(), ts.Hour(), ts.Minute(), ts.Second(), ts.Nanosecond(), now.Location())
	if ts.After(now.Add(24 * time.Hour)) {
		ts = ts.AddDate(-1, 0, 0)
	}
	return ts, true
}

func (s *Supervisor) stopAndroidReserved(ctx context.Context) error {
	if s.ThreadsDir == "" || s.ID == "" {
		return nil
	}
	a := newAndroidEnv(s)
	return a.stopReservedForInstance(ctx)
}

func (s *Supervisor) cleanupStaleAndroid(ctx context.Context) {
	if s.ThreadsDir == "" {
		return
	}
	a := newAndroidEnv(s)
	_ = a.cleanupStaleReservations(ctx)
}
