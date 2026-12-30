import { Notice } from "./ui";

export const planAuthor = (author: string) => author === "agent" ? "Agente" : author === "user" ? "Tú" : "Autor desconocido";

export const planRevisionLabel = (revision: number, author: string, current: boolean) =>
  current ? `R${revision} (actual)` : `R${revision} · ${planAuthor(author)}`;

// The two gutters identify the original and new line, including for a
// selection taken from a removed line. Hide the raw unified diff headers.
export function PlanDiff({ diff, from, to }: { diff: string; from: number; to: number }) {
  if (!diff) return <Notice>Sin cambios en el contenido.</Notice>;
  let before = 0, after = 0;
  return <div className="py-2 font-mono text-xs leading-relaxed" data-plan-revision={to}>
    {diff.split("\n").map((line, i) => {
      const header = /^@@ -(\d+),\d+ \+(\d+),\d+ @@/.exec(line);
      if (header) {
        before = Number(header[1]);
        after = Number(header[2]);
        return i > 0 ? <hr key={i} className="my-3 border-dashed border-slate-200 dark:border-border-strong" /> : null;
      }
      const add = line.startsWith("+"), del = line.startsWith("-");
      const oldLine = add ? undefined : before++;
      const newLine = del ? undefined : after++;
      const tone = add ? "bg-success-subtle text-success-text" : del ? "bg-danger-subtle text-danger-text" : "text-slate-600 dark:text-text-secondary";
      return <div key={i} className={`flex gap-2 px-3 py-1 ${tone}`} data-plan-revision={del ? from : to}
        data-plan-start={newLine ?? oldLine} data-plan-end={newLine ?? oldLine}>
        <span aria-hidden="true" className="flex shrink-0 select-none gap-2 text-right tabular-nums">
          <span className="w-[3ch]">{oldLine}</span><span className="w-[3ch]">{newLine}</span>
          <span className="w-[1ch] font-semibold">{add ? "+" : del ? "−" : ""}</span>
        </span>
        <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{line.slice(1) || " "}</span>
      </div>;
    })}
  </div>;
}
