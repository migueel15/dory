import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { api } from "../../api/client";
import { ErrorText } from "../../components/ui";
import { events } from "../../lib/store";
import { terminalFont, terminalTheme } from "../../lib/terminal/theme";

// Only the provider's login process is attached. Replay its output when
// returning to the provider, then append the changes in each snapshot.
export default function ProviderLogin({ node, id, output }: { node: string; id: string; output: string }) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const send = useRef<(data: string) => void>(() => {});
  const previous = useRef("");
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    const term = new Terminal({ cols: 80, rows: 24, fontSize: 12, fontFamily: terminalFont(), theme: terminalTheme(), scrollback: 100 });
    terminal.current = term;
    previous.current = "";
    term.open(host.current!);
    let queue = Promise.resolve();
    send.current = (data) => {
      queue = queue.then(() => api.loginInput(node, id, data)).catch(setError);
    };
    term.onData(send.current);
    term.focus();
    const offFonts = events.fontsChanged.on(() => { term.options.fontFamily = terminalFont(); });
    return () => { offFonts(); term.dispose(); terminal.current = null; };
  }, [node, id]);
  useEffect(() => {
    const term = terminal.current;
    if (!term) return;
    if (!output.startsWith(previous.current)) {
      term.reset();
      previous.current = "";
    }
    term.write(output.slice(previous.current.length));
    previous.current = output;
  }, [node, id, output]);
  return (
    <div className="space-y-2">
      <p className="text-sm">Elige la integración con las flechas y pulsa Intro. Sigue las instrucciones de OpenCode. Pulsa Ctrl+C para cancelar.</p>
      <div className="overflow-auto"><div className="w-max" ref={host} /></div>
      <div className="flex flex-wrap gap-2">
        {Object.entries({ "Arriba": "\x1b[A", "Abajo": "\x1b[B", "Intro": "\r", "Cancelar": "\x03" }).map(([label, data]) => (
          <button key={label} type="button" className="rounded border px-3 py-1 text-sm" onClick={() => send.current(data)}>{label}</button>
        ))}
      </div>
      <ErrorText error={error} />
    </div>
  );
}
