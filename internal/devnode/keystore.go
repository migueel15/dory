//go:build linux

package devnode

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

const (
	KeystoreAlias    = "dorydev"
	KeystorePassword = "dorydev"
)

// KeystorePathForHome returns the shared dev keystore path under home.
func KeystorePathForHome(home string) string {
	return filepath.Join(home, ".dory", "dev-cache", "dev.keystore")
}

// KeystorePath returns the shared dev keystore path for the current user.
func KeystorePath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return KeystorePathForHome(home), nil
}

func findKeytool(env []string, home string) string {
	if jdk := findJDK21(env, home); jdk != "" {
		kt := filepath.Join(jdk, "bin", "keytool")
		if st, err := os.Stat(kt); err == nil && !st.IsDir() {
			return kt
		}
	}
	return "keytool"
}

// EnsureKeystore creates the shared PKCS12 keystore with keytool on first use
// and guarantees 0600 permissions.
func EnsureKeystore(ctx context.Context, home string, runner Runner, env []string) (string, error) {
	if home == "" {
		var err error
		home, err = os.UserHomeDir()
		if err != nil {
			return "", err
		}
	}
	if runner == nil {
		runner = execRunner{}
	}
	if env == nil {
		env = os.Environ()
	}
	path := KeystorePathForHome(home)
	if st, err := os.Stat(path); err == nil {
		if st.IsDir() {
			return "", fmt.Errorf("la ruta de la clave es un directorio: %s", path)
		}
		return path, nil
	} else if !os.IsNotExist(err) {
		return "", err
	}

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	tmpPath := filepath.Join(dir, fmt.Sprintf(".dev.keystore.%d.tmp", time.Now().UnixNano()))
	defer os.Remove(tmpPath)

	keytool := findKeytool(cleanEnv(env), home)
	stdout, stderr, err := runner.Run(ctx, Command{
		Name: keytool,
		Args: []string{
			"-genkeypair",
			"-keystore", tmpPath,
			"-storetype", "PKCS12",
			"-alias", KeystoreAlias,
			"-storepass", KeystorePassword,
			"-keypass", KeystorePassword,
			"-keyalg", "RSA",
			"-keysize", "2048",
			"-validity", "3650",
			"-dname", "CN=Dory Dev,O=Dorlab,C=ES",
		},
		Env: cleanEnv(env),
	})
	if err != nil {
		return "", fmt.Errorf("crear clave de firma con keytool: %s", commandError(err, stdout, stderr))
	}
	if err := os.Chmod(tmpPath, 0o600); err != nil {
		return "", err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return "", err
	}
	return path, nil
}

// ExportKeystore ensures the shared keystore exists and copies it to dest with
// 0600 permissions.
func ExportKeystore(ctx context.Context, home, dest string, runner Runner, env []string) error {
	if dest == "" {
		return errors.New("falta la ruta de destino")
	}
	src, err := EnsureKeystore(ctx, home, runner, env)
	if err != nil {
		return err
	}
	return copyFileAtomic(src, dest)
}

// ImportKeystore copies src into the shared keystore path. It refuses to
// replace an existing keystore unless force is true.
func ImportKeystore(home, src string, force bool) error {
	if src == "" {
		return errors.New("falta la ruta de origen")
	}
	if home == "" {
		var err error
		home, err = os.UserHomeDir()
		if err != nil {
			return err
		}
	}
	st, err := os.Stat(src)
	if err != nil {
		return fmt.Errorf("leer clave de origen %s: %w", src, err)
	}
	if st.IsDir() {
		return fmt.Errorf("la ruta de origen es un directorio: %s", src)
	}
	dst := KeystorePathForHome(home)
	if _, err := os.Stat(dst); err == nil && !force {
		return fmt.Errorf("ya existe una clave en %s; usa --force para sustituirla", dst)
	}
	return copyFileAtomic(src, dst)
}
