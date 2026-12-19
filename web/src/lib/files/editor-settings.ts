import { useEffect, useState } from "react";
import { storage, storageKeys } from "../storage";
import { events } from "../store";

export function isEditorShownInSidebar(): boolean {
  return storage.get(storageKeys.editorShowInSidebar) !== "0";
}

export function setEditorShownInSidebar(shown: boolean) {
  storage.set(storageKeys.editorShowInSidebar, shown ? "1" : "0");
  events.editorSettingsChanged.emit();
}

export function useEditorShowInSidebar(): [boolean, (value: boolean) => void] {
  const [shown, setShown] = useState(isEditorShownInSidebar);
  useEffect(() => {
    const sync = () => setShown(isEditorShownInSidebar());
    const off = events.editorSettingsChanged.on(sync);
    window.addEventListener("storage", sync);
    return () => {
      off();
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [shown, setEditorShownInSidebar];
}

export function isEditorFollowingProject(): boolean {
  return storage.get(storageKeys.editorFollowProject) !== "0";
}

export function setEditorFollowProject(follow: boolean) {
  storage.set(storageKeys.editorFollowProject, follow ? "1" : "0");
  events.editorSettingsChanged.emit();
}

export function useEditorFollowProject(): [boolean, (value: boolean) => void] {
  const [follow, setFollow] = useState(isEditorFollowingProject);
  useEffect(() => {
    const sync = () => setFollow(isEditorFollowingProject());
    const off = events.editorSettingsChanged.on(sync);
    window.addEventListener("storage", sync);
    return () => {
      off();
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [follow, setEditorFollowProject];
}

export const EDITOR_ZOOM_MIN = 80;
export const EDITOR_ZOOM_MAX = 200;
export const EDITOR_ZOOM_DEFAULT = 100;

export function getEditorZoom(): number {
  const raw = Number(storage.get(storageKeys.editorZoom));
  if (!Number.isFinite(raw) || raw <= 0) return EDITOR_ZOOM_DEFAULT;
  return Math.min(EDITOR_ZOOM_MAX, Math.max(EDITOR_ZOOM_MIN, Math.round(raw)));
}

export function setEditorZoom(percent: number) {
  const clamped = Math.min(EDITOR_ZOOM_MAX, Math.max(EDITOR_ZOOM_MIN, Math.round(percent) || EDITOR_ZOOM_DEFAULT));
  storage.set(storageKeys.editorZoom, String(clamped));
  events.editorSettingsChanged.emit();
}

export function useEditorZoom(): [number, (percent: number) => void] {
  const [zoom, setZoom] = useState(getEditorZoom);
  useEffect(() => {
    const sync = () => setZoom(getEditorZoom());
    const off = events.editorSettingsChanged.on(sync);
    window.addEventListener("storage", sync);
    return () => {
      off();
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [zoom, setEditorZoom];
}

export const EDITOR_EXPLORER_ZOOM_MIN = 80;
export const EDITOR_EXPLORER_ZOOM_MAX = 200;
export const EDITOR_EXPLORER_ZOOM_DEFAULT = 100;

// The explorer's base size: the text-xs (0.75rem) its sidebar used to set on
// each element. Scaling it on the sidebar container — where descendants
// inherit it — is the site that wins, like the editor zoom inside the
// CodeMirror theme. Smaller explorer text is written relative to this base
// (em), so the whole explorer grows together.
export const EDITOR_EXPLORER_BASE_REM = 0.75;

export function editorExplorerFontSize(percent: number): string {
  return `calc(${EDITOR_EXPLORER_BASE_REM}rem * ${percent} / 100)`;
}

export function getEditorExplorerZoom(): number {
  const raw = Number(storage.get(storageKeys.editorExplorerZoom));
  if (!Number.isFinite(raw) || raw <= 0) return EDITOR_EXPLORER_ZOOM_DEFAULT;
  return Math.min(EDITOR_EXPLORER_ZOOM_MAX, Math.max(EDITOR_EXPLORER_ZOOM_MIN, Math.round(raw)));
}

export function setEditorExplorerZoom(percent: number) {
  const clamped = Math.min(
    EDITOR_EXPLORER_ZOOM_MAX,
    Math.max(EDITOR_EXPLORER_ZOOM_MIN, Math.round(percent) || EDITOR_EXPLORER_ZOOM_DEFAULT),
  );
  storage.set(storageKeys.editorExplorerZoom, String(clamped));
  events.editorSettingsChanged.emit();
}

export function useEditorExplorerZoom(): [number, (percent: number) => void] {
  const [zoom, setZoom] = useState(getEditorExplorerZoom);
  useEffect(() => {
    const sync = () => setZoom(getEditorExplorerZoom());
    const off = events.editorSettingsChanged.on(sync);
    window.addEventListener("storage", sync);
    return () => {
      off();
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [zoom, setEditorExplorerZoom];
}

export function getEditorProject(): string {
  return storage.get(storageKeys.editorProject) ?? "";
}

export function setEditorProject(id: string) {
  if (id) storage.set(storageKeys.editorProject, id);
  else storage.remove(storageKeys.editorProject);
  events.editorSettingsChanged.emit();
}

export function useEditorProject(): [string, (id: string) => void] {
  const [project, setProject] = useState(getEditorProject);
  useEffect(() => {
    const sync = () => setProject(getEditorProject());
    const off = events.editorSettingsChanged.on(sync);
    window.addEventListener("storage", sync);
    return () => {
      off();
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [project, setEditorProject];
}
