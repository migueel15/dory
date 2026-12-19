import {
  EDITOR_EXPLORER_ZOOM_MAX,
  EDITOR_EXPLORER_ZOOM_MIN,
  EDITOR_ZOOM_MAX,
  EDITOR_ZOOM_MIN,
  useEditorExplorerZoom,
  useEditorFollowProject,
  useEditorShowInSidebar,
  useEditorZoom,
} from "../../lib/files/editor-settings";
import { zoomSliderPosition, zoomSliderValue } from "../../lib/zoom-slider";

function ZoomControl({
  id,
  label,
  help,
  zoom,
  valueLeft,
  valueRight,
  onChange,
}: {
  id: string;
  label: string;
  help: string;
  zoom: number;
  valueLeft: number;
  valueRight: number;
  onChange: (percent: number) => void;
}) {
  // Calibrated around 100% (lib/zoom-slider): the bar's centre is 100%,
  // linear from valueLeft to 100 on the left half and from 100 to
  // valueRight on the right half.
  const pos = zoomSliderPosition(zoom, valueLeft, valueRight);
  return (
    <div className="space-y-2 rounded-lg border border-slate-200 px-3 py-2.5 dark:border-border">
      <label htmlFor={id} className="flex items-center text-sm font-medium">
        {label}
        <span className="ml-auto rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-600 dark:bg-raised dark:text-muted">{zoom}%</span>
      </label>
      <input
        id={id}
        type="range"
        min={0}
        max={100}
        step={1}
        value={pos}
        onChange={(event) => onChange(zoomSliderValue(Number(event.target.value), valueLeft, valueRight))}
        className="ui-range w-full"
        style={{ "--fill": `${pos}%` } as React.CSSProperties}
      />
      <div className="flex justify-between text-[11px] text-slate-400 dark:text-muted">
        <span>{valueLeft}%</span>
        <button type="button" className="hover:text-slate-700 dark:hover:text-white" onClick={() => onChange(100)}>100%</button>
        <span>{valueRight}%</span>
      </div>
      <p className="text-xs text-slate-500 dark:text-muted">{help}</p>
    </div>
  );
}

export function EditorSettings() {
  const [showInSidebar, setShowInSidebar] = useEditorShowInSidebar();
  const [followProject, setFollowProject] = useEditorFollowProject();
  const [editorZoom, setEditorZoom] = useEditorZoom();
  const [explorerZoom, setExplorerZoom] = useEditorExplorerZoom();

  return (
    <div className="space-y-3 p-4">
      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5 dark:border-border">
        <div className="min-w-0">
          <span className="block text-sm font-medium">Mostrar el Editor en la barra lateral</span>
          <span className="block text-xs text-slate-500 dark:text-muted">Si lo desactivas, desaparece el acceso directo del rail y del menú Más. La ruta /editor sigue disponible.</span>
        </div>
        <input
          type="checkbox"
          checked={showInSidebar}
          onChange={(event) => setShowInSidebar(event.target.checked)}
          className="size-4 shrink-0 rounded border-slate-300 accent-accent dark:border-border-strong"
        />
      </label>
      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5 dark:border-border">
        <div className="min-w-0">
          <span className="block text-sm font-medium">Seguir al proyecto actual</span>
          <span className="block text-xs text-slate-500 dark:text-muted">Al cambiar de proyecto con el selector global, el editor abre automáticamente ese proyecto. Si lo desactivas, el editor conserva su propio proyecto y solo cambia cuando eliges otro desde su botón de volver.</span>
        </div>
        <input
          type="checkbox"
          checked={followProject}
          onChange={(event) => setFollowProject(event.target.checked)}
          className="size-4 shrink-0 rounded border-slate-300 accent-accent dark:border-border-strong"
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <ZoomControl
          id="editor-explorer-zoom"
          label="Zoom del explorador lateral"
          help="Tamaño del texto del explorador lateral de archivos del editor (árbol y buscador). Se aplica al momento y se guarda en este navegador."
          zoom={explorerZoom}
          valueLeft={EDITOR_EXPLORER_ZOOM_MIN}
          valueRight={EDITOR_EXPLORER_ZOOM_MAX}
          onChange={setExplorerZoom}
        />
        <ZoomControl
          id="editor-zoom"
          label="Zoom del editor"
          help="Tamaño del texto en el editor de archivos (hilos y proyecto). Se aplica al momento y se guarda en este navegador."
          zoom={editorZoom}
          valueLeft={EDITOR_ZOOM_MIN}
          valueRight={EDITOR_ZOOM_MAX}
          onChange={setEditorZoom}
        />
      </div>
    </div>
  );
}
