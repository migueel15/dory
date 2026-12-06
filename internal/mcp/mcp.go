// Package mcp exposes Dory to the agents of this node over streamable HTTP.
// Agents read everything they need about the work in progress; they write
// only what is theirs: memories, plans, questions and tasks. The kanban
// column is derived; the only state they set is the stage of a task, with
// the same rules as the interface.
package mcp

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/browser"
	"github.com/migueel15/dory/internal/connectors"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/devices"
	"github.com/migueel15/dory/internal/domain/threadmode"
	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	"github.com/migueel15/dory/internal/mesh"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/terminal"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type threadKey struct{}

// receiptDrops are the long or empty fields a write echoes back: the agent
// just sent that text, so repeating it only spends tokens. Read tools such as
// get_task, plan_read and recall return it in full.
var receiptDrops = map[string]bool{"description": true, "content": true, "body": true, "body_md": true, "created_at": true, "archived_at": true, "position": true}

// receipt shortens a write tool's JSON result to what identifies the change.
func receipt(raw []byte) []byte {
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return raw
	}
	var trim func(any) any
	trim = func(v any) any {
		switch v := v.(type) {
		case map[string]any:
			for k, field := range v {
				if receiptDrops[k] || field == nil || field == "" {
					delete(v, k)
					continue
				}
				v[k] = trim(field)
			}
		case []any:
			for i := range v {
				v[i] = trim(v[i])
			}
		}
		return v
	}
	out, err := json.Marshal(trim(value))
	if err != nil {
		return raw
	}
	return out
}

// toolError is the result of a failed tool: the agent reads "<code>: <message>"
// and any parameters, whatever the layer the error comes from.
func toolError(err error) *sdk.CallToolResult {
	return &sdk.CallToolResult{IsError: true, Content: []sdk.Content{&sdk.TextContent{Text: apperr.Format(err)}}}
}

// Node identifies this node to the tools.
type Node struct {
	ID   string
	Name string
}

// Deps is what the tools need. The MCP depends on the application layer, not
// on the HTTP server.
type Deps struct {
	// Store is read by the thread, link and search tools that have no service yet.
	Store     *data.Store
	Node      Node
	Threads   *app.Threads
	Tasks     *app.Tasks
	Plans     *app.Plans
	Memories  *app.Memories
	Artifacts *app.Artifacts
	Projects  *app.Projects
	Session   *app.Session
	Runtime   *runtime.Manager
	GitHub    *github.Client
	// Peers lists the mesh nodes; nil when there is no mesh.
	Peers PeerLister
	// PeerClient calls another node.
	PeerClient *mesh.Client
	// Devices bridges Android devices; nil disables the device tools.
	Devices *devices.Manager
	// Browser runs the browsers of the threads; nil disables them.
	Browser *browser.Manager
	// Terminals runs the shells of the threads; nil disables the terminal tools.
	Terminals *terminal.Manager
	// AgentsUseDevices says whether the node setting lets agents drive devices.
	AgentsUseDevices func() bool
	// AgentsUseBrowser says whether the node setting lets agents use the browser.
	AgentsUseBrowser func() bool
	// ThreadMode resolves the mode of a thread. nil until #438; the query
	// parameter mode is used only when it is nil.
	ThreadMode func(ctx context.Context, threadID string) toolindex.Mode
	// Notify tells the open clients about something that is not a stored change.
	Notify func(entity, id string, data any)
	// Connectors exposes the tools of the remote MCP servers; nil disables them.
	Connectors connectors.Gateway
	// ConnectorScopes resolves the scope of a thread. Nil uses the default:
	// a thread with a project is code, a thread without one is chat and an
	// external client without a thread gets both.
	ConnectorScopes connectors.ScopeResolver
}

// serverKey identifies a cached MCP server.
type serverKey struct {
	groups   string
	scope    connectors.Scope
	catalogs uint64
}

// serverCache builds and reuses one MCP server per tool configuration. The
// connector tools only change when the catalog or the cache version changes.
type serverCache struct {
	deps     *Deps
	resolver connectors.ScopeResolver

	mu      sync.Mutex
	servers map[serverKey]*sdk.Server
}

