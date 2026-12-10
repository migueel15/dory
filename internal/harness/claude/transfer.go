package claude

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

func encodeProjectDir(cwd string) string {
	if cwd == "" {
		return "default"
	}
	r := strings.NewReplacer("/", "-", "\\", "-", ":", "-")
	return r.Replace(filepath.Clean(cwd))
}

func rewriteWorktree(data []byte, srcWorktree, dstWorktree string) []byte {
	if srcWorktree == "" || dstWorktree == "" || srcWorktree == dstWorktree {
		return data
	}
	srcJSON, err1 := json.Marshal(srcWorktree)
	dstJSON, err2 := json.Marshal(dstWorktree)
	if err1 != nil || err2 != nil || len(srcJSON) < 2 || len(dstJSON) < 2 {
		return data
	}
	// Replace the JSON-escaped path content (without surrounding quotes) so both
	// exact fields ("cwd":"<src>") and nested paths ("<src>/foo") are updated.
	return bytes.ReplaceAll(data, srcJSON[1:len(srcJSON)-1], dstJSON[1:len(dstJSON)-1])
}

func (c Claude) ExportSession(p harness.Paths, sessionID string) (*harness.SessionPackage, error) {
	if sessionID == "" {
		return nil, nil
	}
	file := c.SessionFile(p, sessionID)
	if file == "" {
		return nil, nil
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	return &harness.SessionPackage{
		SessionID: sessionID,
		RelPath:   filepath.Base(file),
		Data:      data,
	}, nil
}

func (c Claude) ImportSession(p harness.Paths, pkg *harness.SessionPackage, srcWorktree, dstWorktree string) (string, error) {
	if pkg == nil || pkg.SessionID == "" || len(pkg.Data) == 0 {
		return "", nil
	}
	dir := filepath.Join(kit.AccountDir(p, c), "projects", encodeProjectDir(dstWorktree))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	dst := filepath.Join(dir, pkg.SessionID+".jsonl")
	rewritten := rewriteWorktree(pkg.Data, srcWorktree, dstWorktree)
	if err := os.WriteFile(dst, rewritten, 0o600); err != nil {
		return "", fmt.Errorf("write claude session: %w", err)
	}
	return pkg.SessionID, nil
}
