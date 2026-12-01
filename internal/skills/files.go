package skills

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/migueel15/dory/internal/data"
)

const (
	// BinaryPrefix marks base64-encoded binary payloads in data.Skill.Files.
	BinaryPrefix = "base64:"
	// MaxFileBytes is the maximum decoded size of a single file in a skill (2 MB).
	MaxFileBytes = 2 << 20
	// MaxSkillBytes is the maximum total decoded size of all files in a skill (10 MB).
	MaxSkillBytes = 10 << 20
)

// IsBinaryBytes reports whether raw should be stored as base64 rather than UTF-8 text.
func IsBinaryBytes(raw []byte) bool {
	return bytes.IndexByte(raw, 0) >= 0 || !utf8.Valid(raw)
}

// IsBinaryContent reports whether a stored file value is base64-encoded.
func IsBinaryContent(stored string) bool {
	return strings.HasPrefix(stored, BinaryPrefix)
}

// EncodeFile encodes raw bytes for storage in data.Skill.Files: plain UTF-8
// for text files and "base64:<data>" for binary files.
func EncodeFile(raw []byte) string {
	if IsBinaryBytes(raw) {
		return BinaryPrefix + base64.StdEncoding.EncodeToString(raw)
	}
	return string(raw)
}

// DecodeFile decodes a stored file value back to raw bytes. It also reports
// whether the value was stored as binary.
func DecodeFile(stored string) ([]byte, bool, error) {
	if b64, ok := strings.CutPrefix(stored, BinaryPrefix); ok {
		raw, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			return nil, true, data.ErrInvalid.Msgf("invalid base64 file content: %v", err)
		}
		return raw, true, nil
	}
	return []byte(stored), false, nil
}

// ValidateFilePath normalizes and validates a relative path inside a skill folder.
func ValidateFilePath(p string) (string, error) {
	if p == "" {
		return "", data.ErrInvalid.Msgf("file path is required")
	}
	if strings.ContainsRune(p, 0) {
		return "", data.ErrInvalid.Msgf("bad file path %q", p)
	}
	if filepath.IsAbs(p) || strings.HasPrefix(p, "/") || strings.HasPrefix(p, "\\") {
		return "", data.ErrInvalid.Msgf("bad file path %q", p)
	}
	slash := strings.ReplaceAll(p, "\\", "/")
	clean := path.Clean(slash)
	if clean == "." || clean == ".." || strings.HasPrefix(clean, "../") || strings.HasPrefix(clean, "/") || clean == "SKILL.md" {
		return "", data.ErrInvalid.Msgf("bad file path %q", p)
	}
	return clean, nil
}

// ValidateFiles validates paths, base64 payloads and size limits for a skill's files map.
func ValidateFiles(files map[string]string) (map[string]string, error) {
	if len(files) == 0 {
		return map[string]string{}, nil
	}
	out := make(map[string]string, len(files))
	var total int
	for p, content := range files {
		clean, err := ValidateFilePath(p)
		if err != nil {
			return nil, err
		}
		raw, _, err := DecodeFile(content)
		if err != nil {
			return nil, data.ErrInvalid.Msgf("file %q: %v", clean, err)
		}
		if len(raw) > MaxFileBytes {
			return nil, data.ErrInvalid.Msgf("file %q exceeds %d bytes limit", clean, MaxFileBytes)
		}
		total += len(raw)
		if total > MaxSkillBytes {
			return nil, data.ErrInvalid.Msgf("skill files exceed %d bytes total limit", MaxSkillBytes)
		}
		out[clean] = content
	}
	return out, nil
}

// fileMode returns 0o755 for scripts (shebang or under scripts/) and 0o644 otherwise.
func fileMode(relPath string, content []byte) os.FileMode {
	if bytes.HasPrefix(content, []byte("#!")) {
		return 0o755
	}
	slash := filepath.ToSlash(relPath)
	if strings.HasPrefix(slash, "scripts/") {
		return 0o755
	}
	return 0o644
}

// FindByIDOrName looks up a non-archived skill by ID or exact name.
func FindByIDOrName(ctx context.Context, store *data.Store, idOrName string) (data.Skill, error) {
	if idOrName == "" {
		return data.Skill{}, data.ErrInvalid.Msgf("skill id or name is required")
	}
	if s, err := store.Skills().Get(ctx, idOrName); err == nil {
		return s, nil
	} else if !errors.Is(err, data.ErrNotFound) {
		return data.Skill{}, err
	}
	all, err := store.Skills().ListAll(ctx, data.Filter{})
	if err != nil {
		return data.Skill{}, err
	}
	for _, s := range all {
		if s.Name == idOrName {
			return s, nil
		}
	}
	return data.Skill{}, data.ErrNotFound.Msgf("skill %q not found", idOrName)
}

// WriteFile adds or updates a single file in a skill and bumps its version.
func WriteFile(ctx context.Context, store *data.Store, skillID, relPath string, raw []byte) (data.Skill, error) {
	clean, err := ValidateFilePath(relPath)
	if err != nil {
		return data.Skill{}, err
	}
	if len(raw) > MaxFileBytes {
		return data.Skill{}, data.ErrInvalid.Msgf("file %q exceeds %d bytes limit", clean, MaxFileBytes)
	}
	s, err := store.Skills().Get(ctx, skillID)
	if err != nil {
		return data.Skill{}, err
	}
	next := make(map[string]string, len(s.Files)+1)
	for k, v := range s.Files {
		next[k] = v
	}
	next[clean] = EncodeFile(raw)
	s.Files = next
	return Save(ctx, store, s)
}

