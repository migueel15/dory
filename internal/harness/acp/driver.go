// Package acp is the generic adapter for harnesses that speak the Agent
// Client Protocol (ACP) over stdio. A Profile describes one harness; Antigravity
// is the first, and any other ACP agent can be declared without new code.
package acp

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"github.com/migueel15/dory/internal/i18n"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/kit"
	"github.com/migueel15/dory/internal/harness/procpool"
)

// Profile describes one ACP harness. Only ID, Name and Bins are required.
type Profile struct {
	ID, Name string
	Order    int
	// Bins are the executables to look for, in order; a bare name is searched
	// in PATH. The first Bins entry is used when none exists.
	Bins []string
	// Args follow the binary to start the ACP server; SandboxArgs are added
	// when the turn does not have full access. Env are extra KEY=VALUE pairs.
	Args, SandboxArgs, Env []string
	// Agents lists the agentInfo names the server may report; empty accepts any.
	Agents []string
	// RequireLoad refuses servers that cannot load a saved session.
	RequireLoad bool
	// FirstActivityTimeout bounds the prompt write and initial silence only.
	// Zero lets the agent take as long as it needs.
	FirstActivityTimeout time.Duration
	// Login and Update are the arguments after the binary; Install is a whole
	// command. All are optional.
	Login, Update, Install []string
	// DefaultModel is the model that leaves the choice to the agent.
	DefaultModel harness.Model
	// Catalog lists the models of the agent in a probe session when detecting it.
	Catalog bool
	// Models lists the models with a command of the agent instead, for agents
	// that keep every session they open. It also tells whether the user is
	// signed in: it returns ErrSignedOut when they are not.
	Models func(ctx context.Context, bin string) ([]harness.Model, error)
	// Sessions says the agent lists and replays its saved sessions (session/list
	// and session/load); Dory then offers them as external conversations.
	Sessions bool
	// Account is the name shown as the signed-in account when Models, or
	// session/list without it, answers.
	Account      string
	Capabilities harness.Capabilities
	ProcessNames []string

	// SystemPrompt returns the _meta of session/new that carries the session
	// instructions, from the agent's own initialize _meta. Without it the
	// instructions precede the first prompt.
	SystemPrompt func(agentMeta []byte, instructions string) (meta map[string]any, ok bool)
	// MCPConfig builds mcpServers of session/new; the standard ACP form by default.
	MCPConfig     func(info Initialize, t harness.Turn) ([]map[string]any, error)
	LatestVersion func(ctx context.Context) string
	Usage         func(ctx context.Context, bin string) ([]harness.Window, error)
	UsageReport   func(ctx context.Context, bin string, q harness.UsageQuery) (harness.UsageReport, error)
	History       func(p harness.Paths, from time.Time) []harness.UsageEvent
	// TurnUsage reads the token counters of one turn after it ended.
	TurnUsage func(session string, start, end time.Time) []harness.StepUsage
	Commands  func(p harness.Paths, dir string) (commands, skills []harness.Entry)
	SkillDir  func(p harness.Paths) harness.SkillLocation
	// InstructionsFile is the managed file that receives the user's agent
	// instructions; nil means the harness has none.
	InstructionsFile func(p harness.Paths) string
	// Forget deletes a saved session, for agents that save every one. It runs
	// after each one-shot turn; ForgetStale deletes those it could not reach.
	Forget      func(ctx context.Context, bin, session string) error
	ForgetStale func(ctx context.Context, bin string) error
}

// Declared is the profile of an agent the user declared in config.toml. It has
// no quota or history; Catalog reads its models in a probe session when set.
func Declared(id, name, command string, args, env []string, catalog bool) Profile {
	if name == "" {
		name = id
	}
	return Profile{
		ID: id, Name: name, Order: 100,
		Bins: []string{command}, Args: args, Env: env,
		Catalog:      catalog,
		Capabilities: harness.Capabilities{Resume: true, MidTurnRequests: true, ToolPolicy: true},
	}
}

// ErrSignedOut is what Profile.Models returns when the agent needs a login.
var ErrSignedOut = errors.New("acp: the agent is signed out")

// probeTimeout bounds one question to the agent while detecting it.
const probeTimeout = 8 * time.Second

// probePrefix names the temporary directories of the catalog probe.
const probePrefix = "dory-acp-models-"

// legacyProbePrefix is what the first version of the adapter used.
const legacyProbePrefix = "dory-agy-models-"

const sessionListLimit = 150

type driver struct {
	p    Profile
	pool *procpool.Pool
}

// rich is the driver of a profile with administration, usage, history or
// external sessions; the registry discovers those by interface.
type rich struct{ *driver }

