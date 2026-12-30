import { Check, ClipboardText, Copy, File, FileCode, FileImage, FilePlus, Folder, FolderOpen, FolderPlus, PencilSimple, Plus, Scissors, Trash, UploadSimple, X } from "@phosphor-icons/react";
import { Icon } from "../components/icon";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSearch } from "@tanstack/react-router";
import { type Skill, type SkillConflict, type SkillState } from "../api/client";
import { useMesh, useNode } from "../api/queries/hooks";
import { qk } from "../api/queries/keys";
import { useArchiveSkill, useForkSkill, useResolveSkill, useSaveSkill, useSetSkillEnabled, useSkillConflicts, useSkillStates, useSkills } from "../api/queries/skills";
import { askConfirm } from "../components/confirm";
import { Badge, Button, ErrorText, FilterBar, iconButton, Input, Label, Modal, Notice, optionSelected, SearchInput, Segmented, SettingGroup, StatusPill, Switch, type Tone } from "../components/ui";
import { DictationField } from "../features/composer/dictation-field";
import { useDictationInProgress } from "../features/composer/local-dictation";

const STATE: Record<SkillState["status"], [string, Tone]> = {
  synced: ["sincronizada", "green"], pending: ["pendiente", "amber"], error: ["error", "red"], conflict: ["conflicto", "red"], removed: ["no instalada", "slate"],
};

const BINARY_PREFIX = "base64:";
const IGNORED_SEGMENTS = new Set([".git", "node_modules", "__pycache__", ".DS_Store"]);

const IMAGE_MIMES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml",
};

function fileExt(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
}

function isBinaryStored(value: string): boolean {
  return value.startsWith(BINARY_PREFIX);
}

