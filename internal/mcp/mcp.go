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
	"sort"
	"strings"
	"sync"

	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/browser"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/devices"
	"github.com/migueel15/dory/internal/domain/threadmode"
	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/mesh"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/terminal"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type threadKey struct{}

type sdkServer = sdk.Server

// add registers a tool. Tools whose name starts with a read verb need the
// read scope; the rest need write. Results are JSON text.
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

func add[I any](server *sdk.Server, name, description string, fn func(context.Context, I) (any, error)) {
	sdk.AddTool(server, &sdk.Tool{Name: name, Description: description}, func(ctx context.Context, _ *sdk.CallToolRequest, in I) (*sdk.CallToolResult, any, error) {
		scope := "write"
		for _, prefix := range []string{"list_", "get_", "search", "recall", "session_start", "plan_read", "artifact_list", "artifact_read", "browser_tabs", "browser_read", "browser_screenshot", "browser_console", "terminal_list", "terminal_read", "html_preview", "render_html"} {
			if strings.HasPrefix(name, prefix) {
				scope = "read"
			}
		}
		if !auth.Allowed(ctx, scope) {
			return toolError(apperr.Newf(apperr.Forbidden, "the %s scope is required", scope)), nil, nil
		}
		value, err := fn(ctx, in)
		if err != nil {
			return toolError(err), nil, nil
		}
		if p, ok := value.(previewResult); ok {
			return &sdk.CallToolResult{Content: []sdk.Content{&sdk.ImageContent{Data: p.png, MIMEType: "image/png"}, &sdk.TextContent{Text: p.info}}}, nil, nil
		}
		if img, ok := value.(pngImage); ok {
			return &sdk.CallToolResult{Content: []sdk.Content{&sdk.ImageContent{Data: img, MIMEType: "image/png"}}}, nil, nil
		}
		raw, err := json.Marshal(value)
		if err != nil {
			return nil, nil, err
		}
		if scope == "write" && !strings.HasPrefix(name, "browser_") && !strings.HasPrefix(name, "device_") {
			raw = receipt(raw)
		}
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: string(raw)}}}, nil, nil
	})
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
	// Notify tells the open clients about something that is not a stored change.
	Notify func(entity, id string, data any)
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

// serverCache keeps one server per group set.
type serverCache struct {
	servers sync.Map // group key -> *sdk.Server
}

func (c *serverCache) get(s *Deps, groups groupSet) *sdk.Server {
	key := groupKey(groups)
	if srv, ok := c.servers.Load(key); ok {
		return srv.(*sdk.Server)
	}
	srv, _ := c.servers.LoadOrStore(key, build(s, groups))
	return srv.(*sdk.Server)
}

// build creates a server with the tools of the given groups.
func build(s *Deps, groups groupSet) *sdk.Server {
	srv := sdk.NewServer(&sdk.Implementation{Name: "dory", Version: "2.0.0"}, nil)
	for group, add := range toolGroups {
		if groups[group] {
			add(srv, s)
		}
	}
	return srv
}

// Handler serves the tools. The caller authenticates the request; a thread
// passes its id as ?thread= so questions reach the right conversation and the
// thread's mode decides which tool groups it sees. Clients without a thread,
// or with one that is gone, get the code profile.
func Handler(s *Deps) http.Handler {
	cache := &serverCache{}
	devices := func() bool { return s.Devices != nil && s.AgentsUseDevices != nil && s.AgentsUseDevices() }
	browse := func() bool { return s.AgentsUseBrowser == nil || s.AgentsUseBrowser() }
	mode := func(r *http.Request) threadmode.Mode {
		id := r.URL.Query().Get("thread")
		if id == "" || s.Store == nil {
			return threadmode.Code
		}
		thread, err := s.Store.Thread(r.Context(), id)
		if err != nil {
			return threadmode.Code
		}
		return threadmode.Of(thread.Mode)
	}
	h := sdk.NewStreamableHTTPHandler(func(r *http.Request) *sdk.Server {
		return cache.get(s, groupsFor(mode(r), devices(), browse()))
	}, &sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if id := r.URL.Query().Get("thread"); id != "" {
			r = r.WithContext(context.WithValue(r.Context(), threadKey{}, id))
		}
		h.ServeHTTP(w, r)
	})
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
