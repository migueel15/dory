import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Button, Input } from "./ui";

// askConfirm replaces window.confirm with a dialog in the app's style. It
// resolves true when the action is confirmed and false otherwise. The question
// is the title and what follows it, the explanation. The button is red unless
// danger is false.
export function askConfirm(message: string, action = "Aceptar", danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (ok: boolean) => { root.unmount(); host.remove(); resolve(ok); };
    root.render(<ConfirmDialog message={message} action={action} danger={danger} done={done} />);
  });
}

// askConfirmWithOption is like askConfirm with an optional checkbox; resolves
// null when cancelled, or { checked } when confirmed.
export function askConfirmWithOption(
  message: string,
  optionLabel: string,
  action = "Aceptar",
  defaultChecked = true,
): Promise<{ checked: boolean } | null> {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (res: { checked: boolean } | null) => { root.unmount(); host.remove(); resolve(res); };
    root.render(<ConfirmOptionDialog message={message} optionLabel={optionLabel} action={action} defaultChecked={defaultChecked} done={done} />);
  });
}

// askPrompt asks the user for a single line of text in the app's dialog style.
// Resolves the trimmed value on submit, or null when cancelled.
export function askPrompt(message: string, initialValue = "", action = "Guardar"): Promise<string | null> {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (val: string | null) => { root.unmount(); host.remove(); resolve(val); };
    root.render(<PromptDialog message={message} initialValue={initialValue} action={action} done={done} />);
  });
}

// split turns "¿Archivar el hilo? Se borra su worktree." into title and
// explanation. A message without a question is all explanation.
function split(message: string, action: string) {
  const [, title, text] = message.match(/^(.*?\?)(?:\s+(.*))?$/s) ?? [, `¿${action}?`, message];
  return { title, text };
}

function Dialog({ message, action, danger = true, onCancel, onAccept, children }: {
  message: string; action: string; danger?: boolean; onCancel: () => void; onAccept: () => void; children?: ReactNode;
}) {
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    // Capture first so an open modal underneath does not close on the same Escape.
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); onCancel(); } };
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("keydown", onKey, true); previous?.focus(); };
    // The dialog lives for one question: its callbacks never change meaning.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const { title, text } = split(message, action);
  return (
    <div className="safe-area fixed inset-0 z-[110] flex items-center justify-center bg-black/40 p-2 sm:p-4" onClick={onCancel}>
      <div role="alertdialog" aria-modal="true" aria-label={title} className="notif-in w-full max-w-sm rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-border-strong dark:bg-surface" onClick={(e) => e.stopPropagation()}>
        <h2 className="wrap-break-word text-base font-semibold">{title}</h2>
        {text && <p className="mt-1.5 whitespace-pre-line wrap-break-word text-sm text-slate-600 dark:text-text-secondary">{text}</p>}
        {children}
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="bare" onClick={onCancel}>Cancelar</Button>
          <Button autoFocus type="button" variant={danger ? "destructive" : "default"} onClick={onAccept}>{action}</Button>
        </div>
      </div>
    </div>
  );
}

const ConfirmDialog = ({ message, action, danger, done }: { message: string; action: string; danger: boolean; done: (ok: boolean) => void }) => (
  <Dialog message={message} action={action} danger={danger} onCancel={() => done(false)} onAccept={() => done(true)} />
);

function ConfirmOptionDialog({ message, optionLabel, action, defaultChecked, done }: {
  message: string; optionLabel: string; action: string; defaultChecked: boolean;
  done: (res: { checked: boolean } | null) => void;
}) {
  const [checked, setChecked] = useState(defaultChecked);
  return (
    <Dialog message={message} action={action} onCancel={() => done(null)} onAccept={() => done({ checked })}>
      <label className="mt-4 flex cursor-pointer items-center gap-2 text-sm text-slate-700 dark:text-text-secondary">
        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="size-4 accent-accent-mark" />
        <span>{optionLabel}</span>
      </label>
    </Dialog>
  );
}

function PromptDialog({
  message, initialValue, action, done,
}: {
  message: string; initialValue: string; action: string; done: (val: string | null) => void;
}) {
  const [value, setValue] = useState(initialValue);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); done(null); } };
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("keydown", onKey, true); previous?.focus(); };
  }, [done]);
  const submit = () => { const v = value.trim(); if (v) done(v); };
  return (
    <div className="safe-area fixed inset-0 z-[110] flex items-center justify-center bg-black/40 p-2 sm:p-4" onClick={() => done(null)}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label={message}
        className="w-full max-w-sm space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-border-strong dark:bg-surface"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => { e.preventDefault(); submit(); }}
      >
        <h2 className="text-base font-semibold">{message}</h2>
        <Input
          autoFocus
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="bare" onClick={() => done(null)}>Cancelar</Button>
          <Button type="submit" disabled={!value.trim()}>{action}</Button>
        </div>
      </form>
    </div>
  );
}
