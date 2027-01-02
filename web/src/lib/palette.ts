// The colors of the app live in index.css. Styles read them as variables; this is
// for what cannot (canvas, diagrams, charts, the terminal, SVG images). It gives
// the #rrggbb that a variable of <html> has now, in the current theme.
export function paletteColor(name: `--${string}`): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!value || /^#[0-9a-f]{6}$/i.test(value)) return value;
  // Tailwind's grays are oklch(), which some of those libraries cannot parse.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) return value;
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  return "#" + [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((c) => c.toString(16).padStart(2, "0")).join("");
}

// The speech bubble cursor of the zone comments, with its hotspot at the tail tip.
export const speechCursor = () =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M12 3C7.03 3 3 6.58 3 11c0 1.84.7 3.53 1.88 4.88L3.5 20.5l4.98-1.32A10.1 10.1 0 0 0 12 19c4.97 0 9-3.58 9-8s-4.03-8-9-8Z" fill="${paletteColor("--dory-merged")}" stroke="${paletteColor("--color-white")}" stroke-width="1.75" stroke-linejoin="round"/></svg>`,
  )}") 4 20, crosshair`;
