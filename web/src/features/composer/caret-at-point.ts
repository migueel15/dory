import type { TokenRange } from "./token-text";

const MIRROR_PROPS = [
  "boxSizing",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontVariant",
  "letterSpacing",
  "lineHeight",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "textIndent",
  "textTransform",
  "wordSpacing",
  "tabSize",
] as const;

// caretOffsetAtPoint finds the character offset in a textarea under (clientX, clientY)
// using a temporary transparent mirror and the browser's caret-from-point API.
export function caretOffsetAtPoint(
  textarea: HTMLTextAreaElement,
  clientX: number,
  clientY: number,
  ranges: TokenRange[] = [],
): number {
  const value = textarea.value;
  if (!value) return 0;

  const rect = textarea.getBoundingClientRect();
  const x = Math.min(Math.max(clientX, rect.left + 1), rect.right - 1);
  const y = Math.min(Math.max(clientY, rect.top + 1), rect.bottom - 1);

  const style = getComputedStyle(textarea);
  const mirror = document.createElement("div");
  for (const prop of MIRROR_PROPS) {
    mirror.style[prop] = style[prop];
  }
  Object.assign(mirror.style, {
    position: "fixed",
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    overflow: "hidden",
    whiteSpace: "pre-wrap",
    wordWrap: "break-word",
    overflowWrap: "break-word",
    opacity: "0",
    zIndex: "2147483647",
    pointerEvents: "auto",
  });
  const textNode = document.createTextNode(value + "\u200b");
  mirror.appendChild(textNode);
  document.body.appendChild(mirror);
  mirror.scrollTop = textarea.scrollTop;
  mirror.scrollLeft = textarea.scrollLeft;

  let offset = value.length;
  try {
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    if (doc.caretPositionFromPoint) {
      const pos = doc.caretPositionFromPoint(x, y);
      if (pos && pos.offsetNode === textNode) offset = Math.min(pos.offset, value.length);
    } else if (doc.caretRangeFromPoint) {
      const range = doc.caretRangeFromPoint(x, y);
      if (range && range.startContainer === textNode) offset = Math.min(range.startOffset, value.length);
    }
  } finally {
    mirror.remove();
  }

  // Never drop inside an existing token: snap to its nearest edge.
  for (const r of ranges) {
    if (offset > r.start && offset < r.end) {
      offset = offset - r.start < r.end - offset ? r.start : r.end;
      break;
    }
  }
  return offset;
}
