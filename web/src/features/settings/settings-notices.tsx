import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { qk } from "../../api/queries/keys";
import { useNoticeSettings, useSaveNoticeSetting, type NoticeSetting } from "../../api/queries/settings";
import { subscribeNotices } from "../../components/notices";
import { Button, ErrorText, Notice, Select, SettingGroup, SettingRow, StatusPill } from "../../components/ui";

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

  const items = list.data ?? [];
  const browserHelp = permError
    ? <span role="alert" className="text-danger-text">{permError}</span>
    : perm === "denied"
      ? "Bloqueadas en este navegador."
      : undefined;

  return (
    <div className="space-y-6">
      {supported && (
        <SettingGroup title="Este dispositivo">
          <SettingRow title="Notificaciones del navegador" help={browserHelp} inline>
            {perm === "granted" ? (
              <StatusPill tone="green">Activadas</StatusPill>
            ) : (
              <Button type="button" className="sm:h-8" onClick={activate} disabled={busy}>
                {busy ? "Activando…" : "Activar"}
              </Button>
            )}
          </SettingRow>
        </SettingGroup>
      )}

      <div className="space-y-2">
        {list.isPending ? (
          <section className="space-y-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-text">Eventos</h2>
            <Notice loading />
          </section>
        ) : items.length === 0 ? (
          <section className="space-y-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-text">Eventos</h2>
            <Notice>No hay eventos configurables.</Notice>
          </section>
        ) : (
          <SettingGroup title="Eventos">
            {items.map((s) => (
              <SettingRow key={s.kind} title={s.title}>
                <Select
                  ariaLabel={s.title}
                  className="w-full sm:w-44"
                  value={s.mode}
                  disabled={save.isPending}
                  onChange={(mode) => save.mutate({ kind: s.kind, mode })}
                  options={MODES}
                />
              </SettingRow>
            ))}
          </SettingGroup>
        )}
        <ErrorText error={list.error ?? save.error} />
      </div>

      <p className="text-xs text-slate-500 dark:text-muted">
        En Automático, Dory avisa en el dispositivo activo o en el móvil si estás ausente. Se aplica a todos tus dispositivos.
      </p>
    </div>
  );
}
