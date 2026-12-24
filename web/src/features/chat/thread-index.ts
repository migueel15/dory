import type { Message } from "../../api/client";

// The index of a thread: one entry per message of the user, with the newest
// ones on their own and the older ones grouped by time, so that it always
// fits the same number of marks.

export type Turn = { id: string; n: number; anchor: string; at: Date; question: string; answer: string };
type Unit = "hour" | "day" | "week" | "month" | "year" | "span";
export type TurnGroup = { id: string; unit: Unit; turns: Turn[]; label: string };
export type IndexNode = Turn | TurnGroup;
export const isGroup = (n: IndexNode): n is TurnGroup => "turns" in n;
export const turnsOf = (n: IndexNode): Turn[] => isGroup(n) ? n.turns : [n];

export const MARKS = 26;
const RECENT = 14;
const INSIDE = 20; // a group with more turns than this opens into smaller groups

// plain is a line of text without its Markdown.
export const plain = (s: string) => s.replace(/```[\s\S]*?(```|$)/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^[#>\-*\s]+/gm, "").replace(/[*_`|]/g, "").replace(/\s+/g, " ").trim().slice(0, 160);

// turnReader reads the turns of one conversation as it grows. Messages keep
// their identity between updates, so the text of each is read once; and while
// what the index shows does not change, as with most of the fragments of an
// answer being written, the same list comes back and nothing is grouped or
// drawn again. questionOf gives the text of a user message, or null to leave it out.
export function turnReader(questionOf: (m: Message) => string | null): (messages: readonly Message[]) => Turn[] {
  const questions = new WeakMap<Message, string | null>();
  const answers = new WeakMap<Message, string>();
  let before: Turn[] = [];
  const read = <V,>(cache: WeakMap<Message, V>, m: Message, make: () => V): V => {
    if (!cache.has(m)) cache.set(m, make());
    return cache.get(m)!;
  };
  return (messages) => {
    const out: Turn[] = [];
    let n = 0; // every user message counts, as in computeAnchors, also those left out
    let open: Turn | undefined;
    for (const m of messages) {
      if (m.role === "user") {
        n++;
        open = undefined;
        const question = read(questions, m, () => questionOf(m));
        if (question === null) continue;
        open = { id: m.id, n: out.length + 1, anchor: `${n}:0`, at: new Date(m.created_at), question, answer: "" };
        out.push(open);
      } else if (m.role === "assistant" && open && m.text) open.answer = read(answers, m, () => plain(m.text.slice(0, 600)));
    }
    const turns = out.map((t, i) => { const old = before[i]; return old && same(old, t) ? old : t; });
    if (turns.length !== before.length || turns.some((t, i) => t !== before[i])) before = turns;
    return before;
  };
}
const same = (a: Turn, b: Turn) => a.id === b.id && a.anchor === b.anchor && a.question === b.question && a.answer === b.answer && a.at.getTime() === b.at.getTime();

const startOf = (d: Date, unit: Unit): Date => {
  const y = d.getFullYear(), m = d.getMonth(), day = d.getDate();
  switch (unit) {
    case "hour": return new Date(y, m, day, d.getHours());
    case "day": return new Date(y, m, day);
    case "week": return new Date(y, m, day - ((d.getDay() + 6) % 7));
    case "month": return new Date(y, m, 1);
    default: return new Date(y, 0, 1);
  }
};
const daysAgo = (d: Date, now: Date) => Math.round((startOf(now, "day").getTime() - startOf(d, "day").getTime()) / 86_400_000);
const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("es-ES", o);
const dayMonth = fmt({ day: "numeric", month: "short" });
const weekday = fmt({ weekday: "long", day: "numeric", month: "short" });
const month = fmt({ month: "long" });
const monthYear = fmt({ month: "long", year: "numeric" });
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function dayLabel(d: Date, now: Date) {
  const ago = daysAgo(d, now);
  return ago === 0 ? "Hoy" : ago === 1 ? "Ayer" : upper(weekday.format(d));
}
function label(unit: Unit, first: Date, last: Date, now: Date, inDay: boolean): string {
  switch (unit) {
    case "hour": { const h = `${first.getHours()}:00 – ${(first.getHours() + 1) % 24}:00`; return inDay ? h : `${dayLabel(first, now)}, ${h}`; }
    case "day": return dayLabel(first, now);
    case "week": { const from = startOf(first, "week"); return daysAgo(from, now) < 7 ? "Esta semana" : `Semana del ${dayMonth.format(from)}`; }
    case "month": return upper((first.getFullYear() === now.getFullYear() ? month : monthYear).format(first));
    case "year": return String(first.getFullYear());
    default: return `Hasta el ${dayMonth.format(last)}`;
  }
}

function group(turns: Turn[], unitOf: (t: Turn) => Unit, now: Date, inDay = false): IndexNode[] {
  const runs: { key: string; unit: Unit; turns: Turn[] }[] = [];
  for (const t of turns) {
    const unit = unitOf(t);
    const key = `${unit}:${startOf(t.at, unit).getTime()}`;
    const last = runs[runs.length - 1];
    if (last?.key === key) last.turns.push(t); else runs.push({ key, unit, turns: [t] });
  }
  return runs.map((r) => r.turns.length === 1 ? r.turns[0] : { id: `${r.key}:${r.turns[0].id}`, unit: r.unit, turns: r.turns, label: label(r.unit, r.turns[0].at, r.turns[r.turns.length - 1].at, now, inDay) });
}

// Up to how many days ago turns group by hour, day, week and month; beyond, by
// year. The first scale that fits is used, so detail is lost only when needed.
const SCALES = [[1, 14, 60, 730], [0, 7, 60, 730], [0, 7, 28, 365], [0, 3, 14, 365], [-1, 1, 14, 365], [-1, 0, 7, 365], [-1, -1, -1, 365], [-1, -1, -1, -1]];

export function buildIndex(turns: Turn[], now = new Date()): IndexNode[] {
  if (turns.length <= MARKS) return turns;
  const recent = turns.slice(-RECENT), old = turns.slice(0, -RECENT);
  const room = MARKS - RECENT;
  let nodes: IndexNode[] = [];
  for (const [hour, day, week, months] of SCALES) {
    nodes = group(old, (t) => { const a = daysAgo(t.at, now); return a <= hour ? "hour" : a <= day ? "day" : a <= week ? "week" : a <= months ? "month" : "year"; }, now);
    if (nodes.length <= room) break;
  }
  if (nodes.length > room) {
    const head = nodes.slice(0, nodes.length - room + 1).flatMap(turnsOf);
    nodes = [{ id: `span:${head[0].id}`, unit: "span", turns: head, label: label("span", head[0].at, head[head.length - 1].at, now, false) }, ...nodes.slice(nodes.length - room + 1)];
  }
  // The month where the scale changes to weeks holds only its first days: say so.
  nodes.forEach((n, i) => {
    const next = nodes[i + 1];
    if (!next || !isGroup(n) || n.unit !== "month") return;
    if (startOf(turnsOf(next)[0].at, "month").getTime() === startOf(n.turns[0].at, "month").getTime()) n.label = `Principios de ${month.format(n.turns[0].at)}`;
  });
  return [...nodes, ...recent];
}

const FINER: Record<Unit, Unit[]> = { span: ["year", "month", "week", "day", "hour"], year: ["month", "week", "day", "hour"], month: ["week", "day", "hour"], week: ["day", "hour"], day: ["hour"], hour: [] };

// childrenOf opens a group: its turns when they are few, else the first
// smaller unit that splits them.
export function childrenOf(g: TurnGroup, now = new Date()): IndexNode[] {
  if (g.turns.length <= INSIDE) return g.turns;
  for (const unit of FINER[g.unit]) {
    const nodes = group(g.turns, () => unit, now, g.unit === "day");
    if (nodes.length > 1) return nodes;
  }
  return g.turns;
}
