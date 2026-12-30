import { Switch } from "../../components/ui";
import { HoverCard } from "../../components/tooltip";
import { useRef, useState, type ReactNode } from "react";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { Warning } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { api, type NodeDefaults, type NodeSettings } from "../../api/client";
import { useNodes } from "../composer/launch-picker";
import { qk } from "../../api/queries/keys";
import { normalizeInput, normalizeNodeSettings } from "./input-normalize";

// Per-node settings helper.
//
// Every section of the settings modal receives `{ node: string }`: "all" means
// every node, anything else is a node id ("local" is this one). A section whose
// values live in /nodes/{id}/settings uses this file instead of calling the API:
//
//   export function MySettings({ node }: SectionProps) {
//     const settings = useNodeSettings(node);
//     return (
//       <section>
//         <SettingRow settings={settings} field="agents_use_devices" title="..." help="..." />
//         <ErrorText error={settings.error} />
//       </section>
//     );
//   }
//
// - useNodeSettings(node) loads the settings of every node. The value it shows
//   for a field is the one of the selected node; with "all" it is the first
//   node's, and settings.differs(field) tells whether the nodes disagree.
//   A field is a top-level key ("agents_use_devices") or a path into a nested
//   group (["threads", "default_model"]); get/values/differs compare paths by
//   deep equality, so a group is never compared or shown as a whole by accident.
// - Writing never copies one node's values to the others. Each node gets the
//   change applied on top of ITS OWN current settings:
//     settings.set({ agents_use_devices: true })              // plain patch
//     settings.set((cur) => ({ input: { ...cur.input, x } }))  // from each node's own value
//     settings.setPath(["worktrees", "location"], value)       // deep-merges one nested field
//     settings.setPath(["input", "shortcuts", cmd], chord)
//   Use setPath (or the function form) for any field inside a nested group: a
//   plain patch with a whole group built from get() would overwrite the other
//   sub-fields of that group on every node with the first node's values.
// - SettingRow (`field` is a key or a path) draws a switch row for a boolean field, or whatever `control`
//   returns for other kinds of field, plus the warning icon when nodes differ.
// - NodeDiff is the icon alone, for rows that SettingRow does not fit.
// A difference is a notice, never a conflict: nothing is blocked or merged.
//
// To add a field, add it to api.Settings in Go, regenerate the types and render a SettingRow.

export type SectionProps = { node: string };
export const ALL_NODES = "all";

// A field of NodeSettings: a top-level key or a path into nested groups.
export type SettingField = keyof NodeSettings | readonly string[];
type FieldValue<F> = F extends keyof NodeSettings ? NodeSettings[F] : any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Patch = Partial<NodeSettings> | ((current: NodeSettings) => Partial<NodeSettings>);

