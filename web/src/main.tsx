import { CaretRight,ChartBar,DotsThreeCircle,Files,Gear,GitPullRequest,HardDrives,House,Kanban,List,Moon,Plugs,SignOut,Sun,UserCircle,X } from "@phosphor-icons/react";
import { Icon, IconDot } from "./components/icon";
import { QueryClient,useQueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { Link,Outlet,RouterProvider,createRootRoute,createRoute,createRouter,lazyRouteComponent,redirect,useLocation,useNavigate } from "@tanstack/react-router";
import { StrictMode,Suspense,lazy,useEffect,useRef,useState } from "react";
import { createRoot } from "react-dom/client";
import { ApiError,api } from "./api/client";
import { qk } from "./api/queries/keys";
import { forget,persistOptions,setCacheDefaults } from "./lib/query-cache";
import { useLiveUpdates } from "./api/live";
import { useLogin,useLogout,useMe,useSetupNeeded,useVersion } from "./api/queries/session";
import { needsAttention,useThreadsAttention } from "./api/queries/threads";
import { ContextMenu } from "./components/context-menu";
import { CommandPalette } from "./features/palette/command-palette";
import { SettingsErrorBoundary } from "./features/settings/settings-error-boundary";
import { MeshUpdateButton } from "./components/mesh-update";
import { MenuGroup,MenuRow,MenuRowContent,menuRow } from "./components/menu-row";
import { mobileTab } from "./components/mobile-tab";
import { NoticeAlerts,NoticeInbox,NoticesRow } from "./components/notices";
import { ProjectSwitcher } from "./components/project-switcher";
import { SheetHandle,useSheetDrag } from "./components/sheet";
import { listenShortcuts,useCommand } from "./components/shortcuts";
import { TooltipHost } from "./components/tooltip";
import { Button,Input,Label,errMsg } from "./components/ui";
import { UsageQuick } from "./components/usage-quick";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/inter/wght-italic.css";
import "./index.css";
import { DictationHost } from "./features/composer/dictation-pill";
import { events, useEmitter, type SettingsTarget } from "./lib/store";
import { useSlide } from "./lib/slide";
import { useSwipeDrawer } from "./lib/swipe";
import { useMobile } from "./lib/use-mobile";
import { WindowClose } from "./lib/window-close";
import { ThreadList,Threads,ThreadsHome,savedListFolded,savedListWidth } from "./pages/threads";
import { storage,storageKeys } from "./lib/storage";
import { applyFonts } from "./lib/fonts";
import { applyScale,listenZoomKeys } from "./scale";
import "./lib/native-keyboard";
import { applyTheme,useTheme } from "./theme";

applyTheme();
// Screens without a theme control follow the system too.
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme());
applyScale();
applyFonts();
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
    <main className="safe-area grid min-h-dvh place-items-center bg-[radial-gradient(ellipse_at_top,var(--color-accent-subtle),transparent_60%)] px-4 py-8" data-keyboard="pad">
      <section aria-labelledby="login-title" className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-lg shadow-slate-900/5 sm:p-8 dark:border-border-strong dark:bg-surface dark:shadow-black/25">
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
            <p role="alert" className="text-sm text-danger-text">No se pudo comprobar el estado de la cuenta.</p>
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
            {error && <p role="alert" className="rounded-md bg-danger-subtle px-3 py-2 text-sm text-danger-text">{error}</p>}
            <Button type="submit" className="h-11 w-full" disabled={login.isPending}>
              {login.isPending ? (first ? "Creando cuenta…" : "Iniciando sesión…") : action}
            </Button>
          </form>
        )}
      </section>
    </main>
  );
}

