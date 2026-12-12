package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// toolSource is the index source of Dory's own tools. Connectors from #439
// will add their own sources.
const toolSource = "dory"

// coreTools are always registered in deferred exposure, whatever the mode:
// the tools almost every turn of dory-workflow needs.
var coreTools = map[string]bool{
	"get_task":           true,
	"ensure_thread_task": true,
	"save_task":          true,
	"plan_read":          true,
	"plan_write":         true,
	"plan_edit":          true,
	"recall":             true,
	"remember":           true,
	"search":             true,
	"ask_user":           true,
	"request_secret":     true,
	"create_issue":       true,
}

// groupPurpose is the short description of each tool group in the light index
// tool_search shows to the model.
var groupPurpose = map[string]string{
	"tasks":       "tasks, projects and thread links",
	"pulls":       "GitHub issues and pull requests",
	"plans":       "task plans",
	"artifacts":   "artifacts, whiteboards and document viewers",
	"memory":      "memories and text search",
	"skills":      "skill catalog and files",
	"ui":          "questions, secrets, images and HTML previews",
	"services":    "thread processes and ports",
	"threads":     "threads, models, subagents and environments",
	"terminal":    "thread terminals and shells",
	"browser":     "thread browser tabs and pages",
	"diagnostics": "Dory client screenshot and node diagnostics",
	"devices":     "Android devices and emulators",
}

// toolDef is a tool before it is registered on a sdk.Server. register keeps
// the typed sdk.AddTool handler; call runs the same body from tool_call.
type toolDef struct {
	name        string
	group       string
	scopes      toolindex.Scope
	core        bool
	description string
	register    func(*sdk.Server)
	call        func(context.Context, json.RawMessage) (*sdk.CallToolResult, error)
}

// toolset collects the tool definitions of a server, grouped by source group
// and scope. The current group and scope apply to the tools added after them.
type toolset struct {
	defs      []*toolDef
	groupName string
	scope     toolindex.Scope
}

func (ts *toolset) group(name string, scopes toolindex.Scope) {
	ts.groupName = name
	ts.scope = scopes
}

// add registers a tool in the toolset. Tools whose name starts with a read
// verb need the read scope; the rest need write. Results are JSON text.
func add[I any](ts *toolset, name, description string, fn func(context.Context, I) (any, error)) {
	def := &toolDef{
		name:        name,
		group:       ts.groupName,
		scopes:      ts.scope,
		core:        coreTools[name],
		description: description,
	}
	def.register = func(server *sdk.Server) {
		sdk.AddTool(server, &sdk.Tool{Name: name, Description: description}, func(ctx context.Context, _ *sdk.CallToolRequest, in I) (*sdk.CallToolResult, any, error) {
			res, err := runTool(ctx, name, in, fn)
			if err != nil {
				return nil, nil, err
			}
			return res, nil, nil
		})
	}
	def.call = func(ctx context.Context, args json.RawMessage) (*sdk.CallToolResult, error) {
		var in I
		if len(args) > 0 && string(args) != "null" {
			if err := json.Unmarshal(args, &in); err != nil {
				return toolError(apperr.Newf(apperr.Invalid, "invalid arguments for %s: %v", name, err)), nil
			}
		}
		return runTool(ctx, name, in, fn)
	}
	ts.defs = append(ts.defs, def)
}

// runTool is the shared body of the typed SDK handler and tool_call: it
// enforces the read/write scope, runs the tool and serializes its result.
func runTool[I any](ctx context.Context, name string, in I, fn func(context.Context, I) (any, error)) (*sdk.CallToolResult, error) {
	scope := toolScope(name)
	if !auth.Allowed(ctx, scope) {
		return toolError(apperr.Newf(apperr.Forbidden, "the %s scope is required", scope)), nil
	}
	value, err := fn(ctx, in)
	if err != nil {
		return toolError(err), nil
	}
	if p, ok := value.(previewResult); ok {
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.ImageContent{Data: p.png, MIMEType: "image/png"}, &sdk.TextContent{Text: p.info}}}, nil
	}
	if img, ok := value.(pngImage); ok {
		return &sdk.CallToolResult{Content: []sdk.Content{&sdk.ImageContent{Data: img, MIMEType: "image/png"}}}, nil
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	if scope == "write" && !strings.HasPrefix(name, "browser_") && !strings.HasPrefix(name, "device_") {
		raw = receipt(raw)
	}
	return textResult(raw), nil
}

// toolScope returns the scope a tool needs from its name.
func toolScope(name string) string {
	for _, prefix := range []string{"list_", "get_", "search", "recall", "session_start", "plan_read", "artifact_list", "artifact_read", "browser_tabs", "browser_read", "browser_screenshot", "browser_console", "dory_diagnostics", "terminal_list", "terminal_read", "html_preview", "render_html", "show_image", "generate_image"} {
		if strings.HasPrefix(name, prefix) {
			return "read"
		}
	}
	return "write"
}

