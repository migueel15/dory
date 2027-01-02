import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CaretRight, CheckCircle, DotsThree, SidebarSimple, Stop, UserMinus, Archive, ArrowSquareOut } from "@phosphor-icons/react";
import { api, type Thread } from "../../api/client";
import { qk } from "../../api/queries/keys";
import { useProjects } from "../../api/queries/hooks";
import { needsAttention, useThreadCaptain, useThreadList } from "../../api/queries/threads";
import { askConfirm } from "../../components/confirm";
import { ContextMenu, type ContextAction } from "../../components/context-menu";
import { Icon } from "../../components/icon";
import { showToast } from "../../components/notices";
import { Sheet } from "../../components/sheet";
import { Button, ErrorText, Notice, SearchInput, Segmented, Textarea, focusRingInset, iconButton, popupRow } from "../../components/ui";
import { useAnchor } from "../../lib/anchor";
import { useMobile } from "../../lib/use-mobile";
import { canAssignToCaptain, captainCrewSummary, groupCaptainCrew, isFinished } from "./captain";
import { showSideTab } from "./side-panel";
import { StatusDot } from "./thread";

export function CaptainCrewPanel({ captainId, active }: { captainId: string; active: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const mobile = useMobile();
  const overview = useThreadCaptain(captainId, { refetchInterval: active ? 4000 : false });
  const allThreads = useThreadList("all", { enabled: active });
  const projects = useProjects();
  const projectMap = useMemo(() => new Map((projects.data ?? []).map((p) => [p.id, p.name])), [projects.data]);

  const crew = overview.data?.crew ?? [];
  const summary = useMemo(() => captainCrewSummary(crew, needsAttention), [crew]);
  const groups = useMemo(() => groupCaptainCrew(crew, needsAttention), [crew]);

  const [view, setView] = useState<"crew" | "instructions">("crew");
  const [finishedOpen, setFinishedOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [assignError, setAssignError] = useState<unknown>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; member: Thread } | null>(null);

  const serverCaptainInst = overview.data?.captain_instructions ?? "";
  const serverCrewInst = overview.data?.captain_crew_instructions ?? "";
  const [captainInst, setCaptainInst] = useState(serverCaptainInst);
  const [crewInst, setCrewInst] = useState(serverCrewInst);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const prevCaptainId = useRef(captainId);

  const dirty = captainInst !== serverCaptainInst || crewInst !== serverCrewInst;

  useEffect(() => {
    if (prevCaptainId.current !== captainId) {
      prevCaptainId.current = captainId;
      setCaptainInst(serverCaptainInst);
      setCrewInst(serverCrewInst);
      setSaveError(null);
      return;
    }
    if (!dirty) {
      setCaptainInst(serverCaptainInst);
      setCrewInst(serverCrewInst);
    }
  }, [captainId, serverCaptainInst, serverCrewInst, dirty]);

  const saveInstructions = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await api.threadAction(captainId, {
        action: "set_captain_instructions",
        captain_instructions: captainInst,
        captain_crew_instructions: crewInst,
      });
      qc.invalidateQueries({ queryKey: qk.threadCaptain(captainId) });
      qc.invalidateQueries({ queryKey: qk.thread(captainId) });
      qc.invalidateQueries({ queryKey: qk.threads() });
      showToast({ title: "Instrucciones guardadas" });
    } catch (err) {
      setSaveError(err);
    } finally {
      setSaving(false);
    }
  };

  const discardInstructions = () => {
    setCaptainInst(serverCaptainInst);
    setCrewInst(serverCrewInst);
    setSaveError(null);
  };

  const assignWrap = useRef<HTMLDivElement>(null);
  const assignPanel = useRef<HTMLDivElement>(null);
  useAnchor({ open: !mobile && pickerOpen, trigger: assignWrap, panel: assignPanel, at: "bottom-right" });

  const eligible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (allThreads.data ?? []).filter((x) => {
      if (!canAssignToCaptain(x) || x.id === captainId) return false;
      if (x.captain_id === captainId) return false;
      if (!q) return true;
      const proj = x.project_id ? projectMap.get(x.project_id) ?? "" : "";
      return (x.title || "").toLowerCase().includes(q) || proj.toLowerCase().includes(q);
    });
  }, [allThreads.data, captainId, search, projectMap]);

  const invalidateCrew = () => {
    qc.invalidateQueries({ queryKey: qk.threads() });
    qc.invalidateQueries({ queryKey: qk.threadCaptain(captainId) });
  };

  const assignThread = async (target: Thread) => {
    setAssignError(null);
    try {
      await api.threadAction(target.id, { action: "assign_captain", captain_id: captainId });
      invalidateCrew();
      setPickerOpen(false);
      setSearch("");
      showToast({ title: "Hilo añadido a la tripulación" });
    } catch (err) {
      setAssignError(err);
    }
  };

  const unassignThread = async (member: Thread) => {
    try {
      await api.threadAction(member.id, { action: "assign_captain", captain_id: "" });
      invalidateCrew();
      showToast({ title: "Hilo sacado de la tripulación" });
    } catch (err) {
      showToast({ kind: "thread.error", title: err instanceof Error ? err.message : String(err) });
    }
  };

  const archiveThread = async (member: Thread) => {
    if (member.status === "working") {
      const ok = await askConfirm("Este hilo está trabajando. ¿Quieres interrumpirlo y archivarlo?", "Archivar");
      if (!ok) return;
    }
    try {
      await api.threadAction(member.id, { action: "archive", keep_worktree: true, allow_interrupt: true });
      invalidateCrew();
      showToast({ title: "Hilo archivado" });
    } catch (err) {
      showToast({ kind: "thread.error", title: err instanceof Error ? err.message : String(err) });
    }
  };

  const interruptThread = async (member: Thread) => {
    try {
      await api.interrupt(member.id);
      invalidateCrew();
    } catch (err) {
      showToast({ kind: "thread.error", title: err instanceof Error ? err.message : String(err) });
    }
  };

  const menuActions = (member: Thread): ContextAction[] => [
    { label: "Abrir en panel lateral", icon: <Icon icon={SidebarSimple} className="size-4 -scale-x-100" />, run: () => showSideTab(captainId, member.id) },
    { label: "Abrir hilo completo", icon: <Icon icon={ArrowSquareOut} className="size-4" />, run: () => void navigate({ to: "/threads/$threadId", params: { threadId: member.id } }) },
    ...(member.status === "working" ? [{ label: "Detener turno", icon: <Icon icon={Stop} className="size-4" />, run: () => void interruptThread(member) }] : []),
    ...(member.captain_id === captainId && !member.archived_at ? [{ label: "Sacar del capitán", icon: <Icon icon={UserMinus} className="size-4" />, run: () => void unassignThread(member) }] : []),
    ...(!member.archived_at ? [{ label: "Archivar", icon: <Icon icon={Archive} className="size-4" />, run: () => void archiveThread(member) }] : []),
  ];

  const renderRow = (member: Thread) => {
    const proj = member.project_id ? projectMap.get(member.project_id) : undefined;
    const pending = member.pending_questions ?? 0;
    const done = isFinished(member) ? (member.archived_at ? "Archivado" : "Terminado") : "";
    const metaParts = [done, proj, member.model || member.provider, !done && pending > 0 ? (pending === 1 ? "1 pregunta" : `${pending} preguntas`) : ""].filter(Boolean);
    return (
      <div key={member.id} className="group flex min-h-[2.75rem] items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-100 max-sm:min-h-11 dark:hover:bg-raised">
        <button
          type="button"
          onClick={() => showSideTab(captainId, member.id)}
          className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left ${focusRingInset}`}
        >
          {done ? <Icon icon={CheckCircle} className="size-4 shrink-0 text-slate-500 dark:text-muted" aria-label={done} /> : <StatusDot status={member.status} />}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-slate-900 dark:text-text">{member.title || "Hilo sin título"}</span>
            {metaParts.length > 0 && (
              <span className="block truncate text-xs text-slate-500 dark:text-muted">{metaParts.join(" · ")}</span>
            )}
          </span>
        </button>
        <button
          type="button"
          title="Acciones del hilo"
          aria-label="Acciones del hilo"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.right, y: r.bottom + 4, member });
          }}
          className={`${iconButton} shrink-0 max-sm:size-11 ${focusRingInset}`}
        >
          <Icon icon={DotsThree} className="size-4" weight="bold" />
        </button>
      </div>
    );
  };

  const pickerBody = (
    <div className="flex flex-col gap-2">
      <SearchInput
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Buscar hilo…"
        aria-label="Buscar hilo para asignar"
      />
      <ErrorText error={assignError} />
      <div className="max-h-72 overflow-y-auto space-y-0.5">
        {eligible.length === 0 ? (
          <p className="px-2 py-4 text-center text-xs text-slate-500 dark:text-muted">No hay hilos disponibles para asignar.</p>
        ) : (
          eligible.map((x) => {
            const proj = x.project_id ? projectMap.get(x.project_id) : undefined;
            return (
              <button
                key={x.id}
                type="button"
                onClick={() => void assignThread(x)}
                className={`${popupRow} flex w-full items-center gap-2.5 text-left max-sm:min-h-11`}
              >
                <StatusDot status={x.status} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{x.title || "Hilo sin título"}</span>
                  {proj && <span className="block truncate text-xs text-slate-500 dark:text-muted">{proj}</span>}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-border">
        <Segmented
          value={view}
          onChange={setView}
          label="Vista de tripulación"
          size="sm"
          options={[
            ["crew", "Hilos"],
            ["instructions", "Instrucciones"],
          ]}
        />
        {view === "crew" && (
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-xs font-medium tabular-nums text-slate-500 dark:text-muted">
              {summary.line}
            </span>
            <div ref={assignWrap} className="relative shrink-0">
              <Button
                variant="ghost"
                onClick={() => setPickerOpen((v) => !v)}
                className="h-8 px-2.5 text-xs max-sm:min-h-11"
              >
                Asignar hilo
              </Button>
              {!mobile && pickerOpen && (
                <div ref={assignPanel} className="popup fixed z-40 w-80 p-2">
                  {pickerBody}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {view === "instructions" ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="captain-instructions" className="block text-sm font-medium text-slate-900 dark:text-text">
              Instrucciones del capitán
            </label>
            <p className="text-xs text-slate-500 dark:text-muted">
              Reglas exclusivas para este capitán (modelos preferidos, criterios de delegación y cómo reportar). Se inyectan en cada sesión y sobreviven a compactaciones.
            </p>
            <Textarea
              id="captain-instructions"
              rows={6}
              value={captainInst}
              onChange={(e) => setCaptainInst(e.target.value)}
              placeholder="Ej. Implementa siempre con Helium en razonamiento bajo y revisa arquitectura con Astra alto."
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="captain-crew-instructions" className="block text-sm font-medium text-slate-900 dark:text-text">
              Instrucciones del equipo (tripulación)
            </label>
            <p className="text-xs text-slate-500 dark:text-muted">
              Se inyectan automáticamente en todos los hilos de este capitán y en sus subagentes.
            </p>
            <Textarea
              id="captain-crew-instructions"
              rows={6}
              value={crewInst}
              onChange={(e) => setCrewInst(e.target.value)}
              placeholder="Ej. Prohibido modificar internal/auth/legacy.go. Ejecuta las pruebas antes de reportar."
            />
          </div>

          <div className="flex flex-col gap-2 pt-1">
            <ErrorText error={saveError} />
            <div className="flex items-center gap-2">
              <Button onClick={() => void saveInstructions()} disabled={!dirty || saving}>
                Guardar
              </Button>
              {dirty && (
                <Button variant="bare" onClick={discardInstructions} disabled={saving}>
                  Descartar
                </Button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2 space-y-4">
          <ErrorText error={overview.error} />
          {!overview.isLoading && crew.length === 0 ? (
            <div className="px-1 py-2">
              <Notice>Este capitán todavía no tiene hilos en su tripulación. Pídele trabajo o asigna un hilo existente.</Notice>
            </div>
          ) : (
            <>
              {groups.needsYou.length > 0 && (
                <section className="space-y-0.5">
                  <h3 className="px-2 pb-1 text-xs font-medium text-warning-text">Te necesita</h3>
                  {groups.needsYou.map(renderRow)}
                </section>
              )}
              {groups.working.length > 0 && (
                <section className="space-y-0.5">
                  <h3 className="px-2 pb-1 text-xs font-medium text-info-text">En curso</h3>
                  {groups.working.map(renderRow)}
                </section>
              )}
              {groups.idle.length > 0 && (
                <section className="space-y-0.5">
                  <h3 className="px-2 pb-1 text-xs font-medium text-slate-500 dark:text-muted">En espera</h3>
                  {groups.idle.map(renderRow)}
                </section>
              )}
              {groups.finished.length > 0 && (
                <section className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => setFinishedOpen((v) => !v)}
                    aria-expanded={finishedOpen}
                    className={`flex w-full items-center gap-1 rounded-md px-2 py-1 text-left text-xs font-medium text-slate-500 hover:bg-slate-100 max-sm:min-h-11 dark:text-muted dark:hover:bg-raised ${focusRingInset}`}
                  >
                    <Icon icon={CaretRight} className={`size-3.5 shrink-0 transition-transform motion-reduce:transition-none ${finishedOpen ? "rotate-90" : ""}`} />
                    <span>Terminados ({groups.finished.length})</span>
                  </button>
                  {finishedOpen && groups.finished.map(renderRow)}
                </section>
              )}
            </>
          )}
        </div>
      )}

      {mobile && pickerOpen && (
        <Sheet onClose={() => setPickerOpen(false)} title="Asignar hilo">
          {pickerBody}
        </Sheet>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label="Acciones del hilo"
          onClose={() => setMenu(null)}
          actions={menuActions(menu.member)}
        />
      )}
    </div>
  );
}
