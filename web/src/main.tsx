import { ChartBar,DotsThreeCircle,Files,Gear,GitPullRequest,HardDrives,House,Kanban,Moon,Plugs,SignOut,Sun,X } from "@phosphor-icons/react";
import { Icon } from "./components/icon";
import { QueryClient,useQueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { Link,Outlet,RouterProvider,createRootRoute,createRoute,createRouter,lazyRouteComponent,redirect,useLocation,useNavigate } from "@tanstack/react-router";
import { StrictMode,Suspense,lazy,useEffect,useRef,useState,type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { ApiError,api } from "./api/client";
import { qk } from "./api/queries/keys";
import { forget,persistOptions,setCacheDefaults } from "./lib/query-cache";
import { useLiveUpdates } from "./api/live";
import { useLogin,useLogout,useMe,useSetupNeeded,useVersion } from "./api/queries/session";
import { needsAttention,useThreadsAttention } from "./api/queries/threads";
import { CommandPalette } from "./components/commands";
import { SettingsErrorBoundary } from "./features/settings/settings-error-boundary";
import { MeshUpdateButton } from "./components/mesh-update";
import { mobileTab } from "./components/mobile-tab";
import { NoticeAlerts,NoticeInbox,NoticesToggle } from "./components/notices";
import { ProjectSwitcher } from "./components/project-switcher";
import { listenShortcuts,useCommand } from "./components/shortcuts";
import { TooltipHost } from "./components/tooltip";
import { Button,Input,Label,errMsg } from "./components/ui";
import { UsageQuick } from "./components/usage-quick";
import "./index.css";
import { DictationHost } from "./features/composer/dictation-pill";
import { events } from "./lib/store";
import { WindowClose } from "./lib/window-close";
import { Threads,ThreadsHome } from "./pages/threads";
import { applyUiFont } from "./lib/fonts";
import { applyScale,listenZoomKeys } from "./scale";
import "./lib/native-keyboard";
import { applyTheme,useTheme } from "./theme";

applyTheme();
// Screens without a theme control follow the system too.
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme());
applyScale();
applyUiFont();
listenZoomKeys();

const queryClient = new QueryClient({
  // Data counts as fresh for 30 s and stays cached for 30 min: going back to a
  // page shows it at once, and the live stream invalidates whatever changes.
  defaultOptions: { queries: { retry: (n, e) => !(e instanceof ApiError && e.status === 401) && n < 2, refetchOnWindowFocus: false, staleTime: 30_000, gcTime: 30 * 60_000 } },
});
setCacheDefaults(queryClient);
// The session and this node's state (with its models) go out at once, in
// parallel with the code and the saved cache, instead of one after the other.
void queryClient.prefetchQuery({ queryKey: qk.me(), queryFn: api.me, retry: false });
void queryClient.prefetchQuery({ queryKey: qk.node(), queryFn: api.node, retry: false });

// A development node lets the app in without a password: when its session is
// gone, the app's list of environments gets a new one, so no form is shown.
declare const __DORY_DEV_NODE__: boolean;
const devPhone = __DORY_DEV_NODE__ && typeof window.DoryAndroid?.showNodes === "function";

function BackToNodes() {
  useEffect(() => { window.DoryAndroid?.showNodes?.(); }, []);
  return <p role="status" className="grid min-h-dvh place-items-center text-sm text-slate-500 dark:text-muted">Volviendo a los entornos…</p>;
}

function Login() {
  const qc = useQueryClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [validationError, setValidationError] = useState<"short" | "mismatch" | null>(null);
  // A new node has no account: the first one is created from this machine.
  const setup = useSetupNeeded({ retry: false });
  const first = !!setup.data?.needed;
  const minimumLength = 8;
  const action = first ? "Crear cuenta" : "Iniciar sesión";
  const login = useLogin(first, username, password, {
    onSuccess: (u) => {
      qc.setQueryData(["setup"], { needed: false });
      qc.setQueryData(["me"], u);
    },
  });
  const error = validationError === "short" ? `Escribe al menos ${minimumLength} caracteres.`
    : validationError === "mismatch" ? "Las contraseñas no coinciden."
    : login.error instanceof ApiError && login.error.status === 401 ? "Usuario o contraseña incorrectos."
    : errMsg(login.error);
  const inputClass = "h-11 px-3";
  return (
    <main className="grid min-h-dvh place-items-center bg-[radial-gradient(ellipse_at_top,var(--color-indigo-100),transparent_60%)] px-4 py-8 dark:bg-[radial-gradient(ellipse_at_top,var(--color-accent-subtle),transparent_60%)]" data-keyboard="pad">
      <section aria-labelledby="login-title" className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-lg shadow-slate-900/5 sm:p-8 dark:border-white/10 dark:bg-surface dark:shadow-black/25">
        <header className="space-y-4">
          <div className="flex items-center gap-2.5 font-semibold">
            <img src="/icon-192.png" alt="" className="size-9 rounded-lg" width="36" height="36" />
            Dory<DevBadge />
          </div>
          <div>
            <h1 id="login-title" className="text-2xl font-semibold tracking-tight">{setup.isSuccess ? action : "Acceso a Dory"}</h1>
            {setup.isSuccess && (
              <p className="mt-1 text-sm text-slate-600 dark:text-text-secondary">
                {first ? "Crea la primera cuenta de este nodo." : "Tu entorno de trabajo con agentes."}
              </p>
            )}
          </div>
        </header>
        {setup.isPending && <p role="status" className="mt-6 text-sm text-slate-600 dark:text-text-secondary">Preparando el acceso…</p>}
        {setup.isError && (
          <div className="mt-6 space-y-3">
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">No se pudo comprobar el estado de la cuenta.</p>
            <Button variant="ghost" onClick={() => void setup.refetch()} disabled={setup.isFetching}>Reintentar</Button>
          </div>
        )}
        {setup.isSuccess && (
          <form className="mt-6 space-y-4" onSubmit={(e) => {
            e.preventDefault();
            if (login.isPending) return;
            login.reset();
            if (first && Array.from(password).length < minimumLength) return setValidationError("short");
            if (first && password !== confirmation) return setValidationError("mismatch");
            setValidationError(null);
            login.mutate();
          }}>
            <Label text="Usuario">
              <Input className={inputClass} name="username" autoComplete="username" required autoFocus value={username} onChange={(e) => setUsername(e.target.value)} />
            </Label>
            <div>
              <Label text="Contraseña">
                <Input className={inputClass} name="password" type="password" autoComplete={first ? "new-password" : "current-password"} required value={password}
                  aria-invalid={validationError === "short"} aria-describedby={first ? "password-hint" : undefined}
                  onChange={(e) => { setPassword(e.target.value); setValidationError(null); }} />
              </Label>
              {first && <p id="password-hint" className="mt-1.5 text-xs text-slate-600 dark:text-text-secondary">Mínimo de {minimumLength} caracteres.</p>}
            </div>
            {first && (
              <Label text="Confirmar contraseña">
                <Input className={inputClass} name="password-confirmation" type="password" autoComplete="new-password" required value={confirmation}
                  aria-invalid={validationError === "mismatch"}
                  onChange={(e) => { setConfirmation(e.target.value); setValidationError(null); }} />
              </Label>
            )}
            {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</p>}
            <Button type="submit" className="h-11 w-full" disabled={login.isPending}>
              {login.isPending ? (first ? "Creando cuenta…" : "Iniciando sesión…") : action}
            </Button>
          </form>
        )}
      </section>
    </main>
  );
}

function ThemeToggle() {
  const [dark, setTheme] = useTheme();
  const label = dark ? "Cambiar a modo claro" : "Cambiar a modo oscuro";
  return (
    <Button variant="bare" aria-label={label} title={label} onClick={() => setTheme(dark ? "light" : "dark")}>
      {dark ? <Icon icon={Sun} className="size-5" aria-hidden="true" /> : <Icon icon={Moon} className="size-5" aria-hidden="true" />}
    </Button>
  );
}

const SettingsModal = lazy(() => import("./features/settings/settings-modal").then((m) => ({ default: m.SettingsModal })));

function SettingsLink({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" aria-label="Ajustes" title="Ajustes" aria-haspopup="dialog" onClick={onOpen}
      className="inline-flex min-h-11 items-center justify-center rounded-md px-3 py-1.5 hover:bg-slate-200 dark:hover:bg-raised sm:min-h-0">
      <Icon icon={Gear} className="size-5" aria-hidden="true" />
    </button>
  );
}

function VersionBadge() {
  const v = useVersion({ staleTime: Infinity });
  if (!v.data) return null;
  const { revision, short, time, modified } = v.data;
  const cls = "font-mono text-xs text-slate-400 dark:text-muted hover:underline";
  if (revision === "dev") return <span className={cls} title="Sin datos de VCS">dev</span>;
  const title = `${time ? new Date(time).toLocaleString() : revision}${modified ? " +cambios" : ""}`;
  return <a className={cls} href={`https://github.com/migueel15/dory/commit/${revision}`} target="_blank" rel="noreferrer" title={title}>{short}{modified && "+"}</a>;
}

function Layout() {
  const qc = useQueryClient();
  const me = useMe({ retry: false });
  const logout = useLogout({ onSuccess: () => forget(qc) });
  // A saved session that the node no longer accepts: drop everything saved.
  const expired = !!me.data && me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => { if (expired) forget(qc); }, [expired, qc]);
  useLiveUpdates(!!me.data);
  // The board, threads and pull requests need the full width.
  const wide = useLocation({ select: (l) => l.pathname.startsWith("/threads") || /^\/github\/[^/]+\/[^/]+\/(pulls|issues)\//.test(l.pathname) || l.pathname === "/tasks" });
  // Threads that wait for the user show as a count on their link.
  const threads = useThreadsAttention({ enabled: !!me.data, refetchInterval: 60_000 });
  const attention = (threads.data ?? []).filter(needsAttention).length;

  const path = useLocation({ select: (l) => l.pathname });
  // On phones a thread has its own top bar, so the general one steps aside.
  const ownBar = /^\/threads\/(?!external\/)./.test(path);
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Notifications mount once (sidebar on desktop, top bar on phones) so toasts never repeat.
  const [desktop, setDesktop] = useState(() => window.matchMedia("(min-width: 640px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 640px)");
    const on = () => setDesktop(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  const drawer = useRef<HTMLDialogElement>(null);

  const openThreads = async (search: boolean) => {
    if (search && path.startsWith("/threads")) {
      events.focusThreadSearch.emit();
      return;
    }
    await navigate({ to: "/threads" });
    if (search) window.setTimeout(() => events.focusThreadSearch.emit(), 0);
  };
  useCommand("new-thread", () => { void openThreads(false); });
  useCommand("search-threads", () => { void openThreads(true); });
  useEffect(() => {
    if (!me.data) return;
    window.addEventListener("keydown", listenShortcuts);
    return () => window.removeEventListener("keydown", listenShortcuts);
  }, [!!me.data]);
  useEffect(() => { setMenu(false); }, [path]);
  // While the phone keyboard is up (the viewport shrinks well below its tallest
  // height) the tab bar steps aside so the composer keeps the room.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let tallest = vv.height, width = vv.width;
    const check = () => {
      // Rotating changes the width: start measuring again.
      if (vv.width !== width) { width = vv.width; tallest = vv.height; }
      tallest = Math.max(tallest, vv.height);
      document.documentElement.classList.toggle("typing", vv.height < tallest - 150);
    };
    vv.addEventListener("resize", check);
    return () => { vv.removeEventListener("resize", check); document.documentElement.classList.remove("typing"); };
  }, []);
  useEffect(() => {
    if (!menu || !me.data) return;
    const dialog = drawer.current;
    if (!dialog) return;
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = "hidden";
    const desktop = window.matchMedia("(min-width: 640px)");
    const closeOnDesktop = () => { if (desktop.matches) setMenu(false); };
    closeOnDesktop();
    desktop.addEventListener("change", closeOnDesktop);
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      desktop.removeEventListener("change", closeOnDesktop);
    };
  }, [menu, !!me.data]);
  if (me.isPending) {
    return (
      <div className="min-h-dvh bg-slate-50 dark:bg-canvas text-slate-900 dark:text-text sm:flex sm:h-screen sm:bg-white sm:dark:bg-surface" aria-busy="true">
        {desktop && <aside className="h-screen w-14 shrink-0 bg-white dark:bg-surface" />}
        <div className="min-w-0 flex-1 sm:my-2 sm:mr-2 sm:rounded-lg sm:border sm:border-slate-200 sm:bg-slate-50 sm:dark:border-border sm:dark:bg-canvas">
          {!desktop && (
            <nav className="sticky top-0 z-30 border-b border-slate-200 dark:border-border bg-white dark:bg-surface px-2">
              <div className="flex h-12 items-center gap-2 pl-1 font-bold"><DoryLogo className="size-8" /><DevBadge /></div>
            </nav>
          )}
          <div className="grid min-h-[60dvh] place-items-center">
            <p role="status" className="text-sm text-slate-500 dark:text-muted">Cargando…</p>
          </div>
        </div>
      </div>
    );
  }
  if (!me.data) return devPhone ? <BackToNodes /> : <Login />;
  const ico = "size-[1.125rem] shrink-0";
  const railIco = "size-6 shrink-0";
  const link = "flex min-h-11 shrink-0 items-center gap-2.5 overflow-hidden rounded px-3 text-sm font-medium text-slate-800 dark:text-text hover:bg-slate-200 dark:hover:bg-raised [&.active]:bg-slate-900 dark:[&.active]:bg-accent [&.active]:text-white dark:[&.active]:text-white";
  // Desktop left rail: always vertical icons, darker muted gray at rest,
  // lighter hover background + whiter border when active.
  const railLink = "outline-none relative grid size-10 shrink-0 place-items-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-zinc-500 dark:hover:bg-raised dark:hover:text-text [&.active]:bg-slate-200/80 [&.active]:text-slate-900 dark:[&.active]:bg-hover dark:[&.active]:text-white";
  const railLinks = (
    <>
      <Link to="/threads" className={railLink} aria-label="Inicio" title="Inicio"><Icon icon={House} className={railIco} aria-hidden="true" />{attention > 0 && <span className="absolute right-1.5 top-1.5 size-2 rounded-full bg-orange-500" />}</Link>
      <Link to="/tasks" className={railLink} aria-label="Tareas" title="Tareas"><Icon icon={Kanban} className={railIco} aria-hidden="true" /></Link>
      <Link to="/github" className={railLink} aria-label="GitHub" title="GitHub"><Icon icon={GitPullRequest} className={railIco} aria-hidden="true" /></Link>

      <Link to="/artifacts" className={railLink} aria-label="Artefactos" title="Artefactos"><Icon icon={Files} className={railIco} aria-hidden="true" /></Link>
      <Link to="/connectors" className={railLink} aria-label="Conectores" title="Conectores"><Icon icon={Plugs} className={railIco} aria-hidden="true" /></Link>
      <Link to="/usage" className={railLink} aria-label="Uso" title="Uso"><Icon icon={ChartBar} className={railIco} aria-hidden="true" /></Link>
    </>
  );
  // Phone tabs, icons only (styles in mobileTab): the main sections are one tap away; the rest sits under "Más".
  const moreActive = path.startsWith("/usage") || path.startsWith("/artifacts") || path.startsWith("/connectors");
  const moreLinks = (
    <>
      <Link to="/artifacts" className={link}><Icon icon={Files} className={ico} aria-hidden="true" />Artefactos</Link>
      <Link to="/connectors" className={link}><Icon icon={Plugs} className={ico} aria-hidden="true" />Conectores</Link>
      <Link to="/usage" className={link}><Icon icon={ChartBar} className={ico} aria-hidden="true" />Uso</Link>
    </>
  );
  return (
    <div style={ownBar ? { "--page-chrome": "0px" } as CSSProperties : undefined} className="min-h-dvh bg-slate-50 dark:bg-canvas text-slate-900 dark:text-text sm:flex sm:h-screen sm:flex-col sm:bg-white sm:dark:bg-surface">
      <div className="min-h-0 flex-1 sm:flex">
      {desktop && (
      <aside className="hidden h-full w-14 shrink-0 flex-col items-center overflow-hidden bg-white dark:bg-surface sm:flex">
        <div className="flex shrink-0 flex-col items-center pt-3 pb-1">
          <Link to="/threads" aria-label="Dory" title={import.meta.env.DEV ? "Dory (dev)" : "Dory"}
            className={`grid size-10 place-items-center rounded-lg transition-colors hover:bg-slate-200/70 dark:hover:bg-raised ${import.meta.env.DEV ? "text-amber-500 dark:text-amber-400" : "text-slate-900 dark:text-white"}`}>
            <DoryLogo className="size-7" />
          </Link>
        </div>
        <nav aria-label="Navegación principal" className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden pt-2 pb-4">{railLinks}</nav>
        <div className="shrink-0 pb-2"><ProjectSwitcher folded /></div>
        <SidebarFooter username={me.data.username} onLogout={me.data.id === "local-dev" ? undefined : () => logout.mutate()} update={<MeshUpdateButton />}
          controls={[<NoticeInbox key="i" />, <SettingsLink key="settings" onOpen={() => setSettingsOpen(true)} />, <UsageQuick key="u" />]} />
      </aside>
      )}
      {/* On desktop the current view is a card framed by the sidebar background. */}
      <div className="relative min-w-0 flex-1 sm:my-2 sm:mr-2 sm:overflow-auto sm:rounded-lg sm:border sm:border-slate-200 sm:bg-slate-50 sm:dark:border-border sm:dark:bg-canvas">
      <div className="absolute right-2 top-2 z-40 hidden sm:block"><WindowClose /></div>
      <nav className={`sticky top-0 z-30 border-b border-slate-200 dark:border-border bg-white dark:bg-surface px-2 sm:hidden ${ownBar ? "hidden" : ""}`}>
        <div className="flex h-12 items-center gap-1">
          <Link to="/" aria-label="Dory" className="mr-1 flex min-h-11 shrink-0 items-center gap-2 pl-1 font-bold"><DoryLogo className="size-8" /><DevBadge /></Link>
          {/* The project is one tap away on phones, without opening the menu. */}
          <div className="min-w-0 flex-1"><ProjectSwitcher compact /></div>
        </div>
      </nav>
      <dialog
        ref={drawer}
        id="mobile-navigation"
        aria-labelledby="mobile-navigation-title"
        className="mobile-drawer fixed inset-x-0 bottom-0 top-auto m-0 max-h-[85dvh] w-full max-w-none flex-col rounded-t-2xl border-t border-slate-200 bg-white p-0 text-slate-900 shadow-2xl dark:border-border dark:bg-surface dark:text-text open:flex sm:hidden"
        onCancel={() => setMenu(false)}
        onClose={() => setMenu(false)}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) setMenu(false);
        }}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-border">
          <div>
            <h2 id="mobile-navigation-title" className="font-bold">Más</h2>
          </div>
          <button type="button" autoFocus aria-label="Cerrar menú" onClick={() => setMenu(false)} className="grid size-11 place-items-center text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white">
            <Icon icon={X} className="size-5" aria-hidden="true" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4">
          <nav aria-label="Navegación móvil" className="flex flex-col gap-1" onClick={(event) => {
            if ((event.target as HTMLElement).closest("a")) setMenu(false);
          }}>{moreLinks}</nav>
        </div>
        <div className="shrink-0 space-y-3 border-t border-slate-200 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] dark:border-border">
          {/* Theme, settings and usage live here on phones so the top bar keeps room for the project. */}
          {!desktop && menu && (
            <>
              <div className="flex items-center gap-1 [&>*]:flex [&>*]:flex-1 [&>*]:items-center [&>*]:justify-center">
                <NoticeInbox />
                <NoticesToggle />
                <ThemeToggle />
                <SettingsLink onOpen={() => { setMenu(false); setSettingsOpen(true); }} />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-md border border-slate-200 py-1 pl-3 pr-1 dark:border-border">
                <span className="truncate text-sm text-slate-500 dark:text-muted">{me.data.username}</span>
                {me.data.id !== "local-dev" && <Button variant="bare" aria-label="Cerrar sesión" title="Cerrar sesión" onClick={() => logout.mutate()}><Icon icon={SignOut} className="size-5" aria-hidden="true" /></Button>}
              </div>
              {/* Inside the Android app, go back to the list of paired nodes. */}
              {typeof window.DoryAndroid?.showNodes === "function" && (
                <Button variant="ghost" className="w-full" onClick={() => { setMenu(false); window.DoryAndroid?.showNodes?.(); }}>
                  <Icon icon={HardDrives} className="size-5" aria-hidden="true" />Cambiar de nodo
                </Button>
              )}
              <VersionBadge />
            </>
          )}
        </div>
      </dialog>
      <main className={`mx-auto ${ownBar ? "pb-[var(--tabbar)]" : "p-2 pb-[calc(0.5rem_+_var(--tabbar))]"} sm:p-4 ${wide ? "max-w-none" : "max-w-6xl"}`}><Outlet /></main></div>
      </div>
      <nav aria-label="Navegación móvil" className="mobile-tabbar fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 justify-items-center bg-slate-50 px-[8.333%] pb-[env(safe-area-inset-bottom)] dark:bg-canvas sm:hidden">
        <Link to="/tasks" aria-label="Tareas" className={mobileTab}><Icon icon={Kanban} className="size-6" aria-hidden="true" /></Link>
        <Link to="/github" aria-label="GitHub" className={mobileTab}><Icon icon={GitPullRequest} className="size-6" aria-hidden="true" /></Link>
        <Link to="/threads" aria-label={attention > 0 ? `Inicio, ${attention} te necesitan` : "Inicio"} className={`${mobileTab} relative`}><Icon icon={House} className="size-6" aria-hidden="true" />{attention > 0 && <span className="absolute left-1/2 top-1 ml-2 min-w-4 rounded-full bg-orange-500 px-1 text-center text-[0.625rem] font-semibold leading-4 text-white" aria-hidden="true">{attention}</span>}</Link>
        <UsageQuick tab />
        <button type="button" aria-label="Más" aria-controls="mobile-navigation" aria-expanded={menu} onClick={() => setMenu(!menu)} className={`${mobileTab} ${menu || moreActive ? "active" : ""}`}><Icon icon={DotsThreeCircle} className="size-6" aria-hidden="true" /></button>
      </nav><CommandPalette /><TooltipHost /><NoticeAlerts /><DictationHost />
      {settingsOpen && <SettingsErrorBoundary><Suspense fallback={null}><SettingsModal onClose={() => setSettingsOpen(false)} /></Suspense></SettingsErrorBoundary>}
    </div>
  );
}

