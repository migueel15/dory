//go:build linux

package devnode

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const (
	androidAPKSource = "mobile/android/app/build/outputs/apk/devserver/app-devserver.apk"
	apkCacheKeep     = 5
)

// APKResult is the APK kept in the development cache for a mobile tree.
type APKResult struct {
	APK         string `json:"apk"`
	Fingerprint string `json:"fingerprint"`
	Cached      bool   `json:"cached"`
}

// BuildAPK compiles the devserver APK once per mobile tree fingerprint.
func BuildAPK(ctx context.Context, root string, runner Runner) (APKResult, error) {
	a := &androidEnv{Worktree: root, Runner: runner}
	return a.buildAPK(ctx)
}

func fingerprint(ctx context.Context, root string, runner Runner, env []string) (string, error) {
	stdout, stderr, err := runner.Run(ctx, Command{
		Name: "git",
		Args: []string{"ls-files", "-co", "--exclude-standard", "-z", "mobile"},
		Dir:  root,
		Env:  cleanEnv(env),
	})
	if err != nil {
		return "", fmt.Errorf("listar archivos de mobile: %s", commandError(err, stdout, stderr))
	}
	var paths []string
	for _, p := range strings.Split(string(stdout), "\x00") {
		if p != "" {
			paths = append(paths, p)
		}
	}
	sort.Strings(paths)
	h := sha256.New()
	// The APK carries the key, so another key needs another APK.
	key, err := EnsureAppKey()
	if err != nil {
		return "", err
	}
	h.Write([]byte(key))
	var size [8]byte
	for _, p := range paths {
		binary.BigEndian.PutUint64(size[:], uint64(len(p)))
		h.Write(size[:])
		h.Write([]byte(p))
		data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(p)))
		if err != nil {
			if os.IsNotExist(err) {
				h.Write([]byte{0})
				continue
			}
			return "", err
		}
		h.Write([]byte{1})
		binary.BigEndian.PutUint64(size[:], uint64(len(data)))
		h.Write(size[:])
		h.Write(data)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (a *androidEnv) apkCacheDir() string {
	return filepath.Join(a.home(), ".dory", "dev-cache", "apk")
}

func lockAPK(path string) (*os.File, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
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

func unlockAPK(f *os.File) {
	if f == nil {
		return
	}
	_ = unix.Flock(int(f.Fd()), unix.LOCK_UN)
	_ = f.Close()
}

func touchFile(path string) {
	now := time.Now()
	if info, err := os.Stat(path); err == nil && !now.After(info.ModTime()) {
		now = info.ModTime().Add(time.Nanosecond)
	}
	_ = os.Chtimes(path, now, now)
}

func pruneAPKCache(dir string, keep int) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	type cachedFile struct {
		path string
		mod  time.Time
	}
	var files []cachedFile
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || strings.HasPrefix(name, ".") || !strings.HasSuffix(name, ".apk") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		files = append(files, cachedFile{path: filepath.Join(dir, name), mod: info.ModTime()})
	}
	if len(files) <= keep {
		return
	}
	sort.Slice(files, func(i, j int) bool {
		if !files[i].mod.Equal(files[j].mod) {
			return files[i].mod.After(files[j].mod)
		}
		return files[i].path > files[j].path
	})
	for _, f := range files[keep:] {
		_ = os.Remove(f.path)
	}
}

func copyFileAtomic(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	dir := filepath.Dir(dst)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(dst)+".*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name)
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := io.Copy(tmp, in); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(name, dst)
}

func envValue(env []string, key string) string {
	for _, entry := range env {
		if k, v, ok := strings.Cut(entry, "="); ok && k == key {
			return v
		}
	}
	return ""
}

func findJDK21(env []string, home string) string {
	if v := envValue(env, "JAVA_HOME"); v != "" {
		return v
	}
	candidates := []string{
		"/usr/lib/jvm/java-21-openjdk-*",
		"/usr/lib/jvm/temurin-21*",
		filepath.Join(home, "opt", "jdk21"),
	}
	for _, pattern := range candidates {
		matches, _ := filepath.Glob(pattern)
		sort.Strings(matches)
		for _, m := range matches {
			if st, err := os.Stat(m); err == nil && st.IsDir() {
				return m
			}
		}
	}
	return ""
}

func findAndroidSDK(env []string, home string) string {
	for _, key := range []string{"ANDROID_HOME", "ANDROID_SDK_ROOT"} {
		if v := envValue(env, key); v != "" {
			if st, err := os.Stat(v); err == nil && st.IsDir() {
				return v
			}
		}
	}
	for _, p := range []string{filepath.Join(home, "Android", "Sdk"), filepath.Join(home, "Android", "sdk")} {
		if st, err := os.Stat(p); err == nil && st.IsDir() {
			return p
		}
	}
	return ""
}

