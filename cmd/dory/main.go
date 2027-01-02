package main

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"

	"github.com/migueel15/dory/internal/harness/claude"
	"github.com/migueel15/dory/internal/harness/codex"
	"github.com/migueel15/dory/internal/harness/opencode"

	goruntime "runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/migueel15/dory/internal/agentinstructions"
	"github.com/migueel15/dory/internal/api"
	"github.com/migueel15/dory/internal/app"
	"github.com/migueel15/dory/internal/auth"
	"github.com/migueel15/dory/internal/automation"
	"github.com/migueel15/dory/internal/browser"
	"github.com/migueel15/dory/internal/compress"
	"github.com/migueel15/dory/internal/config"
	"github.com/migueel15/dory/internal/connectors"
	"github.com/migueel15/dory/internal/data"
	"github.com/migueel15/dory/internal/devices"
	"github.com/migueel15/dory/internal/dictation"
	"github.com/migueel15/dory/internal/files"
	"github.com/migueel15/dory/internal/github"
	"github.com/migueel15/dory/internal/harness"
	"github.com/migueel15/dory/internal/harness/acp"
	"github.com/migueel15/dory/internal/harness/acp/antigravity"
	"github.com/migueel15/dory/internal/harness/procpool"
	"github.com/migueel15/dory/internal/imagegen"
	"github.com/migueel15/dory/internal/localdb"
	"github.com/migueel15/dory/internal/mcp"
	"github.com/migueel15/dory/internal/mcp/toolindex"
	"github.com/migueel15/dory/internal/mesh"
	"github.com/migueel15/dory/internal/nodestate"
	"github.com/migueel15/dory/internal/notify"
	"github.com/migueel15/dory/internal/oplog"
	"github.com/migueel15/dory/internal/outbox"
	"github.com/migueel15/dory/internal/relay"
	"github.com/migueel15/dory/internal/runtime"
	"github.com/migueel15/dory/internal/shellenv"
	"github.com/migueel15/dory/internal/signals"
	"github.com/migueel15/dory/internal/skills"
	"github.com/migueel15/dory/internal/terminal"
	"github.com/migueel15/dory/internal/update"
	"github.com/migueel15/dory/internal/version"
	"github.com/migueel15/dory/internal/workspace"
	"github.com/migueel15/dory/web"
)

const usage = `usage: dory <command>

  serve                  run the node: API, MCP, web interface and agents
  status | start | stop | restart   control the core of this machine
  pair [ADDRESS CODE]    show a pairing code, or pair with another node
  open                   start the core if needed and open the interface
  service install|uninstall         run the core as a user service
  update [--channel stable|nightly] install the latest release
  user create --username NAME   create a local user (password in DORY_PASSWORD)
  token create --username NAME --name N [--scopes read,write]
  attach [--file PATH] [--lines A-B] [TEXT]   add context to the current thread composer
  send [--file PATH] [--lines A-B] [TEXT]     send a message to the current thread
  version                print the version`

func main() {
	if t, ok := http.DefaultTransport.(*http.Transport); ok {
		checkConnections(t, 15*time.Second, 5*time.Second)
	}
	if err := run(); err != nil {
		log.Print(err)
		os.Exit(1)
	}
}

func run() error {
	if len(os.Args) < 2 {
		return errors.New(usage)
	}
	if os.Args[1] == "mcp-stdio" && len(os.Args) == 3 {
		return mcp.RelayStdio(context.Background(), os.Args[2])
	}
	if os.Args[1] == "version" {
		v := version.Read()
		fmt.Println(v.Short, v.Time)
		return nil
	}
	if os.Args[1] == "attach" {
		return runAttach(os.Args[2:])
	}
	if os.Args[1] == "send" {
		return runSend(os.Args[2:])
	}
	if handled, err := control(os.Args[1:]); handled {
		return err
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err = os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return err
	}
	dbPath := filepath.Join(cfg.DataDir, "dory.db")
	db, err := localdb.Open(ctx, dbPath)
	if err != nil {
		return err
	}
	defer db.Close()
	log_, err := oplog.Open(ctx, db)
	if err != nil {
		return err
	}
	store := data.New(db, log_)
	if os.Args[1] != "serve" {
		handled, err := auth.Command(ctx, os.Args[1:], store.Accounts())
		if !handled && err == nil {
			err = fmt.Errorf("unknown command %q\n%s", os.Args[1], usage)
		}
		return err
	}
	reader, err := localdb.OpenReader(ctx, dbPath)
	if err != nil {
		return err
	}
	// Deferred after db.Close so the reader pool closes first.
	defer reader.Close()
	store.SetReader(reader)
	return serve(ctx, cfg, store, log_, reader)
}