// DeleteFile removes a single file from a skill and bumps its version.
func DeleteFile(ctx context.Context, store *data.Store, skillID, relPath string) (data.Skill, error) {
	clean, err := ValidateFilePath(relPath)
	if err != nil {
		return data.Skill{}, err
	}
	s, err := store.Skills().Get(ctx, skillID)
	if err != nil {
		return data.Skill{}, err
	}
	if _, ok := s.Files[clean]; !ok {
		return data.Skill{}, data.ErrNotFound.Msgf("file %q not found in skill %q", clean, s.Name)
	}
	next := make(map[string]string, len(s.Files)-1)
	for k, v := range s.Files {
		if k != clean {
			next[k] = v
		}
	}
	s.Files = next
	return Save(ctx, store, s)
}

// RenameFile moves a file inside a skill to a new relative path and bumps its version.
func RenameFile(ctx context.Context, store *data.Store, skillID, oldPath, newPath string) (data.Skill, error) {
	oldClean, err := ValidateFilePath(oldPath)
	if err != nil {
		return data.Skill{}, err
	}
	newClean, err := ValidateFilePath(newPath)
	if err != nil {
		return data.Skill{}, err
	}
	s, err := store.Skills().Get(ctx, skillID)
	if err != nil {
		return data.Skill{}, err
	}
	content, ok := s.Files[oldClean]
	if !ok {
		return data.Skill{}, data.ErrNotFound.Msgf("file %q not found in skill %q", oldClean, s.Name)
	}
	if oldClean == newClean {
		return s, nil
	}
	if _, exists := s.Files[newClean]; exists {
		return data.Skill{}, data.ErrConflict.Msgf("file %q already exists in skill %q", newClean, s.Name)
	}
	next := make(map[string]string, len(s.Files))
	for k, v := range s.Files {
		if k != oldClean {
			next[k] = v
		}
	}
	next[newClean] = content
	s.Files = next
	return Save(ctx, store, s)
}

// ImportOptions configures ImportDir.
type ImportOptions struct {
	Name      string
	Overwrite bool
	Targets   data.SkillTargets
}

var ignoredDirNames = map[string]bool{
	".git":         true,
	"node_modules": true,
	"__pycache__":  true,
}

var ignoredFileNames = map[string]bool{
	".DS_Store": true,
}

// ImportDir imports a local skill directory (SKILL.md + all supporting files)
// into the catalog, creating a new skill or updating an existing one when Overwrite is true.
func ImportDir(ctx context.Context, store *data.Store, dirPath string, opts ImportOptions) (data.Skill, error) {
	if strings.TrimSpace(dirPath) == "" {
		return data.Skill{}, data.ErrInvalid.Msgf("path is required")
	}
	if strings.HasPrefix(dirPath, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			dirPath = filepath.Join(home, dirPath[2:])
		}
	}
	absDir, err := filepath.Abs(dirPath)
	if err != nil {
		return data.Skill{}, data.ErrInvalid.Msgf("bad path %q: %v", dirPath, err)
	}
	info, err := os.Stat(absDir)
	if err != nil {
		return data.Skill{}, data.ErrNotFound.Msgf("directory %q not found: %v", dirPath, err)
	}
	if !info.IsDir() {
		return data.Skill{}, data.ErrInvalid.Msgf("%q is not a directory", dirPath)
	}

	skillMDPath := filepath.Join(absDir, "SKILL.md")
	rawMD, err := os.ReadFile(skillMDPath)
	if err != nil {
		return data.Skill{}, data.ErrInvalid.Msgf("SKILL.md not found in %q", dirPath)
	}

	var sk data.Skill
	if parsed, err := parseSkillMD(string(rawMD)); err == nil {
		sk = parsed
	} else {
		sk = data.Skill{BodyMD: strings.TrimSpace(string(rawMD)), Files: map[string]string{}}
	}
	if opts.Name != "" {
		sk.Name = opts.Name
	}
	if sk.Name == "" {
		sk.Name = filepath.Base(absDir)
	}

	files := map[string]string{}
	var total int
	err = filepath.WalkDir(absDir, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if p == absDir {
			return nil
		}
		base := d.Name()
		if d.IsDir() {
			if ignoredDirNames[base] {
				return filepath.SkipDir
			}
			return nil
		}
		if ignoredFileNames[base] {
			return nil
		}
		rel, err := filepath.Rel(absDir, p)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if rel == "SKILL.md" {
			return nil
		}
		raw, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		if len(raw) > MaxFileBytes {
			return data.ErrInvalid.Msgf("file %q exceeds %d bytes limit", rel, MaxFileBytes)
		}
		total += len(raw)
		if total > MaxSkillBytes {
			return data.ErrInvalid.Msgf("skill files exceed %d bytes total limit", MaxSkillBytes)
		}
		files[rel] = EncodeFile(raw)
		return nil
	})
	if err != nil {
		return data.Skill{}, err
	}
	sk.Files = files
	sk.Targets = opts.Targets

	all, err := store.Skills().ListAll(ctx, data.Filter{})
	if err != nil {
		return data.Skill{}, err
	}
	for _, existing := range all {
		if existing.Name == sk.Name {
			if !opts.Overwrite {
				return data.Skill{}, data.ErrConflict.Msgf("skill %q already exists (set overwrite to update)", sk.Name)
			}
			sk.ID = existing.ID
			if len(opts.Targets.Nodes) == 0 && len(opts.Targets.Harnesses) == 0 {
				sk.Targets = existing.Targets
			}
			break
		}
	}
	return Save(ctx, store, sk)
}