func (c *serverCache) get(ctx context.Context) *sdk.Server {
	devices := c.deps.Devices != nil && c.deps.AgentsUseDevices != nil && c.deps.AgentsUseDevices()
	browser := c.deps.AgentsUseBrowser == nil || c.deps.AgentsUseBrowser()
	thread, _ := ctx.Value(threadKey{}).(string)
	mode := threadmode.Code
	if thread != "" && c.deps.Store != nil {
		if t, err := c.deps.Store.Thread(ctx, thread); err == nil {
			mode = threadmode.Of(t.Mode)
		}
	}
	groups := groupsFor(mode, devices, browser)
	key := serverKey{groups: groupKey(groups)}
	if c.deps.Connectors != nil {
		key.scope = c.resolver(ctx, thread)
		key.catalogs = c.deps.Connectors.CatalogVersion()
	}
	c.mu.Lock()
	if srv, ok := c.servers[key]; ok {
		c.mu.Unlock()
		return srv
	}
	c.mu.Unlock()

	// Build outside the lock: it may connect to the upstream connectors.
	srv := build(c.deps, groups, key.scope)

	c.mu.Lock()
	defer c.mu.Unlock()
	if existing, ok := c.servers[key]; ok {
		return existing
	}
	c.servers[key] = srv
	return srv
}

// toolGroups registers the tools of each group. Every Dory tool belongs to
// exactly one group, so a mode exposes a group or hides it as a whole.
var toolGroups = map[threadmode.ToolGroup]func(*sdk.Server, *Deps){
	threadmode.Tasks:     addTaskTools,
	threadmode.Pulls:     addPullTools,
	threadmode.Plans:     addPlanTools,
	threadmode.Artifacts: addArtifactTools,
	threadmode.Memories:  addMemoryTools,
	threadmode.Skills:    addSkillTools,
	threadmode.UI:        addUITools,
	threadmode.Services:  addServiceTools,
	threadmode.Threads:   addThreadTools,
	threadmode.Terminal:  addTerminalTools,
	threadmode.Browser:   addBrowser,
	threadmode.Devices:   addDeviceTools,
}

// groupSet is the set of tool groups a server exposes.
type groupSet map[threadmode.ToolGroup]bool

// groupsFor is the intersection of the mode's profile and the node settings:
// devices and the browser exist only while the node lets agents use them.
func groupsFor(mode threadmode.Mode, devices, browse bool) groupSet {
	out := groupSet{}
	for _, group := range threadmode.ProfileFor(mode).DoryTools {
		switch group {
		case threadmode.Devices:
			if !devices {
				continue
			}
		case threadmode.Browser:
			if !browse {
				continue
			}
		}
		out[group] = true
	}
	return out
}

// groupKey is the canonical name of a set: the groups sorted and joined, so
// two requests that expose the same tools share one server.
func groupKey(groups groupSet) string {
	names := make([]string, 0, len(groups))
	for group := range groups {
		names = append(names, string(group))
	}
	sort.Strings(names)
	return strings.Join(names, ",")
}

// build creates a server with the tools of the given groups and connector scope.
func build(s *Deps, groups groupSet, scopes ...connectors.Scope) *sdk.Server {
	scope := connectors.ScopeBoth
	if len(scopes) > 0 && scopes[0] != "" {
		scope = scopes[0]
	}
	srv := sdk.NewServer(&sdk.Implementation{Name: "dory", Version: "2.0.0"}, nil)
	for group, add := range toolGroups {
		if groups[group] {
			add(srv, s)
		}
	}
	addConnectorTools(srv, s, scope)
	return srv
}

// exposure is the server variant a request gets.
type exposure struct {
	devices  bool
	browser  bool
	deferred bool
	mode     toolindex.Mode
}

// exposureFor reads the variant from the node settings and the request query.
func (s *Deps) exposureFor(r *http.Request) exposure {
	q := r.URL.Query()
	exp := exposure{
		devices:  s.Devices != nil && s.AgentsUseDevices != nil && s.AgentsUseDevices(),
		browser:  s.AgentsUseBrowser == nil || s.AgentsUseBrowser(),
		deferred: q.Get("tools") == "deferred",
	}
	if s.ThreadMode != nil {
		id := q.Get("thread")
		if id == "" {
			id, _ = r.Context().Value(threadKey{}).(string)
		}
		exp.mode = s.ThreadMode(r.Context(), id)
		if exp.mode == "" {
			exp.mode = toolindex.ModeCode
		}
	} else if q.Get("mode") == string(toolindex.ModeChat) {
		exp.mode = toolindex.ModeChat
	} else {
		exp.mode = toolindex.ModeCode
	}
	return exp
}