// Pages other than home, the thread list and attention load on demand, so the
// first paint downloads only what it shows; the rest is fetched when the
// browser is idle (and on hover, see defaultPreload) to keep navigation instant.
const pages = {
  thread: () => import("./features/thread/thread"),
  tasks: () => import("./features/board/tasks"),
  github: () => import("./features/github/github"),
  githubDetail: () => import("./features/github/github-detail"),
  usage: () => import("./pages/usage"),
  projects: () => import("./pages/projects"),
  projectDetail: () => import("./pages/project-detail"),
  skills: () => import("./pages/skills"),
  instructions: () => import("./pages/instructions"),
  connectors: () => import("./pages/connectors"),
  artifacts: () => import("./pages/artifacts"),
  crud: () => import("./pages/crud"),
};
const ThreadView = lazyRouteComponent(pages.thread, "ThreadView");
const ExternalView = lazyRouteComponent(pages.thread, "ExternalView");
const Tasks = lazyRouteComponent(pages.tasks, "Tasks");
const Github = lazyRouteComponent(pages.github, "Github");
const GithubView = lazyRouteComponent(pages.githubDetail, "GithubView");
const Usage = lazyRouteComponent(pages.usage, "Usage");
const Projects = lazyRouteComponent(pages.projects, "Projects");
const ProjectDetail = lazyRouteComponent(pages.projectDetail, "ProjectDetail");
const Skills = lazyRouteComponent(pages.skills, "Skills");
const Instructions = lazyRouteComponent(pages.instructions, "Instructions");
const Connectors = lazyRouteComponent(pages.connectors, "Connectors");
const Artifacts = lazyRouteComponent(pages.artifacts, "Artifacts");
const ArtifactView = lazyRouteComponent(pages.artifacts, "ArtifactView");
const Environments = lazyRouteComponent(pages.crud, "Environments");
const Memories = lazyRouteComponent(pages.crud, "Memories");
const memorySearch = (s: Record<string, unknown>) => ({ q: typeof s.q === "string" ? s.q : undefined, kind: typeof s.kind === "string" ? s.kind : undefined });
const idle = (fn: () => void) => ("requestIdleCallback" in window ? window.requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 1500));
const skipIdlePrefetch =
  window.matchMedia("(max-width: 639.98px)").matches ||
  "DoryAndroid" in window ||
  Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);
