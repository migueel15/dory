import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { qk } from "../../api/queries/keys";
import { useNoticeSettings,useSaveNoticeSetting,type NoticeSetting } from "../../api/queries/settings";
import { subscribeNotices } from "../../components/notices";
import { Button,ErrorText,Select } from "../../components/ui";

type Setting = NoticeSetting;

const MODES = [
  { value: "auto", label: "Automático" },
  { value: "push", label: "Siempre push" },
  { value: "app", label: "Solo en la app" },
  { value: "off", label: "Desactivado" },
];

// NoticesSettings chooses, for each kind of event, how it reaches you. The
// choice is shared by every device of the mesh.
export function NoticesSettings() {
  const qc = useQueryClient();
  const list = useNoticeSettings();
  // The choice shows at once; the server confirms it after.
  const save = useSaveNoticeSetting({
    onMutate: async ({ kind, mode }) => {
      await qc.cancelQueries({ queryKey: qk.noticeSettings() });
      const previous = qc.getQueryData<Setting[]>(qk.noticeSettings());
      if (previous) qc.setQueryData<Setting[]>(qk.noticeSettings(), previous.map((s) => (s.kind === kind ? { ...s, mode } : s)));
      return { previous };
    },
    onError: (_error, _vars, context) => {
      const previous = (context as { previous?: Setting[] } | undefined)?.previous;
      if (previous) qc.setQueryData(qk.noticeSettings(), previous);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: qk.noticeSettings() }),
  });
  const supported = "Notification" in window;
  const [perm, setPerm] = useState<NotificationPermission>(() => (supported ? Notification.permission : "denied"));
  const [permError, setPermError] = useState("");
  const [busy, setBusy] = useState(false);
  const activate = async () => {
    setBusy(true);
    setPermError("");
    try {
      await subscribeNotices();
      setPerm("granted");
    } catch (e) {
      setPermError(e instanceof Error ? e.message : String(e));
      if (supported) setPerm(Notification.permission);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby="notices-title" className="space-y-3">
      <h2 id="notices-title" className="text-lg font-semibold">Avisos</h2>
      <p className="text-sm text-slate-600 dark:text-muted">
        En Automático, Dory avisa en el dispositivo que estás usando. Si ves la respuesta en el chat, no añade otro aviso.
        Con Dory en segundo plano en el ordenador activo, avisa el sistema. Si estás ausente, se da prioridad al móvil.
        «Siempre push» lo envía aunque haya una interfaz con foco, «Solo en la app» nunca lo envía como push y «Desactivado» lo silencia. Se aplica a todos tus dispositivos.
      </p>
      {supported && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-border">
          <span className="min-w-0 font-medium">Notificaciones en este navegador</span>
          {perm === "granted" ? (
            <span className="shrink-0 text-xs text-emerald-600 dark:text-emerald-400">Activadas</span>
          ) : (
            <Button onClick={activate} disabled={busy}>{busy ? "Activando…" : "Activar avisos"}</Button>
          )}
        </div>
      )}
      {permError && <p className="text-xs text-red-600 dark:text-red-400">{permError}</p>}
      <ul className="space-y-2">
        {(list.data ?? []).map((s) => (
          <li key={s.kind} className="flex items-center justify-between gap-3">
            <span className="min-w-0 text-sm">{s.title}</span>
            <Select className="w-44 shrink-0" value={s.mode} disabled={save.isPending} onChange={(mode) => save.mutate({ kind: s.kind, mode })} options={MODES} />
          </li>
        ))}
      </ul>
      <ErrorText error={list.error ?? save.error} />
    </section>
  );
}