func textResult(raw []byte) *sdk.CallToolResult {
	return &sdk.CallToolResult{Content: []sdk.Content{&sdk.TextContent{Text: string(raw)}}}
}

// catalog is the complete toolset of a node and its schema index.
type catalog struct {
	ts     *toolset
	index  *toolindex.Index
	byName map[string]*toolDef
}

func buildCatalog(s *Deps, devices, browser bool) *catalog {
	ts := &toolset{}
	addTaskTools(ts, s)
	addPullTools(ts, s)
	addPlanTools(ts, s)
	addArtifactTools(ts, s)
	addMemoryTools(ts, s)
	addSkillTools(ts, s)
	addInstructionTools(ts, s)
	addUITools(ts, s)
	addDiagnostics(ts, s)
	addServiceTools(ts, s)
	addThreadTools(ts, s)
	addTerminalTools(ts, s)
	if browser {
		addBrowser(ts, s)
	}
	if devices {
		addDeviceTools(ts, s)
	}
	cat := &catalog{ts: ts, byName: make(map[string]*toolDef, len(ts.defs))}
	for _, def := range ts.defs {
		cat.byName[def.name] = def
	}
	cat.index = ts.index()
	return cat
}

func newServer() *sdk.Server {
	return sdk.NewServer(&sdk.Implementation{Name: "dory", Version: "2.0.0"}, nil)
}

// server builds the exposure variant: every visible tool (full) or the core
// tools plus the two meta tools (deferred).
func (c *catalog) server(mode toolindex.Mode, deferred bool) *sdk.Server {
	if deferred {
		return c.deferredServer(mode)
	}
	return c.fullServer(mode)
}

func (c *catalog) fullServer(mode toolindex.Mode) *sdk.Server {
	srv := newServer()
	for _, def := range c.ts.defs {
		if def.scopes.Allows(mode) {
			def.register(srv)
		}
	}
	return srv
}

func (c *catalog) deferredServer(mode toolindex.Mode) *sdk.Server {
	srv := newServer()
	for _, def := range c.ts.defs {
		if def.core && def.scopes.Allows(mode) {
			def.register(srv)
		}
	}
	c.addMeta(srv, mode)
	return srv
}

// index lists the full server once and builds the immutable index from the
// schemas the SDK infers, so deferred results match tools/list exactly.
func (ts *toolset) index() *toolindex.Index {
	srv := newServer()
	for _, def := range ts.defs {
		def.register(srv)
	}
	schemas := make(map[string]*sdk.Tool, len(ts.defs))
	for _, tool := range listTools(srv) {
		schemas[tool.Name] = tool
	}
	entries := make([]toolindex.Entry, 0, len(ts.defs))
	for _, def := range ts.defs {
		entry := toolindex.Entry{
			Name:        def.name,
			Source:      toolSource,
			Group:       def.group,
			Description: def.description,
			Scopes:      def.scopes,
			Core:        def.core,
		}
		if tool := schemas[def.name]; tool != nil {
			entry.Description = tool.Description
			entry.InputSchema, _ = json.Marshal(tool.InputSchema)
		}
		entries = append(entries, entry)
	}
	return toolindex.New(entries)
}

// listTools connects to the server in memory and lists its tools, exactly as
// an MCP client would see them.
func listTools(srv *sdk.Server) []*sdk.Tool {
	ctx := context.Background()
	serverT, clientT := sdk.NewInMemoryTransports()
	serverSession, err := srv.Connect(ctx, serverT, nil)
	if err != nil {
		return nil
	}
	defer serverSession.Close()
	clientSession, err := sdk.NewClient(&sdk.Implementation{Name: "dory-catalog", Version: "2.0.0"}, nil).Connect(ctx, clientT, nil)
	if err != nil {
		return nil
	}
	defer clientSession.Close()
	res, err := clientSession.ListTools(ctx, nil)
	if err != nil {
		return nil
	}
	return res.Tools
}

type toolSearchInput struct {
	Query string `json:"query" jsonschema:"Words to search, or select:name1,name2 to pick exact tools"`
	Limit int    `json:"limit,omitempty" jsonschema:"Most tools to return; default 5, at most 20"`
}

type toolSearchTool struct {
	Name        string          `json:"name"`
	Group       string          `json:"group"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"input_schema"`
}

type toolSearchResult struct {
	Tools []toolSearchTool `json:"tools"`
	More  int              `json:"more"`
}

type toolCallInput struct {
	Name      string         `json:"name" jsonschema:"Tool name returned by tool_search"`
	Arguments map[string]any `json:"arguments,omitempty" jsonschema:"Arguments object for the tool; omit for no arguments"`
}