if (!skipIdlePrefetch) {
  idle(() => { for (const load of Object.values(pages)) load().catch(() => {}); });
}

const root = createRootRoute({ component: Layout });
// The threads section keeps its list on the left; home and each thread fill the middle.
const threadsRoute = createRoute({ getParentRoute: () => root, path: "/threads", component: Threads });
const routeTree = root.addChildren([
  createRoute({ getParentRoute: () => root, path: "/", beforeLoad: () => { throw redirect({ to: "/threads" }); } }),
  createRoute({ getParentRoute: () => root, path: "/inbox", beforeLoad: () => { throw redirect({ to: "/tasks" }); } }),
  createRoute({ getParentRoute: () => root, path: "/usage", component: Usage }),
  createRoute({ getParentRoute: () => root, path: "/skills", component: Skills, validateSearch: (s: Record<string, unknown>): { skill?: string } => ({ skill: typeof s.skill === "string" ? s.skill : undefined }) }),
  createRoute({ getParentRoute: () => root, path: "/instructions", component: Instructions }),
  createRoute({ getParentRoute: () => root, path: "/connectors", component: Connectors }),
  createRoute({ getParentRoute: () => root, path: "/artifacts", component: Artifacts }),
  createRoute({ getParentRoute: () => root, path: "/artifacts/$id", component: ArtifactView, validateSearch: (s: Record<string, unknown>): { new?: boolean } => ({ new: s.new === true || undefined }) }),
  createRoute({ getParentRoute: () => root, path: "/github", component: Github }),
  createRoute({ getParentRoute: () => root, path: "/github/$owner/$repo/$kind/$number", component: GithubView }),
  createRoute({ getParentRoute: () => root, path: "/tasks", component: Tasks }),
  threadsRoute.addChildren([
    createRoute({ getParentRoute: () => threadsRoute, path: "/", component: ThreadsHome }),
    createRoute({ getParentRoute: () => threadsRoute, path: "$threadId", component: ThreadView }),
    createRoute({ getParentRoute: () => threadsRoute, path: "external/$node/$provider/$id", component: ExternalView }),
  ]),
  createRoute({ getParentRoute: () => root, path: "/projects", component: Projects }),
  createRoute({ getParentRoute: () => root, path: "/projects/$id", component: ProjectDetail }),
  createRoute({ getParentRoute: () => root, path: "/environments", component: Environments }),
  createRoute({ getParentRoute: () => root, path: "/memories", component: Memories, validateSearch: memorySearch }),
]);
const router = createRouter({ routeTree, defaultPreload: "intent", defaultPreloadStaleTime: 0 });
declare module "@tanstack/react-router" {
  interface Register { router: typeof router }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
      <RouterProvider router={router} />
    </PersistQueryClientProvider>
  </StrictMode>,
);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
  // The worker served a saved page and found a newer one: load it, so the
  // interface never runs against a newer node.
  navigator.serviceWorker.addEventListener("message", (e) => { if ((e.data as { type?: string })?.type === "shell-updated") window.location.reload(); });
}

