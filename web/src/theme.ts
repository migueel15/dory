import { useEffect, useState } from "react";
import { paletteColor } from "./lib/palette";
import { events } from "./lib/store";
import { storage, storageKeys } from "./lib/storage";

export type Theme = "light" | "dark" | "system";
const KEY = storageKeys.theme;
const media = window.matchMedia("(prefers-color-scheme: dark)");

export const storedTheme = (): Theme => {
  const t = storage.get(KEY);
  return t === "light" || t === "dark" ? t : "system";
};

const isDark = (t: Theme) => t === "dark" || (t === "system" && media.matches);

// The browser paints its own chrome (address bar, status area) with this: the page background.
const themeColor = (dark: boolean) => paletteColor(dark ? "--color-canvas" : "--color-slate-50");

export function applyTheme(t: Theme = storedTheme()) {
  const dark = isDark(t);
  document.documentElement.classList.toggle("dark", dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themeColor(dark));
  // In the Android app the system icons lie over the page: they follow its theme.
  window.DoryAndroid?.pageTheme?.(dark);
}

// setTheme saves the choice of this browser and tells every useTheme.
export function setTheme(t: Theme) {
  if (t === "system") storage.remove(KEY);
  else storage.set(KEY, t);
  applyTheme(t);
  events.themeChanged.emit();
}

// Theme choice persisted in localStorage; "system" tracks the OS preference live.
// Every caller shares it: the header toggle and the settings stay in sync.
export function useTheme() {
  const [theme, setLocal] = useState<Theme>(storedTheme);
  const [dark, setDark] = useState(() => isDark(theme));
  useEffect(() => {
    const sync = () => {
      const t = storedTheme();
      setLocal(t);
      setDark(isDark(t));
      applyTheme(t);
    };
    const off = events.themeChanged.on(sync);
    media.addEventListener("change", sync);
    return () => { off(); media.removeEventListener("change", sync); };
  }, []);
  return [dark, setTheme, theme] as const;
}