// addMeta registers tool_search and tool_call on a deferred server.
func (c *catalog) addMeta(srv *sdk.Server, mode toolindex.Mode) {
	filter := toolindex.Filter{Mode: mode}
	sdk.AddTool(srv, &sdk.Tool{Name: "tool_search", Description: c.searchDescription(filter)}, func(ctx context.Context, _ *sdk.CallToolRequest, in toolSearchInput) (*sdk.CallToolResult, any, error) {
		if !auth.Allowed(ctx, "read") {
			return toolError(apperr.Newf(apperr.Forbidden, "the %s scope is required", "read")), nil, nil
		}
		raw, err := json.Marshal(c.search(in, mode))
		if err != nil {
			return nil, nil, err
		}
		return textResult(raw), nil, nil
	})
	sdk.AddTool(srv, &sdk.Tool{Name: "tool_call", Description: "Run a Dory tool found with tool_search, passing its arguments object. Only tools available in this thread can be called."}, func(ctx context.Context, _ *sdk.CallToolRequest, in toolCallInput) (*sdk.CallToolResult, any, error) {
		res, err := c.call(ctx, in, mode)
		if err != nil {
			return nil, nil, err
		}
		return res, nil, nil
	})
}

// searchDescription is the light index tool_search shows: every visible group
// with its tool count and purpose.
func (c *catalog) searchDescription(filter toolindex.Filter) string {
	var b strings.Builder
	b.WriteString("Search Dory's tools that are not loaded in this thread and read their schemas. Use words or select:name1,name2. Groups: ")
	for i, group := range c.index.Groups(filter) {
		if i > 0 {
			b.WriteString("; ")
		}
		purpose := groupPurpose[group.Group]
		if purpose == "" {
			purpose = group.Group
		}
		fmt.Fprintf(&b, "%s (%d, %s)", group.Group, group.Count, purpose)
	}
	b.WriteString(".")
	return b.String()
}

func (c *catalog) search(in toolSearchInput, mode toolindex.Mode) toolSearchResult {
	limit := in.Limit
	if limit <= 0 {
		limit = 5
	}
	if limit > 20 {
		limit = 20
	}
	hits := c.index.Search(in.Query, toolindex.Filter{Mode: mode}, 0)
	more := 0
	if len(hits) > limit {
		more = len(hits) - limit
		hits = hits[:limit]
	}
	tools := make([]toolSearchTool, 0, len(hits))
	for _, hit := range hits {
		tools = append(tools, toolSearchTool{
			Name:        hit.Name,
			Group:       hit.Group,
			Description: hit.Description,
			InputSchema: hit.InputSchema,
		})
	}
	return toolSearchResult{Tools: tools, More: more}
}

func (c *catalog) call(ctx context.Context, in toolCallInput, mode toolindex.Mode) (*sdk.CallToolResult, error) {
	if !auth.Allowed(ctx, "read") {
		return toolError(apperr.Newf(apperr.Forbidden, "the %s scope is required", "read")), nil
	}
	def, ok := c.byName[in.Name]
	if !ok {
		return toolError(apperr.Newf(apperr.NotFound, "tool %s is not available in this thread", in.Name)), nil
	}
	if _, visible := c.index.Lookup(in.Name, toolindex.Filter{Mode: mode}); !visible {
		return toolError(apperr.Newf(apperr.NotFound, "tool %s is not available in this thread", in.Name)), nil
	}
	var args json.RawMessage
	if len(in.Arguments) > 0 {
		raw, err := json.Marshal(in.Arguments)
		if err != nil {
			return nil, err
		}
		args = raw
	}
	return def.call(ctx, args)
}

// ToolStats is the token cost of the full and deferred exposures.
type ToolStats = toolindex.ToolStats

// Stats measures the exposures of a node in the given mode (empty means code).
func Stats(s *Deps, mode toolindex.Mode) ToolStats {
	if mode == "" {
		mode = toolindex.ModeCode
	}
	devices := s.Devices != nil && s.AgentsUseDevices != nil && s.AgentsUseDevices()
	browser := s.AgentsUseBrowser == nil || s.AgentsUseBrowser()
	return buildCatalog(s, devices, browser).stats(mode)
}

func (c *catalog) stats(mode toolindex.Mode) ToolStats {
	core := 0
	for _, def := range c.ts.defs {
		if def.core {
			core++
		}
	}
	return ToolStats{
		Total:          len(c.ts.defs),
		Core:           core,
		FullTokens:     toolindex.EstimateTokens(entriesOf(c.fullServer(mode))),
		DeferredTokens: toolindex.EstimateTokens(entriesOf(c.deferredServer(mode))),
	}
}

// entriesOf lists a server and keeps what EstimateTokens measures.
func entriesOf(srv *sdk.Server) []toolindex.Entry {
	tools := listTools(srv)
	entries := make([]toolindex.Entry, 0, len(tools))
	for _, tool := range tools {
		raw, _ := json.Marshal(tool.InputSchema)
		entries = append(entries, toolindex.Entry{Name: tool.Name, Description: tool.Description, InputSchema: raw})
	}
	return entries
}
