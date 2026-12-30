import { useEffect, useState, type ReactNode } from "react";
import { ArrowCounterClockwise, Desktop, Moon, Sun } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { MAX_SCALE, MIN_SCALE, setScale, useScale } from "../../scale";
import { Input, Segmented, Select, SettingGroup, SettingRow, Slider, Switch } from "../../components/ui";
import { BUNDLED_FONT, chosenFont, chooseFont, defaultFontName, chooseSize, fontSize, DEFAULT_SIZE, SIZE_RANGE, useInstalledFonts } from "../../lib/fonts";
import { useEditorVim } from "../../lib/files/vim";
import { useSideOpenTarget } from "../../lib/side-chats";
import { useTheme, type Theme } from "../../theme";

const THEMES: readonly (readonly [Theme, ReactNode])[] = [
  ["light", <><Icon icon={Sun} className="size-4" aria-hidden="true" />Claro</>],
  ["dark", <><Icon icon={Moon} className="size-4" aria-hidden="true" />Oscuro</>],
  ["system", <><Icon icon={Desktop} className="size-4" aria-hidden="true" />Sistema</>],
];

const SIDE_TARGETS = [
  ["panel", "Panel derecho"],
  ["main", "Vista principal"],
] as const;

const resetButton = "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:invisible dark:text-muted dark:hover:bg-raised dark:hover:text-white";

// AppearanceSettings changes the theme, scale, fonts and editor preferences on this device.
export function AppearanceSettings() {
  const [, setTheme, theme] = useTheme();
  const [editorVim, setEditorVim] = useEditorVim();
  const scale = useScale();
  const [sideTarget, setSideTarget] = useSideOpenTarget();
  // The slider moves a draft; the interface rescales only when it is released.
  const [draft, setDraft] = useState(Math.round(scale * 100));
  useEffect(() => setDraft(Math.round(scale * 100)), [scale]);
  const commit = () => draft !== Math.round(scale * 100) && setScale(draft / 100);
  const ui = useInstalledFonts(false);
  const mono = useInstalledFonts(true);
  const min = MIN_SCALE * 100, max = MAX_SCALE * 100;
  return (
    <div className="space-y-6">
      <SettingGroup title="Interfaz">
        <SettingRow title="Tema">
          <Segmented label="Tema" value={theme} options={THEMES} onChange={setTheme} />
        </SettingRow>
        <SettingRow title="Escala de la interfaz" htmlFor="ui-scale" help="Ctrl + / − y Ctrl 0 para restablecer.">
          <div className="flex w-full items-center gap-2.5 sm:w-64">
            <Slider id="ui-scale" min={min} max={max} step={1} value={draft} defaultValue={100} onChange={setDraft} onCommit={commit} className="flex-1" />
            <span className="w-10 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-text-secondary">{draft}%</span>
            <button type="button" title="Restablecer al 100%" aria-label="Restablecer escala al 100%" disabled={draft === 100} onClick={() => setScale(1)} className={resetButton}>
              <Icon icon={ArrowCounterClockwise} className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </SettingRow>
        <SettingRow title="Chats laterales y subagentes" help="Ctrl/Cmd+clic abre en el otro sitio.">
          <Segmented label="Chats laterales y subagentes" value={sideTarget} options={SIDE_TARGETS} onChange={(v) => setSideTarget(v)} />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Tipografía">
        <FontPicker label="Fuente de la interfaz" kind="ui" fonts={ui} />
        <FontPicker label="Fuente de la terminal" kind="terminal" fonts={mono} help="Usa una Nerd Font para ver iconos." />
      </SettingGroup>

      <SettingGroup title="Editor">
        <SettingRow title="Modo Vim por defecto" help="Sincronizado con el botón VIM del editor." inline>
          <Switch label="Modo Vim por defecto" checked={editorVim} onChange={setEditorVim} />
        </SettingRow>
      </SettingGroup>
    </div>
  );
}

// FontPicker chooses a font among the ones installed on this device. The
// choice goes first in the stack and the defaults stay behind it, so a font
// that is missing or lacks a glyph falls back instead of breaking the text.
function FontPicker({ label, kind, fonts, help }: { label: string; kind: "ui" | "terminal"; fonts: string[] | null; help?: string }) {
  const [, bump] = useState(0);
  // The picker always shows the family in use: the chosen one or, with no choice, the one the defaults draw with.
  const [fallbackName] = useState(() => defaultFontName(kind));
  const chosen = chosenFont(kind);
  const value = chosen || fallbackName;
  const size = fontSize(kind);
  // The field keeps what is typed, even empty or out of range; the size applies when it is valid
  // and, on leaving the field, it is clamped to the range.
  const [draft, setDraft] = useState(String(size));
  useEffect(() => setDraft(String(size)), [size]);
  const [min, max] = SIZE_RANGE[kind];
  const commit = () => { const n = Number(draft); if (draft.trim() === "" || Number.isNaN(n)) setDraft(String(size)); else { chooseSize(kind, n); setDraft(String(fontSize(kind))); } bump((x) => x + 1); };
  const bundled = kind === "ui" ? [BUNDLED_FONT] : [];
  const names = [...new Set([value, fallbackName, ...bundled, ...(fonts ?? [])])].sort((a, b) => a.localeCompare(b));
  const options = names.map((f) => ({ value: f, label: f === chosen && f !== fallbackName && !bundled.includes(f) && !fonts?.includes(f) ? `${f} (no instalada)` : f }));
  const rowHelp = fonts && fonts.length === 0 ? "No se pudieron listar las fuentes del equipo." : help;
  const modified = Boolean(chosen) || size !== DEFAULT_SIZE[kind];
  return (
    <SettingRow title={label} help={rowHelp}>
      <div className="flex w-full items-center gap-2 sm:w-88">
        <Select ariaLabel={label} className="min-w-0 flex-1" value={value} options={options} placeholder={value} onChange={(v) => { chooseFont(kind, v === fallbackName ? "" : v); bump((n) => n + 1); }} />
        <div className="flex shrink-0 items-center gap-1">
          <Input type="number" aria-label={`Tamaño de ${label.toLowerCase()}`} title="Tamaño en px" min={min} max={max} step={1} value={draft} placeholder={String(DEFAULT_SIZE[kind])}
            onChange={(e) => { setDraft(e.target.value); const n = Number(e.target.value); if (e.target.value !== "" && n >= min && n <= max) { chooseSize(kind, n); bump((x) => x + 1); } }}
            onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
            className="!w-16 shrink-0 text-center tabular-nums" />
          <span className="text-xs text-slate-500 dark:text-muted">px</span>
        </div>
        <button type="button" title="Restablecer" aria-label={`Restablecer ${label.toLowerCase()}`} disabled={!modified} onClick={() => { chooseFont(kind, ""); chooseSize(kind, DEFAULT_SIZE[kind]); bump((n) => n + 1); }} className={resetButton}>
          <Icon icon={ArrowCounterClockwise} className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </SettingRow>
  );
}
