package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/migueel15/dory/internal/apperr"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/connectors"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// toolSource is the index source of Dory's own tools. Connectors from #439
// will add their own sources.
const toolSource = "dory"

// coreTools is the single source of truth for Dory's essential tools:
// 23 in code mode and the 12 compatible ones in chat mode. Every other tool
// remains deferred unless explicitly added here.
var coreTools = map[string]bool{
	"ask_user":           true,
	"ask_user_async":     true,
	"request_secret":     true,
	"recall":             true,
	"remember":           true,
	"search":             true,
	"subagent_spawn":     true,
	"list_threads":       true,
	"get_thread":         true,
	"thread_send":        true,
	"list_models":        true,
	"thread_create":      true,
	"get_task":           true,
	"ensure_thread_task": true,
	"save_task":          true,
	"plan_read":          true,
	"plan_write":         true,
	"plan_edit":          true,
	"create_issue":       true,
	"link_pull":          true,
	"start_service":      true,
	"list_services":      true,
	"stop_service":       true,
}

var captainOnlyTools = map[string]bool{
	"captain_message_user":        true,
	"captain_status_update":       true,
	"captain_thread":              true,
	"captain_answer_request":      true,
	"captain_instructions_read":   true,
	"captain_instructions_update": true,
}

var captainCoreTools = map[string]bool{
	"captain_message_user":        true,
	"captain_status_update":       true,
	"captain_thread":              true,
	"captain_answer_request":      true,
	"captain_instructions_read":   true,
	"captain_instructions_update": true,
	"subagent_spawn":           true,
	"subagent_status":          true,
	"subagent_cancel":          true,
	"list_threads":             true,
	"get_thread":               true,
	"thread_send":              true,
	"thread_stop":              true,
	"thread_create":            true,
	"thread_archive":           true,
	"thread_configure":         true,
	"thread_migrate":           true,
	"list_models":              true,
	"list_environments":        true,
	"list_projects":            true,
	"get_project":              true,
	"list_github_repositories": true,
}

var captainAllowedTools = map[string]bool{
	"captain_message_user":        true,
	"captain_status_update":       true,
	"captain_thread":              true,
	"captain_answer_request":      true,
	"captain_instructions_read":   true,
	"captain_instructions_update": true,
	"subagent_spawn":           true,
	"subagent_status":          true,
	"subagent_cancel":          true,
	"list_threads":             true,
	"get_thread":               true,
	"thread_send":              true,
	"thread_stop":              true,
	"thread_create":            true,
	"thread_archive":           true,
	"thread_configure":         true,
	"thread_migrate":           true,
	"list_models":              true,
	"list_environments":        true,
	"list_projects":            true,
	"get_project":              true,
	"list_github_repositories": true,
	"ask_user":                 true,
	"ask_user_async":           true,
	"request_secret":           true,
	"search":                   true,
	"recall":                   true,
	"remember":                 true,
	"get_task":                 true,
	"list_tasks":               true,
	"save_task":                true,
	"ensure_thread_task":       true,
	"create_issue":             true,
	"plan_read":                true,
	"plan_write":               true,
	"plan_edit":                true,
	"list_pulls":               true,
	"get_pull":                 true,
	"link_pull":                true,
	"artifact_list":            true,
	"artifact_read":            true,
	"artifact_create":          true,
	"artifact_write":           true,
	"artifact_edit":            true,
	"automation_create":        true,
	"automation_list":          true,
	"automation_delete":        true,
	"automation_pause":         true,
	"automation_resume":        true,
	"automation_runs":          true,
}

// groupPurpose is the short description of each tool group in the light index
// tool_search shows to the model.
var groupPurpose = map[string]string{
	"captain":     "captain messaging, status, crew management and answering crew requests",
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
	"automations": "manage automation rules, subscriptions and runs across nodes; CI, pull request, webhook or schedule events",
	"devices":     "Android devices and emulators",
}

