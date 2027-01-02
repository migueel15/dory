import { ArrowRight, BracketsCurly, Globe, TerminalWindow } from "@phosphor-icons/react";
import { useState, type KeyboardEvent } from "react";
import { Icon, type IconComponent } from "../../components/icon";
import { Button, Modal, Textarea } from "../../components/ui";
import { classify, type Pasted } from "../../lib/connector-import";

export type AddRequest = { kind: "url"; url?: string } | { kind: "command"; command?: string } | { kind: "json"; source?: string | File };

function hint(p: Pasted | undefined): string {
  if (!p) return "";
  if (p.kind === "url") return "HTTP";
  if (p.kind === "command") return "Local (stdio)";
  return p.count ? `JSON · ${p.count}` : "JSON sin servidores";
}

// AddDialog gathers every way to add a server in one modal: paste/drop
// anything to auto-detect, or jump directly to URL, local command or JSON.
export function AddDialog({ onAdd, onClose }: { onAdd: (r: AddRequest) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [over, setOver] = useState(false);
  const pasted = classify(text);
  const go = () => {
    if (!pasted) return;
    onAdd(pasted.kind === "json" ? { kind: "json", source: text } : pasted);
    setText("");
  };
  const key = (e: KeyboardEvent) => {
    // Unfinished JSON keeps Enter as a line break.
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || (pasted?.kind === "json" && !pasted.count)) return;
    e.preventDefault();
    go();
  };
  return (
    <Modal title="Añadir conector MCP" onClose={onClose}>
      <div className={`space-y-3 rounded-lg transition-shadow ${over ? "ring-2 ring-accent-mark" : ""}`}
        onDragOver={e => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }}
        onDragLeave={() => setOver(false)}
        onDrop={e => {
          setOver(false);
          const file = e.dataTransfer.files[0];
          if (file) { e.preventDefault(); onAdd({ kind: "json", source: file }); }
        }}>
        <div className="space-y-2">
          <Textarea rows={3} autoFocus value={text} onChange={e => setText(e.target.value)} onKeyDown={key} spellCheck={false} autoComplete="off" autoCapitalize="off"
            aria-label="URL, comando o JSON del servidor MCP" aria-describedby="connector-paste-hint"
            placeholder="Pega una URL, un comando o un JSON (o suelta un archivo)…" className="resize-none font-mono text-xs" />
          {(pasted || text) && (
            <div className="flex items-center justify-between gap-2">
              <p id="connector-paste-hint" aria-live="polite" className="min-w-0 text-xs text-slate-500 dark:text-muted">{hint(pasted)}</p>
              <Button type="button" className="px-2.5 py-1 text-xs" disabled={!pasted} onClick={go}>Continuar<Icon icon={ArrowRight} className="size-3.5" /></Button>
            </div>
          )}
        </div>
        <div className="grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 dark:border-border">
          <Entry icon={Globe} title="URL" onClick={() => onAdd({ kind: "url" })} />
          <Entry icon={TerminalWindow} title="Comando" onClick={() => onAdd({ kind: "command" })} />
          <Entry icon={BracketsCurly} title="JSON" onClick={() => onAdd({ kind: "json" })} />
        </div>
      </div>
    </Modal>
  );
}

const Entry = ({ icon, title, onClick }: { icon: IconComponent; title: string; onClick: () => void }) => (
  <button type="button" onClick={onClick}
    className="flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200/80 px-2 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-accent-mark dark:border-border dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text">
    <Icon icon={icon} className="size-3.5 shrink-0" />
    <span>{title}</span>
  </button>
);