function ThemeRow() {
  const [dark, setTheme] = useTheme();
  return <MenuRow icon={dark ? Moon : Sun} label="Tema" value={dark ? "Oscuro" : "Claro"} onClick={() => setTheme(dark ? "light" : "dark")} />;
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
  const cls = "tabular-nums text-xs text-slate-400 dark:text-muted hover:underline";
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
  // The board, threads, pull requests and an open artifact need the full width.
  const wide = useLocation({ select: (l) => l.pathname.startsWith("/threads") || /^\/artifacts\/[^/]+/.test(l.pathname) || /^\/github\/[^/]+\/[^/]+\/(pulls|issues)\//.test(l.pathname) || l.pathname === "/tasks" });
  // Threads that wait for the user show as a count on their link.
  const threads = useThreadsAttention({ enabled: !!me.data, refetchInterval: 60_000 });
  const attention = (threads.data ?? []).filter(needsAttention).length;

  const path = useLocation({ select: (l) => l.pathname });
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsTarget>();
  useEmitter(events.openSettings, (section) => { setSettingsSection(section); setSettingsOpen(true); });
  const mobile = useMobile();
  // The sidebar is the same everywhere. On desktop it stays beside every section
  // and folding it is remembered in this browser; on phones it is a drawer,
  // opened with the floating button or by swiping right and closed swiping left.
  const [listFolded, setListFolded] = useState(savedListFolded);
  const folded = !mobile && listFolded;
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sidebar = useRef<HTMLElement>(null);
  const { progress, handlers: swipe } = useSwipeDrawer({ side: "left", open: sidebarOpen, setOpen: setSidebarOpen, panel: sidebar });
  const { box: footer, capture: captureFooter } = useSlide<HTMLDivElement>(!folded);
  const foldList = (v: boolean) => { captureFooter(); setListFolded(v); try { storage.set(storageKeys.threadsFolded, v ? "1" : "0"); } catch { /* per-browser only */ } };
  const [moreMenu, setMoreMenu] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  useSheetDrag(drawer, () => setMenu(false), menu);

  useCommand("new-thread", () => { void navigate({ to: "/threads" }); });
  useEffect(() => {
    if (!me.data) return;
    window.addEventListener("keydown", listenShortcuts);
    return () => window.removeEventListener("keydown", listenShortcuts);
  }, [!!me.data]);
  useEffect(() => { setMenu(false); setSidebarOpen(false); }, [path, mobile]);
  // While the phone keyboard is up (the viewport shrinks well below its tallest
  // height) the tab bar steps aside so the composer keeps the room.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let tallest = vv.height, layout = window.innerHeight, width = vv.width;
    const check = () => {
      // Rotating changes the width: start measuring again.
      if (vv.width !== width) { width = vv.width; tallest = vv.height; layout = window.innerHeight; }
      tallest = Math.max(tallest, vv.height);
      const typing = vv.height < tallest - 150;
      if (!typing) layout = window.innerHeight;
      document.documentElement.classList.toggle("typing", typing);
      // What the keyboard takes from the page, for the side panels that stay whole behind it.
      document.documentElement.style.setProperty("--keyboard", typing ? `${Math.round(tallest - vv.height)}px` : "0px");
      // Some browsers only cover the layout viewport, others resize it.
      document.documentElement.style.setProperty("--keyboard-resize", `${Math.max(0, layout - window.innerHeight)}px`);
    };
    vv.addEventListener("resize", check);
    return () => {
      vv.removeEventListener("resize", check);
      document.documentElement.classList.remove("typing");
      document.documentElement.style.removeProperty("--keyboard");
      document.documentElement.style.removeProperty("--keyboard-resize");
    };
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
      <div className="min-h-dvh bg-slate-50 dark:bg-canvas text-slate-900 dark:text-text sm:safe-area sm:flex sm:h-screen sm:bg-white sm:dark:bg-frame" aria-busy="true">
        {!mobile && <aside className="h-full w-14 shrink-0" style={listFolded ? undefined : { width: savedListWidth() }} />}
        <div className="min-w-0 flex-1 sm:my-2 sm:mr-2 sm:rounded-lg sm:border sm:border-slate-200 sm:bg-slate-50 sm:dark:border-border sm:dark:bg-canvas">
          <div className="grid min-h-[60dvh] place-items-center">
            <p role="status" className="text-sm text-slate-500 dark:text-muted">Cargando…</p>
          </div>
        </div>
      </div>
    );
  }
  if (!me.data) return devPhone ? <BackToNodes /> : <Login />;
  // Sections of the sidebar: the icons never move; opening it uncovers their
  // labels. Home and tasks stay fixed; the rest scrolls away with the threads.
  // The less used ones sit under "Más", here and in the phone tabs.
  const moreSections = [
    { to: "/artifacts", label: "Artefactos", icon: Files },
    { to: "/connectors", label: "Conectores", icon: Plugs },
    { to: "/usage", label: "Uso", icon: ChartBar },
  ] as const;
  const sectionRow = "flex h-10 w-full shrink-0 items-center overflow-hidden rounded-lg text-left text-sm font-medium text-slate-500 outline-none transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-text [&.active]:bg-slate-200/80 [&.active]:text-slate-900 dark:[&.active]:bg-hover dark:[&.active]:text-white";
  const sectionLink = (to: "/threads" | "/tasks" | "/github", label: string, icon: typeof House) => (
    <Link to={to} aria-label={label} title={folded ? label : undefined} className={sectionRow}>
      <span className="grid size-10 shrink-0 place-items-center">
        <span className="relative inline-flex"><Icon icon={icon} className="size-6 shrink-0" aria-hidden="true" />{to === "/threads" && attention > 0 && <IconDot tone="warning" />}</span>
      </span>
      <span className="whitespace-nowrap pl-1" aria-hidden="true">{label}</span>
    </Link>
  );
  // Phone tabs, icons only (styles in mobileTab): the main sections are one tap away; the rest sits under "Más".
  const moreActive = moreSections.some(({ to }) => path.startsWith(to));
  return (
    <div className="min-h-dvh bg-slate-50 dark:bg-canvas text-slate-900 dark:text-text sm:safe-area sm:flex sm:h-screen sm:flex-col sm:bg-white sm:dark:bg-frame">
      <div {...swipe} className="group/threads min-h-0 flex-1 sm:flex">
      {/* What scrolls never shows behind the clock and the system icons, but for a thread, which dims its own text there. */}
      {!/^\/threads\/[^/]+$/.test(path) && <div aria-hidden="true" className="fixed inset-x-0 top-0 z-30 h-[var(--safe-top)] bg-slate-50 sm:hidden dark:bg-canvas" />}
      {mobile && (
        <button type="button" onClick={() => setSidebarOpen(true)} aria-label="Mostrar barra lateral" title="Mostrar barra lateral" aria-expanded={sidebarOpen}
          className="popup fixed left-2 top-[calc(0.5rem_+_var(--safe-top))] z-30 grid size-12 place-items-center rounded-full text-slate-700 active:bg-slate-100 dark:text-text dark:active:bg-raised">
          <Icon icon={List} className="size-5" aria-hidden="true" />
        </button>
      )}
      <ThreadList drawer={mobile ? { open: sidebarOpen, setOpen: setSidebarOpen, progress, panel: sidebar } : undefined} folded={folded} onFold={foldList}
        brand={
          <Link to="/threads" aria-label="Dory, ir a Inicio" className="flex h-10 min-w-0 items-center overflow-hidden whitespace-nowrap rounded-lg font-semibold text-slate-900 dark:text-white">
            <span className="flex items-center gap-2 px-2">Dory<DevBadge /></span>
          </Link>
        }
        top={
          <div className="w-full shrink-0 px-2 pb-1 pt-16">
            <nav aria-label="Navegación principal" className="flex flex-col gap-1">
              {sectionLink("/threads", "Inicio", House)}
              {sectionLink("/tasks", "Tareas", Kanban)}
            </nav>
          </div>
        }
        nav={
          <>
            <nav aria-label="Otras secciones" className="flex flex-col gap-1 px-2 pb-3">
              {sectionLink("/github", "GitHub", GitPullRequest)}
              {/* While the menu is open, its button closes it instead of opening it again. */}
              <button ref={moreButton} type="button" aria-label="Más secciones" title={folded ? "Más" : undefined} aria-haspopup="menu" aria-expanded={moreMenu}
                onPointerDown={(e) => { if (moreMenu) e.stopPropagation(); }}
                onClick={() => setMoreMenu(!moreMenu)}
                className={`${sectionRow} ${moreActive || moreMenu ? "active" : ""}`}>
                <span className="grid size-10 shrink-0 place-items-center"><Icon icon={DotsThreeCircle} className="size-6" aria-hidden="true" /></span>
                <span className="min-w-0 flex-1 whitespace-nowrap pl-1" aria-hidden="true">Más</span>
                <Icon icon={CaretRight} className="mx-3 size-4 shrink-0" aria-hidden="true" />
              </button>
            </nav>
            {moreMenu && <ContextMenu size="lg" anchor={{ to: moreButton, at: "right-down", gap: 12, nudge: -5 }} label="Más secciones" onClose={() => setMoreMenu(false)}
              actions={moreSections.map(({ to, label, icon }) => ({ label, icon: <Icon icon={icon} className="size-6" />, run: () => void navigate({ to }) }))} />}
          </>
        }
        bottom={
          <div ref={footer}>
            {/* The project filter, in a line of its own under the threads; folded, only its icon, above the buttons. */}
            <div data-slide className={`border-t border-slate-200 p-2 dark:border-border ${folded ? "w-14" : ""}`}><ProjectSwitcher folded={folded} /></div>
            <SidebarFooter row={!folded} username={me.data.username} onLogout={me.data.id === "local-dev" ? undefined : () => logout.mutate()} update={<MeshUpdateButton compact={folded} />}
              controls={[<SettingsLink key="settings" onOpen={() => { setSidebarOpen(false); setSettingsOpen(true); }} />, <NoticeInbox key="i" />, <UsageQuick key="u" />]} />
          </div>
        } />
      {/* On desktop the current view is a card framed by the sidebar background. */}
      <div data-area="main" className="relative min-w-0 flex-1 sm:my-2 sm:mr-2 sm:overflow-auto sm:rounded-lg sm:border sm:border-slate-200 sm:bg-slate-50 sm:dark:border-border sm:dark:bg-canvas">
      <div className="absolute right-2 top-2 z-40 hidden sm:block"><WindowClose /></div>
      <dialog
        ref={drawer}
        id="mobile-navigation"
        aria-labelledby="mobile-navigation-title"
        className="mobile-drawer fixed inset-x-0 bottom-0 top-auto m-0 max-h-[85dvh] w-full max-w-none flex-col rounded-t-2xl border-t border-slate-200 bg-white p-0 text-slate-900 shadow-2xl dark:border-border-strong dark:bg-surface dark:text-text open:flex sm:hidden"
        onCancel={() => setMenu(false)}
        onClose={() => setMenu(false)}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) setMenu(false);
        }}
      >
        <SheetHandle />
        <div className="flex shrink-0 items-center justify-between py-2 pl-5 pr-3">
          <h2 id="mobile-navigation-title" className="text-lg font-bold">Más</h2>
          <button type="button" autoFocus aria-label="Cerrar menú" onClick={() => setMenu(false)} className="grid size-11 place-items-center text-slate-500 hover:text-slate-900 dark:text-muted dark:hover:text-white">
            <Icon icon={X} className="size-5" aria-hidden="true" />
          </button>
        </div>
        {mobile && menu && (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,var(--safe-bottom))]">
            <nav aria-label="Más secciones" onClick={(event) => {
              if ((event.target as HTMLElement).closest("a")) setMenu(false);
            }}>
              <MenuGroup>
                {moreSections.map(({ to, label, icon }) => <Link key={to} to={to} className={menuRow}><MenuRowContent icon={icon} label={label} arrow /></Link>)}
              </MenuGroup>
            </nav>
            <MenuGroup>
              <NoticesRow />
              <ThemeRow />
              <MenuRow icon={Gear} label="Ajustes" arrow aria-haspopup="dialog" onClick={() => { setMenu(false); setSettingsOpen(true); }} />
            </MenuGroup>
            <MenuGroup>
              {/* Inside the Android app, go back to the list of paired nodes. */}
              {typeof window.DoryAndroid?.showNodes === "function" && <MenuRow icon={HardDrives} label="Cambiar de nodo" arrow onClick={() => { setMenu(false); window.DoryAndroid?.showNodes?.(); }} />}
              <MenuRow icon={SignOut} label="Cerrar sesión" value={me.data.username} disabled={me.data.id === "local-dev"} title={me.data.id === "local-dev" ? noSession : undefined} onClick={() => logout.mutate()} />
            </MenuGroup>
            <p className="text-center"><VersionBadge /></p>
          </div>
        )}
      </dialog>
      <main className={`mx-auto p-2 pt-[calc(0.75rem_+_var(--safe-top))] pb-[calc(0.5rem_+_var(--tabbar))] sm:p-4 ${wide ? "max-w-none" : "max-w-6xl"}`}><Outlet /></main></div>
      </div>
      <nav aria-label="Navegación móvil" className="mobile-tabbar fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 justify-items-center bg-slate-50 px-[8.333%] pb-[var(--safe-bottom)] dark:bg-canvas sm:hidden">
        <Link to="/tasks" aria-label="Tareas" className={mobileTab}><Icon icon={Kanban} className="size-6" aria-hidden="true" /></Link>
        <Link to="/github" aria-label="GitHub" className={mobileTab}><Icon icon={GitPullRequest} className="size-6" aria-hidden="true" /></Link>
        <Link to="/threads" aria-label={attention > 0 ? `Inicio, ${attention} te necesitan` : "Inicio"} className={`${mobileTab} relative`}><Icon icon={House} className="size-6" aria-hidden="true" />{attention > 0 && <span className="absolute left-1/2 top-1 ml-2 min-w-4 rounded-full bg-warning px-1 text-center text-[0.625rem] font-semibold leading-4 text-white" aria-hidden="true">{attention}</span>}</Link>
        <UsageQuick tab />
        <button type="button" aria-label="Más" aria-controls="mobile-navigation" aria-expanded={menu} onClick={() => setMenu(!menu)} className={`${mobileTab} ${menu || moreActive ? "active" : ""}`}><Icon icon={DotsThreeCircle} className="size-6" aria-hidden="true" /></button>
      </nav><CommandPalette /><TooltipHost /><NoticeAlerts /><DictationHost />
      {settingsOpen && <SettingsErrorBoundary><Suspense fallback={null}><SettingsModal initial={settingsSection} onClose={() => { setSettingsOpen(false); setSettingsSection(undefined); }} /></Suspense></SettingsErrorBoundary>}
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
// Home and each thread share the section that holds the list of threads on phones.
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
    createRoute({
      getParentRoute: () => threadsRoute,
      path: "/",
      component: ThreadsHome,
      validateSearch: (s: Record<string, unknown>): { group?: string; project?: string } => ({
        group: typeof s.group === "string" ? s.group : undefined,
        project: typeof s.project === "string" ? s.project : undefined,
      }),
    }),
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

