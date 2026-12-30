import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { CaretRight } from "@phosphor-icons/react";
import type { Message } from "../../api/client";
import { Icon } from "../../components/icon";
import { parseAutoMessage, stripThreadState } from "../../lib/auto-message";
import { splitMessageQuotes } from "./message-quotes";
import { agentNote } from "./subagents";
import { buildIndex, childrenOf, isGroup, plain, turnReader, turnsOf, type IndexNode, type Turn, type TurnGroup } from "./thread-index";
import { AUTO } from "./user-message";

const time = new Intl.DateTimeFormat("es-ES", { hour: "2-digit", minute: "2-digit" });
const date = new Intl.DateTimeFormat("es-ES", { day: "numeric", month: "short" });
const when = (d: Date) => (d.toDateString() === new Date().toDateString() ? time : date).format(d);

// questionOf is what the user wrote, without what Dory adds around it. Answers to
// questions and messages of other agents are not entries of the index.
function questionOf(m: Message): string | null {
  if (m.code === "question.answer" || agentNote(m)) return null;
  const auto = parseAutoMessage(m.text);
  if (auto) return plain(auto.body) || [AUTO[auto.kind]?.label ?? "Mensaje de Dory", auto.attrs.title].filter(Boolean).join(" · ");
  const text = stripThreadState(m.text);
  return plain(splitMessageQuotes(text).filter((p) => p.kind === "text").map((p) => p.text).join(" ")) || plain(text) || "Archivos adjuntos";
}

// useCurrentTurn says which turn is being read: the last one that starts
// near the top of the view, where a jump leaves it, or the newest at the end of the thread.
function useCurrentTurn(scroller: RefObject<HTMLDivElement | null>, turns: Turn[]) {
  const [current, setCurrent] = useState<string>();
  useEffect(() => {
    const el = scroller.current;
    if (!el || !turns.length) return;
    const byAnchor = new Map(turns.map((t) => [t.anchor, t.id]));
    let frame = 0;
    const read = () => {
      frame = 0;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) return setCurrent(turns[turns.length - 1].id);
      const starts = Array.from(el.querySelectorAll<HTMLElement>('[data-anchor$=":0"]')).filter((n) => byAnchor.has(n.dataset.anchor!));
      const line = el.getBoundingClientRect().top + 96;
      let lo = 0, hi = starts.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (starts[mid].getBoundingClientRect().top <= line) lo = mid + 1; else hi = mid; }
      const at = starts[Math.max(0, lo - 1)];
      if (at) setCurrent(byAnchor.get(at.dataset.anchor!));
    };
    const queue = () => { if (!frame) frame = requestAnimationFrame(read); };
    queue();
    el.addEventListener("scroll", queue, { passive: true });
    return () => { cancelAnimationFrame(frame); el.removeEventListener("scroll", queue); };
  }, [scroller, turns]);
  return current;
}

// useToday is the start of the current day. It changes at midnight, or when the
// window comes back after it, so "Hoy" and "Ayer" stay true in an open thread.
function useToday() {
  const [today, setToday] = useState(() => new Date().setHours(0, 0, 0, 0));
  useEffect(() => {
    const check = () => setToday(new Date().setHours(0, 0, 0, 0));
    const timer = setTimeout(check, new Date(today).setHours(24, 0, 1, 0) - Date.now());
    document.addEventListener("visibilitychange", check);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", check); };
  }, [today]);
  return today;
}

