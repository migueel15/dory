//go:build linux

package devnode

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/migueel15/dory/internal/devices"
	"golang.org/x/sys/unix"
)

const (
	AVDOne                = "dory_dev_1"
	AVDTwo                = "dory_dev_2"
	androidSystemImage    = "system-images;android-36;google_apis;x86_64"
	androidAVDRamMB       = 3072
	androidMemoryMinKB    = 5 * 1024 * 1024
	emulatorFirstPort     = 5554
	emulatorLastPort      = 5682
	androidBootTimeout    = 180 * time.Second
	androidPollInterval   = 2 * time.Second
	androidStopWait       = 5 * time.Second
	androidInstallTimeout = 120 * time.Second
)

// AVDReservation is one reserved emulator of a development instance.
type AVDReservation struct {
	AVD           string `json:"avd"`
	InstanceID    string `json:"instance_id"`
	Worktree      string `json:"worktree"`
	Serial        string `json:"serial"`
	SupervisorPID int    `json:"supervisor_pid"`
}

func avdStatePath(threadsDir string) string {
	return filepath.Join(threadsDir, "avds.json")
}

func avdLockPath(threadsDir string) string {
	return filepath.Join(threadsDir, "avds.json.lock")
}

func loadAVDReservations(threadsDir string) (map[string]AVDReservation, error) {
	out := map[string]AVDReservation{}
	data, err := os.ReadFile(avdStatePath(threadsDir))
	if err != nil {
		if os.IsNotExist(err) {
			return out, nil
		}
		return nil, err
	}
	if len(strings.TrimSpace(string(data))) == 0 {
		return out, nil
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, fmt.Errorf("avds.json: %w", err)
	}
	return out, nil
}

func saveAVDReservations(threadsDir string, res map[string]AVDReservation) error {
	data, err := json.Marshal(res)
	if err != nil {
		return err
	}
	return writeFileAtomic(avdStatePath(threadsDir), data, 0o600)
}

