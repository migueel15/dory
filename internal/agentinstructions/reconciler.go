package agentinstructions

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/nodestate"
)

// Header opens every managed file so the user knows where to edit it.
const Header = "<!-- Managed by Dory; edit it in Dory > Instrucciones -->"

// maxNodeContent bounds what a state or an adopt reads from the node.
const maxNodeContent = 1 << 20

// Status values of one harness on one node.
const (
	StatusOK       = "ok"
	StatusConflict = "conflict"
	StatusError    = "error"
	StatusAbsent   = "absent"
)

// State is what one harness of this node has of the instructions.
type State struct {
	Harness string `json:"harness"`
	Path    string `json:"path"`
	// Status is "ok" (Dory's copy is installed), "conflict" (a link, a
	// foreign file or a hand edit blocks it), "error" or "absent".
	Status string `json:"status"`
	// Kind is "link", "foreign" or "edited" when Status is conflict.
	Kind string `json:"kind,omitempty"`
	// NodeContent is the node's file, so the user can compare before resolving.
	NodeContent string `json:"node_content,omitempty"`
}

// Reconciler keeps one managed instructions file per installed harness of
// this node. It never writes through a link and never overwrites a file it did
// not write without an explicit restore.
type Reconciler struct {
	Store *Store
	Node  string
	// Targets maps each harness id to the instructions file it reads.
	Targets func() map[string]string
	// Installed reports which harnesses this machine has.
	Installed func(context.Context) []string
	// State remembers the files written by this reconciler.
	State   *nodestate.Store
	DataDir string

	mu   sync.Mutex
	wake chan struct{}
	// run keeps one reconcile, or one conflict resolution, at a time.
	run sync.Mutex
}

// manifest maps each file the reconciler wrote to the hash it wrote.
type manifest map[string]string

func (r *Reconciler) manifestKey() string { return nodestate.KeyInstructionsManifest }

func (r *Reconciler) load(ctx context.Context) (manifest, error) {
	var m manifest
	if _, err := r.State.Get(ctx, r.manifestKey(), &m); err != nil {
		return nil, err
	}
	if m == nil {
		m = make(manifest)
	}
	return m, nil
}

func (r *Reconciler) save(ctx context.Context, m manifest) error {
	return r.State.Put(ctx, r.manifestKey(), m)
}

func hash(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// Changed asks for a reconcile soon; called on every data change.
func (r *Reconciler) Changed(entity string) {
	if entity != "agent_instruction" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.wake == nil {
		r.wake = make(chan struct{}, 1)
	}
	select {
	case r.wake <- struct{}{}:
	default:
	}
}

// Run reconciles at start, on each change and every few minutes.
func (r *Reconciler) Run(ctx context.Context) {
	r.Changed("agent_instruction")
	for {
		r.mu.Lock()
		wake := r.wake
		r.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-wake:
		case <-time.After(5 * time.Minute):
		}
		if err := r.Reconcile(ctx); err != nil {
			log.Printf("instructions: %v", err)
		}
	}
}

// Reconcile writes, updates and removes the managed files of this node.
func (r *Reconciler) Reconcile(ctx context.Context) error {
	r.run.Lock()
	defer r.run.Unlock()
	return r.reconcile(ctx)
}

func (r *Reconciler) reconcile(ctx context.Context) error {
	docs, err := r.Store.Get(ctx)
	if err != nil {
		return err
	}
	if empty(docs) {
		return r.clear(ctx)
	}
	desired := render(docs)
	wantHash := hash([]byte(desired))
	targets := r.targets()
	m, err := r.load(ctx)
	if err != nil {
		return err
	}
	want := map[string]bool{}
	for _, harness := range r.installed(ctx) {
		path := targets[harness]
		if path == "" {
			continue
		}
		want[path] = true
		if err = r.write(path, desired, wantHash, m); err != nil {
			log.Printf("instructions: %s: %v", harness, err)
		}
	}
	for path, h := range m {
		if want[path] {
			continue
		}
		current, err := os.ReadFile(path)
		switch {
		case err == nil && hash(current) == h:
			if err = os.Remove(path); err != nil {
				log.Printf("instructions: remove %s: %v", path, err)
				continue
			}
			delete(m, path)
		case errors.Is(err, os.ErrNotExist):
			delete(m, path)
		case err != nil:
			// Keep it: the path may come back when the harness returns.
		}
	}
	return r.save(ctx, m)
}