// New returns the driver of a profile. The registry hands it its process pool.
func New(p Profile, pool *procpool.Pool) harness.Driver {
	if p.DefaultModel.Slug == "" {
		p.DefaultModel = harness.Model{Slug: p.ID + "-default", Name: "Predeterminado de " + p.Name}
	}
	return wrap(&driver{p: p, pool: pool})
}

func wrap(d *driver) harness.Driver {
	p := d.p
	if p.Login != nil || p.Update != nil || p.Install != nil || p.Sessions || p.Usage != nil || p.UsageReport != nil || p.History != nil ||
		p.Commands != nil || p.SkillDir != nil || p.LatestVersion != nil {
		return rich{d}
	}
	return d
}

func (d *driver) WithPool(pool *procpool.Pool) harness.Driver {
	c := *d
	c.pool = pool
	return wrap(&c)
}

func (r rich) WithPool(pool *procpool.Pool) harness.Driver { return r.driver.WithPool(pool) }

func (d *driver) Info() harness.Info {
	return harness.Info{ID: d.p.ID, Driver: d.p.ID, Name: d.p.Name, Order: d.p.Order, Capabilities: d.p.Capabilities}
}

func (d *driver) ProcessNames() []string { return d.p.ProcessNames }

func (d *driver) bin() string {
	for _, name := range d.p.Bins {
		if path, err := exec.LookPath(name); err == nil {
			return path
		}
	}
	if len(d.p.Bins) > 0 {
		return d.p.Bins[0]
	}
	return d.p.ID
}

func (d *driver) args(sandbox bool) []string {
	args := append([]string{}, d.p.Args...)
	if sandbox {
		args = append(args, d.p.SandboxArgs...)
	}
	return args
}

func (d *driver) open(ctx context.Context, dir string, sandbox bool, threadID string) (*conn, error) {
	return open(ctx, d.p.Name, d.bin(), d.args(sandbox), d.p.Env, dir, threadID)
}

func (d *driver) Detect(ctx context.Context) harness.Status {
	version, installed := kit.Detect(ctx, d.bin())
	s := harness.Status{ID: d.p.ID, Name: d.p.Name, Installed: installed, Version: version, Models: []harness.Model{d.p.DefaultModel}}
	if !installed || (!d.p.Catalog && d.p.Models == nil) {
		return s
	}
	probe, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	if d.p.Models != nil {
		if models, err := d.p.Models(probe, d.bin()); err == nil {
			s.Models = append(s.Models, models...)
		}
		return s
	}
	c, err := d.open(probe, "", false, "")
	if err != nil {
		return s
	}
	defer c.close()
	if _, err := c.initialize(probe, &d.p); err != nil {
		return s
	}
	// Use a temporary probe directory and close the empty session afterward.
	dir, err := os.MkdirTemp("", probePrefix)
	if err != nil {
		return s
	}
	defer os.RemoveAll(dir)
	dir, err = filepath.Abs(dir)
	if err != nil {
		return s
	}
	var session sessionInfo
	if c.call(probe, "session/new", params{"cwd": dir, "mcpServers": []any{}}, &session, nil) == nil {
		s.Models = append(s.Models, session.models()...)
		if session.SessionID != "" {
			_ = c.call(probe, "session/close", params{"sessionId": session.SessionID}, nil, nil)
		}
	}
	return s
}