function DoryLogo({ className = "size-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 2000 2000" className={className} aria-hidden="true">
      <g transform="translate(0,2000) scale(0.1,-0.1)" fill="currentColor" stroke="none">
        <path d="M9220 17273 c-320 -13 -1017 -104 -1400 -182 -1797 -367 -3231 -1417 -3759 -2752 -505 -1279 -162 -2710 829 -3456 259 -195 570 -351 850 -427 373 -100 1026 -107 1390 -16 1232 312 2074 1535 1738 2525 -57 170 -91 217 -154 217 -55 0 -73 -25 -111 -157 -117 -410 -412 -714 -793 -817 -112 -30 -364 -33 -478 -5 -217 52 -439 176 -595 330 -350 345 -449 898 -261 1457 327 972 1455 1774 2869 2039 900 168 1895 122 2828 -130 1341 -362 2615 -1196 3482 -2279 96 -120 104 -126 160 -120 34 3 67 44 67 82 0 80 -279 572 -506 892 -819 1153 -2006 2001 -3416 2441 -624 195 -1436 320 -2310 355 -234 9 -280 10 -430 3z M9990 15739 c-292 -20 -594 -71 -855 -145 -360 -102 -789 -268 -843 -327 -33 -36 -32 -91 2 -125 25 -26 28 -26 233 -33 1134 -40 1804 -288 2504 -926 744 -677 1199 -1586 1326 -2649 25 -214 25 -782 0 -1014 -180 -1629 -1151 -3074 -2552 -3796 -424 -218 -1163 -465 -1632 -544 -186 -32 -238 -22 -236 42 1 32 140 570 318 1233 47 176 110 410 140 520 29 110 71 265 93 345 22 80 77 278 122 440 161 583 260 972 364 1440 112 504 193 900 189 923 -8 38 -46 69 -87 69 -47 0 -42 5 -170 -155 -279 -349 -523 -577 -839 -785 -670 -441 -1495 -563 -2387 -351 -261 62 -251 71 -375 -366 -143 -504 -245 -867 -520 -1835 -46 -162 -122 -430 -169 -595 -46 -165 -132 -466 -190 -670 -538 -1895 -676 -2391 -891 -3195 -140 -522 -138 -515 -89 -561 41 -38 87 -30 334 64 1261 476 1978 522 3735 237 1193 -194 1519 -230 2072 -230 2553 -1 4881 1301 6160 3445 1095 1836 1235 4162 363 6015 -751 1594 -2202 2783 -4050 3319 -543 157 -1471 251 -2070 210z" />
      </g>
    </svg>
  );
}