// clear handles the empty state: Dory removes only the files it wrote and
// whose content nobody changed, and leaves foreign files untouched.
func (r *Reconciler) clear(ctx context.Context) error {
	m, err := r.load(ctx)
	if err != nil {
		return err
	}
	for path, h := range m {
		current, err := os.ReadFile(path)
		switch {
		case err == nil && hash(current) == h:
			if err = os.Remove(path); err != nil {
				log.Printf("instructions: remove %s: %v", path, err)
				continue
			}
			delete(m, path)
		case errors.Is(err, os.ErrNotExist):
			delete(m, path)
		case err != nil:
			// A link or an unreadable file stays where it is.
		}
	}
	return r.save(ctx, m)
}

// write installs content at path when it is free or still holds what Dory
// wrote. A link, a foreign file or a hand edit is a conflict and stays.
func (r *Reconciler) write(path, content, wantHash string, m manifest) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return r.install(path, content, wantHash, m)
	}
	if err != nil {
		return err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return conflict("link", path)
	}
	if !info.Mode().IsRegular() {
		return conflict("foreign", path)
	}
	current, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if hash(current) == wantHash {
		m[path] = wantHash
		return nil
	}
	if prev, ours := m[path]; ours && prev == hash(current) {
		return r.install(path, content, wantHash, m)
	}
	if _, ours := m[path]; ours {
		return conflict("edited", path)
	}
	return conflict("foreign", path)
}

func (r *Reconciler) install(path, content, wantHash string, m manifest) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		return err
	}
	if err := os.Chmod(path, 0o644); err != nil {
		return err
	}
	m[path] = wantHash
	return nil
}

func conflict(kind, path string) error {
	return &conflictError{kind: kind, path: path}
}

type conflictError struct {
	kind string
	path string
}

func (e *conflictError) Error() string { return "conflicto: " + e.path }

// States lists what each installed harness of this node has right now.
func (r *Reconciler) States(ctx context.Context) ([]State, error) {
	docs, err := r.Store.Get(ctx)
	if err != nil {
		return nil, err
	}
	m, err := r.load(ctx)
	if err != nil {
		return nil, err
	}
	targets := r.targets()
	out := []State{}
	for _, harness := range r.installed(ctx) {
		path := targets[harness]
		if path == "" {
			continue
		}
		out = append(out, r.state(harness, path, docs, m))
	}
	return out, nil
}

func (r *Reconciler) state(harness, path string, docs Docs, m manifest) State {
	st := State{Harness: harness, Path: path, Status: StatusAbsent}
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return st
	}
	if err != nil {
		st.Status = StatusError
		return st
	}
	if info.Mode()&os.ModeSymlink != 0 {
		st.Status, st.Kind = StatusConflict, "link"
		st.NodeContent = readBounded(path)
		return st
	}
	if !info.Mode().IsRegular() {
		st.Status, st.Kind = StatusConflict, "foreign"
		return st
	}
	current, err := os.ReadFile(path)
	if err != nil {
		st.Status = StatusError
		return st
	}
	if empty(docs) {
		st.Status = StatusAbsent
		st.NodeContent = bounded(current)
		return st
	}
	if hash(current) == hash([]byte(render(docs))) {
		st.Status = StatusOK
		return st
	}
	st.NodeContent = bounded(current)
	if _, ours := m[path]; ours {
		st.Status, st.Kind = StatusConflict, "edited"
	} else {
		st.Status, st.Kind = StatusConflict, "foreign"
	}
	return st
}

