package browser

import (
	"archive/zip"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

// Pin Chrome for Testing so restarts use the same binary without network access.
const shellVersion = "159.0.8154.59"

func downloadShell(profile string) (string, error) {
	platform := map[string]string{
		"linux/amd64": "linux64", "linux/arm64": "linux-arm64",
		"darwin/amd64": "mac-x64", "darwin/arm64": "mac-arm64",
		"windows/amd64": "win64", "windows/386": "win32",
	}[runtime.GOOS+"/"+runtime.GOARCH]
	if platform == "" || profile == "" {
		return "", ErrNoChromium
	}
	folder := "chrome-headless-shell-" + platform
	name := "chrome-headless-shell"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	cache := filepath.Join(filepath.Dir(profile), "browser-bin")
	dest := filepath.Join(cache, shellVersion+"-"+platform)
	bin := filepath.Join(dest, folder, name)
	if info, err := os.Stat(bin); err == nil && info.Mode().IsRegular() {
		return bin, nil
	}
	if err := os.MkdirAll(cache, 0700); err != nil {
		return "", err
	}
	tmp, err := os.MkdirTemp(cache, "install-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	url := "https://storage.googleapis.com/chrome-for-testing-public/" + shellVersion + "/" + platform + "/" + folder + ".zip"
	if err := extractShell(url, tmp); err != nil {
		return "", fmt.Errorf("descargar Chromium (%s), o configura DORY_CHROMIUM: %w", platform, err)
	}
	if err := os.Chmod(filepath.Join(tmp, folder, name), 0755); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, dest); err != nil {
		if _, other := os.Stat(bin); other != nil {
			return "", err
		}
	}
	return bin, nil
}

func extractShell(url, dir string) error {
	client := http.Client{Timeout: 4 * time.Minute}
	resp, err := client.Get(url)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("Chrome for Testing: %s", resp.Status)
	}
	archive := filepath.Join(dir, "shell.zip")
	f, err := os.Create(archive)
	if err != nil {
		return err
	}
	defer os.Remove(archive)
	_, err = io.Copy(f, io.LimitReader(resp.Body, 256<<20))
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	z, err := zip.OpenReader(archive)
	if err != nil {
		return err
	}
	defer z.Close()
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	remaining := int64(768 << 20)
	for _, entry := range z.File {
		if entry.FileInfo().IsDir() {
			continue
		}
		if !entry.Mode().IsRegular() || entry.UncompressedSize64 > uint64(remaining) {
			return fmt.Errorf("entrada no válida: %s", entry.Name)
		}
		remaining -= int64(entry.UncompressedSize64)
		path := filepath.FromSlash(entry.Name)
		if err := root.MkdirAll(filepath.Dir(path), 0755); err != nil {
			return err
		}
		src, err := entry.Open()
		if err != nil {
			return err
		}
		dst, err := root.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, entry.Mode().Perm()|0600)
		if err != nil {
			src.Close()
			return err
		}
		_, err = io.Copy(dst, src)
		src.Close()
		closeErr := dst.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}