func serve(ctx context.Context, cfg config.Config, store *data.Store, log_ *oplog.Log, reader *sql.DB) error {
	if cfg.Isolated {
		os.Setenv("DORY_INSTANCE", cfg.DataDir)
	} else if goruntime.GOOS == "darwin" {
		// Electron can reuse an existing core, including a LaunchAgent with
		// the PATH from when the service was installed.
		shellenv.Init(ctx)
	}
	// shutdown stops the core like a signal does (see shutdownControl).
	ctx, shutdown := context.WithCancel(ctx)
	defer shutdown()
	state := nodestate.New(store.LocalDB())
	if err := importNodeState(ctx, state, cfg.DataDir); err != nil {
		return err
	}
	if err := store.PublishLocations(ctx); err != nil {
		log.Printf("publish repository locations: %v", err)
	}
	providers := []runtime.Provider{claude.Claude{}, codex.Codex{}, opencode.OpenCode{}, acp.New(antigravity.Profile(""), nil)}
	for _, a := range cfg.ACP {
		providers = append(providers, acp.New(acp.Declared(a.ID, a.Name, a.Command, a.Args, a.Env, a.Catalog), nil))
	}
	var rt *runtime.Manager
	pool := procpool.New(func(thread string) bool { return len(rt.ThreadServices(thread)) != 0 })
	rt = runtime.NewManager(store.LocalDB(), store, log_.Node(), cfg.DataDir, state, pool, providers...)
	rt.ProvidersLocked = cfg.Isolated
	rt.SetReader(reader)
	go pool.Reap(ctx)
	agentToken := auth.Secret()
	rt.MCPURL = "http://" + loopbackAddr(cfg.Listen) + "/mcp"
	rt.MCPToken = agentToken
	if err := rt.Recover(ctx); err != nil {
		return err
	}

	go rt.SweepSecrets(ctx)
	go rt.SweepOneShots(ctx)
	go rt.Providers(ctx)
	events := api.NewEvents(rt)
	id, err := mesh.LoadIdentity(cfg.DataDir)
	if err != nil {
		return err
	}
	net := mesh.New(store.LocalDB(), log_, id, cfg.NodeName, cfg.MeshPort)
	net.DevicesOnly = cfg.Isolated
	// Connectors: the public catalog replicates, the credentials stay encrypted
	// in this node, and the gateway proxies the tools of every enabled one.
	connectorCatalog := connectors.NewCatalog(store)
	connectorVault, err := connectors.NewVault(store.LocalDB(), cfg.DataDir)
	if err != nil {
		return err
	}
	connectorRedirect := connectorRedirectURI(cfg.Listen)
	connectorAuth := connectors.NewOAuthAuthorizer(connectorCatalog, connectorVault,
		connectors.WithNodeID(log_.Node()),
		connectors.WithRedirectURIBuilder(func() string { return connectorRedirect }))
	gatewayOptions := []connectors.GatewayOption{connectors.WithVault(connectorVault)}
	if cfg.MeshPort > 0 {
		gatewayOptions = append(gatewayOptions, connectors.WithPeerForwarder(connectors.MeshForwarder{Client: net.Client()}))
	}
	connectorGateway := connectors.NewGateway(connectorCatalog, connectorAuth, log_.Node(), gatewayOptions...)
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	installedProviders := func(ctx context.Context) []string {
		var ids []string
		for _, p := range rt.Providers(ctx) {
			if p.Installed {
				ids = append(ids, p.ID)
			}
		}
		return ids
	}
	managedHome := home
	managedPaths := func() runtime.Paths { return rt.Paths(home) }
	if cfg.Isolated {
		managedHome = filepath.Join(cfg.DataDir, "home")
		managedPaths = func() runtime.Paths { return rt.DefaultPaths(managedHome) }
	}
	reconciler := &skills.Reconciler{Store: store, Node: log_.Node(), Home: managedHome, Locations: func() map[string]harness.SkillLocation { return rt.SkillDirs(managedPaths()) }, State: state, DataDir: cfg.DataDir,
		Installed: installedProviders}
	instructions := agentinstructions.New(store)
	instructionsReconciler := &agentinstructions.Reconciler{
		Store: instructions, Node: log_.Node(), State: state, DataDir: cfg.DataDir, Installed: installedProviders,
		Targets: func() map[string]string {
			out := map[string]string{}
			paths := managedPaths()
			for _, d := range providers {
				if target, ok := d.(harness.InstructionsTarget); ok {
					if file := target.InstructionsFile(paths); file != "" {
						out[d.Info().ID] = file
					}
				}
			}
			return out
		},
	}
	rt.SetGeneralInstructions(instructions.General)
	notices, err := notify.New(ctx, store, log_.Node(), cfg.DataDir)
	if err != nil {
		return err
	}
	// Personal relay (ADR-069). Only an isolated instance reads the simulator.
	relayService, err := relay.New(relay.Options{
		Store: store, DataDir: cfg.DataDir, Node: log_.Node(), NodeName: cfg.NodeName,
		Isolated: cfg.Isolated, SimURL: os.Getenv("DORY_RELAY_SIM_URL"),
		Changed: func() { events.Changed("relay", "") },
		Call:    net.Client().Call,
		Peers: func(ctx context.Context) []relay.Peer {
			peers, _ := net.Peers(ctx)
			out := make([]relay.Peer, 0, len(peers))
			for _, p := range peers {
				out = append(out, relay.Peer{ID: p.ID, Name: p.Name, Connected: p.Connected})
			}
			return out
		},
	})
	if err != nil {
		return err
	}
	// Recheck cycles after link changes and local agent state transitions.
	var finishSoon atomic.Pointer[func()]
	var rules atomic.Pointer[automation.Service]
	imageChanges := make(chan struct{}, 1)
	log_.OnChange = func(entity, id string) {
		if entity == "artifact" {
			select {
			case imageChanges <- struct{}{}:
			default:
			}
		}
		events.Changed(entity, id)
		net.Changed()
		reconciler.Changed(entity)
		instructionsReconciler.Changed(entity)
		notices.Changed(entity, id)
		relayService.Changed(entity)
		if r := rules.Load(); r != nil {
			r.Changes(entity)
		}
		if strings.HasPrefix(entity, "relay_") {
			events.Changed("relay", "")
		}
		if f := finishSoon.Load(); f != nil && (entity == "thread_pull" || entity == "thread") {
			(*f)()
		}
	}
	net.OnThreadState = func(id string) { events.Changed("thread_state", id) }
	// A background detection found other harnesses, models or sessions:
	// clients and peers read them again.
	rt.OnProvidersChange = func() {
		events.Changed("providers", log_.Node())
		net.Changed()
		instructionsReconciler.Changed("agent_instruction")
	}
	// Detect the harnesses now, so the first page load does not wait for them.
	go rt.Providers(ctx)
	rt.OnStateChange = func(id string) {
		net.OnThreadState(id)
		notices.ThreadState(id)
		net.ThreadStateChanged()
		if f := finishSoon.Load(); f != nil {
			(*f)()
		}
	}
	rt.OnQuestionAsked = notices.ThreadQuestion
	go reconciler.Run(ctx)
	go instructionsReconciler.Run(ctx)
	go rt.Follow(ctx, rt.Paths(home))
	gh := github.New(func(ctx context.Context) (map[string]string, error) { return followed(ctx, store) }, github.NewAuth(filepath.Join(cfg.DataDir, "github.token"), ghToken))
	gh.ReadOnly = cfg.Isolated
	// An isolated instance only follows GitHub against a local simulator.
	pollGitHub := !cfg.Isolated
	if cfg.Isolated {
		if sim := os.Getenv("DORY_GITHUB_SIM_URL"); sim != "" {
			if pollGitHub = gh.UseSimulator(sim); !pollGitHub {
				log.Printf("DORY_GITHUB_SIM_URL ignored: it must be an http loopback address")
			}
		}
	}
	// A pull request change is not a stored write: tell clients directly.
	srv := &api.Server{
		Store: store, NodeState: state, Runtime: rt, GitHub: gh, Dictation: dictationManager(), Events: events,
		SpeechModels: dictation.NewLocalModels(ctx, filepath.Join(cfg.DataDir, "dictation-models"), os.Getenv("DORY_NEMO_SPEECH_BIN")).
			WithTranscribeBin(os.Getenv("DORY_TRANSCRIBE_BIN")).
			WithCohereURL(os.Getenv("DORY_COHERE_TRANSCRIBE_URL")),
		Node: api.Node{ID: log_.Node(), Name: cfg.NodeName, OS: goruntime.GOOS, Version: version.Read().Short,
			DataDir: cfg.DataDir, Listen: cfg.Listen, Platform: goruntime.GOOS + "/" + goruntime.GOARCH},
	}
	srv.Devices = devices.NewManager()
	srv.Skills = reconciler
	srv.Instructions = instructionsReconciler
	srv.ConnectorCatalog = connectorCatalog
	srv.ConnectorVault = connectorVault
	srv.ConnectorAuth = connectorAuth
	srv.ConnectorGateway = connectorGateway
	srv.ConnectorRedirectURI = connectorRedirect
	srv.Relay = relayService
	settings := api.Settings{
		ArchiveThreadsOnFinish: cfg.Tasks.ArchiveThreadsOnFinish,
		AgentsUseDevices:       true,
		AgentsUseBrowser:       true,
		MCPDeferredTools:       cfg.Threads.MCPDeferredTools,
		PromptSuggestions:      false,
		Projects:               api.ProjectSettings{Root: app.DefaultProjectsRoot},
		SourceControl:          api.SourceControlSettings{AutoPull: true},
		GitHub:                 api.GitHubSettings{WatchPullsOnLink: cfg.GitHub.WatchPullsOnLink},
		Worktrees: api.WorktreeSettings{
			SyncBase:        true,
			BranchMode:      app.BranchModeConventional,
			RemoveOnArchive: cfg.Threads.RemoveWorktreeOnArchive,
			RemoveOnMerge:   true,
			IncludeIgnored:  true,
		},
	}
	if cfg.Isolated {
		settings.ArchiveThreadsOnFinish = false
		settings.StopServicesOnShutdown = true
		settings.Projects.Root = filepath.Join(cfg.DataDir, "repos")
		settings.SourceControl.AutoPull = false
		settings.Worktrees.RemoveOnArchive = false
		settings.Worktrees.RemoveOnMerge = false
		settings.Worktrees.SyncBase = false
	}
	srv.Settings = api.NewSettingsStore(state, settings)
	rt.MCPDeferredTools = func() bool { return srv.Settings.Get().MCPDeferredTools }
	rt.PromptSuggestionsEnabled = func() bool { return srv.Settings.Get().PromptSuggestions }
	srv.Remote = net
	srv.PeerClient = net.Client()
	srv.Threads = &app.Threads{
		Store: store, Runtime: rt, Workspace: workspace.Git{}, Settings: srv.Settings, Peers: srv.PeerClient,
		Namer: app.ModelBranchNamer{Runtime: rt}, Node: log_.Node(), DataDir: cfg.DataDir,
		Notices: notices,
	}
	rt.BranchRenamePending = srv.Threads.BranchRenamePending
	srv.Plans = &app.Plans{Store: store}
	srv.Memories = &app.Memories{Store: store}
	srv.Artifacts = &app.Artifacts{Store: store, DataDir: cfg.DataDir, FetchBlob: srv.PeerClient.FetchBlob}
	go srv.Artifacts.SyncImages(ctx, imageChanges)
	srv.Projects = &app.Projects{Store: store, Settings: srv.Settings, Node: log_.Node()}
	srv.Ideas = &app.Ideas{Store: store, Titles: rt}
	srv.Tasks = &app.Tasks{
		BusyServices:    func(id string) bool { return len(rt.ThreadServices(id)) > 0 },
		ArchiveOnFinish: func() bool { return srv.Settings.Get().ArchiveThreadsOnFinish },
		Store:           store,
		Threads:         srv.Threads,
		Plans:           srv.Plans,
		Node:            log_.Node(),
		Providers: []app.TaskProvider{
			&app.InternalProvider{Store: store},
			&app.GitHubProvider{Store: store, GitHub: gh, OnChanged: func() { events.Changed("board", "") }},
		},
	}
	scheduleFinish := func() { srv.Tasks.FinishSoon(ctx) }
	finishSoon.Store(&scheduleFinish)
	srv.Plans.Tasks = srv.Tasks
	srv.Threads.Tasks = srv.Tasks
	if err := srv.Tasks.ArchiveImportedTasks(ctx); err != nil {
		log.Printf("archive imported tasks: %v", err)
	}
	srv.PullReviews = &app.PullReviews{Store: store, Threads: srv.Threads}
	if pollGitHub {
		go gh.Watch(ctx, func() {
			for {
				changed, more, err := srv.Tasks.RefreshPulls(ctx, gh)
				if err != nil {
					log.Printf("refresh pull requests: %v", err)
				}
				if _, err := srv.Tasks.RefreshExternalTasks(ctx, gh); err != nil {
					log.Printf("refresh external tasks: %v", err)
				}
				if err := srv.Tasks.DetectThreadPullsByBranch(ctx, log_.Node()); err != nil {
					log.Printf("detect thread pulls: %v", err)
				}
				srv.Tasks.FinishSoon(ctx)
				if err := srv.Tasks.DetectIssueLinks(ctx, log_.Node()); err != nil {
					log.Printf("detect issue links: %v", err)
				}
				events.Changed("github", "")
				events.Changed("board", "")
				notices.Github()
				if changed {
					events.Changed("board", "")
				}
				if !more || err != nil {
					return
				}
				select {
				case <-ctx.Done():
					return
				case <-time.After(200 * time.Millisecond):
				}
			}
		})
	}
	if !cfg.Isolated {
		srv.Tasks.StartWorktreeMaintenance(ctx)
	}
	srv.Maintenance = &app.Maintenance{Store: store, Log: log_, Tasks: srv.Tasks, Artifacts: srv.Artifacts, DataDir: cfg.DataDir, CleanInstances: cleanInstances, TrimArchivedEvents: rt.TrimAllArchivedEvents}
	log_.OnPurge = srv.Maintenance.Purged
	srv.Maintenance.Start(ctx)
	// What this node owes other nodes waits here until they are connected.
	out := outbox.New(store.LocalDB(), srv.PeerClient)
	rt.Outbox = out
	net.Connected = func(node string) { out.KickNode(ctx, node) }
	go out.Run(ctx)
	// Event automations (ADR-070).
	engine := automation.New(automation.Options{
		Store: store, Node: log_.Node(), Threads: srv.Threads, Runtime: rt, Peers: srv.PeerClient, Notices: notices,
		GitHub:  gh.Configured,
		Changed: func(id string) { events.Changed("automation", id) },
		Nodes: func(ctx context.Context) []automation.Node {
			out := []automation.Node{{ID: log_.Node(), Name: cfg.NodeName, Online: true}}
			peers, _ := net.Peers(ctx)
			for _, p := range peers {
				if !p.Revoked {
					out = append(out, automation.Node{ID: p.ID, Name: p.Name, Online: p.Connected && !p.Disabled})
				}
			}
			return out
		},
	})
	sources := signals.New(signals.Options{
		GitHub: gh, Relay: relayService, DB: store.LocalDB(), Poll: pollGitHub,
		Sink: engine.Handle, Interests: engine.Interests,
		Changed: func() { events.Changed("signals", "") },
	})
	engine.Signals = sources
	srv.Automations, srv.Signals = engine, sources
	rules.Store(engine)
	// The sources hook the relay before it starts receiving.
	sources.Start(ctx)
	relayService.Start(ctx)
	engine.Start(ctx)
	srv.MeshPort = cfg.MeshPort
	srv.Browser = &browser.Manager{DB: store.LocalDB(), Profile: filepath.Join(cfg.DataDir, "browser-profile"),
		Changed:      func(id string) { events.Changed("browser", id) },
		SearchEngine: func() string { return srv.Settings.Get().BrowserSearchEngine }}
	go srv.Browser.Run(ctx)
	localAPIURL := "http://" + loopbackAddr(cfg.Listen)
	doryBin, _ := os.Executable()
	srv.Terminals = &terminal.Manager{
		Changed: func(id string) { events.Notify(api.Change{Entity: "terminal", ID: id}) },
		Cwd:     func(ctx context.Context, id string) string { return srv.TerminalCwd(ctx, id) },
		Env: func(id string) []string {
			env := []string{
				"DORY_THREAD_ID=" + id,
				"DORY_API_URL=" + localAPIURL,
				"DORY_THREAD_TOKEN=" + auth.TerminalThreadToken(agentToken, id),
			}
			if doryBin != "" {
				env = append(env, "DORY_BIN="+doryBin)
			}
			return env
		},
	}
	filesGit := files.NewGit()
	srv.Files = &files.Service{
		Dir:      func(ctx context.Context, id string) (string, error) { return srv.FilesRoot(ctx, id) },
		Git:      filesGit,
		Searcher: files.NewSearcher(),
		Watch:    files.NewHub(files.NewFSWatcher, filesGit),
	}
	notices.Columns = srv.Tasks.Columns
	notices.InfoChanged = net.Changed
	notices.Forward = net.Client().Call
	notices.PeerInfo = func(ctx context.Context) []json.RawMessage {
		peers, _ := net.Peers(ctx)
		var out []json.RawMessage
		for _, p := range peers {
			if p.Connected {
				out = append(out, p.Info)
			}
		}
		return out
	}
	rt.UsageNotice = notices.Emit
	go rt.WatchUsage(ctx, 10*time.Minute)
	go notices.Run(ctx)
	srv.InfoChanged = net.Changed
	srv.Updater = &update.Updater{DataDir: cfg.DataDir, Active: rt.Active, Providers: rt.UpdateAll, Restart: func() {
		pool.CloseAll()
		srv.Terminals.CloseAll()
		_ = srv.Files.Close()
		if srv.Settings.Get().StopServicesOnShutdown {
			rt.StopAllServices()
		}
		restartSelf()
	},
		Installed: func(ctx context.Context) []update.Installed {
			var out []update.Installed
			for _, p := range rt.Providers(ctx) {
				if p.Installed {
					out = append(out, update.Installed{ID: p.ID, Name: p.Name, Version: p.Version, Latest: rt.LatestVersion(p.ID)})
				}
			}
			return out
		}}
	srv.Mesh = func(ctx context.Context) []api.MeshNode {
		peers, _ := net.Peers(ctx)
		var out []api.MeshNode
		for _, p := range peers {
			if p.Connected {
				out = append(out, api.MeshNode{ID: p.ID, Name: p.Name})
			}
		}
		return out
	}
	srv.Peers = func() any {
		peers, _ := net.Peers(context.Background())
		return peers
	}
	net.Connectors = srv.ConnectorPeerHandler()
	net.Automations = srv.AutomationPeerHandler()
	mux := http.NewServeMux()
	net.Mount(mux)
	notices.Mount(mux)
	srv.Register(mux)
	auth.Register(mux, store.Accounts(), cfg)
	auth.RegisterDevices(mux, store.Accounts())
	mcpDeps := &mcp.Deps{
		Automations: engine,
		Signals:     srv.Signals,
		Store:       store, Node: mcp.Node{ID: srv.Node.ID, Name: srv.Node.Name},
		Threads: srv.Threads, Tasks: srv.Tasks, Plans: srv.Plans, Artifacts: srv.Artifacts, Memories: srv.Memories, Projects: srv.Projects,
		Session: &app.Session{Node: srv.Node.ID, Tasks: srv.Tasks, Memories: srv.Memories, Projects: srv.Projects},
		Runtime: rt, GitHub: gh, Peers: net, PeerClient: srv.PeerClient, Devices: srv.Devices, Browser: srv.Browser, Terminals: srv.Terminals,
		AgentsUseDevices: func() bool { return srv.Settings.Get().AgentsUseDevices },
		AgentsUseBrowser: func() bool { return srv.Settings.Get().AgentsUseBrowser },
		WatchPullsOnLink: func() bool { return srv.Settings.Get().GitHub.WatchPullsOnLink },
		Notify:           func(entity, id string, data any) { events.Notify(api.Change{Entity: entity, ID: id, Data: data}) },
		Connectors:       connectorGateway,
		Instructions:     instructions,
		ImageGen:         imagegen.NewService(func() imagegen.Config { return srv.Settings.Get().ImageGeneration }),
	}
	srv.MCPToolStats = func(mode toolindex.Mode) toolindex.ToolStats {
		return mcp.Stats(mcpDeps, mode)
	}
	mux.Handle("/mcp", mcp.Handler(mcpDeps))
	mux.Handle("/", web.Handler())
	control, err := controlToken(cfg.DataDir)
	if err != nil {
		return err
	}
	authed := auth.Middleware(store.Accounts(), cfg, agentToken)(mux)
	server := &http.Server{Addr: cfg.Listen, Handler: compress.Middleware(shutdownControl(control, shutdown, meshControl(control, mux, authed))),
		ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 120 * time.Second}
	net.API = mux
	net.Web = compress.Middleware(authed)
	net.IssueDevice = func(ctx context.Context, name string) (string, error) {
		return auth.IssueDevice(ctx, store.Accounts(), name)
	}
	net.DeviceSession = func(w http.ResponseWriter, r *http.Request) { auth.DeviceSession(w, r, store.Accounts(), cfg) }
	net.Info = func(ctx context.Context) map[string]any {
		return map[string]any{"node": srv.Info(), "providers": rt.Providers(ctx), "notice_coordinator": notices.CoordinatorKey(), "presence": notices.Presence(), "push": notices.HasPush(ctx)}
	}
	done := make(chan error, 2)
	go func() { done <- server.ListenAndServe() }()
	if cfg.MeshPort > 0 {
		go func() {
			if err := net.Serve(ctx); err != nil {
				done <- fmt.Errorf("mesh: %w", err)
			}
		}()
		net.Run(ctx)
	}
	log.Printf("dory: node %s (%s) listening on %s, data in %s", cfg.NodeName, log_.Node(), cfg.Listen, cfg.DataDir)
	select {
	case err := <-done:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		pool.CloseAll()
		srv.Terminals.CloseAll()
		_ = srv.Files.Close()
		if srv.Settings.Get().StopServicesOnShutdown {
			rt.StopAllServices()
		}
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return server.Shutdown(shutdown)
	}
}

