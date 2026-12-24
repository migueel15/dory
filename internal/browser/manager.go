// Package browser gives every thread of a node its own browser: tabs the
// agent opens, drives and captures with or without anybody watching. A tab
// lives in the node's headless Chromium, or in a native view of the desktop
// app while the user has it on screen; the agent drives both through CDP.
package browser

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/i18n"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	timeoutShort   = 5 * time.Second
	maxLive        = 24
	maxLiveThread  = 4
	idleTab        = 10 * time.Minute
	maxConsole     = 200
	maxConsoleText = 4000
	// desktopWait is how long a tab waits for the desktop app to show it.
	desktopWait = 5 * time.Second

	// TargetAuto picks the visible native view, or the node's Chromium when
	// nobody watches; TargetNative requires a visible native view; and
	// TargetInternal keeps the page hidden in the node's Chromium.
	TargetAuto     = "auto"
	TargetNative   = "native"
	TargetInternal = "internal"
)

// errNoNativeView refuses to open a page when the thread has no visible
// native view to show it.
var errNoNativeView = errors.New("no hay ninguna vista nativa visible en este hilo: abre el panel de Dory o usa el destino auto o internal")

// OpenOptions is how OpenWithOptions opens a page.
type OpenOptions struct {
	// Reveal asks connected clients to show the shared panel before native navigation.
	Reveal func()
	URL    string
	NewTab bool
	Hidden bool
	Target string
	Width  int
	Height int
}

// ScreenshotOptions is what ScreenshotWithOptions captures.
type ScreenshotOptions struct {
	TabID    string
	Target   string
	FullPage bool
	Width    int
	Height   int
}

// normalizeTarget resolves the aliases of a target and rejects the rest.
func normalizeTarget(target string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(target)) {
	case "", TargetAuto:
		return TargetAuto, nil
	case TargetNative, "desktop":
		return TargetNative, nil
	case TargetInternal, "headless", "node":
		return TargetInternal, nil
	}
	return "", fmt.Errorf("destino de navegador desconocido %q: usa auto, native o internal", target)
}

// ErrUserControl refuses the agent's actions while the user drives the tab.
var ErrUserControl = apperr.New(apperr.UserControl, "the user took control of the browser: you can read and capture, but not act until they hand it back")

// Tab is one tab of a thread's browser.
type Tab struct {
	ID       string `json:"id"`
	URL      string `json:"url"`
	Title    string `json:"title"`
	Position int    `json:"position"`
	Active   bool   `json:"active"`
	// Backend is where the page runs now: node, desktop, or empty when closed.
	Backend string `json:"backend"`
	// Internal marks a page hidden in the node's Chromium, outside the panel.
	Internal bool `json:"internal,omitempty"`
}

// State is what the panel draws.
type State struct {
	Tabs         []Tab `json:"tabs"`
	InternalTabs []Tab `json:"internal_tabs,omitempty"`
	UserControl  bool  `json:"user_control"`
	ViewWidth    int   `json:"view_width"`
}

// validViewWidth accepts filling the panel (0) or a width in pixels.
func validViewWidth(width int) bool {
	return width == 0 || width >= 200 && width <= 4000
}

// Manager owns the browsers of the threads of this node.
type Manager struct {
	DB *sql.DB
	// Profile is the directory of the headless Chromium profile.
	Profile string
	// Changed tells the clients of the node that a thread's browser changed.
	Changed func(threadID string)
	// SearchEngine returns the id of the engine the address bar searches
	// with; nil or an unknown id is Google.
	SearchEngine func() string

	mu       sync.Mutex
	openMu   sync.Mutex
	chrome   *chrome
	live     map[string]*page
	internal map[string]*page
	threads  map[string]*thread
	themes   map[string]string
}

type thread struct {
	userControl bool
	viewWidth   int
	clients     map[*Client]struct{}
}