func lockAVDState(threadsDir string) (*os.File, error) {
	if err := os.MkdirAll(threadsDir, 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(avdLockPath(threadsDir), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	unix.CloseOnExec(int(f.Fd()))
	for {
		err = unix.Flock(int(f.Fd()), unix.LOCK_EX)
		if !errors.Is(err, unix.EINTR) {
			break
		}
	}
	if err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func unlockAVDState(f *os.File) {
	if f == nil {
		return
	}
	_ = unix.Flock(int(f.Fd()), unix.LOCK_UN)
	_ = f.Close()
}

func checkManagedAVD(name string) error {
	if name == "Xiaomi_14T_Pro" {
		return fmt.Errorf("el AVD %s no pertenece a dory-dev y no se toca", name)
	}
	if name != AVDOne && name != AVDTwo {
		return fmt.Errorf("AVD no permitido para dory-dev: %s", name)
	}
	return nil
}

func reservationDataDir(threadsDir string, r AVDReservation) string {
	return filepath.Join(threadsDir, r.InstanceID)
}

func reservationAlive(threadsDir string, r AVDReservation) bool {
	return supervisorAlive(reservationDataDir(threadsDir, r), r.SupervisorPID)
}

func (a *androidEnv) stopWait() time.Duration {
	if a.StopWait > 0 {
		return a.StopWait
	}
	return androidStopWait
}

func (a *androidEnv) pollInterval() time.Duration {
	if a.PollInterval > 0 {
		return a.PollInterval
	}
	return androidPollInterval
}

func (a *androidEnv) bootTimeout() time.Duration {
	if a.BootTimeout > 0 {
		return a.BootTimeout
	}
	return androidBootTimeout
}

func (a *androidEnv) logTail(path string, n int) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return lastLines(string(data), n)
}

func (a *androidEnv) emulatorLogPath() string {
	return filepath.Join(a.DataDir, "logs", "emulator.log")
}

func (a *androidEnv) adbRun(ctx context.Context, adbPath, serial string, timeout time.Duration, args ...string) ([]byte, error) {
	if adbPath == "" {
		return nil, errors.New("falta adb")
	}
	if serial == "" {
		return nil, errors.New("falta la serie del emulador")
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	full := append([]string{"-s", serial}, args...)
	stdout, stderr, err := a.runner().Run(ctx, Command{
		Name: adbPath,
		Args: full,
		Env:  cleanEnv(a.env()),
	})
	if err != nil {
		out := combineOutput(stdout, stderr)
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return stdout, fmt.Errorf("adb %s: %s", strings.Join(full, " "), msg)
	}
	return stdout, nil
}

func (a *androidEnv) emulatorAVDName(ctx context.Context, adbPath, serial string) (string, error) {
	out, err := a.adbRun(ctx, adbPath, serial, 10*time.Second, "emu", "avd", "name")
	if err != nil {
		return "", err
	}
	for _, l := range strings.Split(string(out), "\n") {
		l = strings.TrimSpace(l)
		if l != "" && l != "OK" {
			return l, nil
		}
	}
	return "", nil
}

func (a *androidEnv) bootCompleted(ctx context.Context, adbPath, serial string) bool {
	out, err := a.adbRun(ctx, adbPath, serial, 10*time.Second, "shell", "getprop", "sys.boot_completed")
	return err == nil && strings.TrimSpace(string(out)) == "1"
}

func (a *androidEnv) killEmulatorChild(child Child, exited <-chan struct{}) {
	if child == nil {
		return
	}
	_ = child.Signal(syscall.SIGTERM)
	select {
	case <-exited:
		return
	case <-time.After(time.Second):
	}
	_ = child.Signal(syscall.SIGKILL)
	select {
	case <-exited:
	case <-time.After(time.Second):
	}
}

func (a *androidEnv) procRoot() string {
	if a.ProcRoot != "" {
		return a.ProcRoot
	}
	return "/proc"
}

func hasEnvEntry(data []byte, want string) bool {
	for _, entry := range strings.Split(string(data), "\x00") {
		if entry == want {
			return true
		}
	}
	return false
}

func cmdlineHasAVD(data []byte, avd string) bool {
	args := strings.Split(string(data), "\x00")
	for i := 0; i+1 < len(args); i++ {
		if args[i] == "-avd" && args[i+1] == avd {
			return true
		}
	}
	return false
}

func (a *androidEnv) markedEmulatorPIDs(dataDir, avd string) []int {
	entries, err := os.ReadDir(a.procRoot())
	if err != nil {
		return nil
	}
	want := "DORY_DEV_INSTANCE=" + dataDir
	var pids []int
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid <= 0 {
			continue
		}
		dir := filepath.Join(a.procRoot(), e.Name())
		envData, err := os.ReadFile(filepath.Join(dir, "environ"))
		if err != nil || !hasEnvEntry(envData, want) {
			continue
		}
		cmdData, err := os.ReadFile(filepath.Join(dir, "cmdline"))
		if err != nil || !cmdlineHasAVD(cmdData, avd) {
			continue
		}
		pids = append(pids, pid)
	}
	return pids
}

func pidAlive(pid int) bool {
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

func anyPIDsAlive(pids []int) bool {
	for _, pid := range pids {
		if pidAlive(pid) {
			return true
		}
	}
	return false
}

func (a *androidEnv) stopMarkedEmulatorProcesses(res AVDReservation) {
	dataDir := reservationDataDir(a.ThreadsDir, res)
	pids := a.markedEmulatorPIDs(dataDir, res.AVD)
	if len(pids) == 0 {
		return
	}
	for _, pid := range pids {
		_ = syscall.Kill(pid, syscall.SIGTERM)
	}
	deadline := time.Now().Add(a.stopWait())
	for time.Now().Before(deadline) {
		if !anyPIDsAlive(pids) {
			return
		}
		a.sleep(a.pollInterval()/4 + 25*time.Millisecond)
	}
	// Look again: a pid may belong to another process by now.
	var stubborn []int
	for _, pid := range a.markedEmulatorPIDs(dataDir, res.AVD) {
		if pidAlive(pid) {
			_ = syscall.Kill(pid, syscall.SIGKILL)
			stubborn = append(stubborn, pid)
		}
	}
	if len(stubborn) == 0 {
		return
	}
	deadline = time.Now().Add(a.stopWait())
	for time.Now().Before(deadline) {
		if !anyPIDsAlive(stubborn) {
			return
		}
		a.sleep(a.pollInterval()/4 + 25*time.Millisecond)
	}
}

func (a *androidEnv) stopReservedEmulator(ctx context.Context, res AVDReservation) {
	if err := checkManagedAVD(res.AVD); err != nil {
		return
	}
	if res.Serial != "" {
		tools := a.findTools()
		if tools.ADB != "" {
			name, err := a.emulatorAVDName(ctx, tools.ADB, res.Serial)
			if err == nil && name == res.AVD {
				_, _ = a.adbRun(ctx, tools.ADB, res.Serial, 10*time.Second, "emu", "kill")
				deadline := time.Now().Add(a.stopWait())
				for time.Now().Before(deadline) {
					name, err := a.emulatorAVDName(ctx, tools.ADB, res.Serial)
					if err != nil || name != res.AVD {
						break
					}
					a.sleep(a.pollInterval()/4 + 25*time.Millisecond)
				}
			}
		}
	}
	a.stopMarkedEmulatorProcesses(res)
}

func (a *androidEnv) cleanupStaleLocked(ctx context.Context, res map[string]AVDReservation, threadsDir string) bool {
	changed := false
	for avd, r := range res {
		if reservationAlive(threadsDir, r) {
			continue
		}
		a.stopReservedEmulator(ctx, r)
		delete(res, avd)
		changed = true
	}
	return changed
}

func (a *androidEnv) cleanupStaleReservations(ctx context.Context) error {
	if a.ThreadsDir == "" {
		return nil
	}
	if _, err := os.Stat(avdStatePath(a.ThreadsDir)); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	lock, err := lockAVDState(a.ThreadsDir)
	if err != nil {
		return err
	}
	defer unlockAVDState(lock)
	res, err := loadAVDReservations(a.ThreadsDir)
	if err != nil {
		return err
	}
	if a.cleanupStaleLocked(ctx, res, a.ThreadsDir) {
		return saveAVDReservations(a.ThreadsDir, res)
	}
	return nil
}

// freeEmulatorSerial picks an even emulator port not used by another reservation.
func freeEmulatorSerial(res map[string]AVDReservation) string {
	used := map[int]bool{}
	for _, r := range res {
		if p, ok := emulatorPort(r.Serial); ok {
			used[p] = true
		}
	}
	for p := emulatorFirstPort; p <= emulatorLastPort; p += 2 {
		if used[p] || !portFree(p) || !portFree(p+1) {
			continue
		}
		return "emulator-" + strconv.Itoa(p)
	}
	return ""
}

func emulatorPort(serial string) (int, bool) {
	if !strings.HasPrefix(serial, "emulator-") {
		return 0, false
	}
	p, err := strconv.Atoi(strings.TrimPrefix(serial, "emulator-"))
	if err != nil || p < emulatorFirstPort || p > emulatorLastPort || p%2 != 0 {
		return 0, false
	}
	return p, true
}

func (a *androidEnv) reserveAVD(ctx context.Context) (AVDReservation, bool, error) {
	if a.ThreadsDir == "" {
		return AVDReservation{}, false, errors.New("falta la carpeta de hilos")
	}
	lock, err := lockAVDState(a.ThreadsDir)
	if err != nil {
		return AVDReservation{}, false, err
	}
	defer unlockAVDState(lock)
	res, err := loadAVDReservations(a.ThreadsDir)
	if err != nil {
		return AVDReservation{}, false, err
	}
	a.cleanupStaleLocked(ctx, res, a.ThreadsDir)
	for _, avd := range []string{AVDOne, AVDTwo} {
		if r, ok := res[avd]; ok && r.InstanceID == a.InstanceID {
			r.Worktree = a.Worktree
			r.SupervisorPID = a.SupervisorPID
			if r.Serial == "" {
				r.Serial = freeEmulatorSerial(res)
			}
			if r.Serial == "" {
				return AVDReservation{}, false, errors.New("no hay ningún puerto libre para el emulador")
			}
			r.AVD = avd
			res[avd] = r
			if err := saveAVDReservations(a.ThreadsDir, res); err != nil {
				return AVDReservation{}, false, err
			}
			return r, false, nil
		}
	}
	avd := ""
	for _, candidate := range []string{AVDOne, AVDTwo} {
		if _, ok := res[candidate]; !ok {
			avd = candidate
			break
		}
	}
	if avd == "" {
		r1, r2 := res[AVDOne], res[AVDTwo]
		return AVDReservation{}, false, fmt.Errorf("Los dos emuladores están ocupados por %s y %s", r1.Worktree, r2.Worktree)
	}
	serial := freeEmulatorSerial(res)
	if serial == "" {
		return AVDReservation{}, false, errors.New("no hay ningún puerto libre para el emulador")
	}
	r := AVDReservation{
		AVD:           avd,
		InstanceID:    a.InstanceID,
		Worktree:      a.Worktree,
		Serial:        serial,
		SupervisorPID: a.SupervisorPID,
	}
	res[avd] = r
	if err := saveAVDReservations(a.ThreadsDir, res); err != nil {
		return AVDReservation{}, false, err
	}
	return r, true, nil
}

func (a *androidEnv) releaseReservation(res AVDReservation) error {
	if a.ThreadsDir == "" {
		return nil
	}
	lock, err := lockAVDState(a.ThreadsDir)
	if err != nil {
		return err
	}
	defer unlockAVDState(lock)
	current, err := loadAVDReservations(a.ThreadsDir)
	if err != nil {
		return err
	}
	if r, ok := current[res.AVD]; ok && r.InstanceID == res.InstanceID && r.AVD == res.AVD {
		delete(current, res.AVD)
		return saveAVDReservations(a.ThreadsDir, current)
	}
	return nil
}

func (a *androidEnv) findReservation() (AVDReservation, bool, error) {
	if a.ThreadsDir == "" {
		return AVDReservation{}, false, nil
	}
	res, err := loadAVDReservations(a.ThreadsDir)
	if err != nil {
		return AVDReservation{}, false, err
	}
	for _, r := range res {
		if r.InstanceID == a.InstanceID {
			return r, true, nil
		}
	}
	return AVDReservation{}, false, nil
}

// stopReservedForInstance stops and releases the emulator reserved by this
// instance. Without a reservation it does not call adb.
func (a *androidEnv) stopReservedForInstance(ctx context.Context) error {
	if a.ThreadsDir == "" {
		return nil
	}
	if _, err := os.Stat(avdStatePath(a.ThreadsDir)); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	lock, err := lockAVDState(a.ThreadsDir)
	if err != nil {
		return err
	}
	res, err := loadAVDReservations(a.ThreadsDir)
	if err != nil {
		unlockAVDState(lock)
		return err
	}
	var mine []AVDReservation
	var names []string
	for avd, r := range res {
		if r.InstanceID == a.InstanceID {
			mine = append(mine, r)
			names = append(names, avd)
		}
	}
	if len(mine) == 0 {
		unlockAVDState(lock)
		return nil
	}
	for _, r := range mine {
		a.stopReservedEmulator(ctx, r)
	}
	for _, avd := range names {
		delete(res, avd)
	}
	err = saveAVDReservations(a.ThreadsDir, res)
	unlockAVDState(lock)
	return err
}

func (a *androidEnv) ensureFreeSerial(ctx context.Context, res *AVDReservation) error {
	port, ok := emulatorPort(res.Serial)
	if ok && portFree(port) && portFree(port+1) {
		return nil
	}
	lock, err := lockAVDState(a.ThreadsDir)
	if err != nil {
		return err
	}
	defer unlockAVDState(lock)
	current, err := loadAVDReservations(a.ThreadsDir)
	if err != nil {
		return err
	}
	port, ok = emulatorPort(res.Serial)
	if ok && portFree(port) && portFree(port+1) {
		return nil
	}
	serial := freeEmulatorSerial(current)
	if serial == "" {
		return errors.New("no hay ningún puerto libre para el emulador")
	}
	res.Serial = serial
	if r, exists := current[res.AVD]; exists && r.InstanceID == res.InstanceID {
		r.Serial = serial
		current[res.AVD] = r
		return saveAVDReservations(a.ThreadsDir, current)
	}
	return nil
}

func (a *androidEnv) avdHome() string {
	if v := envValue(a.env(), "ANDROID_AVD_HOME"); v != "" {
		return v
	}
	return filepath.Join(a.home(), ".android", "avd")
}

func (a *androidEnv) avdConfigPath(name string) string {
	return filepath.Join(a.avdHome(), name+".avd", "config.ini")
}

func setAVDRam(configPath string, ramMB int) error {
	data, err := os.ReadFile(configPath)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	text := strings.TrimRight(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	var lines []string
	if text != "" {
		lines = strings.Split(text, "\n")
	}
	replaced := false
	want := fmt.Sprintf("hw.ramSize=%d", ramMB)
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "hw.ramSize" || strings.HasPrefix(trimmed, "hw.ramSize=") ||
			strings.HasPrefix(trimmed, "hw.ramSize ") || strings.HasPrefix(trimmed, "hw.ramSize\t") {
			lines[i] = want
			replaced = true
		}
	}
	if !replaced {
		lines = append(lines, want)
	}
	return writeFileAtomic(configPath, []byte(strings.Join(lines, "\n")+"\n"), 0o600)
}

func (a *androidEnv) listAVDs(ctx context.Context, emulatorPath string) ([]string, error) {
	stdout, stderr, err := a.runner().Run(ctx, Command{
		Name: emulatorPath,
		Args: []string{"-list-avds"},
		Dir:  a.Worktree,
		Env:  cleanEnv(a.env()),
	})
	if err != nil {
		return nil, buildStepError("emulator -list-avds", stdout, stderr, err)
	}
	names := []string{}
	for _, l := range strings.Split(string(stdout), "\n") {
		l = strings.TrimSpace(l)
		if l != "" && !strings.Contains(l, " | ") && !strings.Contains(l, " ") {
			names = append(names, l)
		}
	}
	return names, nil
}

func (a *androidEnv) avdManagerPath(sdk string) string {
	return filepath.Join(sdk, "cmdline-tools", "latest", "bin", "avdmanager")
}

func (a *androidEnv) ensureAVD(ctx context.Context, tools devices.Tools, name string) error {
	if err := checkManagedAVD(name); err != nil {
		return err
	}
	avds, err := a.listAVDs(ctx, tools.Emulator)
	if err != nil {
		return err
	}
	for _, existing := range avds {
		if existing == name {
			return nil
		}
	}
	sdk := tools.SDK
	if sdk == "" {
		sdk = findAndroidSDK(a.env(), a.home())
	}
	avdmanager := a.avdManagerPath(sdk)
	if st, err := os.Stat(avdmanager); err != nil || st.IsDir() {
		return fmt.Errorf("falta avdmanager en %s; instálalo con: sdkmanager \"cmdline-tools;latest\"", avdmanager)
	}
	stdout, stderr, err := a.runner().Run(ctx, Command{
		Name:  avdmanager,
		Args:  []string{"create", "avd", "-n", name, "-k", androidSystemImage, "-d", "pixel_7"},
		Dir:   a.Worktree,
		Env:   cleanEnv(a.env()),
		Stdin: strings.NewReader("no\n"),
	})
	if err != nil {
		return buildStepError("avdmanager create avd", stdout, stderr, err)
	}
	if err := setAVDRam(a.avdConfigPath(name), androidAVDRamMB); err != nil {
		return fmt.Errorf("ajustar config.ini de %s: %w", name, err)
	}
	return nil
}

func memoryAvailableKB(path string) (uint64, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	for _, line := range strings.Split(string(data), "\n") {
		if !strings.HasPrefix(line, "MemAvailable:") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			break
		}
		kb, err := strconv.ParseUint(fields[1], 10, 64)
		if err != nil {
			return 0, err
		}
		return kb, nil
	}
	return 0, errors.New("MemAvailable no aparece en " + path)
}

func (a *androidEnv) checkMemory() error {
	path := a.MemInfo
	if path == "" {
		path = "/proc/meminfo"
	}
	kb, err := memoryAvailableKB(path)
	if err != nil {
		return fmt.Errorf("no se pudo leer la memoria disponible de %s: %w", path, err)
	}
	if kb < androidMemoryMinKB {
		gb := float64(kb) / (1024 * 1024)
		return fmt.Errorf("memoria insuficiente para el emulador: %.1f GB disponibles y se necesitan al menos 5 GB", gb)
	}
	return nil
}

func (a *androidEnv) ensureBooted(ctx context.Context, adbPath, serial string, logPath string) error {
	timeout := a.bootTimeout()
	deadline := time.Now().Add(timeout)
	for {
		if a.bootCompleted(ctx, adbPath, serial) {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !time.Now().Before(deadline) {
			tail := a.logTail(logPath, 20)
			if tail != "" {
				return fmt.Errorf("el emulador no arrancó en %s:\n%s", timeout, tail)
			}
			return fmt.Errorf("el emulador no arrancó en %s", timeout)
		}
		a.sleep(a.pollInterval())
	}
}

func (a *androidEnv) startEmulator(ctx context.Context, tools devices.Tools, res *AVDReservation) error {
	if err := checkManagedAVD(res.AVD); err != nil {
		return err
	}
	if err := a.ensureFreeSerial(ctx, res); err != nil {
		return err
	}
	port, ok := emulatorPort(res.Serial)
	if !ok {
		return fmt.Errorf("serie de emulador inválida: %s", res.Serial)
	}
	if err := a.ensureAVD(ctx, tools, res.AVD); err != nil {
		return err
	}
	logPath := a.emulatorLogPath()
	if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err != nil {
		return err
	}
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer logFile.Close()
	env := withEnv(cleanEnv(a.env()), "DORY_DEV_INSTANCE="+a.DataDir)
	cmd := Command{
		Name: tools.Emulator,
		Args: []string{
			"-avd", res.AVD,
			"-port", strconv.Itoa(port),
			"-no-window",
			"-no-audio",
			"-no-boot-anim",
			"-no-snapshot-save",
			"-memory", strconv.Itoa(androidAVDRamMB),
		},
		Dir: a.Worktree,
		Env: env,
	}
	child, err := a.runner().Start(cmd, logFile, logFile)
	if err != nil {
		return fmt.Errorf("arrancar emulador: %w", err)
	}
	exitedCh := make(chan struct{})
	var waitErr error
	go func() {
		waitErr = child.Wait()
		close(exitedCh)
	}()
	err = a.ensureBootedWithExit(ctx, tools.ADB, res.Serial, logPath, exitedCh, &waitErr)
	if err != nil {
		a.killEmulatorChild(child, exitedCh)
		return err
	}
	return nil
}

func (a *androidEnv) ensureBootedWithExit(ctx context.Context, adbPath, serial, logPath string, exited <-chan struct{}, waitErr *error) error {
	timeout := a.bootTimeout()
	deadline := time.Now().Add(timeout)
	for {
		select {
		case <-exited:
			msg := "el emulador se cerró antes de arrancar"
			if *waitErr != nil {
				msg += ": " + (*waitErr).Error()
			}
			if tail := a.logTail(logPath, 20); tail != "" {
				msg += ":\n" + tail
			}
			return errors.New(msg)
		default:
		}
		if a.bootCompleted(ctx, adbPath, serial) {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if !time.Now().Before(deadline) {
			tail := a.logTail(logPath, 20)
			if tail != "" {
				return fmt.Errorf("el emulador no arrancó en %s:\n%s", timeout, tail)
			}
			return fmt.Errorf("el emulador no arrancó en %s", timeout)
		}
		a.sleep(a.pollInterval())
		select {
		case <-exited:
			msg := "el emulador se cerró antes de arrancar"
			if *waitErr != nil {
				msg += ": " + (*waitErr).Error()
			}
			if tail := a.logTail(logPath, 20); tail != "" {
				msg += ":\n" + tail
			}
			return errors.New(msg)
		default:
		}
	}
}
