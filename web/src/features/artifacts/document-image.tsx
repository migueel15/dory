import { Node, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { useCallback } from "react";
import { ImageOrigin, RefImg } from "../../components/refs";
import { internalImage } from "../../lib/image-source";

function Picture({ node, editor, updateAttributes }: NodeViewProps) {
  const save = useCallback((src: string) => updateAttributes({ src }), [updateAttributes]);
  return <NodeViewWrapper as="span" contentEditable={false}>
    <ImageOrigin.Provider value={{}}>
      <RefImg src={node.attrs.src} alt={node.attrs.alt} onImport={editor.isEditable ? save : undefined} />
    </ImageOrigin.Provider>
  </NodeViewWrapper>;
}

// Never mount a Markdown URL as a DOM src. Clipboard HTML carries only hashes.
export const DocumentImage = Node.create({
  name: "image", inline: true, group: "inline", atom: true, draggable: true,
  addAttributes: () => ({ src: { default: "" }, alt: { default: "" }, title: { default: "" } }),
  parseHTML: () => [{ tag: "span[data-document-image]", getAttrs: el => {
    const src = el.getAttribute("data-document-image") ?? "";
    return internalImage.test(src) ? { src, alt: el.textContent } : false;
  } }],
  renderHTML: ({ node }) => ["span", { "data-document-image": internalImage.test(node.attrs.src) ? node.attrs.src : "" }, node.attrs.alt || "Imagen"],
  addNodeView: () => ReactNodeViewRenderer(Picture),
  parseMarkdown: (token, helpers) => helpers.createNode("image", {
    src: token.href, alt: token.text ?? "", title: token.title ?? "",
  }),
  renderMarkdown: node => {
    const { src, alt, title } = node.attrs ?? {};
    const label = String(alt ?? "").replace(/[\\[\]]/g, "\\$&");
    const path = String(src ?? "").replace(/[\s()<>\\]/g, c => c === "(" ? "%28" : c === ")" ? "%29" : encodeURIComponent(c));
    return "![" + label + "](" + path + (title ? ' "' + String(title).replace(/["\\]/g, "\\$&") + '"' : "") + ")";
  },
});