// page is a live tab.
type page struct {
	tab, thread string
	target      Target
	backend     string
	targetID    string
	used        time.Time
	console     []ConsoleEntry
	pending     map[string]networkRequest
	netSeq      uint64
	viewers     map[*Client]struct{}
	casting     bool
	// Internal pages are hidden in the node's Chromium: never a tab of the
	// user, never active, never announced to the panel.
	internal  bool
	url       string
	title     string
	width     int
	height    int
	theme     string
	recording bool
	rec       *recording
	// touch makes the page a phone's: a finger instead of a mouse.
	touch bool
	// mods are the modifier keys the agent holds.
	mods atomic.Int32
	// Where the agent left the mouse, once it has moved it.
	mouseX, mouseY float64
	mousePlaced    bool
}

// tabState reports the page as a tab of its thread.
func (p *page) tabState() Tab {
	return Tab{ID: p.tab, URL: p.url, Title: p.title, Backend: p.backend, Internal: p.internal}
}

func (m *Manager) init() {
	if m.live == nil {
		m.live = map[string]*page{}
		m.internal = map[string]*page{}
		m.threads = map[string]*thread{}
		m.themes = map[string]string{}
	}
}

// allLocked lists every live page, shared or internal; m.mu must be held.
func (m *Manager) allLocked() []*page {
	out := make([]*page, 0, len(m.live)+len(m.internal))
	for _, p := range m.live {
		out = append(out, p)
	}
	for _, p := range m.internal {
		out = append(out, p)
	}
	return out
}

// dropLocked forgets a page; m.mu must be held.
func (m *Manager) dropLocked(p *page) {
	if p.internal {
		delete(m.internal, p.tab)
		return
	}
	delete(m.live, p.tab)
}

func (m *Manager) threadLocked(id string) *thread {
	m.init()
	t := m.threads[id]
	if t == nil {
		t = &thread{clients: map[*Client]struct{}{}}
		m.threads[id] = t
	}
	return t
}

// Run closes idle pages and the headless browser when nothing uses it.
func (m *Manager) Run(ctx context.Context) {
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			m.mu.Lock()
			m.init()
			var recPages []*page
			for _, p := range m.allLocked() {
				if p.rec != nil {
					recPages = append(recPages, p)
				}
			}
			m.mu.Unlock()
			for _, p := range recPages {
				m.dropRecording(p)
			}
			m.mu.Lock()
			if m.chrome != nil {
				m.chrome.stop()
			}
			m.mu.Unlock()
			return
		case <-tick.C:
			m.reap()
		}
	}
}

func (m *Manager) reap() {
	m.mu.Lock()
	m.init()
	var idle []*page
	headless := 0
	consider := func(p *page) {
		if p.backend != "node" {
			return
		}
		if p.recording {
			headless++
			return
		}
		if len(p.viewers) == 0 && time.Since(p.used) > idleTab {
			idle = append(idle, p)
			m.dropLocked(p)
			return
		}
		headless++
	}
	for _, p := range m.live {
		consider(p)
	}
	for _, p := range m.internal {
		consider(p)
	}
	var stop *chrome
	if headless == 0 && m.chrome != nil {
		stop, m.chrome = m.chrome, nil
	}
	m.mu.Unlock()
	for _, p := range idle {
		p.target.Close()
		if !p.internal {
			m.notify(p.thread)
		}
	}
	if stop != nil {
		stop.stop()
	}
}

// State returns the browser of a thread.
func (m *Manager) State(ctx context.Context, threadID string) (State, error) {
	tabs, err := m.Tabs(ctx, threadID)
	m.mu.Lock()
	t := m.threadLocked(threadID)
	uc, viewWidth := t.userControl, t.viewWidth
	internal := m.internalTabsLocked(threadID)
	m.mu.Unlock()
	return State{Tabs: tabs, InternalTabs: internal, UserControl: uc, ViewWidth: viewWidth}, err
}

