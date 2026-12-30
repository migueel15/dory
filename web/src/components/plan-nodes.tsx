import { Node, NodeViewWrapper, ReactNodeViewRenderer, type MarkdownToken, type NodeViewProps } from "@tiptap/react";
import { goToNextCell, isInTable } from "@tiptap/pm/tables";
import { DocumentImage } from "../features/artifacts/document-image";
import { RefImg } from "./refs";

// Reuse the Markdown codec, but resolve relative paths in the thread and
// leave external images under the same download policy as the reader.
function Picture({ node }: NodeViewProps) {
  return <NodeViewWrapper as="span" contentEditable={false}>
    <RefImg src={node.attrs.src} alt={node.attrs.alt} />
  </NodeViewWrapper>;
}
const PlanImage = DocumentImage.extend({
  addNodeView: () => ReactNodeViewRenderer(Picture),
});

// GFM has one line of inline content per cell, with alignment in the divider.
// Keep cells as text blocks so typing edits their contents in place.
const roles: Record<string, string> = { table: "table", planRow: "row", planCell: "cell", planHeader: "header_cell" };
const Table = Node.create({
  name: "table", group: "block", content: "planRow+", isolating: true,
  extendNodeSchema: extension => roles[extension.name] ? { tableRole: roles[extension.name] } : {},
  parseHTML: () => [{ tag: "table" }],
  renderHTML: () => ["table", ["tbody", 0]],
  parseMarkdown(token, helpers) {
    const row = (cells: MarkdownToken[], header: boolean) => helpers.createNode("planRow", {}, cells.map((cell, i) =>
      helpers.createNode(header ? "planHeader" : "planCell", { align: token.align?.[i] ?? null }, helpers.parseInline(cell.tokens ?? []))));
    return helpers.createNode("table", {}, [row(token.header, true), ...token.rows.map((cells: MarkdownToken[]) => row(cells, false))]);
  },
  renderMarkdown(node, helpers) {
    const rows = node.content ?? [];
    const format = (values: string[]) => "| " + values.join(" | ") + " |";
    const lines = rows.map(row => format((row.content ?? []).map(cell =>
      helpers.renderChildren(cell).replace(/\|/g, "\\|").replace(/\r?\n/g, " "))));
    const divider = (rows[0]?.content ?? []).map(cell => {
      const align = cell.attrs?.align;
      return align === "center" ? ":---:" : align === "right" ? "---:" : align === "left" ? ":---" : "---";
    });
    lines.splice(1, 0, format(divider));
    return lines.join("\n");
  },
  addKeyboardShortcuts() {
    const move = (direction: 1 | -1) => goToNextCell(direction)(this.editor.state, this.editor.view.dispatch);
    const enter = (direction: 1 | -1) => {
      if (!isInTable(this.editor.state)) return false;
      move(direction);
      return true;
    };
    return {
      Tab: () => move(1),
      "Shift-Tab": () => move(-1),
      Enter: () => enter(1),
      "Shift-Enter": () => enter(-1),
    };
  },
});

const Row = Node.create({
  name: "planRow", content: "(planHeader | planCell)+",
  parseHTML: () => [{ tag: "tr" }],
  renderHTML: () => ["tr", 0],
});

function cell(name: string, tag: string) {
  return Node.create({
    name, content: "inline*", isolating: true,
    addAttributes: () => ({ align: { default: null } }),
    parseHTML: () => [{ tag }],
    renderHTML: ({ HTMLAttributes }) => [tag, HTMLAttributes, 0],
  });
}

export const planNodes = [PlanImage, Table, Row, cell("planHeader", "th"), cell("planCell", "td")];