// groupGuidance holds the operational rules of the groups loaded on demand.
// Deferred exposure leaves them out of the system prompt and tool_search
// returns the guidance of any group involved in the search results.
var groupGuidance = map[string]string{
	"automations": `## Automations
- Create, change or delete automations only when the user asks for it.
- To follow CI or a pull request, subscribe this thread and end your turn: Dory sends the result here. Do not leave gh, sleeps or loops waiting.`,
	"browser": `## Browser
- The thread's browser is hybrid: a visible native panel shared with the user, and an isolated headless Chromium on the node. Tools that drive a tab accept target: auto (default), native or internal.
- target "auto" prefers the thread's visible native tab for shared work and falls back to the internal headless Chromium when there is no visible view.
- For screenshots or background navigation without opening or altering the user's panel, use browser_open with hidden=true (or target "internal") and browser_screenshot with show=true. The internal engine renders 1920x1080 by default; pass width and height (for example 2560x1440) when you need another size.
- To capture exactly what the user sees in their native panel, use target "native".
- Desktop and node profiles are separate: if authentication is missing in one engine, say so instead of assuming it; never promise form or session continuity between native and internal.
- When asked to show a page live, use browser_show for an existing native tab or browser_open with target "auto" and without hidden for a new URL, including on mobile. Use target "native" only when a desktop view is required. It opens the panel and waits for the desktop. If no desktop responds and the user only needs to see the page, retry with "auto" instead of asking them to open the panel. browser_show refuses internal pages because they are isolated from the native panel. Leave floating unset for automatic layout per client; set floating=true for picture-in-picture or false for the side panel. Keep the requested tab open and check it with browser_tabs.
- Do not use it unasked to verify your own edits. Close tabs you opened before you reply, unless the user asked for them.`,
	"devices": `## Devices
- To drive an Android emulator or device (launch apps, tap, type, swipe, read the screen, screenshots), use the device_* tools so the user can watch it, never adb input, adb shell or scripts that wrap them.
- Flow: device_ui to read the screen, act (device_tap, device_type, device_key...), then device_ui or device_screenshot to check the result.
- adb stays fine for builds, installs and logs. If a device tool fails, quote its error and stop instead of falling back to adb.`,
	"artifacts": `## Artifacts
- Artifacts are documents of Dory's own, not repository files; the thread card lists the linked ones. Read them with artifact_read, change them with artifact_edit (send multiple {old, new} replacements in one call to apply them atomically) or artifact_write, rename them with artifact_rename, inspect their history or latest changes with artifact_history and artifact_diff, and create one with artifact_create when the user asks for a document in Dory.
- If an artifact has a default title ("Sin título" or "Documento sin título"), give it a descriptive title matching its content or context when you start writing or editing it (using artifact_rename or the optional title parameter of artifact_write/artifact_edit). If it already has its own title, do not change it unless the user explicitly asks.
- For PDF artifacts, use artifact_read with pages (e.g. "12" or "12-14") to read specific pages, artifact_pdf_goto(id, page) to move the user's viewer, and artifact_pdf_path(id) if you need the local file path. When referencing pages of a PDF in your reply, write "p. N" (e.g. "p. 12") so the user can click it to jump the viewer to that page.
- When you mention an artifact in a reply or inline code, link its title as [Título](dory://artifact/<id>) instead of pasting the raw id.`,
	"ui": `## HTML in the chat
- For mockups or interactive pages that mermaid or vega-lite blocks cannot express, write a self-contained page, check it with html_preview (PNG, content_height, console) and show it with render_html, passing that height. It appears in the thread above your reply; do not restate it.
- Use the theme variables (--foreground, --muted, --border, --accent, --card, --chart-1..6), no page background, and let the content set the height.
## Images in the chat
- Whenever you generate, edit or want to show a local image file (PNG, JPG, WebP, GIF, AVIF, SVG) to the user, call show_image(path, title) so Dory displays it inline with preview, open and download actions. Never share local image files only as file:// links.
- To generate a new image or edit an existing one from a prompt, call generate_image(prompt, title, aspect_ratio, size, reference_image, provider, model); it uses the node's configured provider and shows the result inline automatically.
## Videos in the chat
- For local WebM or MP4 videos, call show_video(path, title) so Dory displays them inline in the chat.`,
	"services": `## Long-running processes
- Start dev servers, databases and watchers with start_service instead of backgrounding them in your shell (&, nohup, setsid, run_in_background). The user sees their ports. Stop them with stop_service.`,
	"threads": `## Threads
- Create a thread with thread_create only when the user asks for a new thread, a new chat or to continue in another project. To switch projects, pass the target project, mode "code" and a brief handoff in prompt. Leave the original thread, task and working tree intact.
- To move an existing thread to another node without creating a new one, use thread_migrate.
- When the user names another thread, find it with list_threads. Write to it with thread_send.
- When you mention a thread or subagent in a reply or inline code, link its title as [Título](dory://thread/<id>) instead of pasting the raw id.
## Subagents
- Delegate only when the user allows it, using exclusively subagent_spawn from the dory MCP server. If it does not appear directly, search for it with the session's tool discovery mechanism; if it is unavailable, inform the user without falling back to any internal delegation tool.
- The child's result arrives automatically; do not poll. A child thread never delegates. Use thread_create for an independent chat.`,
	"pulls": `## GitHub references
- When you mention a pull request or issue in a reply or inline code, link its title as [Título](dory://pull/<owner>/<repo>/<number>) or [Título](dory://issue/<owner>/<repo>/<number>) instead of pasting raw ids; #N, owner/repo#N and GitHub URLs also work.`,
	"diagnostics": `## Dory diagnostics
- Use dory_diagnostics to investigate Dory itself. Only use dory_screenshot when the user explicitly asks to capture their real Dory window. It can include private material. Never capture other windows or substitute a browser tab for a missing client.`,
}