// internalTabsLocked lists the hidden pages of a thread; m.mu must be held.
func (m *Manager) internalTabsLocked(threadID string) []Tab {
	var out []Tab
	for _, p := range m.internal {
		if p.thread == threadID {
			out = append(out, p.tabState())
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// IsInternalTab tells whether tabID is a hidden page of the thread.
func (m *Manager) IsInternalTab(threadID, tabID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	p := m.internal[tabID]
	return p != nil && p.thread == threadID
}

// Tabs lists the tabs of a thread in order.
func (m *Manager) Tabs(ctx context.Context, threadID string) ([]Tab, error) {
	rows, err := m.DB.QueryContext(ctx, `SELECT id, url, title, position, active FROM thread_browser_tabs WHERE thread_id = ? ORDER BY position`, threadID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Tab{}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.init()
	for rows.Next() {
		var t Tab
		if err := rows.Scan(&t.ID, &t.URL, &t.Title, &t.Position, &t.Active); err != nil {
			return nil, err
		}
		if p := m.live[t.ID]; p != nil {
			t.Backend = p.backend
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (m *Manager) tab(ctx context.Context, threadID, id string) (Tab, error) {
	tabs, err := m.Tabs(ctx, threadID)
	if err != nil {
		return Tab{}, err
	}
	for _, t := range tabs {
		if (id == "" && t.Active) || (id != "" && t.ID == id) {
			return t, nil
		}
	}
	if id == "" {
		return Tab{}, errors.New(i18n.Text("browser.hilo_no_tiene_pestanas"))
	}
	return Tab{}, fmt.Errorf(i18n.Text("browser.no_existe_pestana_este"), id)
}

func (m *Manager) insert(ctx context.Context, threadID, url string) (Tab, error) {
	t := Tab{ID: rand.Text()[:12], URL: url, Active: true}
	_, err := m.DB.ExecContext(ctx, `INSERT INTO thread_browser_tabs(id, thread_id, url, position, active, created_at)
		VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM thread_browser_tabs WHERE thread_id = ?), 0, ?)`,
		t.ID, threadID, url, threadID, time.Now().UTC().Format(time.RFC3339Nano))
	if err != nil {
		return t, err
	}
	return t, m.activate(ctx, threadID, t.ID)
}

func (m *Manager) activate(ctx context.Context, threadID, id string) error {
	_, err := m.DB.ExecContext(ctx, `UPDATE thread_browser_tabs SET active = (id = ?) WHERE thread_id = ?`, id, threadID)
	return err
}

func (m *Manager) setURL(tabID, url, title string) {
	m.mu.Lock()
	m.init()
	if p := m.internal[tabID]; p != nil {
		if url != "" {
			p.url = url
		}
		if title != "" {
			p.title = title
		}
		m.mu.Unlock()
		return
	}
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), timeoutShort)
	defer cancel()
	var threadID string
	if url != "" {
		m.DB.QueryRowContext(ctx, `UPDATE thread_browser_tabs SET url = ? WHERE id = ? RETURNING thread_id`, url, tabID).Scan(&threadID)
	}
	if title != "" {
		m.DB.QueryRowContext(ctx, `UPDATE thread_browser_tabs SET title = ? WHERE id = ? RETURNING thread_id`, title, tabID).Scan(&threadID)
	}
	if threadID != "" {
		m.notify(threadID)
	}
}

// Open loads url in the active tab, or in a new one when asked or when the
// thread has none. The page opens in the engine that shows the tab.
func (m *Manager) Open(ctx context.Context, threadID, url string, newTab bool) (Tab, error) {
	return m.OpenWithOptions(ctx, threadID, OpenOptions{URL: url, NewTab: newTab})
}

// OpenWithOptions opens a page in the requested target: a hidden page of the
// node's Chromium, a visible native view, or whichever fits the moment.
func (m *Manager) OpenWithOptions(ctx context.Context, threadID string, opts OpenOptions) (Tab, error) {
	target, err := normalizeTarget(opts.Target)
	if err != nil {
		return Tab{}, err
	}
	switch {
	case target == TargetInternal || (target == TargetAuto && opts.Hidden):
		return m.openInternal(ctx, threadID, opts)
	case target == TargetNative:
		return m.openNative(ctx, threadID, opts)
	}
	return m.openShared(ctx, threadID, opts)
}

// openShared is the common flow: the active tab, its native view when the
// panel shows it, or a page of the node's Chromium.
func (m *Manager) openShared(ctx context.Context, threadID string, opts OpenOptions) (Tab, error) {
	url := normalizeURL(opts.URL)
	var t Tab
	var err error
	fresh := false
	if !opts.NewTab {
		t, err = m.tab(ctx, threadID, "")
	}
	if opts.NewTab || err != nil {
		if t, err = m.insert(ctx, threadID, url); err != nil {
			return t, err
		}
		fresh = true
		m.notify(threadID)
	}
	m.mu.Lock()
	m.init()
	live := m.live[t.ID] != nil
	m.mu.Unlock()
	p, err := m.ensure(ctx, threadID, t.ID)
	if err != nil {
		return t, err
	}
	// A page opened just now already loads the address of its tab.
	if live || !fresh {
		if err := navigate(ctx, p.target, url); err != nil {
			return t, err
		}
	} else {
		waitLoad(ctx, p.target)
	}
	return m.tab(ctx, threadID, t.ID)
}

// The panel needs an active shared tab before it can attach a desktop view.
// Keep the requested URL out of the tab until the native client is ready.
func (m *Manager) revealNative(ctx context.Context, threadID string, opts OpenOptions) (*page, error) {
	tabs, err := m.Tabs(ctx, threadID)
	if err != nil {
		return nil, err
	}
	var id string
	for _, t := range tabs {
		if t.Active {
			id = t.ID
			break
		}
	}
	if id == "" || opts.NewTab {
		t, err := m.Add(ctx, threadID, "")
		if err != nil {
			return nil, err
		}
		id = t.ID
	}
	opts.Reveal()
	wait, cancel := context.WithTimeout(ctx, timeoutShort)
	defer cancel()
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	for {
		if p, err := m.nativePage(threadID, id); err == nil {
			return p, nil
		}
		select {
		case <-wait.Done():
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, errors.New("ningún escritorio mostró la pestaña nativa en 5 segundos; usa target auto para mostrarla en el móvil")
		case <-tick.C:
		}
	}
}

func (m *Manager) openNative(ctx context.Context, threadID string, opts OpenOptions) (Tab, error) {
	var p *page
	var err error
	if opts.Reveal != nil && !opts.Hidden {
		p, err = m.revealNative(ctx, threadID, opts)
	} else {
		p, err = m.nativePage(threadID, "")
	}
	if err != nil {
		return Tab{}, err
	}
	url := normalizeURL(opts.URL)
	if err := navigate(ctx, p.target, url); err != nil {
		return Tab{}, err
	}
	return m.tabOf(ctx, p)
}

// openInternal opens url in a hidden page of the node's Chromium. The page is
// no tab of the user: it never enters the database, never becomes active and
// never changes what the panel shows.
func (m *Manager) openInternal(ctx context.Context, threadID string, opts OpenOptions) (Tab, error) {
	url := normalizeURL(opts.URL)
	width, height := 1920, 1080
	if opts.Width > 0 && opts.Height > 0 {
		width, height = opts.Width, opts.Height
	}
	m.openMu.Lock()
	defer m.openMu.Unlock()
	m.mu.Lock()
	m.init()
	ch := m.chrome
	m.mu.Unlock()
	if ch == nil || !ch.alive() {
		var err error
		if ch, err = startChrome(m.Profile, m.browserEvent); err != nil {
			return Tab{}, err
		}
		m.mu.Lock()
		m.chrome = ch
		m.mu.Unlock()
	}
	id := "int_" + rand.Text()[:10]
	p := &page{tab: id, thread: threadID, backend: "node", internal: true, url: url,
		width: width, height: height, used: time.Now(), viewers: map[*Client]struct{}{}}
	s, err := ch.newPage(ctx, "", "", m.pageEvent(p))
	if err != nil {
		return Tab{}, err
	}
	p.target, p.targetID = s, s.targetID
	if err := setupViewport(ctx, p.target, true, width, height); err != nil {
		s.Close()
		return Tab{}, err
	}
	if url != "" && url != "about:blank" {
		navigate(ctx, p.target, url)
	}
	var title string
	if evaluate(ctx, p.target, "document.title", &title) == nil {
		p.title = title
	}
	m.adoptLive(p)
	m.mu.Lock()
	t := p.tabState()
	m.mu.Unlock()
	return t, nil
}

// tabOf reports the tab of a live page, internal or not.
func (m *Manager) tabOf(ctx context.Context, p *page) (Tab, error) {
	if p.internal {
		m.mu.Lock()
		defer m.mu.Unlock()
		return p.tabState(), nil
	}
	return m.tab(ctx, p.thread, p.tab)
}

// Add creates a tab without loading it; the panel or the agent loads it.
func (m *Manager) Add(ctx context.Context, threadID, url string) (Tab, error) {
	t, err := m.insert(ctx, threadID, normalizeURL(url))
	if err == nil {
		m.notify(threadID)
	}
	return t, err
}

// Activate brings a tab to the front.
func (m *Manager) Activate(ctx context.Context, threadID, id string) error {
	if _, err := m.tab(ctx, threadID, id); err != nil {
		return err
	}
	if err := m.activate(ctx, threadID, id); err != nil {
		return err
	}
	m.notify(threadID)
	return nil
}

// Close closes a tab (the active one when id is empty). Hidden internal
// pages close without touching the user's tabs or the panel.
func (m *Manager) Close(ctx context.Context, threadID, id string) error {
	m.mu.Lock()
	m.init()
	if p := m.internal[id]; p != nil && p.thread == threadID {
		delete(m.internal, id)
		delete(m.themes, id)
		m.mu.Unlock()
		m.dropRecording(p)
		p.target.Close()
		return nil
	}
	m.mu.Unlock()
	t, err := m.tab(ctx, threadID, id)
	if err != nil {
		return err
	}
	m.mu.Lock()
	m.init()
	p := m.live[t.ID]
	delete(m.live, t.ID)
	delete(m.themes, t.ID)
	m.mu.Unlock()
	if p != nil {
		m.dropRecording(p)
		p.target.Close()
	}
	if _, err := m.DB.ExecContext(ctx, `DELETE FROM thread_browser_tabs WHERE id = ?`, t.ID); err != nil {
		return err
	}
	if t.Active {
		m.DB.ExecContext(ctx, `UPDATE thread_browser_tabs SET active = 1 WHERE id = (SELECT id FROM thread_browser_tabs WHERE thread_id = ? ORDER BY position DESC LIMIT 1)`, threadID)
	}
	m.notify(threadID)
	return nil
}

// Forget drops the browser of a thread, such as when it is deleted.
func (m *Manager) Forget(ctx context.Context, threadID string) {
	tabs, _ := m.Tabs(ctx, threadID)
	for _, t := range tabs {
		m.Close(ctx, threadID, t.ID)
	}
	m.mu.Lock()
	m.init()
	var hidden []*page
	for id, p := range m.internal {
		if p.thread == threadID {
			delete(m.internal, id)
			delete(m.themes, id)
			hidden = append(hidden, p)
		}
	}
	m.mu.Unlock()
	for _, p := range hidden {
		m.dropRecording(p)
		p.target.Close()
	}
}

// SetUserControl gives the tab to the user, or back to the agent.
func (m *Manager) SetUserControl(threadID string, on bool) {
	m.mu.Lock()
	m.threadLocked(threadID).userControl = on
	m.mu.Unlock()
	m.notify(threadID)
}

// ensure returns the live page of a tab, opening it in the headless
// browser when no engine has it.
func (m *Manager) ensure(ctx context.Context, threadID, tabID string) (*page, error) {
	m.openMu.Lock()
	defer m.openMu.Unlock()
	m.mu.Lock()
	m.init()
	if p := m.live[tabID]; p != nil {
		p.used = time.Now()
		m.mu.Unlock()
		return p, nil
	}
	m.mu.Unlock()
	t, err := m.tab(ctx, threadID, tabID)
	if err != nil {
		return nil, err
	}
	// The desktop app shows the active tab in a native view: give it time
	// to take the tab, so the node needs no Chromium of its own.
	if p := m.awaitDesktop(ctx, threadID, t); p != nil {
		return p, nil
	}
	m.mu.Lock()
	ch := m.chrome
	theme := m.themes[tabID]
	m.mu.Unlock()
	if ch == nil || !ch.alive() {
		if ch, err = startChrome(m.Profile, m.browserEvent); err != nil {
			return nil, err
		}
		m.mu.Lock()
		m.chrome = ch
		m.mu.Unlock()
	}
	p := &page{tab: tabID, thread: threadID, backend: "node", used: time.Now(), viewers: map[*Client]struct{}{}, theme: theme}
	s, err := ch.newPage(ctx, "", "", m.pageEvent(p))
	if err != nil {
		return nil, err
	}
	p.target, p.targetID = s, s.targetID
	if err := setup(ctx, p.target, true); err != nil {
		s.Close()
		return nil, err
	}
	if theme != "" {
		if err := applyTheme(ctx, p.target, theme); err != nil {
			s.Close()
			return nil, err
		}
	}
	if t.URL != "" && t.URL != "about:blank" {
		navigate(ctx, p.target, t.URL)
	}
	m.adoptLive(p)
	return p, nil
}

// awaitDesktop waits for a desktop panel showing a native view to attach the
// active tab t. A parked or zero-size view does not count: only a view the
// user actually sees is worth waiting for.
func (m *Manager) awaitDesktop(ctx context.Context, threadID string, t Tab) *page {
	if !t.Active {
		return nil
	}
	deadline := time.Now().Add(desktopWait)
	for {
		if !m.hasVisibleDesktop(threadID) {
			return nil
		}
		m.mu.Lock()
		p := m.live[t.ID]
		if p != nil {
			p.used = time.Now()
		}
		m.mu.Unlock()
		if p != nil {
			return p
		}
		if time.Now().After(deadline) {
			return nil
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// hasVisibleDesktop tells whether a desktop client of the thread shows a
// native view right now.
func (m *Manager) hasVisibleDesktop(threadID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for c := range m.threadLocked(threadID).clients {
		if c.desktop && c.visible {
			return true
		}
	}
	return false
}

// adoptLive registers a live page, closing the least used headless pages
// over the limit of its thread first and then over the global limit. Hidden
// pages stay out of the panel and never notify it.
func (m *Manager) adoptLive(p *page) {
	m.mu.Lock()
	m.init()
	if p.internal {
		m.internal[p.tab] = p
	} else {
		m.live[p.tab] = p
	}
	var evict []*page
	for {
		n := 0
		var oldest *page
		for _, q := range m.allLocked() {
			if q.backend != "node" || q.thread != p.thread {
				continue
			}
			n++
			if q != p && !q.recording && len(q.viewers) == 0 && (oldest == nil || q.used.Before(oldest.used)) {
				oldest = q
			}
		}
		if n <= maxLiveThread || oldest == nil {
			break
		}
		m.dropLocked(oldest)
		evict = append(evict, oldest)
	}
	for {
		n := 0
		var oldest *page
		for _, q := range m.allLocked() {
			if q.backend != "node" {
				continue
			}
			n++
			if q != p && !q.recording && len(q.viewers) == 0 && (oldest == nil || q.used.Before(oldest.used)) {
				oldest = q
			}
		}
		if n <= maxLive || oldest == nil {
			break
		}
		m.dropLocked(oldest)
		evict = append(evict, oldest)
	}
	m.mu.Unlock()
	for _, q := range evict {
		q.target.Close()
	}
	if !p.internal {
		m.notify(p.thread)
	}
}

// browserEvent adopts windows opened by a page of the headless browser as
// new tabs of the same thread.
func (m *Manager) browserEvent(method string, params json.RawMessage) {
	if method != "Target.targetCreated" {
		return
	}
	var ev struct {
		TargetInfo struct {
			TargetID string `json:"targetId"`
			Type     string `json:"type"`
			OpenerID string `json:"openerId"`
			URL      string `json:"url"`
		} `json:"targetInfo"`
	}
	if json.Unmarshal(params, &ev) != nil || ev.TargetInfo.Type != "page" || ev.TargetInfo.OpenerID == "" {
		return
	}
	m.mu.Lock()
	var opener *page
	for _, p := range m.allLocked() {
		if p.targetID == ev.TargetInfo.OpenerID {
			opener = p
		}
	}
	ch := m.chrome
	m.mu.Unlock()
	if opener == nil || ch == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if opener.internal {
			id := "int_" + rand.Text()[:10]
			width, height := opener.width, opener.height
			if width <= 0 || height <= 0 {
				width, height = 1920, 1080
			}
			p := &page{tab: id, thread: opener.thread, backend: "node", internal: true,
				url: ev.TargetInfo.URL, width: width, height: height, theme: opener.theme, used: time.Now(), viewers: map[*Client]struct{}{}}
			s, err := ch.newPage(ctx, "", ev.TargetInfo.TargetID, m.pageEvent(p))
			if err != nil {
				return
			}
			p.target, p.targetID = s, s.targetID
			setupViewport(ctx, p.target, true, width, height)
			if p.theme != "" {
				applyTheme(ctx, p.target, p.theme)
			}
			m.adoptLive(p)
			return
		}
		t, err := m.insert(ctx, opener.thread, ev.TargetInfo.URL)
		if err != nil {
			return
		}
		p := &page{tab: t.ID, thread: opener.thread, backend: "node", url: ev.TargetInfo.URL, theme: opener.theme, used: time.Now(), viewers: map[*Client]struct{}{}}
		s, err := ch.newPage(ctx, "", ev.TargetInfo.TargetID, m.pageEvent(p))
		if err != nil {
			return
		}
		p.target, p.targetID = s, s.targetID
		setup(ctx, p.target, true)
		if p.theme != "" {
			applyTheme(ctx, p.target, p.theme)
		}
		m.adoptLive(p)
	}()
}

// pageEvent follows a page: its address, title, console and screencast.
// It runs on the reader of the connection, so CDP calls go elsewhere.
func (m *Manager) pageEvent(p *page) EventFunc {
	return func(method string, params json.RawMessage) {
		switch method {
		case "Page.frameNavigated":
			var ev struct {
				Frame struct {
					ParentID string `json:"parentId"`
					URL      string `json:"url"`
				} `json:"frame"`
			}
			if json.Unmarshal(params, &ev) == nil && ev.Frame.ParentID == "" {
				go m.setURL(p.tab, ev.Frame.URL, "")
			}
		case "Page.navigatedWithinDocument":
			var ev struct {
				URL string `json:"url"`
			}
			if json.Unmarshal(params, &ev) == nil {
				go m.setURL(p.tab, ev.URL, "")
			}
		case "Page.domContentEventFired", "Page.loadEventFired":
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), timeoutShort)
				defer cancel()
				var title string
				if evaluate(ctx, p.target, "document.title", &title) == nil && title != "" {
					m.setURL(p.tab, "", title)
				}
			}()
		case "Runtime.consoleAPICalled":
			var ev struct {
				Type string `json:"type"`
				Args []struct {
					Value       any    `json:"value"`
					Description string `json:"description"`
				} `json:"args"`
			}
			if json.Unmarshal(params, &ev) == nil {
				parts := make([]string, 0, len(ev.Args))
				for _, a := range ev.Args {
					if a.Value != nil {
						parts = append(parts, fmt.Sprint(a.Value))
					} else {
						parts = append(parts, a.Description)
					}
				}
				m.log(p, consoleLevel(ev.Type), strings.Join(parts, " "))
			}
		case "Runtime.exceptionThrown":
			var ev struct {
				ExceptionDetails struct {
					Text      string `json:"text"`
					Exception struct {
						Description string `json:"description"`
					} `json:"exception"`
				} `json:"exceptionDetails"`
			}
			if json.Unmarshal(params, &ev) == nil {
				m.log(p, "exception", strings.TrimSpace(ev.ExceptionDetails.Text+" "+ev.ExceptionDetails.Exception.Description))
			}
		case "Network.requestWillBeSent", "Network.responseReceived", "Network.loadingFinished", "Network.loadingFailed":
			m.networkEvent(p, method, params)
		case "Page.screencastFrame":
			m.frame(p, params)
		}
	}
}

func consoleLevel(kind string) string {
	switch kind {
	case "debug", "info", "warning", "error":
		return kind
	case "warn":
		return "warning"
	case "assert":
		return "error"
	default:
		return "log"
	}
}

func (m *Manager) log(p *page, level, text string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p.appendConsole(ConsoleEntry{Time: time.Now().UTC(), Level: level, Text: text})
}

func (p *page) appendConsole(e ConsoleEntry) {
	e.Text = truncateText(e.Text, maxConsoleText)
	p.console = append(p.console, e)
	if len(p.console) > maxConsole {
		p.console = p.console[len(p.console)-maxConsole:]
	}
}

func truncateText(s string, max int) string {
	if len([]rune(s)) <= max {
		return s
	}
	return string([]rune(s)[:max])
}

// setup enables the domains Dory follows on a page; headless pages get a
// default viewport.
func setup(ctx context.Context, t Target, headless bool) error {
	return setupViewport(ctx, t, headless, 1280, 800)
}

// setupViewport enables the domains Dory follows and, on a headless page,
// fixes the viewport the page loads with.
func setupViewport(ctx context.Context, t Target, headless bool, width, height int) error {
	for _, method := range []string{"Page.enable", "Runtime.enable", "Network.enable"} {
		if _, err := t.Call(ctx, method, nil); err != nil {
			return err
		}
	}
	if headless {
		return setViewport(ctx, t, width, height, false)
	}
	return nil
}

// setViewport sizes the page; mobile lays it out as a phone does, with no
// hover and a coarse pointer.
func setViewport(ctx context.Context, t Target, width, height int, mobile bool) error {
	_, err := t.Call(ctx, "Emulation.setDeviceMetricsOverride", map[string]any{"width": width, "height": height, "deviceScaleFactor": 1, "mobile": mobile})
	return err
}

// SearchEngines maps the id of a search engine to its query URL.
var SearchEngines = map[string]string{
	"google":     "https://www.google.com/search?q=",
	"duckduckgo": "https://duckduckgo.com/?q=",
	"bing":       "https://www.bing.com/search?q=",
	"brave":      "https://search.brave.com/search?q=",
	"startpage":  "https://www.startpage.com/do/search?q=",
}

var addressLike = regexp.MustCompile(`^(localhost|\[[0-9a-fA-F:]+\]|[^\s/:]+\.[a-zA-Z]{2,}|\d{1,3}(\.\d{1,3}){3})(:\d+)?(/\S*)?$`)

// address turns what the user typed in the address bar into a URL: an
// address as is, anything else a search with the node's engine.
func (m *Manager) address(text string) string {
	t := strings.TrimSpace(text)
	if t == "" || strings.Contains(t, "://") || strings.HasPrefix(t, "about:") || strings.HasPrefix(t, "data:") || addressLike.MatchString(t) {
		return normalizeURL(t)
	}
	engine := ""
	if m.SearchEngine != nil {
		engine = m.SearchEngine()
	}
	base, ok := SearchEngines[engine]
	if !ok {
		base = SearchEngines["google"]
	}
	return base + url.QueryEscape(t)
}

func normalizeURL(u string) string {
	u = strings.TrimSpace(u)
	if u == "" {
		return "about:blank"
	}
	if !strings.Contains(u, "://") && !strings.HasPrefix(u, "about:") && !strings.HasPrefix(u, "data:") {
		if strings.HasPrefix(u, "localhost") || strings.HasPrefix(u, "127.") || strings.HasPrefix(u, "[::1]") {
			return "http://" + u
		}
		return "https://" + u
	}
	return u
}

func (m *Manager) clients(threadID string) []*Client {
	m.mu.Lock()
	defer m.mu.Unlock()
	t := m.threadLocked(threadID)
	out := make([]*Client, 0, len(t.clients))
	for c := range t.clients {
		out = append(out, c)
	}
	return out
}

// notify pushes the new state to the panels open on the thread.
func (m *Manager) notify(threadID string) {
	if m.Changed != nil {
		m.Changed(threadID)
	}
	cs := m.clients(threadID)
	if len(cs) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeoutShort)
	defer cancel()
	st, err := m.State(ctx, threadID)
	if err != nil {
		return
	}
	for _, c := range cs {
		c.send(map[string]any{"t": "state", "state": st})
	}
}