func buildStepError(label string, stdout, stderr []byte, err error) error {
	out := strings.TrimSpace(string(combineOutput(stdout, stderr)))
	if out == "" {
		return fmt.Errorf("%s: %w", label, err)
	}
	return fmt.Errorf("%s: %w\n%s", label, err, lastLines(out, 40))
}

func (a *androidEnv) compileAPK(ctx context.Context) error {
	worktree := a.Worktree
	mobileDir := filepath.Join(worktree, "mobile")
	env := cleanEnv(a.env())
	home := a.home()

	javaHome := findJDK21(env, home)
	if javaHome == "" {
		return errors.New("no se encontró un JDK 21; define JAVA_HOME o instala java-21-openjdk")
	}
	sdk := findAndroidSDK(env, home)
	if sdk == "" {
		return errors.New("no se encontró ANDROID_HOME; define ANDROID_HOME o instala el SDK de Android")
	}
	key, err := EnsureAppKey()
	if err != nil {
		return err
	}
	buildEnv := withEnv(env,
		"DORY_DEV_APP_KEY="+key,
		"JAVA_HOME="+javaHome,
		"ANDROID_HOME="+sdk,
	)

	nodeArgs := []string{"-p", `process.versions.node.split(".")[0]`}
	stdout, stderr, err := a.runner().Run(ctx, Command{
		Name: "node",
		Args: nodeArgs,
		Dir:  mobileDir,
		Env:  buildEnv,
	})
	major := 0
	if err == nil {
		major, _ = strconv.Atoi(strings.TrimSpace(string(stdout)))
	}
	node := []string{"node"}
	if major < 22 {
		node = []string{"npx", "-y", "-p", "node@22", "--", "node"}
	}

	if _, err := os.Stat(filepath.Join(mobileDir, "node_modules")); err != nil {
		if !os.IsNotExist(err) {
			return err
		}
		stdout, stderr, err := a.runner().Run(ctx, Command{
			Name: "npm",
			Args: []string{"ci"},
			Dir:  mobileDir,
			Env:  buildEnv,
		})
		if err != nil {
			return buildStepError("npm ci", stdout, stderr, err)
		}
	}

	capArgs := append(append([]string{}, node[1:]...), "node_modules/@capacitor/cli/bin/capacitor", "sync", "android")
	stdout, stderr, err = a.runner().Run(ctx, Command{
		Name: node[0],
		Args: capArgs,
		Dir:  mobileDir,
		Env:  buildEnv,
	})
	if err != nil {
		return buildStepError("capacitor sync android", stdout, stderr, err)
	}

	stdout, stderr, err = a.runner().Run(ctx, Command{
		Name: "./gradlew",
		Args: []string{"-q", "assembleDevserver"},
		Dir:  filepath.Join(mobileDir, "android"),
		Env:  buildEnv,
	})
	if err != nil {
		return buildStepError("./gradlew assembleDevserver", stdout, stderr, err)
	}
	apk := filepath.Join(worktree, filepath.FromSlash(androidAPKSource))
	if st, err := os.Stat(apk); err != nil || st.IsDir() {
		if err == nil {
			err = errors.New("es un directorio")
		}
		return fmt.Errorf("no se generó la APK en %s: %w", apk, err)
	}
	return nil
}

func (a *androidEnv) buildAPK(ctx context.Context) (APKResult, error) {
	runner := a.runner()
	fp, err := fingerprint(ctx, a.Worktree, runner, a.env())
	if err != nil {
		return APKResult{}, err
	}
	cacheDir := a.apkCacheDir()
	lock, err := lockAPK(filepath.Join(filepath.Dir(cacheDir), "apk-locks", fp+".lock"))
	if err != nil {
		return APKResult{}, err
	}
	defer unlockAPK(lock)
	apkPath := filepath.Join(cacheDir, fp+".apk")
	if st, err := os.Stat(apkPath); err == nil && !st.IsDir() {
		touchFile(apkPath)
		pruneAPKCache(cacheDir, apkCacheKeep)
		return APKResult{APK: apkPath, Fingerprint: fp, Cached: true}, nil
	}
	if err := a.compileAPK(ctx); err != nil {
		return APKResult{}, err
	}
	src := filepath.Join(a.Worktree, filepath.FromSlash(androidAPKSource))
	if err := copyFileAtomic(src, apkPath); err != nil {
		return APKResult{}, err
	}
	touchFile(apkPath)
	pruneAPKCache(cacheDir, apkCacheKeep)
	return APKResult{APK: apkPath, Fingerprint: fp, Cached: false}, nil
}
