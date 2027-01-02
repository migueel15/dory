import { useState } from "react";
import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { Button, ErrorText, Notice, SearchInput, SettingGroup, SettingRow } from "../../components/ui";
import { chordFromEvent, formatChord } from "../composer/dictation-shortcut";
import { chordIn, commands, conflictIn, reserved, sameChord, type CommandId } from "../../components/shortcuts";
import { ValueDiff } from "./input-settings";
import { normalizeInput } from "./input-normalize";
import { useNodeSettings, type SectionProps } from "./settings-node";
import type { InputChord } from "../../api/client";

const resetButton = "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:invisible dark:text-muted dark:hover:bg-raised dark:hover:text-white";

const GROUPS: readonly { title: string; ids: readonly CommandId[] }[] = [
  { title: "General", ids: ["palette", "new-thread", "search-threads", "new-idea"] },
  { title: "Hilo y compositor", ids: ["model", "plan", "branch", "project", "dictation"] },
  { title: "Paneles", ids: ["thread-list", "thread-panel"] },
];

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// Shortcuts are a setting of each node; with "Todos los nodos" a change is
// written to each node on top of its own list.
export function ShortcutsSettings({ node }: SectionProps) {
  const settings = useNodeSettings(node);
  const input = normalizeInput(settings.get("input"));
  const get = (id: CommandId) => chordIn(input.shortcuts, id);
  const conflict = (id: CommandId, value: InputChord) => conflictIn(input.shortcuts, id, value);
  const save = (id: CommandId, value?: InputChord) => {
    // undefined drops the key when serialized, so each node loses only this command.
    settings.setPath(["input", "shortcuts", id], value);
  };
  const [editing, setEditing] = useState<CommandId | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const disabled = !settings.loaded || settings.pending;
  const allShortcuts = settings.values(["input", "shortcuts"]);
  const isDefaultEverywhere = (id: CommandId, fallback: InputChord) =>
    allShortcuts.length > 0
      ? allShortcuts.every((v) => sameChord(chordIn(v.value, id), fallback))
      : sameChord(get(id), fallback);
  const hasCustom = commands.some((c) => !isDefaultEverywhere(c.id, c.default));

  const q = fold(query.trim());
  const byId = new Map(commands.map((c) => [c.id, c]));
  const visibleGroups = GROUPS.map((g) => ({
    title: g.title,
    items: g.ids
      .map((id) => byId.get(id)!)
      .filter((c) => !q || fold(c.label).includes(q) || fold(g.title).includes(q) || fold(formatChord(get(c.id))).includes(q)),
  })).filter((g) => g.items.length > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery("")}
          placeholder="Buscar atajos…"
          aria-label="Buscar atajos"
          className="min-w-0 flex-1"
        />
        <Button type="button" variant="ghost" disabled={disabled || !hasCustom} onClick={() => { settings.setPath(["input", "shortcuts"], {}); setError(""); }}>
          Restaurar todos
        </Button>
      </div>

      {visibleGroups.length === 0 ? (
        <Notice>No hay atajos que coincidan.</Notice>
      ) : (
        visibleGroups.map((group) => (
          <SettingGroup key={group.title} title={group.title}>
            {group.items.map((command) => {
              const current = get(command.id);
              const isDefault = isDefaultEverywhere(command.id, command.default);
              const isEditing = editing === command.id;
              const other = conflict(command.id, current);
              return (
                <SettingRow
                  key={command.id}
                  title={command.label}
                  help={other && <span className="text-danger-text">Conflicto con {other.label}</span>}
                  inline
                >
                  <ValueDiff items={allShortcuts.map((v) => ({ label: v.label, text: formatChord(chordIn(v.value, command.id)) }))} />
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={disabled}
                    data-dictation-shortcut-capture
                    aria-pressed={isEditing}
                    className={isEditing ? "sm:h-8 border-accent-mark text-accent dark:border-accent-mark dark:text-accent-text" : "sm:h-8 text-xs leading-none"}
                    onClick={(e) => { e.currentTarget.focus(); setEditing(command.id); setError(""); }}
                    onBlur={() => setEditing(null)}
                    onKeyDown={(e) => {
                      if (editing !== command.id || e.nativeEvent.isComposing || e.repeat) return;
                      e.preventDefault();
                      e.stopPropagation();
                      if (e.key === "Escape") { setEditing(null); return; }
                      const next = chordFromEvent(e.nativeEvent);
                      if (!next || e.getModifierState("AltGraph")) { setError("Pulsa Ctrl, Alt o ⌘ con una letra o un número."); return; }
                      if (reserved(next)) { setError("Esta combinación está reservada para edición o zoom."); return; }
                      const hit = conflict(command.id, next);
                      if (hit) { setError(`Ya está asignada a ${hit.label}.`); return; }
                      save(command.id, next);
                      setEditing(null);
                      setError("");
                    }}
                  >
                    {isEditing ? "Pulsa un atajo…" : formatChord(current)}
                  </Button>
                  <button
                    type="button"
                    title="Restablecer"
                    aria-label={`Restablecer ${command.label.toLowerCase()}`}
                    disabled={disabled || isDefault}
                    className={resetButton}
                    onClick={() => {
                      const hit = conflict(command.id, command.default);
                      if (hit) { setError(`El valor predeterminado ya está asignado a ${hit.label}.`); return; }
                      save(command.id);
                      setError("");
                    }}
                  >
                    <Icon icon={ArrowCounterClockwise} className="size-3.5" aria-hidden="true" />
                  </button>
                </SettingRow>
              );
            })}
          </SettingGroup>
        ))
      )}

      <p className="text-xs text-slate-500 dark:text-muted">Haz clic en un atajo para reasignarlo. El navegador puede reservar algunas combinaciones.</p>
      <ErrorText error={settings.error} />
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
    </div>
  );
}
