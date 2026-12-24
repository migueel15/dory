export const INITIAL_ITEMS = 30;
export const SHORT_THREAD_ITEMS = 60;
export const BATCH_ITEMS = 30;

export type TurnItem = { role?: string } | object;

export function isTurnStart(item: TurnItem): boolean {
  return "role" in item && item.role === "user";
}

// initialStart returns the index of the first item to mount on the first render.
// Short threads mount everything at once. Longer threads mount whole turns from
// the end until at least minItems are included, cutting only at user turns.
export function initialStart(
  items: readonly TurnItem[],
  minItems = INITIAL_ITEMS,
  shortLimit = SHORT_THREAD_ITEMS,
): number {
  if (items.length <= shortLimit) return 0;
  return stepBackStart(items, items.length, minItems);
}

// nextStart returns an earlier start index for the next batch, cutting only at
// turn boundaries, down to 0.
export function nextStart(
  items: readonly TurnItem[],
  currentStart: number,
  batchSize = BATCH_ITEMS,
): number {
  if (currentStart <= 0) return 0;
  return stepBackStart(items, Math.min(currentStart, items.length), batchSize);
}

function stepBackStart(
  items: readonly TurnItem[],
  from: number,
  minCount: number,
): number {
  let i = from - 1;
  while (i > 0) {
    if (isTurnStart(items[i]) && from - i >= minCount) return i;
    i--;
  }
  return 0;
}

// mountedStart is where the mounted items begin. When a revert removed every
// item mounted so far, it starts again from the new end instead of showing none.
export function mountedStart(items: readonly TurnItem[], start: number): number {
  if (start <= 0) return 0;
  return start < items.length ? start : initialStart(items);
}

// computeAnchors assigns "turn:position" anchors across the full item list so
// partially mounted slices keep the exact same anchors as a full mount.
export function computeAnchors(items: readonly TurnItem[]): string[] {
  const out = new Array<string>(items.length);
  let turn = 0;
  let at = 0;
  for (let i = 0; i < items.length; i++) {
    if (isTurnStart(items[i])) {
      turn++;
      at = 0;
    }
    out[i] = `${turn}:${at++}`;
  }
  return out;
}

// wholeShift says how far earlier items of the given height push what was
// already mounted, rounded up to whole device pixels with a padding above
// them (less than one pixel) that replaces the one there was.
export function wholeShift(height: number, padding: number, ratio: number): { pad: number; by: number } {
  const by = Math.ceil((height - padding) * ratio - 0.01) / ratio;
  return { pad: Math.max(0, by + padding - height), by };
}
