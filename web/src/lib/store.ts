import { useEffect, useRef } from "react";

// A minimal typed event emitter and store, without dependencies. They replace
// the old event bus on window: every cross-component notification is a
// typed emitter declared here.

export type Emitter<T> = { emit: (payload: T) => void; on: (fn: (payload: T) => void) => () => void };

export function createEmitter<T = void>(): Emitter<T> {
  const listeners = new Set<(payload: T) => void>();
  return {
    emit: (payload) => { for (const fn of [...listeners]) fn(payload); },
    on: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
}

// useEmitter listens to an emitter while the component is mounted, always
// calling the latest handler.
export function useEmitter<T>(emitter: Emitter<T>, handler: (payload: T) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => emitter.on((payload) => latest.current(payload)), [emitter]);
}

export type DeviceEvent = { thread: string; action: "open" | "close"; serial: string; floating?: boolean };

export type TerminalEvent = { thread: string; action: "open" | "close"; terminal: string };

export type ComposerInsertEvent = {
  thread: string;
  text?: string;
  file?: string;
  start?: number;
  end?: number;
  snippet?: string;
  reply?: string;
};

export type SettingsTarget = { section: string; option?: string };

export type PdfGotoEvent = { thread?: string; artifact?: string; page: number };

export type PdfUploadStatus = {
  id: string;
  threadId: string;
  fileName: string;
  phase: "uploading" | "extracting" | "done" | "error";
  pages?: number;
  extractedPages?: number;
  artifactId?: string;
  error?: string;
};

// events are the typed actions of the interface: who emits them and who
// listens is explicit in the imports.
export const events = {
  /** Open the settings modal at a section, pointing at one of its options. */
  openSettings: createEmitter<SettingsTarget>(),
  /** Write in the box of a new thread, which is on screen. */
  newThreadText: createEmitter<string>(),
  /** An agent opened or closed a device of a thread. */
  deviceChanged: createEmitter<DeviceEvent>(),
  /** An agent opened or closed a terminal of a thread. */
  terminalChanged: createEmitter<TerminalEvent>(),
  /** External tool (e.g. Neovim in the terminal) pushed context into a thread's composer. */
  composerInsert: createEmitter<ComposerInsertEvent>(),
  /** An agent asked the desktop app to open the browser of a thread (thread id). */
  browserOpened: createEmitter<{ thread: string; floating?: boolean | null }>(),
  /** Open an artifact in a thread's side panel. */
  artifactOpened: createEmitter<{ thread: string; artifact: string }>(),
  /** Jump the PDF viewer to a 1-based page. */
  pdfGoto: createEmitter<PdfGotoEvent>(),
  /** Show and select elements of an open whiteboard (all of it with no ids); a
   * board that opens later reads it from pendingWhiteboardView. */
  whiteboardView: createEmitter<{ artifact: string; ids: string[] }>(),
  /** A full screen board opened, closed or toggled its comment mode. */
  whiteboardState: createEmitter<{ thread: string; artifact: string; picking: boolean; open: boolean }>(),
  /** The thread's box asks the open board to toggle its comment mode. */
  whiteboardAction: createEmitter<{ artifact: string; action: "comment" }>(),
  /** Trigger a PDF viewer action (zone comment or quick ask) from the composer. */
  pdfAction: createEmitter<{ artifact: string; action: "zone" | "explain" | "summarize-page" | "summarize-doc" }>(),
  /** Live state of an open PDF viewer (current page, visible pages, zone selection mode). */
  pdfState: createEmitter<{ artifact: string; page: number; visiblePages: number[]; zoneMode: boolean }>(),
  /** Progress updates for a PDF being uploaded/processed in a thread. */
  pdfUpload: createEmitter<PdfUploadStatus>(),
  /** Ask a thread's message box to take a text. */
  fillComposer: createEmitter<{ threadId: string; text: string }>(),
  /** The stored state of a thread's side panel changed (storage key). */
  referenceOpened: createEmitter<{ thread: string; path: string; sourceThread?: string }>(),
  panelChanged: createEmitter<string>(),
  /** The turn filter of a thread changed (thread id). */
  turnFilterChanged: createEmitter<string>(),
  commandsOpen: createEmitter(),
  toggleThreadList: createEmitter(),
  fontsChanged: createEmitter(),
  scaleChanged: createEmitter(),
  themeChanged: createEmitter(),
  editorVimChanged: createEmitter(),
  shortcutsChanged: createEmitter(),
  dictationShortcutChanged: createEmitter(),
  dictationModelChanged: createEmitter(),
  dictationActivityChanged: createEmitter(),
};

// pendingWhiteboardView keeps the last view an agent asked for, by artifact,
// until a board shows it: the board may still be loading when it arrives.
export const pendingWhiteboardView = new Map<string, string[]>();

// openBoards is the full screen board of each thread (by thread id), so a box
// that mounts later still finds it.
export const openBoards = new Map<string, { artifact: string; picking: boolean }>();
