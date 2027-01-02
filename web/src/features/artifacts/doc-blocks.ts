import type { Editor } from "@tiptap/react";
import type { Block } from "../../components/block-selection";

export type DocBlock = Block & { from: number; to: number; level: number };

// The paragraphs, headings, list items and code of the document, in order.
export function docBlocks(editor: Editor): DocBlock[] {
  const out: DocBlock[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock && !(node.isBlock && node.isLeaf)) return true;
    const el = editor.view.nodeDOM(pos);
    const at = out.length;
    if (el instanceof HTMLElement) {
      out.push({ el, start: at, end: at, from: pos, to: pos + node.nodeSize, level: node.type.name === "heading" ? node.attrs.level : 0 });
    }
    return false;
  });
  return out;
}

export const docTexts = (blocks: DocBlock[]) => blocks.map((b) => b.el.textContent ?? "");
