package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/migueel15/dory/internal/data"
)

const ImageLimit = 12 << 20

// Limit simultaneous raster decodes when opening a long illustrated document.
var imageDecoders = make(chan struct{}, 2)
var invalidImage = data.ErrInvalid.Msgf("invalid image")

// ReadImageBytes bounds input. StoreImage and the response writer independently
// validate the bytes before persisting or serving them.
func ReadImageBytes(r io.Reader) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, ImageLimit+1))
	if err != nil || len(b) == 0 || len(b) > ImageLimit {
		return nil, invalidImage
	}
	return b, nil
}

func ImageType(b []byte) string {
	if len(b) < 6 || len(b) > ImageLimit {
		return ""
	}
	typ := http.DetectContentType(b)
	switch typ {
	case "image/png", "image/jpeg", "image/gif":
		cfg, _, err := image.DecodeConfig(bytes.NewReader(b))
		if err == nil && cfg.Width > 0 && cfg.Height > 0 && int64(cfg.Width)*int64(cfg.Height) <= 40_000_000 {
			imageDecoders <- struct{}{}
			defer func() { <-imageDecoders }()
			if _, _, err = image.Decode(bytes.NewReader(b)); err == nil {
				return typ
			}
		}
	case "image/webp":
		if len(b) > 24 && int(binary.LittleEndian.Uint32(b[4:8])) == len(b)-8 && validWebP(b[12:]) {
			return typ
		}
	default:
		if len(b) > 32 && string(b[4:8]) == "ftyp" && (string(b[8:12]) == "avif" || string(b[8:12]) == "avis") {
			meta, pixels := false, false
			for len(b) >= 8 {
				n := int(binary.BigEndian.Uint32(b))
				if n < 8 || n > len(b) {
					return ""
				}
				switch string(b[4:8]) {
				case "meta":
					meta = n > 12
				case "mdat":
					pixels = n > 8
				}
				b = b[n:]
			}
			if meta && pixels && len(b) == 0 {
				return "image/avif"
			}
		} else if safeSVG(b) {
			return "image/svg+xml"
		}
	}
	return ""
}

func validWebP(chunks []byte) bool {
	pixels := false
	for len(chunks) >= 8 {
		n := int(binary.LittleEndian.Uint32(chunks[4:8]))
		if n < 0 || n > len(chunks)-8 {
			return false
		}
		payload := chunks[8 : 8+n]
		switch string(chunks[:4]) {
		case "VP8 ":
			pixels = n > 10 && string(payload[3:6]) == "\x9d\x01\x2a"
		case "VP8L":
			pixels = n > 5 && payload[0] == 0x2f
		case "VP8X":
			if n != 10 {
				return false
			}
			width := 1 + int(payload[4]) + int(payload[5])<<8 + int(payload[6])<<16
			height := 1 + int(payload[7]) + int(payload[8])<<8 + int(payload[9])<<16
			if int64(width)*int64(height) > 40_000_000 {
				return false
			}
		case "ANMF":
			pixels = n > 24 && (string(payload[16:20]) == "VP8 " || string(payload[16:20]) == "VP8L" || string(payload[16:20]) == "ALPH")
		}
		n += n % 2
		if n > len(chunks)-8 {
			return false
		}
		chunks = chunks[8+n:]
	}
	return pixels && len(chunks) == 0
}

// Allow passive geometry only. Never serve arbitrary XML, CSS or nested resources.
func safeSVG(b []byte) bool {
	d := xml.NewDecoder(bytes.NewReader(b))
	depth, seen := 0, false
	for {
		t, err := d.Token()
		if err != nil {
			return err == io.EOF && seen && depth == 0
		}
		switch e := t.(type) {
		case xml.StartElement:
			if depth == 0 && (seen || e.Name.Local != "svg") {
				return false
			}
			if e.Name.Space != "http://www.w3.org/2000/svg" || depth > 128 {
				return false
			}
			switch e.Name.Local {
			case "svg", "g", "path", "rect", "circle", "ellipse", "polygon", "polyline", "line", "title", "desc", "text", "tspan", "defs", "linearGradient", "radialGradient", "stop":
			default:
				return false
			}
			for _, a := range e.Attr {
				k, v := strings.ToLower(a.Name.Local), strings.ToLower(a.Value)
				if strings.HasPrefix(k, "on") || k == "style" || k == "href" || k == "src" || k == "base" || strings.Contains(v, "url") || strings.ContainsAny(v, "\\") || strings.Contains(v, "/*") {
					return false
				}
			}
			seen = true
			depth++
		case xml.EndElement:
			depth--
		case xml.Directive:
			return false
		case xml.ProcInst:
			if e.Target != "xml" || seen {
				return false
			}
		case xml.CharData:
			if depth == 0 && len(bytes.TrimSpace(e)) != 0 {
				return false
			}
		}
	}
}