// Start runs a turn on the ACP server of its thread. The process and its ACP
// session stay open for the next turn, which only sends a prompt, so what the
// agent left running survives the turn.
func (d *driver) Start(ctx context.Context, t harness.Turn) (harness.Session, error) {
	pooled := d.pool != nil && t.ThreadID != ""
	key := strings.Join([]string{t.Dir, fmt.Sprint(t.FullAccess), fmt.Sprint(t.Tools), fmt.Sprint(t.Lightweight), t.MCPURL}, "\x00")
	var lv *liveProc
	if pooled {
		lv, _ = d.pool.Get(t.ThreadID, d.p.ID).(*liveProc)
		if lv != nil && (lv.key != key || lv.Busy() || lv.conn.unusable()) {
			d.pool.Drop(t.ThreadID, d.p.ID, lv)
			go lv.Close()
			lv = nil
		}
	}
	reused := lv != nil
	if lv == nil {
		c, err := d.open(context.Background(), t.Dir, !t.FullAccess, t.ThreadID)
		if err != nil {
			return nil, err
		}
		lv = &liveProc{key: key, conn: c, idle: time.Now()}
		if pooled {
			d.pool.Set(t.ThreadID, d.p.ID, lv)
		}
	}
	lv.mu.Lock()
	lv.busy = true
	lv.mu.Unlock()
	s := newSession(ctx, lv.conn, t, d.p.DefaultModel.Slug)
	s.lv = lv
	go func() {
		defer close(s.events)
		err := d.run(s)
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, errFirstActivityTimeout) {
			if errors.Is(err, errFirstActivityTimeout) {
				err = errors.New(i18n.Textf("acp.first_activity_timeout", d.p.Name, int(d.p.FirstActivityTimeout/time.Second)))
			}
			// A late setup response must not leak into a later turn.
			if !s.live {
				lv.conn.broken.Store(true)
				if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
					err = errors.New(i18n.Textf("acp.setup_timeout", d.p.Name))
				}
			}
			// Completing the pipe write does not prove that the agent read it.
			log.Printf("acp: provider=%s run=%s pid=%d reused=%t stopped setup_done=%t prompt_written=%t activity=%t discard=%t",
				d.p.ID, t.RunID, lv.conn.cmd.Process.Pid, reused, s.live, s.promptWritten, s.activity, lv.conn.unusable())
		}
		lv.mu.Lock()
		lv.busy, lv.idle = false, time.Now()
		lv.mu.Unlock()
		if !pooled || lv.conn.unusable() {
			if pooled {
				d.pool.Drop(t.ThreadID, d.p.ID, lv)
			}
			lv.Close()
		}
		if t.Lightweight {
			d.forget(lv)
		}
		done := harness.TurnEnded{Reason: harness.Completed}
		if err != nil {
			done = harness.TurnEnded{Reason: harness.Failed, Error: err.Error()}
		}
		s.events <- done
	}()
	return s, nil
}

// forget deletes the session of a one-shot turn once its process has ended.
func (d *driver) forget(lv *liveProc) {
	lv.mu.Lock()
	id := lv.id
	lv.mu.Unlock()
	if d.p.Forget == nil || id == "" {
		return
	}
	// The context of the turn may be cancelled already.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := d.p.Forget(ctx, d.bin(), id); err != nil {
		log.Printf("acp: provider=%s delete one-shot session: %v", d.p.ID, err)
	}
}

// liveProc is the ACP process of a thread with its session, kept between turns.
type liveProc struct {
	key  string
	conn *conn

	mu      sync.Mutex
	busy    bool
	idle    time.Time
	info    Initialize
	session sessionInfo
	id      string
}

func (l *liveProc) Busy() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.busy
}

func (l *liveProc) IdleSince() time.Time {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.idle
}

func (l *liveProc) Close() { l.conn.stop() }

var errFirstActivityTimeout = errors.New("ACP first activity timeout")