// Resolve settles one harness of this node. "restore" keeps Dory's copy;
// "adopt" first takes the node's content into doc general or code. In both
// cases the node's file or link is moved to a backup folder and Dory installs
// its own copy. A link is removed, never written through.
func (r *Reconciler) Resolve(ctx context.Context, harness, action, doc string) (string, error) {
	path := r.targets()[harness]
	if path == "" {
		return "", data.ErrInvalid.Msgf("the harness %q has no instructions file", harness).With("reason", "instructions_no_target").With("harness", harness)
	}
	r.run.Lock()
	defer r.run.Unlock()
	docs, err := r.Store.Get(ctx)
	if err != nil {
		return "", err
	}
	switch action {
	case "restore":
	case "adopt":
		if !Valid(doc) {
			return "", data.ErrInvalid.Msgf("adopting needs the document general or code").With("reason", "instructions_no_doc")
		}
		content, err := os.ReadFile(path)
		if err != nil {
			return "", data.ErrInvalid.Msgf("read %s: %v", path, err)
		}
		if len(content) > maxNodeContent {
			return "", data.ErrInvalid.Msgf("the node file is larger than 1 MB").With("reason", "instructions_too_large")
		}
		version := docs.General.Version
		if doc == Code {
			version = docs.Code.Version
		}
		if _, err = r.Store.Save(ctx, doc, stripHeader(content), version); err != nil {
			return "", err
		}
	default:
		return "", data.ErrInvalid.Msgf("action must be restore or adopt")
	}
	backup := filepath.Join(r.DataDir, "instruction-backups", time.Now().UTC().Format("20060102-150405"), harness)
	if err = moveAside(path, filepath.Join(backup, filepath.Base(path))); err != nil {
		return "", err
	}
	m, err := r.load(ctx)
	if err != nil {
		return "", err
	}
	delete(m, path)
	if err = r.save(ctx, m); err != nil {
		return "", err
	}
	return backup, r.reconcile(ctx)
}

// moveAside records a link and removes it, or moves the file to backup. The
// target of a link is never touched.
func moveAside(path, backup string) error {
	if err := os.MkdirAll(filepath.Dir(backup), 0o755); err != nil {
		return err
	}
	if target, err := os.Readlink(path); err == nil {
		if err = os.WriteFile(backup+".link", []byte(target+"\n"), 0o644); err != nil {
			return err
		}
		return os.Remove(path)
	}
	err := os.Rename(path, backup)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// render joins the documents into the managed file. Exact non-empty lines
// that the code document repeats from the general one are left out (code
// fences and structural Markdown stay intact), so a rule shared by both
// documents is installed once. Each document keeps its own repeated lines.
func render(docs Docs) string {
	var b strings.Builder
	b.WriteString(Header)
	b.WriteString("\n")
	seen := map[string]bool{}
	if body := strings.TrimSpace(docs.General.BodyMD); body != "" {
		if kept := uniqueLines(body, seen, true); kept != "" {
			b.WriteString("\n")
			b.WriteString(kept)
			b.WriteString("\n")
		}
	}
	if body := strings.TrimSpace(docs.Code.BodyMD); body != "" {
		if kept := uniqueLines(body, seen, false); kept != "" {
			b.WriteString("\n")
			b.WriteString(kept)
			b.WriteString("\n")
		}
	}
	return b.String()
}

// uniqueLines removes lines of body that already appeared in the other
// document when collect is false, and records body's own lines in seen when
// collect is true. Repeated lines inside one document are never removed, and
// structural Markdown (headings, table separators, rules and fences) is always
// kept.
func uniqueLines(body string, seen map[string]bool, collect bool) string {
	var out []string
	inFence := false
	for _, line := range strings.Split(body, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			inFence = !inFence
			out = append(out, line)
			continue
		}
		if !inFence && trimmed != "" && !structuralLine(trimmed) {
			if collect {
				seen[trimmed] = true
			} else if seen[trimmed] {
				continue
			}
		}
		out = append(out, line)
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

// structuralLine reports Markdown lines that give a document its structure and
// must never be collapsed, even when both documents repeat them.
func structuralLine(trimmed string) bool {
	if strings.HasPrefix(trimmed, "#") {
		return true
	}
	if strings.HasPrefix(trimmed, "|") && strings.Trim(trimmed, "|-: ") == "" {
		return true
	}
	if len(trimmed) >= 3 && strings.Trim(trimmed, "-*_ ") == "" {
		return true
	}
	return false
}

// stripHeader removes the managed header so adopting does not copy it into
// the document, where it would be rendered again.
func stripHeader(raw []byte) string {
	content := strings.TrimSpace(string(raw))
	content = strings.TrimSpace(strings.TrimPrefix(content, Header))
	return content
}

func empty(docs Docs) bool {
	return strings.TrimSpace(docs.General.BodyMD) == "" && strings.TrimSpace(docs.Code.BodyMD) == ""
}

func readBounded(path string) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return bounded(raw)
}

func bounded(raw []byte) string {
	if len(raw) > maxNodeContent {
		return string(raw[:maxNodeContent])
	}
	return string(raw)
}

func (r *Reconciler) targets() map[string]string {
	if r.Targets == nil {
		return nil
	}
	return r.Targets()
}

func (r *Reconciler) installed(ctx context.Context) []string {
	if r.Installed == nil {
		return nil
	}
	return r.Installed(ctx)
}