// followed maps the remote of every repository of an active project to it.
func followed(ctx context.Context, store *data.Store) (map[string]string, error) {
	repos, err := store.Repositories().ListAll(ctx, data.Filter{})
	if err != nil {
		return nil, err
	}
	out := make(map[string]string, len(repos))
	for _, r := range repos {
		if _, err := store.Projects().Get(ctx, r.ProjectID); err == nil {
			out[r.RemoteURL] = r.ProjectID
		}
	}
	return out, nil
}

// ghToken reads the session of the gh CLI on this machine.
func ghToken(ctx context.Context) string {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	// Auth retries on every request when there is no token. Avoid starting
	// a shell each time on a Mac without gh.
	out, err := shellenv.CommandContext(ctx, 5*time.Minute, "gh", "auth", "token").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// controlToken writes a fresh secret readable only by this user, so the CLI
// of this machine can pair nodes without an interface (dory pair).
func controlToken(dataDir string) (string, error) {
	t := auth.Secret()
	return t, os.WriteFile(filepath.Join(dataDir, "control.token"), []byte(t), 0o600)
}

// meshControl lets requests carrying the control token reach the mesh routes.
func meshControl(token string, mux http.Handler, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/mesh") && subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) == 1 {
			mux.ServeHTTP(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// shutdownPath is where the CLI of this machine asks the core to stop.
const shutdownPath = "/api/control/shutdown"

// shutdownControl lets requests carrying the control token stop the core with
// the same cleanup as a signal. Windows has no signal for that: without it,
// dory stop and the desktop app could only kill the process, which leaves
// harnesses, shells and browsers running.
func shutdownControl(token string, shutdown func(), next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != shutdownPath {
			next.ServeHTTP(w, r)
			return
		}
		if r.Method != http.MethodPost || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) != 1 {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.WriteHeader(http.StatusAccepted)
		shutdown()
	})
}

// connectorRedirectURI is the loopback callback the OAuth servers return to.
// It follows the port the API listens on, so the flow works on any node.
func connectorRedirectURI(listen string) string {
	_, port, err := net.SplitHostPort(loopbackAddr(listen))
	if err != nil || port == "" {
		return "http://127.0.0.1:7700/api/connectors/oauth/callback"
	}
	return "http://127.0.0.1:" + port + "/api/connectors/oauth/callback"
}

// loopbackAddr is where local agents reach this node.
func loopbackAddr(listen string) string {
	if strings.HasPrefix(listen, "0.0.0.0:") || strings.HasPrefix(listen, ":") {
		_, port, _ := strings.Cut(listen, ":")
		if strings.HasPrefix(listen, "0.0.0.0:") {
			port = strings.TrimPrefix(listen, "0.0.0.0:")
		}
		return "127.0.0.1:" + port
	}
	return listen
}

// dictationManager uses the whisper-server at DORY_WHISPER_URL; without it the
// dictation API answers 503.
func dictationManager() *dictation.Manager {
	url := os.Getenv("DORY_WHISPER_URL")
	if url == "" {
		return dictation.New(nil)
	}
	return dictation.New(dictation.Whisper{URL: url, Language: "es"})
}