func (d *driver) run(s *session) error {
	turnCtx := s.ctx
	setup, cancel := context.WithTimeout(turnCtx, 45*time.Second)
	// Permission replies and other incoming requests share the setup
	// deadline, even when the server stops reading during session/new.
	s.ctx = setup
	defer func() {
		cancel()
		s.ctx = turnCtx
	}()
	if s.lv == nil {
		s.lv = &liveProc{conn: s.conn}
	}
	lv := s.lv
	lv.mu.Lock()
	info, session, id := lv.info, lv.session, lv.id
	lv.mu.Unlock()
	if id == "" {
		var err error
		if info, err = s.conn.initialize(setup, &d.p); err != nil {
			return err
		}
		mcp := d.p.MCPConfig
		if mcp == nil {
			mcp = StandardMCP
		}
		servers, err := mcp(info, s.turn)
		if err != nil {
			return err
		}
		if s.turn.Lightweight {
			// ACP has no standard flag to disable its tools or project
			// instructions, so a lightweight turn only drops MCP and session
			// instructions and relies on the prompt asking for a bare answer.
			servers = []map[string]any{}
		}
		sp := map[string]any{"cwd": s.turn.Dir, "mcpServers": servers}
		if !s.turn.Lightweight && s.turn.Instructions != "" && d.p.SystemPrompt != nil {
			if m, ok := d.p.SystemPrompt(info.AgentCapabilities.Meta, s.turn.Instructions); ok {
				sp["_meta"] = m
			}
		}
		method := "session/new"
		if s.turn.Session != "" && info.AgentCapabilities.LoadSession {
			method = "session/load"
			sp["sessionId"] = s.turn.Session
		}
		if err := s.conn.call(setup, method, sp, &session, s.handle); err != nil {
			var rpcErr *rpcError
			if errors.As(err, &rpcErr) && (rpcErr.Code == -32000 && strings.Contains(strings.ToLower(rpcErr.Message), "auth")) {
				if len(d.p.Login) > 0 {
					return fmt.Errorf(i18n.Text("acp.inicia_sesion"), d.p.Name, strings.Join(append([]string{filepath.Base(d.bin())}, d.p.Login...), " "), err)
				}
				return fmt.Errorf(i18n.Text("acp.inicia_sesion_2"), d.p.Name, err)
			}
			return err
		}
		id = session.SessionID
		if id == "" && method == "session/load" {
			id = s.turn.Session
		}
		if id == "" {
			return fmt.Errorf(i18n.Text("acp.no_devolvio_identificador_sesion"), d.p.Name)
		}
		lv.mu.Lock()
		lv.info, lv.session, lv.id = info, session, id
		lv.mu.Unlock()
	}
	s.id = id
	s.emit(harness.SessionBound{ID: s.id})
	if err := s.configure(setup, session); err != nil {
		return err
	}
	if err := setup.Err(); err != nil {
		return err
	}
	cancel()
	s.ctx = turnCtx
	s.live = true
	text := d.promptText(info, s.turn)
	blocks := []params{{"type": "text", "text": text}}
	// Keep inline media bounded. The prompt also contains the attachment paths.
	remaining := int64(8 << 20)
	for _, file := range s.turn.Attachments {
		if info.AgentCapabilities.PromptCapabilities.Image && strings.HasPrefix(file.Mime, "image/") {
			if st, err := os.Stat(file.Path); err != nil || st.Size() > remaining {
				continue
			}
			if raw, err := os.ReadFile(file.Path); err == nil && int64(len(raw)) <= remaining {
				blocks = append(blocks, params{"type": "image", "mimeType": file.Mime, "data": base64.StdEncoding.EncodeToString(raw)})
				remaining -= int64(len(raw))
			}
		}
	}
	started := time.Now()
	if timeout := d.p.FirstActivityTimeout; timeout > 0 {
		promptCtx, stop := context.WithCancelCause(turnCtx)
		defer stop(nil)
		s.ctx = promptCtx
		s.firstActivity = time.AfterFunc(timeout, func() { stop(errFirstActivityTimeout) })
		defer s.firstActivity.Stop()
	}
	prompt := s.conn.next + 1
	err := s.conn.call(s.ctx, "session/prompt", params{"sessionId": s.id, "prompt": blocks}, nil, s.handle)
	s.promptWritten = s.conn.next == prompt
	if s.promptWritten && (errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded)) {
		if !s.conn.cancelPrompt(s.id, prompt) {
			s.conn.broken.Store(true)
		}
	}
	if errors.Is(err, context.Canceled) && errors.Is(context.Cause(s.ctx), errFirstActivityTimeout) {
		// Even when cancel succeeded, do not recycle a silent session.
		s.conn.broken.Store(true)
		err = errFirstActivityTimeout
	}
	s.ctx = turnCtx
	s.finishChunk()
	if d.p.TurnUsage != nil {
		if steps := d.p.TurnUsage(s.id, started, time.Now()); len(steps) > 0 {
			s.events <- harness.StepsUsage{Steps: steps}
		}
	}
	return err
}

// promptText is the user text, with the session instructions in front when the
// agent has no channel for them and the session is new.
func (d *driver) promptText(info Initialize, t harness.Turn) string {
	if t.Lightweight || t.Instructions == "" || t.Session != "" {
		return t.Text
	}
	if d.p.SystemPrompt != nil {
		if _, ok := d.p.SystemPrompt(info.AgentCapabilities.Meta, t.Instructions); ok {
			return t.Text
		}
	}
	return "<dory_instructions>\n" + t.Instructions + "\n</dory_instructions>\n\n" + t.Text
}

// StandardMCP points the agent at the Dory MCP: over HTTP when the agent
// accepts it, through "dory mcp-stdio" otherwise.
func StandardMCP(info Initialize, t harness.Turn) ([]map[string]any, error) {
	servers := []map[string]any{}
	if t.MCPURL == "" {
		return servers, nil
	}
	if info.AgentCapabilities.MCPCapabilities.HTTP {
		return append(servers, map[string]any{"name": "dory", "type": "http", "url": t.MCPURL,
			"headers": []map[string]any{{"name": "Authorization", "value": "Bearer " + t.MCPToken}}}), nil
	}
	self, err := os.Executable()
	if err != nil {
		return nil, err
	}
	return append(servers, map[string]any{"name": "dory", "command": self, "args": []string{"mcp-stdio", t.MCPURL},
		"env": []map[string]any{{"name": "DORY_MCP_TOKEN", "value": t.MCPToken}}}), nil
}