// toolDef is a tool before it is registered on a sdk.Server. register keeps
// the typed sdk.AddTool handler; call runs the same body from tool_call.
type toolDef struct {
	name        string
	group       string
	scopes      toolindex.Scope
	core        bool
	description string
	register    func(*sdk.Server, bool)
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

func (d *toolDef) isCore(mode toolindex.Mode) bool {
	if mode == toolindex.ModeCaptain {
		return captainCoreTools[d.name]
	}
	return d.core
}

// add registers a tool in the toolset. Tools whose name starts with a read
// verb need the read scope; the rest need write. Results are JSON text.
func add[I any](ts *toolset, name, description string, fn func(context.Context, I) (any, error)) {
	scopes := ts.scope
	if captainAllowedTools[name] {
		scopes |= toolindex.ScopeCaptain
	}
	def := &toolDef{
		name:        name,
		group:       ts.groupName,
		scopes:      scopes,
		core:        coreTools[name],
		description: description,
	}
	def.register = func(server *sdk.Server, alwaysLoad bool) {
		tool := &sdk.Tool{Name: name, Description: description}
		if alwaysLoad {
			tool.Meta = sdk.Meta{
				"anthropic/alwaysLoad":   true,
				"antigravity/alwaysLoad": true,
			}
		}
		sdk.AddTool(server, tool, func(ctx context.Context, _ *sdk.CallToolRequest, in I) (*sdk.CallToolResult, any, error) {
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
	} else if scope == "read" {
		raw = compactJSON(raw)
	}
	return textResult(raw), nil
}

// toolScope returns the scope a tool needs from its name.
func toolScope(name string) string {
	for _, prefix := range []string{"list_", "get_", "search", "recall", "session_start", "plan_read", "captain_instructions_read", "artifact_list", "artifact_read", "automation_list", "automation_options", "automation_runs", "browser_tabs", "browser_read", "browser_screenshot", "browser_console", "browser_wait", "dory_diagnostics", "terminal_list", "terminal_read", "html_preview", "render_html", "show_image", "show_video", "generate_image"} {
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
	ts      *toolset
	index   *toolindex.Index
	entries []toolindex.Entry
	byName  map[string]*toolDef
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
	addCaptainTools(ts, s)
	addAutomationTools(ts, s)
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
	cat.entries = ts.entries()
	cat.index = toolindex.New(cat.entries)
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
			def.register(srv, def.isCore(mode))
		}
	}
	return srv
}

// coreServer exposes only the essential tools allowed in mode, without
// tool_search/tool_call or external connectors.
func (c *catalog) coreServer(mode toolindex.Mode) *sdk.Server {
	srv := newServer()
	for _, def := range c.ts.defs {
		if def.isCore(mode) && def.scopes.Allows(mode) {
			def.register(srv, true)
		}
	}
	return srv
}

// extraServer exposes only the non-essential Dory tools allowed in mode
// (disjoint from coreServer), for providers that register deferred tools on a
// separate logical server.
func (c *catalog) extraServer(mode toolindex.Mode) *sdk.Server {
	srv := newServer()
	for _, def := range c.ts.defs {
		if !def.isCore(mode) && def.scopes.Allows(mode) {
			def.register(srv, false)
		}
	}
	return srv
}

func (c *catalog) deferredServer(mode toolindex.Mode) *sdk.Server {
	srv := newServer()
	for _, def := range c.ts.defs {
		if def.isCore(mode) && def.scopes.Allows(mode) {
			def.register(srv, true)
		}
	}
	c.addMeta(srv, mode)
	return srv
}

// entries lists the full server once and builds the immutable index entries
// from the schemas the SDK infers, so deferred results match tools/list exactly.
func (ts *toolset) entries() []toolindex.Entry {
	srv := newServer()
	for _, def := range ts.defs {
		def.register(srv, def.core)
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
	return entries
}

// index builds the immutable index of the native toolset.
func (ts *toolset) index() *toolindex.Index {
	return toolindex.New(ts.entries())
}

// withConnectorTools returns a catalog that also indexes the connector tools
// available in the given scope as extra sources, with their calls dispatched
// through the gateway by tool_call.
func (c *catalog) withConnectorTools(s *Deps, scope connectors.Scope) *catalog {
	if s == nil || s.Connectors == nil {
		return c
	}
	ctx, cancel := context.WithTimeout(context.Background(), connectorBuildTimeout)
	defer cancel()
	tools, err := s.Connectors.Tools(ctx, scope)
	if err != nil || len(tools) == 0 {
		return c
	}
	entries := append([]toolindex.Entry{}, c.entries...)
	byName := make(map[string]*toolDef, len(c.byName)+len(tools))
	for name, def := range c.byName {
		byName[name] = def
	}
	for _, tool := range tools {
		connectorID, name := tool.Connector, tool.Name
		group := connectorGroup(tool)
		raw, _ := json.Marshal(connectorSchema(tool.InputSchema))
		entries = append(entries, toolindex.Entry{
			Name:        name,
			Source:      connectorID,
			Group:       group,
			Description: tool.Description,
			InputSchema: raw,
			Scopes:      toolindex.ScopeAll,
		})
		connTool := tool
		byName[name] = &toolDef{
			name:        name,
			group:       group,
			scopes:      toolindex.ScopeAll,
			description: tool.Description,
			call: func(ctx context.Context, args json.RawMessage) (*sdk.CallToolResult, error) {
				if !auth.Allowed(ctx, "write") {
					return toolError(apperr.Newf(apperr.Forbidden, "the write scope is required")), nil
				}
				res, err := s.Connectors.Call(ctx, connectorID, name, args)
				if err != nil {
					return toolError(err), nil
				}
				return attachMCPAppRef(ctx, s, res, connTool, args), nil
			},
		}
	}
	return &catalog{ts: c.ts, index: toolindex.New(entries), entries: entries, byName: byName}
}

// connectorGroup returns the short connector name shown as a group: the slug
// prefix of the namespaced tool.
func connectorGroup(tool connectors.Tool) string {
	if slug, _, ok := strings.Cut(tool.Name, "__"); ok && slug != "" {
		return slug
	}
	return tool.Connector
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
	Tools    []toolSearchTool `json:"tools"`
	More     int              `json:"more"`
	Guidance string           `json:"guidance,omitempty"`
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
		if group.Source != toolSource {
			fmt.Fprintf(&b, "%s (%d tools)", group.Group, group.Count)
			continue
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
	var guidance []string
	seenGroups := make(map[string]bool)
	for _, hit := range hits {
		tools = append(tools, toolSearchTool{
			Name:        hit.Name,
			Group:       hit.Group,
			Description: hit.Description,
			InputSchema: hit.InputSchema,
		})
		if g := groupGuidance[hit.Group]; g != "" && !seenGroups[hit.Group] {
			seenGroups[hit.Group] = true
			guidance = append(guidance, g)
		}
	}
	return toolSearchResult{Tools: tools, More: more, Guidance: strings.Join(guidance, "\n\n")}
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
	return buildCatalog(s, devices, browser).stats(s, mode)
}

func (c *catalog) stats(s *Deps, mode toolindex.Mode) ToolStats {
	core := 0
	for _, def := range c.ts.defs {
		if def.core {
			core++
		}
	}
	nativeFull := entriesOf(c.fullServer(mode))
	nativeDeferred := entriesOf(c.deferredServer(mode))
	// Connector tools are exposed directly only in the full variant; deferred
	// exposure indexes them behind tool_search and tool_call.
	connectors := connectorEntries(s, mode)
	full := append(append([]toolindex.Entry{}, nativeFull...), connectors...)
	deferred := nativeDeferred
	native := toolSourceStats(nativeFull, nativeDeferred)
	conn := toolSourceStats(connectors, nil)
	return ToolStats{
		Total:          len(nativeFull) + len(connectors),
		Core:           core,
		FullTokens:     toolindex.EstimateTokens(full),
		DeferredTokens: toolindex.EstimateTokens(deferred),
		Native:         native,
		Connectors:     conn,
	}
}

func toolSourceStats(full, deferred []toolindex.Entry) toolindex.ToolSourceStats {
	stats := toolindex.ToolSourceStats{Total: len(full)}
	if len(full) > 0 {
		stats.FullBytes = toolindex.EstimateBytes(full)
		stats.FullTokens = toolindex.EstimateTokens(full)
	}
	if len(deferred) > 0 {
		stats.DeferredBytes = toolindex.EstimateBytes(deferred)
		stats.DeferredTokens = toolindex.EstimateTokens(deferred)
	}
	return stats
}

// connectorEntries lists the active connector tools for the mode's scope, as
// they are added to the full exposure variant.
func connectorEntries(s *Deps, mode toolindex.Mode) []toolindex.Entry {
	if s == nil || s.Connectors == nil {
		return nil
	}
	scope := connectors.ScopeCode
	if mode == toolindex.ModeChat {
		scope = connectors.ScopeChat
	}
	ctx, cancel := context.WithTimeout(context.Background(), connectorBuildTimeout)
	defer cancel()
	tools, err := s.Connectors.Tools(ctx, scope)
	if err != nil {
		return nil
	}
	entries := make([]toolindex.Entry, 0, len(tools))
	for _, tool := range tools {
		raw, _ := json.Marshal(connectorSchema(tool.InputSchema))
		entries = append(entries, toolindex.Entry{Name: tool.Name, Description: tool.Description, InputSchema: raw})
	}
	return entries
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