const toPath = (field: SettingField): readonly string[] => (typeof field === "string" ? [field] : (field as readonly string[]));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const getIn = (obj: unknown, path: readonly string[]): unknown => path.reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), obj);
// setIn returns a copy of obj with value at path, keeping every sibling key.
const setIn = (obj: unknown, path: readonly string[], value: unknown): unknown => {
  if (path.length === 0) return value;
  const base = isObj(obj) ? obj : {};
  return { ...base, [path[0]]: setIn(base[path[0]], path.slice(1), value) };
};
// stable stringify so key order does not make equal objects look different.
const canon = (v: unknown): string => JSON.stringify(v ?? null, (_, x) => (isObj(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

export type NodeSettingsView = ReturnType<typeof useNodeSettings>;

// applyPatch merges a patch over a node's own settings and normalizes input, so
// a partial patch never publishes shortcuts or dictation missing. A fallback to
// the current input keeps the choices the patch does not mention.
const applyPatch = (current: NodeSettings, patch: Patch): NodeSettings => {
  const partial = typeof patch === "function" ? patch(current) : patch;
  const input = "input" in partial ? (partial.input == null ? current.input : normalizeInput(partial.input, current.input)) : current.input;
  return normalizeNodeSettings({ ...current, ...partial, input } as NodeSettings);
};

export function useNodeSettings(node: string) {
  const qc = useQueryClient();
  const nodes = useNodes();
  const targets = node === ALL_NODES ? nodes : nodes.filter((n) => n.value === node);
  const queries = useQueries({ queries: targets.map((n) => ({ queryKey: qk.nodeSettings(n.value), queryFn: () => api.nodeSettings(n.value).then(normalizeNodeSettings) })) });
  const queueRef = useRef(Promise.resolve());
  const inFlightRef = useRef(0);
  const save = useMutation({
    mutationFn: () => {
      const run = queueRef.current.then(() =>
        Promise.all(targets.map((n) => {
          const current = qc.getQueryData<NodeSettings>(qk.nodeSettings(n.value));
          if (!current) return Promise.resolve();
          return api.setNodeSettings(current, n.value).then((data) => {
            if (inFlightRef.current === 1) qc.setQueryData(qk.nodeSettings(n.value), normalizeNodeSettings(data));
          });
        })),
      );
      queueRef.current = run.then(() => undefined, () => undefined);
      return run;
    },
    // Show the change on every target node at once; queued writes send each
    // update in order so rapid clicks never overwrite one another.
    onMutate: async (patch: Patch) => {
      inFlightRef.current += 1;
      await Promise.all(targets.map((n) => qc.cancelQueries({ queryKey: qk.nodeSettings(n.value) })));
      const previous = targets.map((n) => [n.value, qc.getQueryData<NodeSettings>(qk.nodeSettings(n.value))] as const);
      targets.forEach((n) => {
        const cur = qc.getQueryData<NodeSettings>(qk.nodeSettings(n.value));
        if (cur) qc.setQueryData<NodeSettings>(qk.nodeSettings(n.value), applyPatch(cur, patch));
      });
      return { previous };
    },
    onError: (_error, _patch, context) => {
      if (inFlightRef.current === 1) {
        context?.previous.forEach(([node, data]) => qc.setQueryData(qk.nodeSettings(node), data));
      }
    },
    onSettled: () => {
      inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      if (inFlightRef.current === 0) qc.invalidateQueries({ queryKey: qk.nodeSettings() });
    },
  });
  const loaded = queries.length > 0 && queries.every((q) => q.data);
  // values lists what each target node has for a field (key or path).
  const values = <F extends SettingField>(field: F) => targets.flatMap((n, i) => queries[i].data ? [{ node: n.value, label: n.label, value: getIn(queries[i].data, toPath(field)) as FieldValue<F> }] : []);
  return {
    loaded,
    pending: save.isPending,
    error: queries.find((q) => q.error)?.error ?? save.error,
    values,
    get: <F extends SettingField>(field: F) => values(field)[0]?.value,
    differs: (field: SettingField) => new Set(values(field).map((v) => canon(v.value))).size > 1,
    set: (patch: Patch) => save.mutate(patch),
    setPath: (path: readonly string[], value: unknown) => save.mutate((current) => setIn(current, path, value) as NodeSettings),
  };
}

const show = (v: unknown) => (typeof v === "boolean" ? (v ? "on" : "off") : String(v ?? "—"));

// NodeDiff is the warning icon of a field whose value differs between nodes; on
// hover it shows each node and its value. It renders nothing when they agree.
export function NodeDiff({ settings, field, format = show }: { settings: NodeSettingsView; field: SettingField; format?: (v: unknown) => string }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (!settings.differs(field)) return null;
  const items = settings.values(field).map((v) => ({ label: v.label, text: format(v.value) }));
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

export function SettingRow<K extends SettingField>({ settings, field, title, help, control }: {
  settings: NodeSettingsView; field: K; title: string; help?: ReactNode;
  control?: (value: FieldValue<K> | undefined, set: (v: FieldValue<K>) => void, disabled: boolean) => ReactNode;
}) {
  const value = settings.get(field);
  const disabled = !settings.loaded;
  const set = (v: FieldValue<K>) => settings.setPath(toPath(field), v);
  return (
    <div className="flex items-start gap-3 text-sm">
      <span className="min-w-0 flex-1"><strong className="block font-medium">{title}</strong>{help && <span className="text-slate-600 dark:text-muted">{help}</span>}</span>
      <NodeDiff settings={settings} field={field} />
      {control ? control(value, set, disabled) : <Switch label={title} checked={!!value} disabled={disabled} onChange={(v) => set(v as FieldValue<K>)} />}
    </div>
  );
}

// useNodeDefault is the placeholder of a text setting: the value the selected
// node uses when the field is empty. With "all" it is the shared value when
// every node agrees, and `fallback` (a machine-independent text) otherwise.
export function useNodeDefault(node: string, pick: (d: NodeDefaults) => string, fallback: string): string {
  const nodes = useNodes();
  const ids = node === ALL_NODES ? nodes.map((n) => n.value) : [node];
  const results = useQueries({ queries: ids.map((id) => ({ queryKey: qk.nodeDefaults(id), queryFn: () => api.nodeDefaults(id), staleTime: 300_000 })) });
  const exact = results.map((r) => (r.data ? pick(r.data) : undefined)).filter((v): v is string => !!v);
  if (!exact.length) return fallback;
  if (exact.every((v) => v === exact[0])) return exact[0];
  // Nodes with different users or homes may still agree relative to their home.
  const tilde = results.map((r) => r.data && tildeOf(pick(r.data), r.data.home));
  return tilde.every((v) => v && v === tilde[0]) ? tilde[0]! : fallback;
}

function tildeOf(path: string, home: string): string {
  return home && (path === home || path.startsWith(home + "/")) ? "~" + path.slice(home.length) : path;
}
