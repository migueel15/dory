import { createContext, useContext } from "react";

// On phones the panel has a single row, with the switcher in the middle. The
// artifact in front puts there its way back (start) and its menu (end), instead
// of a second row of its own. Elsewhere there is no bar.
export const PanelBar = createContext<{ start: HTMLElement | null; end: HTMLElement | null } | null>(null);

// useFoldedTools tells whether the tools of an artifact go in its menu: in full
// screen and on phones.
export const useFoldedTools = (top?: boolean) => !!useContext(PanelBar) || !!top;