function decodedByteLength(value: string): number {
  if (!isBinaryStored(value)) return new TextEncoder().encode(value).length;
  const b64 = value.slice(BINARY_PREFIX.length);
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function isExecutableFile(path: string, content: string): boolean {
  if (path.startsWith("scripts/")) return true;
  return !isBinaryStored(content) && content.startsWith("#!");
}

function imageDataUrl(path: string, content: string): string | undefined {
  const mime = IMAGE_MIMES[fileExt(path)];
  if (!mime) return undefined;
  if (isBinaryStored(content)) {
    return `data:${mime};base64,${content.slice(BINARY_PREFIX.length)}`;
  }
  if (mime === "image/svg+xml") {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`;
  }
  return undefined;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function encodeBrowserFile(file: globalThis.File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const hasNull = buf.includes(0);
  if (!hasNull) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buf);
    } catch {
      // Invalid UTF-8 -> binary
    }
  }
  return BINARY_PREFIX + toBase64(buf);
}

function parseSkillMarkdown(raw: string): { name?: string; description?: string; body_md: string } {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.trimStart().startsWith("---")) {
    return { body_md: normalized.trim() };
  }
  const withoutOpen = normalized.replace(/^---\n/, "");
  const sep = withoutOpen.indexOf("\n---\n");
  if (sep < 0) {
    return { body_md: normalized.trim() };
  }
  const front = withoutOpen.slice(0, sep);
  const body = withoutOpen.slice(sep + 5).trim();
  let name: string | undefined;
  let description: string | undefined;
  for (const line of front.split("\n")) {
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key === "name") name = val;
    if (key === "description") description = val;
  }
  return { name, description, body_md: body };
}

function slugifyName(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeRelPath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/").trim();
}

async function readFolderSelection(fileList: FileList): Promise<{ name: string; description: string; body_md: string; files: Record<string, string> }> {
  let rootName = "";
  let parsed: { name?: string; description?: string; body_md: string } = { body_md: "" };
  const files: Record<string, string> = {};

  for (const f of Array.from(fileList)) {
    const rawRel = (f as globalThis.File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    const parts = rawRel.replace(/\\/g, "/").split("/").filter(Boolean);
    if (parts.length > 1 && !rootName) {
      rootName = parts[0];
    }
    const relParts = parts.length > 1 ? parts.slice(1) : parts;
    if (relParts.length === 0 || relParts.some((seg) => IGNORED_SEGMENTS.has(seg))) {
      continue;
    }
    const rel = relParts.join("/");
    if (rel === "SKILL.md") {
      parsed = parseSkillMarkdown(await f.text());
    } else {
      files[rel] = await encodeBrowserFile(f);
    }
  }

  return {
    name: parsed.name || slugifyName(rootName),
    description: parsed.description || "",
    body_md: parsed.body_md,
    files,
  };
}

type TreeNode = {
  name: string;
  path: string;
  isDir: boolean;
  children: TreeNode[];
};

function buildFileTree(paths: string[], emptyDirs: string[] = []): TreeNode[] {
  const root: TreeNode[] = [];
  const ensureDir = (dirPath: string) => {
    const parts = dirPath.split("/").filter(Boolean);
    let level = root;
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      let node = level.find((n) => n.name === part && n.isDir);
      if (!node) {
        node = { name: part, path: acc, isDir: true, children: [] };
        level.push(node);
      }
      level = node.children;
    }
  };
  for (const dir of [...emptyDirs].sort()) {
    ensureDir(dir);
  }
  for (const fullPath of [...paths].sort()) {
    const parts = fullPath.split("/");
    let level = root;
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      acc = acc ? `${acc}/${part}` : part;
      const isDir = i < parts.length - 1;
      let node = level.find((n) => n.name === part && n.isDir === isDir);
      if (!node) {
        node = { name: part, path: acc, isDir, children: [] };
        level.push(node);
      }
      level = node.children;
    }
  }
  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
    nodes.forEach((n) => sortNodes(n.children));
  };
  sortNodes(root);
  return root;
}

// Skills is the single catalog of skills with, per node, whether each one is
// installed, pending or in conflict (requirements RF-37 to RF-41).
export function Skills() {
  const skills = useSkills();
  const states = useSkillStates({ refetchInterval: 10_000 });
  const mesh = useMesh();
  const node = useNode();
  const harnesses = (node.data?.providers ?? [])
    .filter((p) => p.id === (p.driver ?? p.id) && p.capabilities.includes("skills"))
    .map((p) => [p.id, p.driver_name || p.name] as const);
  const [editing, setEditing] = useState<Skill | Partial<Skill> | "new">();
  const [conflict, setConflict] = useState<{ skill: Skill; node: string }>();
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"all" | "custom" | "system">("all");
  // A reference to a skill, as in the chat, opens it here.
  const { skill: wanted } = useSearch({ strict: false }) as { skill?: string };
  const opened = useRef<string>(undefined);
  useEffect(() => {
    if (!wanted || opened.current === wanted || !skills.data) return;
    opened.current = wanted;
    setEditing(skills.data.find((s) => s.name === wanted));
  }, [wanted, skills.data]);
  const importDirRef = useRef<HTMLInputElement>(null);
  const nodes = [...(node.data ? [{ id: node.data.node.id, name: node.data.node.name, connected: true }] : []), ...(mesh.data?.peers ?? []).filter((p) => !p.revoked).map((p) => ({ id: p.id, name: p.name, connected: p.connected }))];
  const online = (id: string) => nodes.find((n) => n.id === id)?.connected ?? false;
  const name = (id: string) => nodes.find((n) => n.id === id)?.name ?? id.slice(0, 6);
  const qc = useQueryClient();
  const enable = useSetSkillEnabled({
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.skills() })
  });
  const skillName = (id: string) => skills.data?.find((s) => s.id === id)?.name ?? id;
  // System skills first; each group keeps the catalog order.
  const allSkills = [...(skills.data ?? [])].sort((a, b) => Number(b.source === "system") - Number(a.source === "system"));
  const q = query.trim().toLowerCase();
  const list = allSkills.filter((s) => {
    if (sourceFilter === "system" && s.source !== "system") return false;
    if (sourceFilter === "custom" && s.source === "system") return false;
    if (q && !s.name.toLowerCase().includes(q) && !(s.description ?? "").toLowerCase().includes(q)) return false;
    return true;
  });

  const handleImportFolder = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fl = e.target.files;
    if (!fl || fl.length === 0) return;
    const imported = await readFolderSelection(fl);
    e.target.value = "";
    setEditing({
      name: imported.name,
      description: imported.description,
      body_md: imported.body_md,
      files: imported.files,
      targets: { nodes: [], harnesses: [] },
    });
  };

  return (
    <div className="space-y-4">
      <input
        ref={importDirRef}
        type="file"
        className="hidden"
        multiple
        {...({ webkitdirectory: "" } as Record<string, string>)}
        onChange={handleImportFolder}
      />
      <FilterBar>
        <Segmented
          label="Filtrar skills"
          value={sourceFilter}
          onChange={setSourceFilter}
          options={[
            ["all", "Todas"],
            ["custom", "Propias"],
            ["system", "Sistema"],
          ]}
        />
        <SearchInput
          className="min-w-0 flex-1 basis-40 [&_input]:sm:h-8"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery("")}
          placeholder="Buscar skills…"
          aria-label="Buscar skills"
        />
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <Button variant="ghost" className="flex-1 sm:h-8 sm:flex-none" onClick={() => importDirRef.current?.click()}>
            <Icon icon={FolderPlus} className="size-4" aria-hidden="true" />Importar
          </Button>
          <Button className="flex-1 sm:h-8 sm:flex-none" onClick={() => setEditing("new")}>
            <Icon icon={Plus} className="size-4" aria-hidden="true" />Nueva skill
          </Button>
        </div>
      </FilterBar>
      <ErrorText error={skills.error ?? enable.error} />
      {skills.isPending ? (
        <Notice loading />
      ) : list.length === 0 ? (
        <Notice>{allSkills.length === 0 ? "No hay skills." : "Ninguna skill coincide con el filtro."}</Notice>
      ) : (
        <SettingGroup>
          {list.map((s) => {
            const extraCount = Object.keys(s.files ?? {}).length;
            const skillStates = (states.data ?? []).filter((st) => st.skill_id === s.id && (!s.disabled_at || st.status === "conflict"));
            const targetSummary = `${s.targets.harnesses?.length ? s.targets.harnesses.join(", ") : "todos los agentes"} · ${s.targets.nodes?.length ? s.targets.nodes.map(name).join(", ") : "todos los nodos"}`;
            return (
              <div key={s.id} className={`px-4 py-3 ${s.disabled_at ? "opacity-60" : ""}`}>
                <div className="flex items-start gap-3 sm:items-center">
                  <button
                    type="button"
                    className="block min-h-11 min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-0"
                    onClick={() => setEditing(s)}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-sm font-medium text-slate-900 dark:text-text">{s.name}</span>
                      {s.source === "system" && <Badge>Sistema</Badge>}
                      {s.disabled_at && <StatusPill tone="amber">Desactivada</StatusPill>}
                      <Badge>v{s.version}</Badge>
                      {extraCount > 0 && <Badge>{extraCount} {extraCount === 1 ? "archivo" : "archivos"}</Badge>}
                      {s.forked_from && <span className="text-xs text-slate-500 dark:text-muted">fork de {skillName(s.forked_from)}</span>}
                    </div>
                    {s.description && <p className="mt-0.5 truncate text-sm text-slate-600 dark:text-text-secondary">{s.description}</p>}
                    <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-muted">{targetSummary}</p>
                  </button>
                  <div className="flex shrink-0 items-center pt-1 sm:pt-0">
                    <Switch
                      label={`${s.disabled_at ? "Activar" : "Desactivar"} ${s.name}`}
                      checked={!s.disabled_at}
                      disabled={enable.isPending}
                      onChange={(on) => enable.mutate({ id: s.id, on })}
                    />
                  </div>
                </div>
                {skillStates.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {skillStates.map((st) => {
                      const isOnline = online(st.node_id);
                      const isOutdated = st.status === "synced" && st.version < s.version;
                      const pillTone: Tone = isOutdated ? "amber" : STATE[st.status][1];
                      const pillText = isOutdated ? "pendiente" : STATE[st.status][0];
                      const canResolve = st.status === "conflict" && isOnline;
                      return (
                        <span
                          key={st.node_id}
                          title={isOnline ? st.message || undefined : "Último estado conocido: nodo desconectado"}
                          className={`inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-muted ${isOnline ? "" : "opacity-60"}`}
                        >
                          <span>{name(st.node_id)}</span>
                          {canResolve ? (
                            <button
                              type="button"
                              className="inline-flex min-h-11 items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-0"
                              onClick={() => setConflict({ skill: s, node: st.node_id })}
                            >
                              <StatusPill tone={pillTone}>resolver</StatusPill>
                            </button>
                          ) : (
                            <StatusPill tone={pillTone}>{pillText}</StatusPill>
                          )}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </SettingGroup>
      )}
      {conflict && <ConflictDialog skill={conflict.skill} node={conflict.node} nodeName={name(conflict.node)} harnesses={harnesses} onClose={() => setConflict(undefined)} />}
      {editing && (editing !== "new" && "id" in editing && editing.source === "system"
        ? <SystemSkill skill={editing as Skill} onClose={() => setEditing(undefined)} />
        : <SkillForm skill={editing === "new" ? undefined : editing} nodes={nodes} harnesses={harnesses} onClose={() => setEditing(undefined)} />)}
    </div>
  );
}

function FileTreeView({
  nodes,
  selected,
  cutPath,
  renaming,
  renameValue,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onSelect,
  onStartRename,
  onDelete,
  onCreateInDir,
  onContextMenu,
  readOnly,
  depth = 0,
}: {
  nodes: TreeNode[];
  selected: string;
  cutPath?: string;
  renaming?: string;
  renameValue?: string;
  onRenameChange?: (v: string) => void;
  onRenameCommit?: () => void;
  onRenameCancel?: () => void;
  onSelect: (path: string) => void;
  onStartRename?: (path: string) => void;
  onDelete?: (path: string) => void;
  onCreateInDir?: (dirPath: string) => void;
  onContextMenu?: (e: React.MouseEvent, path: string, isDir: boolean) => void;
  readOnly?: boolean;
  depth?: number;
}) {
  return (
    <div className="space-y-0.5">
      {nodes.map((n) => {
        if (n.isDir) {
          return (
            <div key={n.path}>
              <div
                onDoubleClick={(e) => {
                  if (readOnly || !onCreateInDir) return;
                  e.stopPropagation();
                  onCreateInDir(n.path);
                }}
                onContextMenu={(e) => {
                  if (readOnly || !onContextMenu) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onContextMenu(e, n.path, true);
                }}
                className="flex cursor-default items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 dark:text-muted dark:hover:bg-raised"
                style={{ paddingLeft: `${depth * 12 + 8}px` }}
              >
                <Icon icon={FolderOpen} className="size-3.5 shrink-0" />
                <span className="truncate">{n.name}</span>
              </div>
              <FileTreeView
                nodes={n.children}
                selected={selected}
                cutPath={cutPath}
                renaming={renaming}
                renameValue={renameValue}
                onRenameChange={onRenameChange}
                onRenameCommit={onRenameCommit}
                onRenameCancel={onRenameCancel}
                onSelect={onSelect}
                onStartRename={onStartRename}
                onDelete={onDelete}
                onCreateInDir={onCreateInDir}
                onContextMenu={onContextMenu}
                readOnly={readOnly}
                depth={depth + 1}
              />
            </div>
          );
        }
        const isImg = Boolean(IMAGE_MIMES[fileExt(n.path)]);
        const isScript = n.path.startsWith("scripts/") || /\.(sh|py|js|ts|rb|pl)$/.test(n.path);
        const active = selected === n.path;
        if (!readOnly && renaming === n.path) {
          return (
            <div key={n.path} className="flex items-center gap-1 px-1.5 py-0.5" style={{ paddingLeft: `${depth * 12 + 6}px` }}>
              <input
                autoFocus
                value={renameValue ?? ""}
                onChange={(e) => onRenameChange?.(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.preventDefault(); onRenameCommit?.(); }
                  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onRenameCancel?.(); }
                }}
                className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-xs text-slate-900 outline-none dark:border-accent-border dark:bg-canvas dark:text-text"
              />
              <button type="button" title="Guardar nombre" onClick={onRenameCommit} className="rounded p-0.5 text-success-text hover:bg-success-subtle dark:hover:bg-green-950/60"><Icon icon={Check} className="size-3.5" /></button>
              <button type="button" title="Cancelar" onClick={onRenameCancel} className="rounded p-0.5 text-slate-500 hover:bg-slate-200 dark:text-muted dark:hover:bg-hover"><Icon icon={X} className="size-3.5" /></button>
            </div>
          );
        }
        return (
          <div
            key={n.path}
            onContextMenu={(e) => {
              if (readOnly || !onContextMenu) return;
              e.preventDefault();
              e.stopPropagation();
              onContextMenu(e, n.path, false);
            }}
            className={`group flex items-center gap-1 rounded-md px-2 py-1.5 text-xs transition-colors ${cutPath === n.path ? "opacity-50" : ""} ${active ? "bg-slate-200/90 font-medium text-slate-900 dark:bg-hover dark:text-text" : "text-slate-700 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"}`}
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
          >
            <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 text-left sm:min-h-0" onClick={() => onSelect(n.path)}>
              {isImg ? <Icon icon={FileImage} className="size-3.5 shrink-0 text-slate-500 dark:text-muted" /> : isScript ? <Icon icon={FileCode} className="size-3.5 shrink-0 text-success-text" /> : <Icon icon={File} className="size-3.5 shrink-0 text-slate-500 dark:text-muted" />}
              <span className="truncate font-mono">{n.name}</span>
            </button>
            {!readOnly && onStartRename && onDelete && (
              <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                <button type="button" title="Renombrar" aria-label="Renombrar" className="rounded p-0.5 hover:bg-slate-300/60 dark:hover:bg-border-strong" onClick={() => onStartRename(n.path)}>
                  <Icon icon={PencilSimple} className="size-3" />
                </button>
                <button type="button" title="Eliminar" aria-label="Eliminar" className="rounded p-0.5 text-danger-text hover:bg-danger-subtle dark:hover:bg-red-950/60" onClick={() => onDelete(n.path)}>
                  <Icon icon={Trash} className="size-3" />
                </button>
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

function SkillForm({ skill, nodes, harnesses, onClose }: { skill?: Partial<Skill>; nodes: { id: string; name: string }[]; harnesses: (readonly [string, string])[]; onClose: () => void }) {
  const qc = useQueryClient();
  const dictating = useDictationInProgress();
  const [s, setS] = useState<Partial<Skill>>(() => ({
    ...skill,
    name: skill?.name ?? "",
    description: skill?.description ?? "",
    body_md: skill?.body_md ?? "",
    files: { ...(skill?.files ?? {}) },
    targets: skill?.targets ?? { nodes: [], harnesses: [] },
  }));
  const [selected, setSelected] = useState<string>("SKILL.md");
  const [newPath, setNewPath] = useState<string>("");
  const [addingFile, setAddingFile] = useState(false);
  const [emptyDirs, setEmptyDirs] = useState<string[]>([]);
  const [renaming, setRenaming] = useState<string>();
  const [renameValue, setRenameValue] = useState("");
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState<string>();
  const [clipboard, setClipboard] = useState<{ mode: "copy" | "cut"; path: string; content: string }>();
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; path?: string; isDir?: boolean }>();
  const uploadFilesRef = useRef<HTMLInputElement>(null);
  const uploadFolderRef = useRef<HTMLInputElement>(null);
  const replaceFileRef = useRef<HTMLInputElement>(null);
  const ctxMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (ctxMenuRef.current?.contains(e.target as Node)) return;
      setCtxMenu(undefined);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setCtxMenu(undefined); };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [ctxMenu]);

  const files = s.files ?? {};
  const extraCount = Object.keys(files).length;
  const tree = useMemo(() => buildFileTree(Object.keys(files), emptyDirs), [files, emptyDirs]);

  const toggle = (key: "nodes" | "harnesses", v: string) => {
    const list = s.targets?.[key] ?? [];
    setS({ ...s, targets: { nodes: s.targets?.nodes ?? [], harnesses: s.targets?.harnesses ?? [], [key]: list.includes(v) ? list.filter((x) => x !== v) : [...list, v] } });
  };
  const setAll = (key: "nodes" | "harnesses") => {
    setS({ ...s, targets: { nodes: s.targets?.nodes ?? [], harnesses: s.targets?.harnesses ?? [], [key]: [] } });
  };
  const payload = { ...s, name: slugifyName(s.name ?? "") };
  const save = useSaveSkill(payload, {
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.skills() }); onClose(); }
  });
  const archive = useArchiveSkill(skill?.id, {
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.skills() }); onClose(); }
  });

  const openInlineCreate = (prefix = "") => {
    setFileError(undefined);
    setNewPath(prefix);
    setAddingFile(true);
  };

  const addNewFile = () => {
    setFileError(undefined);
    const trimmed = newPath.trim();
    if (trimmed.endsWith("/")) {
      const dir = normalizeRelPath(trimmed.replace(/\/+$/, ""));
      if (!dir || dir.includes("..")) {
        setFileError("Nombre de carpeta no válido");
        return;
      }
      setEmptyDirs((cur) => (cur.includes(dir) ? cur : [...cur, dir]));
      setNewPath("");
      setAddingFile(false);
      return;
    }
    const clean = normalizeRelPath(trimmed);
    if (!clean || clean === "SKILL.md" || clean.includes("..")) {
      setFileError("Ruta relativa no válida (ej. scripts/check.sh)");
      return;
    }
    if (clean in files) {
      setFileError(`Ya existe ${clean}`);
      return;
    }
    setS((cur) => ({ ...cur, files: { ...(cur.files ?? {}), [clean]: "" } }));
    setSelected(clean);
    setNewPath("");
    setAddingFile(false);
  };

  const startRename = (oldPath: string) => {
    setFileError(undefined);
    setRenaming(oldPath);
    setRenameValue(oldPath);
  };

  const commitRename = () => {
    if (!renaming) return;
    const oldPath = renaming;
    const nextPath = normalizeRelPath(renameValue);
    setRenaming(undefined);
    if (!nextPath || nextPath === oldPath || nextPath === "SKILL.md" || nextPath.includes("..")) return;
    if (nextPath in files) {
      setFileError(`Ya existe ${nextPath}`);
      return;
    }
    setFileError(undefined);
    setS((cur) => {
      const copy = { ...(cur.files ?? {}) };
      copy[nextPath] = copy[oldPath];
      delete copy[oldPath];
      return { ...cur, files: copy };
    });
    if (selected === oldPath) setSelected(nextPath);
  };

  const deleteFile = (targetPath: string) => {
    setS((cur) => {
      const copy = { ...(cur.files ?? {}) };
      delete copy[targetPath];
      return { ...cur, files: copy };
    });
    if (selected === targetPath) setSelected("SKILL.md");
    if (clipboard?.path === targetPath && clipboard.mode === "cut") setClipboard(undefined);
  };

  const deleteDir = (dirPath: string) => {
    const prefix = `${dirPath}/`;
    setS((cur) => {
      const copy = { ...(cur.files ?? {}) };
      for (const k of Object.keys(copy)) {
        if (k.startsWith(prefix)) delete copy[k];
      }
      return { ...cur, files: copy };
    });
    setEmptyDirs((cur) => cur.filter((d) => d !== dirPath && !d.startsWith(prefix)));
    if (selected.startsWith(prefix)) setSelected("SKILL.md");
    if (clipboard?.path.startsWith(prefix) && clipboard.mode === "cut") setClipboard(undefined);
  };

  const copyOrCutFile = (mode: "copy" | "cut", targetPath: string) => {
    if (!(targetPath in files)) return;
    setClipboard({ mode, path: targetPath, content: files[targetPath] });
  };

  const pasteIntoDir = (dir: string) => {
    if (!clipboard) return;
    const baseName = clipboard.path.split("/").pop() || clipboard.path;
    const prefix = dir ? `${dir}/` : "";
    const makeUnique = (candidate: string, existing: Record<string, string>) => {
      if (!(candidate in existing)) return candidate;
      const dot = candidate.lastIndexOf(".");
      const slash = candidate.lastIndexOf("/");
      const hasExt = dot > slash;
      const stem = hasExt ? candidate.slice(0, dot) : candidate;
      const ext = hasExt ? candidate.slice(dot) : "";
      let idx = 1;
      let next = `${stem}-copy${ext}`;
      while (next in existing) {
        idx += 1;
        next = `${stem}-copy-${idx}${ext}`;
      }
      return next;
    };

    let destPath = "";
    setS((cur) => {
      const copy = { ...(cur.files ?? {}) };
      if (clipboard.mode === "cut") {
        delete copy[clipboard.path];
      }
      destPath = makeUnique(`${prefix}${baseName}`, copy);
      copy[destPath] = clipboard.content;
      return { ...cur, files: copy };
    });
    if (destPath) setSelected(destPath);
    if (clipboard.mode === "cut") setClipboard(undefined);
  };

  const ingestFiles = async (list: FileList | globalThis.File[]) => {
    const arr = Array.from(list);
    if (arr.length === 0) return;
    const next = { ...files };
    let lastAdded = selected;
    for (const f of arr) {
      const rel = normalizeRelPath(f.name);
      if (!rel || rel === "SKILL.md" || IGNORED_SEGMENTS.has(rel)) continue;
      next[rel] = await encodeBrowserFile(f);
      lastAdded = rel;
    }
    setS((cur) => ({ ...cur, files: next }));
    setSelected(lastAdded);
  };

  const handleUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) await ingestFiles(e.target.files);
    e.target.value = "";
  };

  const handleUploadFolder = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fl = e.target.files;
    if (!fl || fl.length === 0) return;
    const imported = await readFolderSelection(fl);
    e.target.value = "";
    setS((cur) => ({
      ...cur,
      name: cur.name || imported.name,
      description: cur.description || imported.description,
      body_md: imported.body_md || cur.body_md,
      files: { ...(cur.files ?? {}), ...imported.files },
    }));
  };

  const handleReplaceCurrent = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f || selected === "SKILL.md") return;
    const encoded = await encodeBrowserFile(f);
    e.target.value = "";
    setS((cur) => ({ ...cur, files: { ...(cur.files ?? {}), [selected]: encoded } }));
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files?.length) {
      await ingestFiles(e.dataTransfer.files);
    }
  };

  const currentContent = selected === "SKILL.md" ? "" : (files[selected] ?? "");
  const currentIsBinary = selected !== "SKILL.md" && isBinaryStored(currentContent);
  const currentImgUrl = selected !== "SKILL.md" ? imageDataUrl(selected, currentContent) : undefined;
  const allHarnesses = !(s.targets?.harnesses?.length);
  const allNodes = !(s.targets?.nodes?.length);
  const isGlobal = allHarnesses && allNodes;
  const chip = (active: boolean) =>
    `inline-flex min-h-11 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors sm:min-h-0 ${
      active
        ? `border-transparent ${optionSelected}`
        : "border-slate-300 bg-white font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-border-strong dark:bg-canvas dark:text-text-secondary dark:hover:bg-raised dark:hover:text-text"
    }`;

  return (
    <Modal title={skill?.id ? `Skill ${skill.name}` : "Nueva skill"} onClose={onClose} wide className="lg:!max-w-5xl">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!dictating) save.mutate(); }}>
        <div className="grid overflow-hidden rounded-lg border border-slate-200 dark:border-border md:h-[580px] md:grid-cols-[240px_1fr]">
          {/* Left pane: folder tree */}
          <div
            onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            className={`flex min-h-0 flex-col border-b border-slate-200 bg-slate-50/70 transition-colors dark:border-border dark:bg-canvas/60 md:border-b-0 md:border-r ${dragging ? "ring-2 ring-inset ring-accent" : ""}`}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2 dark:border-border">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-text-secondary">
                <Icon icon={Folder} className="size-3.5" />
                Carpeta
                <span className="rounded-full bg-slate-200/80 px-1.5 py-0.5 text-[0.6875rem] font-medium text-slate-600 dark:bg-raised dark:text-muted">{extraCount + 1}</span>
              </span>
              <div className="flex items-center gap-0.5">
                <button type="button" title="Nuevo archivo" aria-label="Nuevo archivo" onClick={() => setAddingFile((v) => !v)} className={`${iconButton} h-7 min-w-7`}>
                  <Icon icon={FilePlus} className="size-4" />
                </button>
                <button type="button" title="Subir archivos" aria-label="Subir archivos" onClick={() => uploadFilesRef.current?.click()} className={`${iconButton} h-7 min-w-7`}>
                  <Icon icon={UploadSimple} className="size-4" />
                </button>
                <button type="button" title="Importar carpeta" aria-label="Importar carpeta" onClick={() => uploadFolderRef.current?.click()} className={`${iconButton} h-7 min-w-7`}>
                  <Icon icon={FolderPlus} className="size-4" />
                </button>
              </div>
              <input ref={uploadFilesRef} type="file" multiple className="hidden" onChange={handleUploadFiles} />
              <input ref={uploadFolderRef} type="file" multiple className="hidden" {...({ webkitdirectory: "" } as Record<string, string>)} onChange={handleUploadFolder} />
              <input ref={replaceFileRef} type="file" className="hidden" onChange={handleReplaceCurrent} />
            </div>

            {fileError && <p className="border-b border-danger-border bg-danger-subtle px-3 py-1.5 text-xs text-danger-text">{fileError}</p>}

            <div
              className="min-h-0 flex-1 space-y-0.5 overflow-auto p-2"
              onDoubleClick={(e) => {
                if ((e.target as HTMLElement).closest("button, input")) return;
                openInlineCreate();
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setCtxMenu({ x: e.clientX, y: e.clientY, path: "", isDir: true });
              }}
            >
              <button
                type="button"
                className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left font-mono text-xs transition-colors ${selected === "SKILL.md" ? "bg-slate-200/90 font-medium text-slate-900 dark:bg-hover dark:text-text" : "text-slate-700 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"}`}
                onClick={() => setSelected("SKILL.md")}
              >
                <Icon icon={File} className="size-3.5 shrink-0 text-slate-500 dark:text-muted" />
                <span className="truncate">SKILL.md</span>
              </button>
              <FileTreeView
                nodes={tree}
                selected={selected}
                cutPath={clipboard?.mode === "cut" ? clipboard.path : undefined}
                renaming={renaming}
                renameValue={renameValue}
                onRenameChange={setRenameValue}
                onRenameCommit={commitRename}
                onRenameCancel={() => setRenaming(undefined)}
                onSelect={setSelected}
                onStartRename={startRename}
                onDelete={deleteFile}
                onCreateInDir={(dir) => openInlineCreate(`${dir}/`)}
                onContextMenu={(e, path, isDir) => setCtxMenu({ x: e.clientX, y: e.clientY, path, isDir })}
              />
              {addingFile && (
                <div className="flex items-center gap-1.5 rounded-md px-2 py-1">
                  <Icon icon={File} className="size-3.5 shrink-0 text-slate-500 dark:text-muted" />
                  <input
                    autoFocus
                    value={newPath}
                    placeholder="archivo o carpeta/"
                    className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-xs text-slate-900 !outline-none focus:border-slate-500 dark:border-border-strong dark:bg-surface dark:text-text dark:focus:border-muted"
                    onChange={(e) => setNewPath(e.target.value)}
                    onBlur={() => {
                      if (!newPath.trim()) {
                        setAddingFile(false);
                        setFileError(undefined);
                      } else {
                        addNewFile();
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") { e.preventDefault(); addNewFile(); }
                      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setAddingFile(false); setNewPath(""); setFileError(undefined); }
                    }}
                  />
                </div>
              )}
            </div>
          </div>

          {/* Right pane: contextual editor */}
          <div className="flex min-h-0 min-w-0 flex-col overflow-auto bg-white dark:bg-surface">
            {selected === "SKILL.md" ? (
              <div className="flex h-full min-h-0 flex-col gap-3 p-4">
                <div className="grid shrink-0 items-start gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1">
                    <label htmlFor="skill-name-input" className="block text-sm text-slate-600 dark:text-text-secondary">Nombre</label>
                    <Input id="skill-name-input" value={s.name ?? ""} placeholder="Mi skill" onChange={(e) => setS({ ...s, name: e.target.value })} className="block h-10 border-slate-200 py-2 dark:border-border dark:bg-canvas" />
                  </div>
                  <DictationField label="Descripción" rows={1} value={s.description ?? ""} onValue={(description) => setS((current) => ({ ...current, description }))} className="h-10 resize-none border-slate-200 py-2 dark:border-border dark:bg-canvas" />
                </div>
                <div className="flex min-h-0 flex-1 flex-col [&_[data-dictation-panel]]:flex [&_[data-dictation-panel]]:min-h-0 [&_[data-dictation-panel]]:flex-1 [&_[data-dictation-panel]]:flex-col [&_.relative]:flex-1">
                  <DictationField label="Instrucciones (SKILL.md)" value={s.body_md ?? ""} onValue={(body_md) => setS((current) => ({ ...current, body_md }))} className="h-full min-h-0 resize-none border-slate-200 font-mono !text-xs dark:border-border dark:bg-canvas" />
                </div>

                <div className="shrink-0 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm text-slate-600 dark:text-text-secondary">Alcance de instalación</span>
                    {isGlobal ? (
                      <StatusPill tone="green">Global</StatusPill>
                    ) : (
                      <StatusPill tone="slate">Personalizado</StatusPill>
                    )}
                  </div>
                  <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 dark:border-border dark:bg-canvas/50 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-slate-700 dark:text-text-secondary">Agentes</div>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" onClick={() => setAll("harnesses")} className={chip(allHarnesses)}>
                          Todos
                        </button>
                        {harnesses.map(([id, label]) => {
                          const active = !!s.targets?.harnesses?.includes(id);
                          return (
                            <button key={id} type="button" onClick={() => toggle("harnesses", id)} className={chip(active)}>
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-slate-700 dark:text-text-secondary">Nodos</div>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" onClick={() => setAll("nodes")} className={chip(allNodes)}>
                          Todos
                        </button>
                        {nodes.map((n) => {
                          const active = !!s.targets?.nodes?.includes(n.id);
                          return (
                            <button key={n.id} type="button" onClick={() => toggle("nodes", n.id)} className={chip(active)}>
                              {n.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex h-full flex-col">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-border">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-mono text-xs font-semibold text-slate-900 dark:text-text">{selected}</span>
                    {isExecutableFile(selected, currentContent) && <StatusPill tone="green">ejecutable (0755)</StatusPill>}
                    <span className="text-xs text-slate-500 dark:text-muted">{formatBytes(decodedByteLength(currentContent))}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button type="button" variant="ghost" className="px-2 py-1 text-xs sm:h-7" onClick={() => replaceFileRef.current?.click()}>Reemplazar</Button>
                    <Button type="button" variant="ghost" className="px-2 py-1 text-xs sm:h-7" onClick={() => startRename(selected)}>Renombrar</Button>
                    <Button type="button" variant="danger" className="px-2 py-1 text-xs sm:h-7" onClick={() => deleteFile(selected)}>Eliminar</Button>
                  </div>
                </div>
                <div className="flex min-h-0 flex-1 flex-col p-4">
                  {currentImgUrl ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-6 dark:border-border dark:bg-canvas">
                      <img src={currentImgUrl} alt={selected} className="max-h-96 max-w-full rounded object-contain" />
                    </div>
                  ) : currentIsBinary ? (
                    <div className="flex flex-1 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 p-8 text-center text-sm text-slate-600 dark:border-border dark:bg-canvas dark:text-muted">
                      <p className="font-medium text-slate-900 dark:text-text">Archivo binario ({formatBytes(decodedByteLength(currentContent))})</p>
                    </div>
                  ) : (
                    <textarea
                      value={currentContent}
                      onChange={(e) => setS((cur) => ({ ...cur, files: { ...(cur.files ?? {}), [selected]: e.target.value } }))}
                      className="h-full min-h-0 w-full flex-1 resize-none rounded-md border border-slate-200 bg-white p-3 font-mono text-xs text-slate-900 !outline-none transition-colors focus:border-slate-400 dark:border-border dark:bg-canvas dark:text-text dark:focus:border-border-strong"
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <ErrorText error={save.error ?? archive.error} />
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3 dark:border-border">
          <span className="text-xs text-slate-500 dark:text-muted">
            {extraCount === 0 ? "Solo SKILL.md" : `SKILL.md + ${extraCount} ${extraCount === 1 ? "archivo" : "archivos"}`}
          </span>
          <div className="ml-auto flex items-center gap-2">
            {skill?.id && (
              <Button type="button" variant="danger" onClick={() => askConfirm("¿Archivar la skill? Se desinstala de todos los nodos.", "Archivar").then((ok) => ok && archive.mutate())}>
                Archivar
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
            <Button disabled={dictating || !payload.name || save.isPending}>Guardar</Button>
          </div>
        </div>
      </form>
      {ctxMenu && createPortal(
        <div
          ref={ctxMenuRef}
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          className="fixed z-50 min-w-40 rounded-lg border border-slate-200 bg-white py-1 text-xs shadow-lg dark:border-border dark:bg-surface"
          onClick={(e) => e.stopPropagation()}
        >
          {ctxMenu.isDir ? (
            <>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-text dark:hover:bg-hover"
                onClick={() => { openInlineCreate(ctxMenu.path ? `${ctxMenu.path}/` : ""); setCtxMenu(undefined); }}
              >
                <Icon icon={FilePlus} className="size-3.5" /> Nuevo archivo
              </button>
              <button
                type="button"
                disabled={!clipboard}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:text-text dark:hover:bg-hover"
                onClick={() => { pasteIntoDir(ctxMenu.path ?? ""); setCtxMenu(undefined); }}
              >
                <Icon icon={ClipboardText} className="size-3.5" /> Pegar
              </button>
              {ctxMenu.path && (
                <>
                  <div className="my-1 border-t border-slate-200 dark:border-border-strong" />
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-danger-text hover:bg-danger-subtle dark:hover:bg-red-950/50"
                    onClick={() => { deleteDir(ctxMenu.path!); setCtxMenu(undefined); }}
                  >
                    <Icon icon={Trash} className="size-3.5" /> Eliminar carpeta
                  </button>
                </>
              )}
            </>
          ) : ctxMenu.path ? (
            <>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-text dark:hover:bg-hover"
                onClick={() => { copyOrCutFile("copy", ctxMenu.path!); setCtxMenu(undefined); }}
              >
                <Icon icon={Copy} className="size-3.5" /> Copiar
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-text dark:hover:bg-hover"
                onClick={() => { copyOrCutFile("cut", ctxMenu.path!); setCtxMenu(undefined); }}
              >
                <Icon icon={Scissors} className="size-3.5" /> Cortar
              </button>
              <button
                type="button"
                disabled={!clipboard}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:text-text dark:hover:bg-hover"
                onClick={() => {
                  const idx = ctxMenu.path!.lastIndexOf("/");
                  pasteIntoDir(idx >= 0 ? ctxMenu.path!.slice(0, idx) : "");
                  setCtxMenu(undefined);
                }}
              >
                <Icon icon={ClipboardText} className="size-3.5" /> Pegar
              </button>
              <div className="my-1 border-t border-slate-200 dark:border-border-strong" />
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-slate-700 hover:bg-slate-100 dark:text-text dark:hover:bg-hover"
                onClick={() => { startRename(ctxMenu.path!); setCtxMenu(undefined); }}
              >
                <Icon icon={PencilSimple} className="size-3.5" /> Renombrar
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-danger-text hover:bg-danger-subtle dark:hover:bg-red-950/50"
                onClick={() => { deleteFile(ctxMenu.path!); setCtxMenu(undefined); }}
              >
                <Icon icon={Trash} className="size-3.5" /> Eliminar
              </button>
            </>
          ) : null}
        </div>,
        document.body
      )}
    </Modal>
  );
}

// SystemSkill shows a skill Dory ships. It cannot be edited: a fork makes an
// editable copy and turns the original off on every node.
function SystemSkill({ skill, onClose }: { skill: Skill; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(`${skill.name}-custom`);
  const [selected, setSelected] = useState("SKILL.md");
  const files = skill.files ?? {};
  const hasFiles = Object.keys(files).length > 0;
  const tree = useMemo(() => buildFileTree(Object.keys(files)), [files]);
  const fork = useForkSkill(skill.id, name, {
    onSuccess: () => { qc.invalidateQueries({ queryKey: qk.skills() }); onClose(); }
  });
  const currentContent = selected === "SKILL.md" ? skill.body_md : (files[selected] ?? "");
  const currentImgUrl = selected !== "SKILL.md" ? imageDataUrl(selected, currentContent) : undefined;
  return (
    <Modal title={`Skill ${skill.name}`} onClose={onClose} wide>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge>Sistema</Badge>
          <Badge>v{skill.version}</Badge>
        </div>
        <p className="text-sm text-slate-600 dark:text-muted">Solo lectura. Crea un fork para editarla; la original se desactiva mientras el fork esté activo.</p>
        {skill.description && <p className="text-sm text-slate-900 dark:text-text">{skill.description}</p>}
        <div className={hasFiles ? "grid gap-3 md:grid-cols-[200px_1fr]" : undefined}>
          {hasFiles && (
            <div className="max-h-96 space-y-0.5 overflow-auto rounded-lg border border-slate-200 bg-slate-50/60 p-2 dark:border-border dark:bg-canvas">
              <button
                type="button"
                className={`flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 py-1 text-left font-mono text-xs sm:min-h-0 ${selected === "SKILL.md" ? "bg-slate-200 font-medium text-slate-900 dark:bg-hover dark:text-text" : "text-slate-700 hover:bg-slate-100 dark:text-text-secondary dark:hover:bg-raised"}`}
                onClick={() => setSelected("SKILL.md")}
              >
                <Icon icon={File} className="size-3.5 shrink-0 text-slate-500 dark:text-muted" />
                SKILL.md
              </button>
              <FileTreeView nodes={tree} selected={selected} onSelect={setSelected} readOnly />
            </div>
          )}
          <div className="min-w-0">
            {currentImgUrl ? (
              <div className="flex justify-center rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-border dark:bg-canvas">
                <img src={currentImgUrl} alt={selected} className="max-h-80 max-w-full rounded object-contain" />
              </div>
            ) : selected !== "SKILL.md" && isBinaryStored(currentContent) ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600 dark:border-border dark:bg-canvas dark:text-muted">
                Archivo binario ({formatBytes(decodedByteLength(currentContent))})
              </div>
            ) : (
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-900 dark:border-border dark:bg-canvas dark:text-text">{currentContent}</pre>
            )}
          </div>
        </div>
        <ErrorText error={fork.error} />
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); fork.mutate(); }}>
          <Label text="Nombre del fork"><Input value={name} onChange={(e) => setName(e.target.value)} className="font-mono" /></Label>
          <Button disabled={!name || fork.isPending}>Hacer fork</Button>
        </form>
      </div>
    </Modal>
  );
}

const KIND: Record<SkillConflict["kind"], string> = {
  link: "la carpeta es un enlace a otro sitio",
  foreign: "Dory no escribió estos ficheros",
  edited: "se editó a mano después de instalarla",
};

// ConflictDialog settles the copies of a skill that block its install on one
// node: keep the catalog version, or take the node's copy into the catalog.
// Either way the node's copies go to a backup folder first.
function ConflictDialog({ skill, node, nodeName, harnesses, onClose }: { skill: Skill; node: string; nodeName: string; harnesses: (readonly [string, string])[]; onClose: () => void }) {
  const qc = useQueryClient();
  const conflicts = useSkillConflicts(node, skill.id);
  const [done, setDone] = useState<string>();
  const resolve = useResolveSkill(node, skill.id, {
    onSuccess: (r) => { setDone(r.backup); qc.invalidateQueries({ queryKey: qk.skills() }); }
  });
  const system = skill.source === "system";
  const label = (h: string) => harnesses.find(([id]) => id === h)?.[1] ?? h;
  return (
    <Modal title={`Conflicto de ${skill.name} en ${nodeName}`} onClose={onClose} wide>
      <div className="space-y-3 text-sm">
        {done ? (
          <>
            <p>Resuelto. Las copias anteriores del nodo están en <span className="font-mono text-xs">{done}</span>.</p>
            <Button type="button" onClick={onClose}>Cerrar</Button>
          </>
        ) : (
          <>
            <p className="text-slate-600 dark:text-muted">Hay una copia previa en el nodo. Elige qué versión conservar; la anterior se guarda en copia de seguridad.</p>
            <ErrorText error={conflicts.error ?? resolve.error} />
            {(conflicts.data ?? []).map((c) => (
              <div key={c.harness} className="space-y-2 rounded-lg border border-slate-200 p-3 dark:border-border">
                <div><span className="font-medium">{label(c.harness)}</span> · {KIND[c.kind]}</div>
                <div className="break-all font-mono text-xs text-slate-500 dark:text-muted">{c.path}</div>
                {c.skill_md && <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono text-xs">{c.skill_md}</pre>}
                {c.orphan && <p className="text-xs text-slate-500 dark:text-muted">Esta skill ya no debe estar en el nodo (está desactivada o el nodo no es su destino), pero su copia se editó a mano.</p>}
                {c.skill_md && !c.orphan && <Button type="button" variant="ghost" disabled={resolve.isPending} onClick={() => askConfirm(system ? "Se crea un fork con esta versión y la skill del sistema se desactiva en toda la malla." : "Esta versión sustituye a la del catálogo en toda la malla.", "Quedarme con esta", false).then((ok) => ok && resolve.mutate({ action: "adopt", harness: c.harness }))}>{system ? "Hacer fork con esta versión" : "Quedarme con esta versión"}</Button>}
              </div>
            ))}
            {conflicts.isSuccess && conflicts.data.length === 0 && <p>Ya no hay conflictos en este nodo.</p>}
            {!!conflicts.data?.length && <Button type="button" disabled={resolve.isPending} onClick={() => askConfirm(conflicts.data.every((c) => c.orphan) ? "Las copias del nodo se mueven a una copia de seguridad y la skill deja de estar en el nodo." : "Las copias del nodo se mueven a una copia de seguridad y se instala la versión del catálogo.", conflicts.data.every((c) => c.orphan) ? "Retirar" : "Restaurar").then((ok) => ok && resolve.mutate({ action: "restore" }))}>{conflicts.data.every((c) => c.orphan) ? "Retirar la copia del nodo" : "Restaurar la versión de Dory"}</Button>}
          </>
        )}
      </div>
    </Modal>
  );
}