// Handler serves the tools. The caller authenticates the request; a thread
// passes its id as ?thread= so questions reach the right conversation and the
// thread's mode decides which tool groups it sees. Clients without a thread,
// or with one that is gone, get the code profile.
func Handler(s *Deps) http.Handler {
	resolver := s.ConnectorScopes
	if resolver == nil {
		resolver = defaultScopeResolver(s)
	}
	// catalogs[devices][browser]: each tool group exists only while the node
	// setting allows agents to use it. They are built on first use.
	var catalogs [2][2]*catalog
	var catalogsOnce [2][2]sync.Once
	catalogOf := func(devices, browser bool) *catalog {
		d, b := b2i(devices), b2i(browser)
		catalogsOnce[d][b].Do(func() { catalogs[d][b] = buildCatalog(s, d == 1, b == 1) })
		return catalogs[d][b]
	}
	type serverKey struct {
		devices  bool
		browser  bool
		deferred bool
		mode     toolindex.Mode
		scope    connectors.Scope
		catalogs uint64
	}
	var cache sync.Map
	serverOf := func(r *http.Request, exp exposure) *sdk.Server {
		key := serverKey{devices: exp.devices, browser: exp.browser, deferred: exp.deferred, mode: exp.mode}
		if s.Connectors != nil {
			thread, _ := r.Context().Value(threadKey{}).(string)
			key.scope = resolver(r.Context(), thread)
			key.catalogs = s.Connectors.CatalogVersion()
		}
		if srv, ok := cache.Load(key); ok {
			return srv.(*sdk.Server)
		}
		srv := catalogOf(exp.devices, exp.browser).server(exp.mode, exp.deferred)
		if s.Connectors != nil {
			addConnectorTools(srv, s, key.scope)
		}
		actual, _ := cache.LoadOrStore(key, srv)
		return actual.(*sdk.Server)
	}
	h := sdk.NewStreamableHTTPHandler(func(r *http.Request) *sdk.Server {
		return serverOf(r, s.exposureFor(r))
	}, &sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if id := r.URL.Query().Get("thread"); id != "" {
			r = r.WithContext(context.WithValue(r.Context(), threadKey{}, id))
		}
		h.ServeHTTP(w, r)
	})
}

// defaultScopeResolver derives the scope from the thread's mode.
func defaultScopeResolver(s *Deps) connectors.ScopeResolver {
	return func(ctx context.Context, threadID string) connectors.Scope {
		if threadID == "" {
			return connectors.ScopeBoth
		}
		if s.Store == nil {
			return connectors.ScopeChat
		}
		thread, err := s.Store.Thread(ctx, threadID)
		if err != nil {
			return connectors.ScopeChat
		}
		if threadmode.Of(thread.Mode) == threadmode.Chat {
			return connectors.ScopeChat
		}
		return connectors.ScopeCode
	}
}
// build is the full, code-mode server used by tests and simple callers.
func build(s *Deps, devices, browser bool, scopes ...connectors.Scope) *sdk.Server {
	srv := buildCatalog(s, devices, browser).server(toolindex.ModeCode, false)
	if s.Connectors != nil {
		scope := connectors.ScopeBoth
		if len(scopes) > 0 && scopes[0] != "" {
			scope = scopes[0]
		}
		addConnectorTools(srv, s, scope)
	}
	return srv
}
// threadID returns the given thread or the one of this conversation.
func threadID(ctx context.Context, id string) (string, error) {
	if thread := auth.AgentThread(ctx); thread != "" && id != "" && id != thread {
		return "", apperr.New(apperr.Forbidden, "the MCP credential is bound to another thread")
	}
	if id == "" {
		id, _ = ctx.Value(threadKey{}).(string)
	}
	if id == "" {
		return "", apperr.New(apperr.Invalid, "thread_id is required outside a Dory thread")
	}
	return id, nil
}
