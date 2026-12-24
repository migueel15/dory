package devnode

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/migueel15/dory/internal/cmdexec"
)

func TestClipGeneratesFiles(t *testing.T) {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg no está instalado")
	}
	dir := t.TempDir()
	original := filepath.Join(dir, "prueba.mp4")
	cmd := cmdexec.Command(ffmpeg,
		"-y", "-v", "error",
		"-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=30",
		"-f", "lavfi", "-i", "color=c=black:size=320x240:rate=30:duration=3",
		"-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0",
		"-c:v", "libx264", "-pix_fmt", "yuv420p",
		original,
	)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("generar vídeo: %v: %s", err, stderr.String())
	}
	before, err := os.ReadFile(original)
	if err != nil {
		t.Fatal(err)
	}

	result, err := Clip(original, true)
	if err != nil {
		t.Fatal(err)
	}
	if !filepath.IsAbs(result.Clip) || !filepath.IsAbs(result.Poster) || !filepath.IsAbs(result.GIF) {
		t.Fatalf("rutas no absolutas: %+v", result)
	}
	if result.Clip != filepath.Join(dir, "prueba-clip.mp4") ||
		result.Poster != filepath.Join(dir, "prueba-poster.png") ||
		result.GIF != filepath.Join(dir, "prueba-clip.gif") {
		t.Fatalf("rutas inesperadas: %+v", result)
	}
	for _, path := range []string{result.Clip, result.Poster, result.GIF} {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		if info.Size() == 0 {
			t.Fatalf("%s está vacío", path)
		}
	}
	if result.ClipBytes < 1 || result.GIFBytes < 1 {
		t.Fatalf("tamaños inválidos: %+v", result)
	}
	after, err := os.ReadFile(original)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, after) {
		t.Fatal("el original cambió")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".dory-clip-") {
			t.Fatalf("quedó un temporal: %s", entry.Name())
		}
	}

	if ffprobe, err := exec.LookPath("ffprobe"); err == nil {
		duration := func(path string) float64 {
			out, err := cmdexec.Command(ffprobe, "-v", "error", "-show_entries", "format=duration",
				"-of", "default=nw=1:nk=1", path).Output()
			if err != nil {
				t.Fatalf("ffprobe %s: %v", path, err)
			}
			value, err := strconv.ParseFloat(strings.TrimSpace(string(out)), 64)
			if err != nil {
				t.Fatalf("duración de %s: %v", path, err)
			}
			return value
		}
		originalDuration := duration(original)
		clipDuration := duration(result.Clip)
		if clipDuration >= originalDuration {
			t.Fatalf("el MP4 dura %.3fs y el original %.3fs", clipDuration, originalDuration)
		}
	}
}

func TestClipPathErrorsWithoutFFmpeg(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	dir := t.TempDir()
	if _, err := Clip(filepath.Join(dir, "no-existe.mp4"), false); err == nil || !strings.Contains(err.Error(), "no existe") {
		t.Fatalf("archivo inexistente: %v", err)
	}
	if _, err := Clip(dir, false); err == nil || !strings.Contains(err.Error(), "archivo regular") {
		t.Fatalf("carpeta: %v", err)
	}
	file := filepath.Join(dir, "video.mp4")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Clip(file, false); err == nil || !strings.Contains(err.Error(), "ffmpeg") {
		t.Fatalf("sin ffmpeg: %v", err)
	}
}