// ThreadIndex is the rail at the left of a conversation. At rest it is a
// column of marks: a dot per block of time and a line per recent message.
// Pointing at it opens the list beside it, with the row of the pointed mark
// level with the pointer.
export function ThreadIndex({ messages, scroller, onJump }: { messages: Message[]; scroller: RefObject<HTMLDivElement | null>; onJump: (anchor: string) => void }) {
  const [read] = useState(() => turnReader(questionOf));
  const turns = useMemo(() => read(messages), [read, messages]);
  const today = useToday();
  const nodes = useMemo(() => buildIndex(turns, new Date(today)), [turns, today]);
  const current = useCurrentTurn(scroller, turns);
  const [open, setOpen] = useState(false);
  const [pointed, setPointed] = useState<string>();
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const later = (value: boolean, ms: number) => { clearTimeout(timer.current); timer.current = setTimeout(() => { setOpen(value); if (!value) setPointed(undefined); }, ms); };
  const has = useCallback((n: IndexNode) => turnsOf(n).some((t) => t.id === current), [current]);
  const panel = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLDivElement>(null);
  // What the list moves towards: the highlighted row and, while pointing at
  // the rail, the mark that row has to be level with.
  const target = useRef<{ row?: string; mark?: string }>({});
  const drawn = useRef<{ top: number; height: number; shift: number } | null>(null);
  const frame = useRef(0);
  // move takes one step of the list, or the whole way at once. The row stays
  // level with its mark by scrolling the list; where the list has no more to
  // scroll, the panel itself moves.
  const move = useCallback((factor: number): boolean => {
    const box = list.current, card = panel.current, mark = pill.current, nav = root.current;
    if (!box || !card || !mark || !nav) return true;
    const find = (id?: string) => id ? box.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`) : null;
    const row = find(target.current.row);
    mark.style.opacity = row ? "1" : "0";
    if (!row) return true;
    const was = drawn.current ?? { top: row.offsetTop, height: row.offsetHeight, shift: 0 };
    let scroll = box.scrollTop, shift = was.shift;
    const line = target.current.mark ? nav.querySelector<HTMLElement>(`[data-mark="${CSS.escape(target.current.mark)}"]`) : null;
    if (line) {
      const level = line.offsetTop + line.offsetHeight / 2;
      const center = box.offsetTop + row.offsetTop + row.offsetHeight / 2;
      scroll = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, center - level));
      const room = nav.offsetParent?.clientHeight ?? 0, top = nav.getBoundingClientRect().top - (nav.offsetParent?.getBoundingClientRect().top ?? 0);
      shift = Math.max(8 - top, Math.min(room - 8 - top - card.offsetHeight, level - (center - scroll)));
    }
    const towards = (from: number, to: number) => Math.abs(to - from) < 0.5 ? to : from + (to - from) * factor;
    const next = { top: towards(was.top, row.offsetTop), height: towards(was.height, row.offsetHeight), shift: towards(was.shift, shift) };
    // Whole pixels at least, or the browser would round the last steps away.
    const left = scroll - box.scrollTop, by = left * factor;
    box.scrollTop += Math.abs(left) < 1 ? left : Math.abs(by) < 1 ? Math.sign(left) : by;
    drawn.current = next;
    mark.style.height = `${next.height}px`;
    mark.style.transform = `translateY(${next.top}px)`;
    card.style.transform = `translateY(${next.shift}px)`;
    return next.top === row.offsetTop && next.height === row.offsetHeight && next.shift === shift && Math.abs(left) < 1;
  }, []);
  const glide = useCallback(() => {
    cancelAnimationFrame(frame.current);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { move(1); return; }
    let last = performance.now();
    const step = (now: number) => {
      const done = move(1 - Math.exp(-Math.max(0, now - last) / 70));
      last = now;
      if (!done) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  }, [move]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  // The list opens level with the pointer or, from the keyboard, with where the reader is.
  useLayoutEffect(() => {
    drawn.current = null;
    if (!open) { cancelAnimationFrame(frame.current); return; }
    const id = pointed ?? nodes.find(has)?.id;
    target.current = { row: id, mark: id };
    move(1);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  // Opening a group moves the rows under it.
  useLayoutEffect(() => { if (open) glide(); }, [unfolded]); // eslint-disable-line react-hooks/exhaustive-deps
  const point = (id: string) => { setPointed(id); target.current = { row: id, mark: id }; if (open) glide(); };
  const pointRow = (id: string) => { setPointed(id); target.current = { row: id }; glide(); };
  const toggle = (id: string) => setUnfolded((prev) => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; });
  const unfold = (g: TurnGroup) => {
    clearTimeout(timer.current);
    setOpen(true);
    setUnfolded((prev) => new Set(prev).add(g.id));
  };

  if (turns.length < 3) return null;
  const pointedAt = nodes.findIndex((n) => n.id === pointed);
  const firstTurn = nodes.findIndex((n) => !isGroup(n));
  return (
    <nav ref={root} aria-label="Índice del hilo" data-thread-index
      onPointerEnter={(e) => { if (e.pointerType === "mouse") later(true, 90); }} onPointerLeave={() => later(false, 180)}
      onFocus={(e) => { if (e.target.matches(":focus-visible")) later(true, 0); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) later(false, 0); }}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.stopPropagation(); later(false, 0); (document.activeElement as HTMLElement | null)?.blur(); return; }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const rows = Array.from(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []);
        const at = rows.indexOf(document.activeElement as HTMLElement);
        const from = at >= 0 ? at : rows.findIndex((r) => r.dataset.row === nodes.find(has)?.id);
        rows[Math.min(rows.length - 1, Math.max(0, at < 0 ? from : from + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
        e.preventDefault();
      }}
      className="absolute left-0 top-[calc(50%-3rem)] z-20 hidden h-[min(26rem,calc(100%-13rem))] -translate-y-1/2 sm:flex">
      <div className="flex h-full w-6 flex-col justify-center">
        {nodes.map((n, i) => {
          const on = has(n), hot = pointed === n.id, block = isGroup(n);
          // The marks swell around the pointer, so moving along them reads as a wave.
          const near = pointedAt < 0 ? 9 : Math.abs(i - pointedAt);
          const width = near === 0 ? 17 : near === 1 ? 14 : near === 2 ? 11 : on && !block ? 16 : block ? 4 : 9;
          return (
            <button key={n.id} data-mark={n.id} type="button" tabIndex={on ? 0 : -1} aria-label={block ? `${n.label}, ${n.turns.length} mensajes` : n.question} aria-current={on || undefined}
              onPointerEnter={() => point(n.id)} onClick={() => block ? unfold(n) : onJump(n.anchor)}
              className={`flex max-h-4 min-h-0 w-full flex-1 items-center pl-1.5 outline-none ${i === firstTurn && i > 0 ? "mt-2" : ""}`}>
              <span style={{ width }} className={`rounded-full transition-[width,background-color] duration-200 ease-out motion-reduce:transition-none ${block ? "h-1" : "h-0.5"} ${on ? "bg-accent dark:bg-accent-text" : hot ? "bg-slate-700 dark:bg-text" : "bg-slate-400/80 dark:bg-muted/60"}`} />
            </button>
          );
        })}
      </div>
      {open && (
        <div ref={panel} className="index-in ml-1.5 flex max-h-full self-start w-80 max-w-[calc(100vw-4rem)] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg dark:border-border-strong dark:bg-surface">
          <div className="flex shrink-0 items-baseline justify-between px-3.5 pb-1.5 pt-2.5 text-xs text-slate-500 dark:text-muted">
            <span className="font-medium">Índice</span>
            <span className="tabular-nums">{turns.find((t) => t.id === current)?.n ?? turns.length} de {turns.length}</span>
          </div>
          <div ref={list} onWheel={() => { cancelAnimationFrame(frame.current); }} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-1.5">
            <div ref={pill} aria-hidden="true" className="pointer-events-none absolute inset-x-1.5 top-0 rounded-lg bg-slate-100 opacity-0 dark:bg-hover" />
            <Rows nodes={nodes} depth={0} current={current} unfolded={unfolded} onToggle={toggle} onPoint={pointRow} onJump={onJump} />
          </div>
        </div>
      )}
    </nav>
  );
}

type RowsProps = { nodes: IndexNode[]; depth: number; current?: string; unfolded: ReadonlySet<string>; onToggle: (id: string) => void; onPoint: (id: string) => void; onJump: (anchor: string) => void };

function Rows(props: RowsProps) {
  const { nodes, depth, current, unfolded, onToggle, onPoint, onJump } = props;
  const pad = { paddingLeft: `${0.5 + depth * 0.875}rem` };
  return <>{nodes.map((n) => {
    const on = turnsOf(n).some((t) => t.id === current);
    const look = "relative flex w-full scroll-my-1 rounded-lg pr-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent";
    if (!isGroup(n)) return (
      <button key={n.id} type="button" data-row={n.id} style={pad} aria-current={on || undefined} onPointerEnter={() => onPoint(n.id)} onClick={() => onJump(n.anchor)} className={`${look} items-baseline gap-2 py-1.5`}>
        <span className="min-w-0 flex-1">
          <span className={`block truncate text-sm transition-colors duration-200 ${on ? "font-medium text-accent dark:text-accent-text" : "text-slate-800 dark:text-text"}`}>{n.question}</span>
          <span className="block truncate text-xs text-slate-500 dark:text-muted">{n.answer || "Sin respuesta todavía"}</span>
        </span>
        <time dateTime={n.at.toISOString()} className="shrink-0 text-[0.6875rem] tabular-nums text-slate-400 dark:text-muted">{when(n.at)}</time>
      </button>
    );
    const open = unfolded.has(n.id);
    return (
      <div key={n.id}>
        <button type="button" data-row={n.id} style={pad} aria-expanded={open} onPointerEnter={() => onPoint(n.id)} onClick={() => onToggle(n.id)} className={`${look} items-center gap-1.5 py-1.5 text-sm`}>
          <Icon icon={CaretRight} className={`size-3 shrink-0 text-slate-400 dark:text-muted transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
          <span className={`min-w-0 flex-1 truncate ${on ? "font-medium text-accent dark:text-accent-text" : "text-slate-600 dark:text-text-secondary"}`}>{n.label}</span>
          <span className="shrink-0 text-[0.6875rem] tabular-nums text-slate-400 dark:text-muted">{n.turns.length}</span>
        </button>
        {open && <Rows {...props} nodes={childrenOf(n)} depth={depth + 1} />}
      </div>
    );
  })}</>;
}
