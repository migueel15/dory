import { Warning } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { HoverCard } from "../../components/tooltip";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api,type InputSettings } from "../../api/client";
import { useNodeSettings } from "../../api/queries/hooks";
import { storage,storageKeys } from "../../lib/storage";
import { events,type Emitter } from "../../lib/store";
import { dictationShortcutKey } from "../composer/dictation-shortcut";
import { normalizeInput, normalizeNodeSettings } from "./input-normalize";

// Shortcuts and the dictation model live in the settings of each node
// (NodeSettings.input). The running app is a client of the node that serves it
// ("local"), so it follows that node's values. The browser keeps a copy of them
// in localStorage so that key handlers can read them synchronously; the copy is
// refreshed every time the settings of the local node load or change.
export const shortcutsKey = storageKeys.shortcuts;
export const modelKey = storageKeys.dictationModel;

export { emptyInput } from "./input-normalize";

const read = (key: string) => { try { return storage.get(key); } catch { return null; } };

// fromBrowser is what this browser had chosen before the choices moved to the
// node, or undefined when it never customised anything.
function fromBrowser(): InputSettings | undefined {
  const shortcuts = read(shortcutsKey), dictation = read(dictationShortcutKey), model = read(modelKey);
  if (!shortcuts && !dictation && !model) return undefined;
  const input: InputSettings = { shortcuts: {}, dictation: { model: model ?? "" } };
  try { const value = JSON.parse(shortcuts ?? "{}"); if (value && typeof value === "object" && !Array.isArray(value)) input.shortcuts = value; } catch { /* ignored */ }
  try { if (dictation) input.shortcuts.dictation = JSON.parse(dictation); } catch { /* ignored */ }
  return normalizeInput(input);
}

function mirror(key: string, value: string | null, event: Emitter<void>) {
  if (read(key) === value) return;
  try { if (value === null) storage.remove(key); else storage.set(key, value); } catch { return; }
  event.emit();
}

function applyLocal(input: InputSettings) {
  const value = normalizeInput(input);
  const { dictation, ...rest } = value.shortcuts;
  mirror(shortcutsKey, Object.keys(rest).length ? JSON.stringify(rest) : null, events.shortcutsChanged);
  mirror(dictationShortcutKey, dictation ? JSON.stringify(dictation) : null, events.dictationShortcutChanged);
  mirror(modelKey, value.dictation.model || null, events.dictationModelChanged);
}

let migrating = false;

// useInputSettingsSync keeps the browser copy equal to the local node's
// settings. A node that has never saved them takes what this browser had
// chosen, once; the other nodes keep the defaults.
export function useInputSettingsSync() {
  const qc = useQueryClient();
  const { data } = useNodeSettings("local", { staleTime: 30_000, retry: false });
  useEffect(() => {
    if (!data) return;
    if (data.input) { applyLocal(normalizeInput(data.input)); return; }
    const old = fromBrowser();
    if (!old || migrating) return;
    migrating = true;
    api.setNodeSettings({ ...data, input: normalizeInput(old) }, "local")
      .then((saved) => qc.setQueryData(["node-settings", "local"], normalizeNodeSettings(saved)))
      .catch(() => {})
      .finally(() => { migrating = false; });
  }, [data, qc]);
}

// ValueDiff is the warning icon of a value that differs between nodes; on hover
// it shows each node and its value. It renders nothing when they agree.
export function ValueDiff({ items }: { items: { label: string; text: string }[] }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (new Set(items.map((i) => i.text)).size < 2) return null;
  const label = `Difiere entre nodos: ${items.map((i) => `${i.label}: ${i.text}`).join(", ")}`;
  return (
    <>
      <span
        tabIndex={0}
        aria-label={label}
        onPointerEnter={(e) => { if (e.pointerType === "mouse") setAnchor(e.currentTarget); }}
        onPointerLeave={() => setAnchor(null)}
        onFocus={(e) => setAnchor(e.currentTarget)}
        onBlur={() => setAnchor(null)}
        className="shrink-0 text-warning-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <Icon icon={Warning} weight="fill" className="size-4" aria-hidden="true" />
      </span>
      <HoverCard anchor={anchor}>
        <p className="font-semibold text-amber-300 dark:text-warning-text">Difiere entre nodos</p>
        <div className="mt-1 grid grid-cols-[auto_auto] items-center gap-x-4 gap-y-0.5">
          {items.map((i) => (
            <div key={i.label} className="contents">
              <span className="text-slate-300 dark:text-text-secondary">{i.label}</span>
              <span className="font-mono font-medium text-white dark:text-text">{i.text}</span>
            </div>
          ))}
        </div>
      </HoverCard>
    </>
  );
}
