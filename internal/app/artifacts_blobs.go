package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/data"
)

// DefaultMaxPDFSize is the default maximum size of an uploaded PDF (50 MiB).
const DefaultMaxPDFSize = 50 << 20

var (
	pdfMagic    = []byte("%PDF-")
	sha256HexRe = regexp.MustCompile(`^[0-9a-f]{64}$`)
	pageMarkRe  = regexp.MustCompile(`(?m)^<!--\s*page\s+(\d+)\s*-->\s*$`)
)

// PDFMetadata is stored in the metadata JSON of a pdf artifact.
type PDFMetadata struct {
	Blob     string `json:"blob"`
	Size     int64  `json:"size"`
	FileName string `json:"file_name,omitempty"`
	Pages    int    `json:"pages"`
}

// ParsePDFMetadata extracts PDFMetadata from an artifact's metadata JSON.
func ParsePDFMetadata(raw json.RawMessage) (PDFMetadata, error) {
	var m PDFMetadata
	if len(raw) == 0 {
		return m, nil
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return m, err
	}
	return m, nil
}

func (s *Artifacts) maxPDFSize() int64 {
	if s.MaxPDFSize > 0 {
		return s.MaxPDFSize
	}
	return DefaultMaxPDFSize
}

func (s *Artifacts) blobsDir() (string, error) {
	if s.DataDir == "" {
		return "", apperr.New(apperr.Internal, "blob storage is not configured")
	}
	return filepath.Join(s.DataDir, "blobs"), nil
}

func (s *Artifacts) blobPath(hash string) (string, error) {
	if !sha256HexRe.MatchString(hash) {
		return "", data.ErrInvalid.Msgf("invalid blob hash %q", hash)
	}
	dir, err := s.blobsDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, hash+".pdf"), nil
}

// ValidatePDF checks that raw is a valid PDF within the configured size limit.
func (s *Artifacts) ValidatePDF(raw []byte) error {
	if int64(len(raw)) > s.maxPDFSize() {
		return apperr.Newf(apperr.PayloadTooLarge, "PDF is %d bytes; the limit is %d", len(raw), s.maxPDFSize())
	}
	if !bytes.HasPrefix(raw, pdfMagic) {
		return data.ErrInvalid.Msgf("file is not a valid PDF")
	}
	return nil
}

// SavePDFBlob validates raw as a PDF, stores it content-addressed by SHA-256,
// and returns the hex digest and byte size.
func (s *Artifacts) SavePDFBlob(raw []byte) (string, int64, error) {
	if err := s.ValidatePDF(raw); err != nil {
		return "", 0, err
	}
	sum := sha256.Sum256(raw)
	hash := hex.EncodeToString(sum[:])
	path, err := s.blobPath(hash)
	if err != nil {
		return "", 0, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return "", 0, err
	}
	if _, err := os.Stat(path); err == nil {
		return hash, int64(len(raw)), nil
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), hash+".*.tmp")
	if err != nil {
		return "", 0, err
	}
	tmpName := tmp.Name()
	if _, err := tmp.Write(raw); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return "", 0, err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return "", 0, err
	}
	if err := os.Rename(tmpName, path); err != nil {
		_ = os.Remove(tmpName)
		return "", 0, err
	}
	return hash, int64(len(raw)), nil
}

// ReadLocalPDFBlob reads a PDF blob only from this node's disk (no mesh fetch).
func (s *Artifacts) ReadLocalPDFBlob(hash string) ([]byte, error) {
	path, err := s.blobPath(hash)
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, data.ErrNotFound.Msgf("blob %q", hash)
	}
	return raw, err
}

// ReadPDFBlob returns the PDF bytes for hash, fetching from connected peers and
// caching locally if not present on this node.
func (s *Artifacts) ReadPDFBlob(ctx context.Context, hash string) ([]byte, error) {
	raw, err := s.ReadLocalPDFBlob(hash)
	if err == nil {
		return raw, nil
	}
	if !errors.Is(err, data.ErrNotFound) || s.FetchBlob == nil {
		return nil, err
	}
	raw, err = s.FetchBlob(ctx, hash)
	if err != nil {
		return nil, err
	}
	if err := s.ValidatePDF(raw); err != nil {
		return nil, err
	}
	sum := sha256.Sum256(raw)
	if hex.EncodeToString(sum[:]) != hash {
		return nil, apperr.New(apperr.Internal, "fetched PDF blob failed checksum verification")
	}
	if _, _, err := s.SavePDFBlob(raw); err != nil {
		return nil, err
	}
	return raw, nil
}

