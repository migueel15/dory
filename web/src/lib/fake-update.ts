// A pretend update to see the whole flow while developing. "Simular
// actualización" in the command palette starts it. While it is on, nothing
// reaches the real update routes: api/mesh.ts asks here first. Production
// builds leave this file out.
import type { NodeUpdate, ReleaseInfo, Step, UpdateStatus } from "../api/types.gen";

const CURRENT = "a74a07b", LATEST = "40094c6";
const release: ReleaseInfo = {
  tag: "nightly-2064", title: "Nightly 2064 · 2027-01-01", url: "https://github.com/migueel15/dory/releases",
  notes: [
    { kind: "feat", scope: "web", text: "Rediseñar el panel de comandos y buscar en todo Dory" },
    { kind: "feat", scope: "threads", text: "Arrancar hilos y subagentes sin esperar al nombre de la rama" },
    { kind: "perf", scope: "github", text: "Buscar en paralelo y con menos peticiones" },
    { kind: "fix", scope: "web", text: "Confirmar antes de continuar tras cambiar de modelo en el límite de uso" },
    { kind: "feat", scope: "web", text: "Rediseñar los indicadores de CI y los estados de las pull requests" },
    { text: "Redistribuir la interfaz y renovar la paleta" },
    { kind: "fix", scope: "dory-dev", text: "Decodificar las respuestas troceadas en el escritorio" },
  ],
};
// Each step with the second it ends at and the percentage it leaves.
const STEPS: [id: string, label: string, until: number, percent: number][] = [
  ["check", "Comprobando actualización", 1.5, 5], ["download", "Descargando actualización", 9, 75], ["stage", "Preparando archivos", 11, 82],
  ["verify", "Verificando paquete", 13.5, 95], ["restart", "Reiniciando Dory", 17, 100],
];
const SIZE = 148.6;

let on = false;
// When each node started; the others wait for the user.
const started = new Map<string, number>();

export const fakeUpdateOn = () => on;
export function startFakeUpdate() { on = true; started.clear(); }

function status(node: string, name: string): UpdateStatus {
  const base: UpdateStatus = { channel: "nightly", current: CURRENT, latest: LATEST, available: true, desktop: false, active_turns: 0, state: "idle", release, providers: [] };
  const from = started.get(node);
  if (from === undefined) return base;
  // The second node goes a little slower, as they never end at once.
  const t = (Date.now() - from) / 1000 / (name === PEER.name ? 1.15 : 1);
  const at = STEPS.findIndex(([, , until]) => t < until);
  if (at < 0) return { ...base, current: LATEST, available: false, release: null };
  const [id, , until, percent] = STEPS[at];
  const [begin, before] = at ? [STEPS[at - 1][2], STEPS[at - 1][3]] : [0, 0];
  const part = (t - begin) / (until - begin);
  const detail = id === "download" ? `${(SIZE * part).toFixed(1)} / ${SIZE} MB · ${Math.round(part * 100)}%` : id === "restart" ? "Aplicando cambios…" : undefined;
  const steps: Step[] = STEPS.map(([step, label], i) => ({ id: step, label, status: i < at ? "done" : i === at ? "active" : "pending", ...(i === at && detail ? { detail } : {}) }));
  return { ...base, state: "updating", progress: { percent: Math.round(before + (percent - before) * part), steps } };
}

const PEER = { node: "fake-peer", name: "portátil (simulado)" };

// fakeUpdates puts the pretend state on this node and on one that does not exist.
export const fakeUpdates = (real: NodeUpdate[]): NodeUpdate[] =>
  [...real.slice(0, 1), PEER].map((n) => ({ node: n.node, name: n.name, status: status(n.node, n.name) }));
export function runFakeUpdate(nodes: NodeUpdate[], node?: string) {
  const local = nodes[0]?.node;
  for (const n of [local, PEER.node]) if (n && !started.has(n) && (!node || node === n || (node === "local" && n === local))) started.set(n, Date.now());
}
