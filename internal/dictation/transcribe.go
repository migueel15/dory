package dictation

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/cmdexec"
)

const (
	engineNeMo       = "nemo"
	engineTranscribe = "transcribe"
)

// transcribeBinary finds transcribe-cli (from transcribe.cpp) on every use:
// the configured path (DORY_TRANSCRIBE_BIN), a local runtime binary under
// dictation-models/runtime/transcribe/bin/, or transcribe-cli on PATH.
func (m *LocalModels) transcribeBinary() string {
	if m.transcribeBin != "" {
		path, _ := exec.LookPath(m.transcribeBin)
		return path
	}
	name := "transcribe-cli"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	local := filepath.Join(m.dir, "runtime", "transcribe", "bin", name)
	if info, err := os.Stat(local); err == nil && info.Mode().IsRegular() {
		return local
	}
	path, _ := exec.LookPath("transcribe-cli")
	return path
}

func normalizeTranscriptStyle(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "verbatim":
		return "verbatim"
	default:
		return "clean"
	}
}

func transcribeCLIArgs(modelPath, audioPath, style, language string) []string {
	args := []string{"-m", modelPath, "--style", normalizeTranscriptStyle(style)}
	if lang := strings.TrimSpace(language); lang != "" && lang != "auto" {
		args = append(args, "-l", lang)
	}
	args = append(args, audioPath)
	return args
}

func (m *LocalModels) transcribeCohere(w http.ResponseWriter, r *http.Request, model localModel) error {
	if m.cohereURL != "" {
		return m.proxyCohere(w, r)
	}
	if !m.installed(model) {
		return ErrModelMissing
	}
	useNative := m.transcribeBin == "" && m.transcribeLibInstalled()
	var bin string
	if !useNative {
		bin = m.transcribeBinary()
		if bin == "" {
			return ErrUnavailable
		}
	}
	if err := r.ParseMultipartForm(12 << 20); err != nil {
		return err
	}
	file, _, err := r.FormFile("file")
	if err != nil {
		return err
	}
	defer file.Close()

	style := r.FormValue("transcript_mode")
	if style == "" {
		style = r.FormValue("style")
	}
	language := r.FormValue("language")

	if useNative {
		wav, err := io.ReadAll(io.LimitReader(file, 12<<20))
		if err != nil {
			return err
		}
		text, err := m.transcribeNative.transcribeWAV(m.transcribeLibPath(), m.path(model), wav, style, language)
		if err != nil {
			return err
		}
		w.Header().Set("Content-Type", "application/json")
		return json.NewEncoder(w).Encode(map[string]string{
			"text": text,
		})
	}

	tmp, err := os.CreateTemp("", "dory-cohere-*.wav")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if _, err := io.Copy(tmp, file); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	args := transcribeCLIArgs(m.path(model), tmpPath, style, language)
	cmd := cmdexec.CommandContext(ctx, bin, args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("transcribe-cli: %s", msg)
	}

	w.Header().Set("Content-Type", "application/json")
	return json.NewEncoder(w).Encode(map[string]string{
		"text": strings.TrimSpace(stdout.String()),
	})
}

func (m *LocalModels) proxyCohere(w http.ResponseWriter, r *http.Request) error {
	target, err := url.Parse(strings.TrimRight(m.cohereURL, "/"))
	if err != nil || target.Scheme == "" || target.Host == "" {
		return errors.New("DORY_COHERE_TRANSCRIBE_URL no es válida")
	}
	proxy := httputil.ReverseProxy{Rewrite: func(req *httputil.ProxyRequest) {
		req.SetURL(target)
		req.Out.URL.Path, req.Out.URL.RawPath, req.Out.URL.RawQuery = "/v1/audio/transcriptions", "", ""
		req.Out.Header.Del("Cookie")
		req.Out.Header.Del("Origin")
	}}
	proxy.ServeHTTP(w, r)
	return nil
}
