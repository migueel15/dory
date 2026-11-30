import type { Icon } from "@phosphor-icons/react";

type Icons = Record<string, Icon>;
let icons: Icons | undefined;
let loading: Promise<Icons> | undefined;

export const loadedPhosphor = () => icons;
// loadPhosphor fetches the whole icon set, which stays out of the main bundle.
export const loadPhosphor = () => (loading ??= import("./phosphor-all").then((m) => (icons = m.icons), (e) => { loading = undefined; throw e; }));