function DevBadge() {
  if (!import.meta.env.DEV) return null;
  return <span className="rounded bg-warning-subtle px-1.5 py-0.5 text-xs font-semibold text-warning-text">dev</span>;
}

// A development node signs everyone in by itself: the account looks the same, but there is nothing to sign out of.
const noSession = "En desarrollo no hay sesión que cerrar";

// SidebarFooter is a column of icons while the sidebar is folded and a row while
// it is open: the account on the left and the buttons on the right, close to the
// main view, where the pointer comes from. The column keeps the order of the
// buttons, with the update on top, and leaves the account at the bottom. They slide from one layout to the other (useSlide).
function SidebarFooter({ row, username, onLogout, controls, update }: { row: boolean; username: string; onLogout?: () => void; controls: React.ReactElement[]; update: React.ReactElement | null }) {
  const account = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const cell = `${row ? "h-10 w-10 min-w-0 shrink" : "size-10 shrink-0"} grid place-items-center empty:hidden [&>*]:!w-full`;
  return (
    <div className={`relative flex px-2 [&_svg]:size-6 ${row ? "items-center gap-0.5 py-2" : "flex-col items-start gap-1 py-3"}`}>
      <span data-slide aria-hidden="true" className="absolute inset-x-0 top-0 h-px bg-slate-200 dark:bg-border" />
      <div data-slide className={row ? "h-10 min-w-10 flex-1" : "order-2 size-10 shrink-0"}>
        {/* While the menu is open, its button closes it instead of opening it again. */}
        <button ref={account} type="button" aria-label={`Cuenta: ${username}`} title={username} aria-haspopup="menu" aria-expanded={menu}
          onPointerDown={(e) => { if (menu) e.stopPropagation(); }} onClick={() => setMenu(!menu)}
          className={`flex h-10 max-w-full items-center overflow-hidden rounded-lg text-left text-sm font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 dark:text-muted dark:hover:bg-raised dark:hover:text-text ${menu ? "bg-slate-200/70 dark:bg-raised" : ""}`}>
          <span className="grid size-10 shrink-0 place-items-center"><Icon icon={UserCircle} aria-hidden="true" /></span>
          {row && <span className="min-w-0 truncate pr-3">{username}</span>}
        </button>
      </div>
      {controls.map((c) => (
        <div key={c.key} data-slide className={`${cell} text-slate-500 dark:text-muted [&>*]:!h-10 [&>*]:!min-h-0 [&>*]:!min-w-0 [&>*]:!p-0 [&>*]:grid [&>*]:place-items-center [&>*]:!rounded-lg [&>*]:hover:text-slate-900 dark:[&>*]:hover:text-text`}>
          {c}
        </div>
      ))}
      <div data-slide className={`${cell} ${row ? "" : "-order-1"}`}>{update}</div>
      {menu && <ContextMenu size="lg" anchor={{ to: account, at: row ? "top-right" : "right-up" }} label="Cuenta" onClose={() => setMenu(false)}
        actions={[{ label: "Cerrar sesión", icon: <Icon icon={SignOut} className="size-6" />, run: onLogout, disabled: !onLogout, title: onLogout ? undefined : noSession }]} />}
    </div>
  );
}
