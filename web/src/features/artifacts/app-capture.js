// Runs inside the sandboxed frame of an app: nobody else can read its page. It
// draws what is on screen (DOM, styles, form values, scroll) through an SVG and
// answers { doryCaptureReq } with a PNG, or null when it cannot.
(() => {
  const SVG = "http://www.w3.org/2000/svg";

  const loadImage = (src) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });

  // An SVG image loads nothing from the network: embed every picture.
  const embed = async (src) => {
    const blob = await (await fetch(src)).blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  };

  const styles = () => [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])].map((sheet) => {
    try { return [...sheet.cssRules].map((rule) => rule.cssText).join("\n"); } catch { return ""; }
  }).join("\n");

  async function copyState(el, copy) {
    const tag = el.localName;
    if (tag === "input") {
      if (el.type === "checkbox" || el.type === "radio") copy.toggleAttribute("checked", el.checked);
      else if (el.type !== "file") copy.setAttribute("value", el.value);
    } else if (tag === "textarea") {
      copy.textContent = el.value;
    } else if (tag === "option") {
      copy.toggleAttribute("selected", el.selected);
    } else if (tag === "img") {
      copy.removeAttribute("srcset");
      copy.removeAttribute("loading");
      const src = el.currentSrc || el.src;
      if (src) await embed(src).then((data) => { copy.src = data; }, () => copy.removeAttribute("src"));
    } else if (tag === "canvas") {
      const img = document.createElement("img");
      for (const { name, value } of copy.attributes) img.setAttribute(name, value);
      const { width, height } = getComputedStyle(el);
      img.style.width = width;
      img.style.height = height;
      img.src = el.toDataURL();
      copy.replaceWith(img);
    }
    if (el !== document.documentElement && el !== document.body && (el.scrollTop || el.scrollLeft)) {
      for (const child of copy.children) child.style.translate = `${-el.scrollLeft}px ${-el.scrollTop}px`;
    }
  }

  async function capture(scale) {
    // The page of a nested frame cannot be read from here.
    if (document.querySelector("iframe")) return null;
    const root = document.documentElement;
    const w = innerWidth, h = innerHeight;
    const copy = root.cloneNode(true);
    const copies = [copy, ...copy.querySelectorAll("*")];
    await Promise.all([root, ...root.querySelectorAll("*")].map((el, i) => copyState(el, copies[i])));
    for (const el of copy.querySelectorAll("script, style, link, base, meta, title, source")) el.remove();
    const style = document.createElement("style");
    // Show animations already finished, not at their first frame.
    style.textContent = `${styles()}
*,*::before,*::after{animation-duration:1ms!important;animation-delay:-1s!important;animation-iteration-count:1!important;animation-fill-mode:both!important;transition:none!important;caret-color:transparent!important}`;
    copy.querySelector("head").append(style);
    const { fontSize, colorScheme } = getComputedStyle(root);
    copy.style.marginTop = `${-scrollY}px`;
    copy.style.marginLeft = `${-scrollX}px`;
    copy.style.overflow = "visible";
    // Without the scroll bar, so lines wrap at the same words.
    copy.style.width = `${root.clientWidth}px`;
    copy.style.colorScheme = colorScheme;
    if (scrollY || scrollX) copy.querySelector("body").style.overflow = "visible";

    // :root is now the SVG: it holds the theme variables and the size of a rem.
    const svg = document.createElementNS(SVG, "svg");
    for (const { name, value } of root.attributes) if (name !== "style") svg.setAttribute(name, value);
    svg.setAttribute("width", w);
    svg.setAttribute("height", h);
    svg.style.cssText = `display:block;position:static;width:${w}px;height:${h}px;min-width:0;min-height:0;max-width:none;max-height:none;margin:0;padding:0;border:0;transform:none;font-size:${fontSize}`;
    const holder = document.createElementNS(SVG, "foreignObject");
    holder.setAttribute("width", w);
    holder.setAttribute("height", h);
    holder.append(copy);
    svg.append(holder);
    // XML rejects control characters that HTML allows.
    const xml = new XMLSerializer().serializeToString(svg).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
    const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`);

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d");
    const fill = (color) => { if (color) { ctx.fillStyle = color; ctx.fillRect(0, 0, canvas.width, canvas.height); } };
    fill("#fff");
    fill(getComputedStyle(root).getPropertyValue("--background").trim());
    fill(getComputedStyle(document.body).backgroundColor);
    fill(getComputedStyle(root).backgroundColor);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  }

  addEventListener("message", async ({ data, source }) => {
    if (source !== parent || typeof data?.doryCaptureReq !== "number") return;
    const image = await capture(Math.min(2, devicePixelRatio || 1)).catch(() => null);
    parent.postMessage({ doryCaptureRes: data.doryCaptureReq, image }, "*");
  });
})();
