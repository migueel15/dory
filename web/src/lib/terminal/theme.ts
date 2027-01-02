import type { ITheme } from "@xterm/xterm";
import { paletteColor } from "../palette";

export const isDark = () => document.documentElement.classList.contains("dark");

const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;

// The colors of the terminal come from index.css and follow the app's theme (the `dark` class on <html>).
export function terminalTheme(): ITheme {
  const background = paletteColor("--dory-visual-page");
  const bright = (name: string) => `bright${name[0].toUpperCase()}${name.slice(1)}`;
  return {
    background, foreground: paletteColor("--dory-visual-text"), cursor: paletteColor("--color-accent-text"), cursorAccent: background,
    selectionBackground: paletteColor("--dory-visual-muted") + "4d",
    ...Object.fromEntries(ANSI.flatMap((name) => [[name, paletteColor(`--dory-ansi-${name}`)], [bright(name), paletteColor(`--dory-ansi-bright-${name}`)]])),
  };
}

import { terminalFontStack } from "../fonts";

export const terminalFont = terminalFontStack;
