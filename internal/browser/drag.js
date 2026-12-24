// The browser paints the image of a native drag outside the page, where no
// capture sees it. This draws the same image in the page, under the agent's
// cursor, from the next dragstart until __doryDrag.end().
(() => {
  window.__doryDrag?.end();
  let host = null, dx = 0, dy = 0;

  // Computed styles keep the look away from the ancestors and class rules.
  const copy = (el) => {
    if (el instanceof HTMLCanvasElement) {
      const c = el.cloneNode();
      c.getContext("2d")?.drawImage(el, 0, 0);
      return c;
    }
    const clone = el.cloneNode(true);
    if (!el.isConnected) return clone;
    const from = [el, ...el.querySelectorAll("*")], to = [clone, ...clone.querySelectorAll("*")];
    if (from.length > 400) return clone;
    from.forEach((node, i) => {
      const style = getComputedStyle(node);
      for (const name of style) to[i].style.setProperty(name, style.getPropertyValue(name));
      to[i].style.transition = to[i].style.animation = "none";
      // The copied value would catch the drop meant for what is below.
      to[i].style.pointerEvents = "none";
    });
    return clone;
  };

  const show = (el, x, y) => {
    const rect = el.getBoundingClientRect();
    const image = copy(el);
    Object.assign(image.style, { position: "static", margin: "0", transform: "none", opacity: "1", visibility: "visible" });
    if (rect.width) Object.assign(image.style, { boxSizing: "border-box", width: rect.width + "px", height: rect.height + "px" });
    host = document.createElement("div");
    host.id = "__dory_drag_image";
    host.style.cssText = "position:fixed;left:0;top:0;z-index:2147483646;pointer-events:none;opacity:.8;filter:drop-shadow(0 6px 12px rgba(0,0,0,.25));will-change:transform";
    // A shadow root keeps the copy out of the page's selectors.
    host.attachShadow({ mode: "open" }).append(image);
    dx = x;
    dy = y;
  };

  const move = (x, y) => { if (host) host.style.transform = `translate(${x - dx}px, ${y - dy}px)`; };

  const start = (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el || !e.dataTransfer) return;
    const rect = el.getBoundingClientRect();
    show(el, e.clientX - rect.left, e.clientY - rect.top);
    move(e.clientX, e.clientY);
    const transfer = e.dataTransfer, original = transfer.setDragImage;
    transfer.setDragImage = (image, x, y) => {
      original.call(transfer, image, x, y);
      show(image, x, y);
      move(e.clientX, e.clientY);
    };
    // Changing the page during dragstart can make Chromium cancel the drag.
    setTimeout(() => {
      if (e.defaultPrevented) end();
      else if (host) document.documentElement.append(host);
    });
  };

  const end = () => {
    window.removeEventListener("dragstart", start, true);
    host?.remove();
    host = null;
  };

  window.addEventListener("dragstart", start, { capture: true, once: true });
  window.__doryDrag = { move, end };
})()
