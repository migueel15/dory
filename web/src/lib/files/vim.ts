import { useEffect, useState } from "react";
import { storage, storageKeys } from "../storage";
import { events } from "../store";

export function isEditorVimEnabled(): boolean {
  return storage.get(storageKeys.editorVim) === "1";
}

export function setEditorVimEnabled(enabled: boolean) {
  storage.set(storageKeys.editorVim, enabled ? "1" : "0");
  events.editorVimChanged.emit();
}

export function useEditorVim() {
  const [enabled, setEnabled] = useState(isEditorVimEnabled);
  useEffect(() => {
    const sync = () => setEnabled(isEditorVimEnabled());
    const off = events.editorVimChanged.on(sync);
    window.addEventListener("storage", sync);
    return () => {
      off();
      window.removeEventListener("storage", sync);
    };
  }, []);
  return [enabled, setEditorVimEnabled] as const;
}
