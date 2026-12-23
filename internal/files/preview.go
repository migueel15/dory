package files

import (
	"bytes"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/migueel15/dory/internal/apperr"
)

// PreviewReference reads one explicitly requested local document. Never pass
// this path to the workspace service or expose its parent as a new Root.
func PreviewReference(path string) ([]byte, string, error) {
	denied := apperr.New(apperr.Forbidden, "file unavailable for preview")
	native := filepath.FromSlash(path)
	if !filepath.IsAbs(native) || strings.HasPrefix(path, "//") || filepath.Clean(native) != native || strings.ContainsAny(native[len(filepath.VolumeName(native)):], ":\x00") {
		return nil, "", denied
	}
	info, err := os.Lstat(native)
	if os.IsNotExist(err) {
		return nil, "", apperr.New(apperr.NotFound, "file not found")
	}
	if err != nil || !info.Mode().IsRegular() {
		return nil, "", denied
	}
	real, err := filepath.EvalSymlinks(native)
	if err != nil || real != native && !(filepath.VolumeName(native) != "" && strings.EqualFold(real, native)) {
		return nil, "", denied
	}
	const textLimit = 2 << 20
	limit := int64(textLimit)
	ext := strings.ToLower(filepath.Ext(native))
	switch ext {
	case ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp":
		limit = 32 << 20
	case ".md", ".markdown", ".txt", ".html", ".htm", ".js", ".ts", ".tsx", ".jsx", ".py", ".go", ".css", ".json", ".yaml", ".yml", ".toml", ".csv", ".xml", ".log", ".rs", ".java", ".c", ".cpp", ".h", ".sh", ".sql":
	default:
		return nil, "", apperr.New(apperr.Invalid, "unsupported document")
	}
	tooLarge := apperr.New(apperr.PayloadTooLarge, "preview too large")
	if info.Size() > limit {
		return nil, "", tooLarge
	}
	f, err := os.Open(native)
	if err != nil {
		return nil, "", denied
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, "", denied
	}
	content, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, "", denied
	}
	if int64(len(content)) > limit {
		return nil, "", tooLarge
	}
	kind := http.DetectContentType(content)
	if limit == textLimit {
		if utf8.Valid(content) && !bytes.ContainsRune(content, 0) {
			return content, "text/plain", nil
		}
	} else if (ext == ".pdf" && kind == "application/pdf") || (ext != ".pdf" && (kind == "image/png" || kind == "image/jpeg" || kind == "image/gif" || kind == "image/webp")) {
		return content, kind, nil
	}
	return nil, "", apperr.New(apperr.Invalid, "unsupported document")
}
