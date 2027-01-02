import { ArrowSquareOut, Copy, DownloadSimple, ShareNetwork } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState, type MouseEvent, type TouchEvent } from "react";
import { createPortal } from "react-dom";
import { canCopyImage, canDownload, canOpenTab, canShare, copyImage, download, inApp, openTab, share, type ShownFile } from "../lib/file-actions";
import { ContextMenu, type ContextAction } from "./context-menu";
import { Icon } from "./icon";

// fileActions are the usual actions of a shown file that this browser can do.
function fileActions(file: ShownFile, run: (work: () => Promise<unknown>, done: string, failed: string) => void): ContextAction[] {
  const icon = "size-4";
  return [
    ...(canCopyImage(file) ? [{ label: "Copiar imagen", icon: <Icon icon={Copy} className={icon} />, run: () => run(() => copyImage(file), inApp() ? "" : "Imagen copiada", "No se pudo copiar la imagen") }] : []),
    ...(canDownload() ? [{ label: "Descargar", icon: <Icon icon={DownloadSimple} className={icon} />, run: () => run(() => download(file), "", "No se pudo descargar") }] : []),
    ...(canShare() ? [{ label: "Compartir", icon: <Icon icon={ShareNetwork} className={icon} />, run: () => run(() => share(file), "", "No se pudo compartir") }] : []),
    ...(canOpenTab(file) ? [{ label: "Abrir en nueva pestaña", icon: <Icon icon={ArrowSquareOut} className={icon} />, run: () => openTab(file) }] : []),
  ];
}

type Opened = { x: number; y: number; within: Element; actions: ContextAction[] };

const HOLD_MS = 450;
const HOLD_SLOP = 10;

// useFileMenu is the menu of a file shown in the page: with the right button
// or, on a touch screen, holding the finger on it. Spread props on what shows
// the file, with the file or null and the actions of its own, which go first,
// and render node beside it. Not every phone tells a long press apart, so it is
// timed here.
export function useFileMenu() {
  const [menu, setMenu] = useState<Opened | null>(null);
  const [said, setSaid] = useState<{ text: string; within: Element } | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const hold = useRef<{ timer: number; x: number; y: number; opened: boolean } | null>(null);
  const letGo = () => { if (hold.current) clearTimeout(hold.current.timer); hold.current = null; };
  useEffect(() => letGo, []);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), 1800);
    return () => clearTimeout(timer);
  }, [said]);
  const open = (target: Element, x: number, y: number, file: ShownFile | null, own: ContextAction[]) => {
    // What is outside an open modal window is behind it and takes no clicks.
    const within = target.closest("dialog[open]") ?? document.body;
    const run = (work: () => Promise<unknown>, done: string, failed: string) =>
      void work().then(() => done, () => failed).then((text) => { if (text) setSaid({ text, within }); });
    const actions = [...own, ...(file ? fileActions(file, run) : [])];
    if (actions.length) setMenu({ x, y, within, actions });
  };
  const props = (file: ShownFile | null, own: ContextAction[] = [], onOpen?: () => void) => ({
    "data-file-menu": "",
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      // The same long press, told by the browser too.
      if (hold.current?.opened) return;
      if (hold.current) { clearTimeout(hold.current.timer); hold.current.opened = true; }
      onOpen?.();
      open(e.currentTarget, e.clientX, e.clientY, file, own);
    },
    onTouchStart: (e: TouchEvent) => {
      letGo();
      if (e.touches.length > 1) return;
      const target = e.currentTarget, { clientX: x, clientY: y } = e.touches[0];
      hold.current = { x, y, opened: false, timer: window.setTimeout(() => {
        if (hold.current) hold.current.opened = true;
        onOpen?.();
        open(target, x, y, file, own);
      }, HOLD_MS) };
    },
    onTouchMove: (e: TouchEvent) => {
      const h = hold.current;
      if (h && !h.opened && Math.hypot(e.touches[0].clientX - h.x, e.touches[0].clientY - h.y) > HOLD_SLOP) letGo();
    },
    // Lifting the finger after the menu opens is not a tap on the file.
    onTouchEnd: (e: TouchEvent) => { if (hold.current?.opened) e.preventDefault(); letGo(); },
    onTouchCancel: letGo,
  });
  const node = <>
    {menu && <ContextMenu x={menu.x} y={menu.y} within={menu.within} actions={menu.actions} label="Acciones del archivo" onClose={close} />}
    {said && createPortal(
      <p role="status" className="popup notif-in pointer-events-none fixed inset-x-0 bottom-[calc(1.5rem_+_var(--safe-bottom))] z-[100] mx-auto w-fit px-3 py-2 text-sm text-slate-900 dark:text-text">{said.text}</p>,
      said.within,
    )}
  </>;
  return { props, node, opened: !!menu };
}
