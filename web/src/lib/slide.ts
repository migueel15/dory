import { useLayoutEffect, useRef } from "react";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

// useSlide moves the parts of a box marked with data-slide from where they
// were to where a new layout leaves them. Call capture just before the change:
// it also sees parts still moving, so reversing midway does not jump.
// Sideways they trail the edge of the sidebar as it opens, each one a little
// later, and go at its pace as it closes, so the edge never cuts them.
export function useSlide<T extends HTMLElement>(open: boolean) {
  const box = useRef<T>(null);
  const before = useRef<Map<Element, DOMRect> | null>(null);
  const running = useRef<Animation[]>([]);
  const parts = () => [...(box.current?.querySelectorAll("[data-slide]") ?? [])];
  const capture = () => { before.current = new Map(parts().map((el) => [el, el.getBoundingClientRect()])); };
  useLayoutEffect(() => {
    const from = before.current;
    before.current = null;
    for (const animation of running.current) animation.cancel();
    running.current = [];
    if (!from || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    parts().forEach((el, i) => {
      const a = from.get(el), b = el.getBoundingClientRect();
      if (!a?.width || !b.width) return;
      const move = (axis: "X" | "Y", distance: number, duration: number) => {
        if (Math.abs(distance) < 0.5) return;
        running.current.push(el.animate(
          [{ transform: `translate${axis}(${distance}px)` }, { transform: `translate${axis}(0)` }],
          { duration, easing: EASE, composite: "add" },
        ));
      };
      move("X", a.left - b.left, open ? 320 + 30 * i : 260);
      move("Y", a.top - b.top, open ? 300 : 360);
    });
  }, [open]);
  return { box, capture };
}
