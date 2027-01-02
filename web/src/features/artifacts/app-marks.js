// Runs inside the preview of an app, which its page cannot reach. It ties a
// zone to the element under it, and tells where the marked zones are on screen
// as the app scrolls, resizes or changes.
(() => {
  if (parent === window) return;
  const scrolls = (el) => el !== document.body && el !== document.documentElement
    && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)
    && /auto|scroll/.test(getComputedStyle(el).overflow);

  // The smallest element that holds the zone. It stays inside its scroller, or
  // the mark would not move with the content.
  function markAt({ x, y, w, h }) {
    const left = x * innerWidth, top = y * innerHeight, width = w * innerWidth, height = h * innerHeight;
    let el = document.elementFromPoint(left + width / 2, top + height / 2);
    if (!el || !document.body.contains(el)) el = document.body;
    // Between two rows of a list that scrolls, the closest one.
    const middle = top + height / 2;
    const away = (row) => { const b = row.getBoundingClientRect(); return Math.max(b.top - middle, middle - b.bottom, 0); };
    while (scrolls(el) && el.children.length) el = [...el.children].reduce((a, b) => (away(b) < away(a) ? b : a));
    const holds = (b) => b.left <= left && b.top <= top && b.right >= left + width && b.bottom >= top + height;
    while (el !== document.body && !scrolls(el.parentElement) && !holds(el.getBoundingClientRect())) el = el.parentElement;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) return null;
    const path = [];
    for (let node = el; node !== document.body; node = node.parentElement) path.unshift([...node.parentElement.children].indexOf(node));
    return { path, rect: { x: (left - box.left) / box.width, y: (top - box.top) / box.height, w: width / box.width, h: height / box.height } };
  }

  function place({ path, rect }) {
    const el = path.reduce((node, i) => node?.children[i], document.body);
    const box = el?.getBoundingClientRect();
    if (!box?.width || !box.height) return null;
    const out = { x: box.left + rect.x * box.width, y: box.top + rect.y * box.height, w: rect.w * box.width, h: rect.h * box.height };
    // Out of sight in a scroller of the app, it would be drawn over the rest.
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      if (!scrolls(node)) continue;
      const view = node.getBoundingClientRect();
      if (out.y + out.h < view.top || out.y > view.bottom || out.x + out.w < view.left || out.x > view.right) return null;
    }
    return out;
  }

  let marks = [], frame = 0, last = "";
  const send = () => {
    frame = 0;
    if (!document.body) return;
    const rects = {};
    for (const mark of marks) {
      const rect = place(mark);
      if (rect) rects[mark.id] = rect;
    }
    const next = JSON.stringify(rects);
    if (next === last) return;
    last = next;
    parent.postMessage({ doryMarkRects: rects }, "*");
  };
  const soon = () => { if (marks.length && !frame) frame = requestAnimationFrame(send); };
  addEventListener("scroll", soon, { capture: true, passive: true });
  addEventListener("resize", soon);
  addEventListener("load", soon, true);
  new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });

  addEventListener("message", ({ data, source }) => {
    if (source !== parent || !data) return;
    if (typeof data.doryMarkReq === "number") {
      let mark = null;
      try { mark = markAt(data.rect); } catch { /* the comment goes without its mark */ }
      parent.postMessage({ doryMarkRes: data.doryMarkReq, mark }, "*");
    } else if (Array.isArray(data.doryMarks)) {
      marks = data.doryMarks;
      last = "";
      send();
    } else if (data.doryScroll) {
      // The comment layer covers the app, so its wheel arrives here.
      const { x, y, left, top } = data.doryScroll;
      let el = document.elementFromPoint(x, y);
      while (el && !(scrolls(el) && (top < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1))) el = el.parentElement;
      (el ?? window).scrollBy({ left, top, behavior: "instant" });
    }
  });
  parent.postMessage({ doryMarksReady: true }, "*");
})();