function DevBadge() {
  if (!import.meta.env.DEV) return null;
  return <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">dev</span>;
}

function SidebarFooter({ username, onLogout, controls, update }: { username: string; onLogout?: () => void; controls: React.ReactElement[]; update: React.ReactElement | null }) {
  return (
    <div className="flex w-full shrink-0 flex-col items-center gap-1 border-t border-slate-200 py-3 dark:border-border [&_svg]:size-6">
      {controls.map((c) => (
        <div key={c.key} className="grid size-10 place-items-center text-slate-500 dark:text-zinc-500 [&>*]:!min-h-0 [&>*]:!min-w-0 [&>*]:!size-10 [&>*]:!p-0 [&>*]:grid [&>*]:place-items-center [&>*]:!rounded-lg [&>*]:hover:text-slate-900 dark:[&>*]:hover:text-text">
          {c}
        </div>
      ))}
      {update}
      {onLogout && <Button variant="bare" aria-label="Cerrar sesión" title={`Cerrar sesión (${username})`} onClick={onLogout} className="grid size-10 shrink-0 place-items-center !rounded-lg !p-0 text-slate-500 hover:text-slate-900 dark:text-zinc-500 dark:hover:text-text">
        <Icon icon={SignOut} className="size-6" aria-hidden="true" />
      </Button>}
    </div>
  );
}