func digest(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
func (s *Artifacts) imagePath(key string, cache bool) (string, error) {
	dir, err := s.blobsDir()
	if err != nil {
		return "", err
	}
	if cache {
		return filepath.Join(s.DataDir, "image-cache", digest([]byte(key))), nil
	}
	if !sha256HexRe.MatchString(key) {
		return "", invalidImage
	}
	return filepath.Join(dir, key+".image"), nil
}

// A cache key is the exact requested URL. Only imported bytes enter the mesh.
func (s *Artifacts) StoreImage(b []byte, cacheURL string) (string, error) {
	if ImageType(b) == "" {
		return "", invalidImage
	}
	hash := digest(b)
	key := hash
	if cacheURL != "" {
		key = cacheURL
	}
	path, err := s.imagePath(key, cacheURL != "")
	if err != nil {
		return "", err
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return "", err
	}
	f, err := os.CreateTemp(filepath.Dir(path), "image-*.tmp")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	closeErr := f.Close()
	if err != nil {
		return "", err
	}
	if closeErr != nil {
		return "", closeErr
	}
	return hash, os.Rename(f.Name(), path)
}

func (s *Artifacts) LocalImage(key string, cache bool) ([]byte, error) {
	path, err := s.imagePath(key, cache)
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(path)
	if err != nil || (!cache && digest(b) != key) {
		return nil, data.ErrNotFound
	}
	return b, nil
}

func (s *Artifacts) Image(ctx context.Context, hash string) ([]byte, error) {
	b, err := s.LocalImage(hash, false)
	if err == nil || s.FetchBlob == nil || !sha256HexRe.MatchString(hash) {
		return b, err
	}
	b, err = s.FetchBlob(ctx, hash)
	if err != nil || len(b) > ImageLimit || digest(b) != hash {
		return nil, data.ErrNotFound
	}
	_, err = s.StoreImage(b, "")
	return b, err
}

var imageRef = regexp.MustCompile("dory-image:([0-9a-f]{64})")

func (s *Artifacts) imageRefs(ctx context.Context, history bool) (map[string]bool, error) {
	all, err := s.Store.Artifacts().ListAll(ctx, data.Filter{Fields: map[string]any{"kind": "document"}, IncludeArchived: true})
	if err != nil {
		return nil, err
	}
	used := map[string]bool{}
	add := func(body string) {
		for _, m := range imageRef.FindAllStringSubmatch(body, -1) {
			used[m[1]] = true
		}
	}
	for _, a := range all {
		add(a.Body)
		if history {
			versions, err := s.Store.ArtifactVersions().List(ctx, a.ID)
			if err != nil {
				return nil, err
			}
			for _, v := range versions {
				add(v.Body)
			}
		}
	}
	return used, nil
}

func (s *Artifacts) purgeImages(ctx context.Context) error {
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
	cutoff := time.Now().Add(-blobGrace)
	used, err := s.imageRefs(ctx, true)
	if err != nil {
		return err
	}
	for _, e := range entries {
		hash, ok := strings.CutSuffix(e.Name(), ".image")
		if !ok || !sha256HexRe.MatchString(hash) || used[hash] {
			continue
		}
		if info, err := e.Info(); err == nil && info.ModTime().Before(cutoff) {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
	return nil
}

// Coalesce replication bursts and retry missing resources after reconnects.
func (s *Artifacts) SyncImages(ctx context.Context, changed <-chan struct{}) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		refs, err := s.imageRefs(ctx, false)
		if err == nil {
			for hash := range refs {
				if ctx.Err() != nil {
					return
				}
				path, err := s.imagePath(hash, false)
				if err != nil {
					continue
				}
				if _, err = os.Stat(path); errors.Is(err, os.ErrNotExist) {
					lookup, cancel := context.WithTimeout(ctx, 20*time.Second)
					_, _ = s.Image(lookup, hash)
					cancel()
				}
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-changed:
		case <-tick.C:
		}
	}
}
