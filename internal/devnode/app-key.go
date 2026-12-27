package devnode

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func appKeyPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".dory", "dev-cache", "app.key"), nil
}

// EnsureAppKey returns the key shared by the development nodes of this machine
// and the Dory Dev app built on it, creating it the first time.
func EnsureAppKey() (string, error) {
	path, err := appKeyPath()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return "", err
	}
	raw := make([]byte, 32)
	rand.Read(raw)
	tmp, err := os.CreateTemp(filepath.Dir(path), ".app.key.*") // 0600
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.WriteString(hex.EncodeToString(raw))
	if err = errors.Join(err, tmp.Close()); err != nil {
		return "", err
	}
	// Link fails if the key exists, so two instances starting at once agree.
	if err := os.Link(tmp.Name(), path); err != nil && !os.IsExist(err) {
		return "", err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	key := strings.TrimSpace(string(data))
	if len(key) != 64 {
		return "", fmt.Errorf("la clave de %s no es válida; bórrala y vuelve a instalar Dory Dev", path)
	}
	return key, nil
}
