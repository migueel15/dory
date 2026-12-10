package codex

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit"
)

func rewriteWorktree(data []byte, srcWorktree, dstWorktree string) []byte {
	if srcWorktree == "" || dstWorktree == "" || srcWorktree == dstWorktree {
		return data
	}
	srcJSON, err1 := json.Marshal(srcWorktree)
	dstJSON, err2 := json.Marshal(dstWorktree)
	if err1 != nil || err2 != nil || len(srcJSON) < 2 || len(dstJSON) < 2 {
		return data
	}
	return bytes.ReplaceAll(data, srcJSON[1:len(srcJSON)-1], dstJSON[1:len(dstJSON)-1])
}

func (c Codex) ExportSession(p harness.Paths, sessionID string) (*harness.SessionPackage, error) {
	if sessionID == "" {
		return nil, nil
	}
	file := c.SessionFile(p, sessionID)
	if file == "" {
		return nil, nil
	}
	sessionsRoot := filepath.Join(kit.AccountDir(p, c), "sessions")
	rel, err := filepath.Rel(sessionsRoot, file)
	if err != nil || strings.HasPrefix(rel, "..") {
		rel = filepath.Base(file)
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	return &harness.SessionPackage{
		SessionID: sessionID,
		RelPath:   filepath.ToSlash(rel),
		Data:      data,
	}, nil
}

func (c Codex) ImportSession(p harness.Paths, pkg *harness.SessionPackage, srcWorktree, dstWorktree string) (string, error) {
	if pkg == nil || pkg.SessionID == "" || len(pkg.Data) == 0 {
		return "", nil
	}
	rel := filepath.Clean(filepath.FromSlash(pkg.RelPath))
	if rel == "" || rel == "." || filepath.IsAbs(rel) || strings.HasPrefix(rel, "..") {
		rel = "rollout-" + pkg.SessionID + ".jsonl"
	}
	dst := filepath.Join(kit.AccountDir(p, c), "sessions", rel)
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return "", err
	}
	rewritten := rewriteWorktree(pkg.Data, srcWorktree, dstWorktree)
	if err := os.WriteFile(dst, rewritten, 0o600); err != nil {
		return "", fmt.Errorf("write codex session: %w", err)
	}
	return pkg.SessionID, nil
}
