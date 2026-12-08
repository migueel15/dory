package dictation

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

// transcribeVersion is the transcribe.cpp release Dory downloads when the node
// has no local transcribe-cli or external Cohere server configured.
const transcribeVersion = "0.6.0"

var transcribeAssets = map[string]engineAsset{
	"linux/amd64":   {"linux-x86_64-cpu-vulkan.tar.gz", "6c5825c73f98f7413c66450fabb31e9c3213434f9491356aa78e09ea8964da6d", 22614272},
	"linux/arm64":   {"linux-aarch64-cpu-vulkan.tar.gz", "22f68478b923c78cb3a9bd2e7a014dc3f978397db81cffc379d47c53299184f4", 18271700},
	"darwin/arm64":  {"macos-arm64-metal.tar.gz", "fd0449374270bf29e38669dbb503d9ab646b0ee6f04a6fff208f2e76c41bde2a", 2823711},
	"darwin/amd64":  {"macos-x86_64-cpu.tar.gz", "0b5382a82b973c6d2bed58a6fb309af0eb863fc3296a220d5f548dc2c7c3967f", 1913238},
	"windows/amd64": {"windows-x86_64-cpu-vulkan.tar.gz", "d30604227513b5b6545544940806379b5d4e2349efd47265d4db6611cdab453f", 18044508},
}

func transcribePlatformAsset() (engineAsset, bool) {
	asset, ok := transcribeAssets[runtime.GOOS+"/"+runtime.GOARCH]
	return asset, ok
}

func (m *LocalModels) transcribeEngineDir() string {
	return filepath.Join(m.dir, "runtime", "transcribe", transcribeVersion)
}

func transcribeLibFilename() string {
	switch runtime.GOOS {
	case "darwin":
		return "libtranscribe.dylib"
	case "windows":
		return "transcribe.dll"
	default:
		return "libtranscribe.so"
	}
}

func (m *LocalModels) transcribeLibPath() string {
	return filepath.Join(m.transcribeEngineDir(), transcribeLibFilename())
}

func (m *LocalModels) transcribeLibInstalled() bool {
	info, err := os.Stat(m.transcribeLibPath())
	return err == nil && info.Mode().IsRegular()
}

// ensureTranscribeEngine downloads the native libtranscribe runtime for this
// platform when neither a CLI binary nor the native library is installed.
func (m *LocalModels) ensureTranscribeEngine() error {
	m.engineMu.Lock()
	defer m.engineMu.Unlock()
	if m.transcribeBinary() != "" || m.transcribeLibInstalled() {
		return nil
	}
	asset, ok := transcribePlatformAsset()
	if !ok {
		return errors.New("transcribe.cpp no publica motor para esta plataforma")
	}
	if err := os.MkdirAll(filepath.Dir(m.transcribeEngineDir()), 0700); err != nil {
		return err
	}
	archive, err := os.CreateTemp(m.dir, "transcribe-native-*.part")
	if err != nil {
		return err
	}
	defer os.Remove(archive.Name())
	defer archive.Close()
	ctx, cancel := context.WithTimeout(m.ctx, 10*time.Minute)
	defer cancel()
	name := "transcribe-native-" + transcribeVersion + "-" + asset.File
	address := "https://github.com/handy-computer/transcribe.cpp/releases/download/v" + transcribeVersion + "/" + name
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return errors.New("no se pudo descargar el motor transcribe.cpp")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("GitHub respondió HTTP %d al descargar transcribe.cpp", resp.StatusCode)
	}
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(archive, hash), io.LimitReader(resp.Body, asset.Bytes+1))
	if err != nil {
		return err
	}
	if size != asset.Bytes || hex.EncodeToString(hash.Sum(nil)) != asset.SHA {
		return errors.New("el motor transcribe.cpp descargado no coincide con el SHA-256 esperado")
	}
	staging, err := os.MkdirTemp(filepath.Dir(m.transcribeEngineDir()), "extract-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(staging)
	if err := extractTarGz(archive.Name(), staging); err != nil {
		return fmt.Errorf("no se pudo descomprimir transcribe.cpp: %w", err)
	}
	os.RemoveAll(m.transcribeEngineDir())
	return os.Rename(staging, m.transcribeEngineDir())
}