// PDFBlobPath ensures the PDF blob for an artifact is cached locally and
// returns its filesystem path.
func (s *Artifacts) PDFBlobPath(ctx context.Context, artifactID string) (string, PDFMetadata, error) {
	a, err := s.Get(ctx, artifactID)
	if err != nil {
		return "", PDFMetadata{}, err
	}
	if a.Kind != "pdf" {
		return "", PDFMetadata{}, data.ErrInvalid.Msgf("artifact %q is not a pdf", artifactID)
	}
	meta, err := ParsePDFMetadata(a.Metadata)
	if err != nil || meta.Blob == "" {
		return "", meta, data.ErrNotFound.Msgf("artifact %q has no PDF blob", artifactID)
	}
	if _, err := s.ReadPDFBlob(ctx, meta.Blob); err != nil {
		return "", meta, err
	}
	path, err := s.blobPath(meta.Blob)
	return path, meta, err
}

// blobGrace protects a blob uploaded moments ago: the artifact that uses it is
// created by a second request, and until then nothing references it.
const blobGrace = 24 * time.Hour

// PurgeUnusedPDFBlobs removes any local PDF blob not referenced by any artifact
// (active or archived), and the temporary files of interrupted writes. Files
// younger than blobGrace stay.
func (s *Artifacts) PurgeUnusedPDFBlobs(ctx context.Context) error {
	dir, err := s.blobsDir()
	if err != nil {
		return nil
	}
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	all, err := s.Store.Artifacts().ListAll(ctx, data.Filter{Fields: map[string]any{"kind": "pdf"}, IncludeArchived: true})
	if err != nil {
		return err
	}
	used := make(map[string]bool, len(all))
	for _, a := range all {
		if m, err := ParsePDFMetadata(a.Metadata); err == nil && m.Blob != "" {
			used[m.Blob] = true
		}
	}
	cutoff := time.Now().Add(-blobGrace)
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		hash, isPDF := strings.CutSuffix(name, ".pdf")
		unused := isPDF && sha256HexRe.MatchString(hash) && !used[hash]
		if !unused && !strings.HasSuffix(name, ".tmp") {
			continue
		}
		if info, err := e.Info(); err != nil || info.ModTime().After(cutoff) {
			continue
		}
		_ = os.Remove(filepath.Join(dir, name))
	}
	return nil
}

// Pages extracts the requested pages (e.g. "12", "12-14", "1,3,5-7") from a
// PDF artifact's body containing `<!-- page N -->` markers.
func Pages(body, spec string) (string, error) {
	wanted, err := parsePageSpec(spec)
	if err != nil {
		return "", err
	}
	matches := pageMarkRe.FindAllStringSubmatchIndex(body, -1)
	if len(matches) == 0 {
		return "", data.ErrNotFound.Msgf("artifact has no page markers")
	}
	byPage := map[int]string{}
	for i, m := range matches {
		n, _ := strconv.Atoi(body[m[2]:m[3]])
		start := m[0]
		end := len(body)
		if i+1 < len(matches) {
			end = matches[i+1][0]
		}
		byPage[n] = strings.TrimSpace(body[start:end])
	}
	var out []string
	for _, p := range wanted {
		if chunk, ok := byPage[p]; ok {
			out = append(out, chunk)
		}
	}
	if len(out) == 0 {
		return "", data.ErrNotFound.Msgf("none of the requested pages (%s) were found", spec)
	}
	return strings.Join(out, "\n\n"), nil
}

func parsePageSpec(spec string) ([]int, error) {
	spec = strings.TrimSpace(spec)
	if spec == "" {
		return nil, data.ErrInvalid.Msgf("pages is empty")
	}
	var out []int
	seen := map[int]bool{}
	for _, part := range strings.Split(spec, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if a, b, ok := strings.Cut(part, "-"); ok {
			start, err1 := strconv.Atoi(strings.TrimSpace(a))
			end, err2 := strconv.Atoi(strings.TrimSpace(b))
			if err1 != nil || err2 != nil || start <= 0 || end < start || end-start > 200 {
				return nil, data.ErrInvalid.Msgf("invalid page range %q", part)
			}
			for p := start; p <= end; p++ {
				if !seen[p] {
					seen[p] = true
					out = append(out, p)
				}
			}
		} else {
			p, err := strconv.Atoi(part)
			if err != nil || p <= 0 {
				return nil, data.ErrInvalid.Msgf("invalid page number %q", part)
			}
			if !seen[p] {
				seen[p] = true
				out = append(out, p)
			}
		}
	}
	if len(out) == 0 {
		return nil, data.ErrInvalid.Msgf("invalid pages %q", spec)
	}
	slices.Sort(out)
	return out, nil
}

// MaxPDFSizeLimit exposes the configured limit for HTTP request bounds.
func (s *Artifacts) MaxPDFSizeLimit() int64 {
	return s.maxPDFSize()
}

// FormatPDFBlobNotFound formats a clear error when a PDF is not available offline.
func FormatPDFBlobNotFound(hash string) error {
	return fmt.Errorf("%w: PDF not available offline (%s)", data.ErrNotFound, hash)
}
