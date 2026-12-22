// angular-agentic-kit visual audit: the page collector. Its whole text is one function expression
// for the Chrome DevTools MCP tool evaluate_script: pass it as `function` (or this file's
// path as `sourcePath`), and optionally one element uid in `args` to audit only that
// element's subtree. It only reads the page (computed styles, boxes, attributes, the
// :root custom properties) and returns JSON-safe measurements for analyseVisual() in
// lib/visual-audit.mjs. It loads nothing, changes nothing, uses no timers, and caps every
// list at LIMITS, so the same page gives the same result and a large page stays bounded.
// Visibility: it asks the browser which element is on top at points of each text and
// interactive element in the viewport (document.elementFromPoint), and follows each element's
// ancestors with overflow hidden or clip, to find content that is covered, clipped or
// collapsed while it is still exposed to assistive technology.
(scope) => {
  const VERSION = 3;
  const LIMITS = {
    nodes: 20000,
    boxes: 1500,
    texts: 800,
    interactive: 400,
    images: 200,
    controls: 200,
    headings: 200,
    occluded: 200,
    clipped: 200,
    tokens: 400,
    rules: 5000,
    tokenValue: 200,
    text: 80,
    name: 120,
  };
  const SKIP_TAGS = new Set(["script", "style", "template", "noscript", "head", "title", "meta", "link", "base"]);
  const CONTROL_TAGS = new Set(["input", "select", "textarea"]);
  const NOT_CONTROL_INPUTS = new Set(["submit", "button", "reset", "image", "hidden"]);
  const BUTTON_INPUTS = new Set(["submit", "button", "reset"]);
  const CONTROL_ROLES = new Set(["textbox", "combobox", "searchbox", "slider", "spinbutton", "checkbox", "radio", "switch", "listbox"]);
  const INTERACTIVE_ROLES = new Set([
    "button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
    "option", "slider", "spinbutton", "textbox", "searchbox", "combobox", "treeitem",
  ]);
  const NAME_FROM_CONTENT_TAGS = new Set(["a", "button", "summary"]);
  const NAME_FROM_CONTENT_ROLES = new Set([
    "button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "checkbox", "radio",
    "switch", "treeitem", "heading", "cell", "gridcell", "columnheader", "rowheader", "tooltip",
  ]);
  const GENERIC_FAMILIES = new Set([
    "serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif",
    "ui-monospace", "ui-rounded", "emoji", "math", "fangsong", "-apple-system", "blinkmacsystemfont",
  ]);
  const STATE_CLASS = /^(ng|cdk)-/;
  const SAFE_CLASS = /^-?[A-Za-z_][\w-]*$/;
  const SAFE_ID = /^[A-Za-z][\w-]*$/;
  const COUNTER_ID = /\d$/;

  const round = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : 0);
  const num = (value, fallback = 0) => {
    const n = parseFloat(value);
    return Number.isFinite(n) ? round(n) : fallback;
  };
  const squash = (text) => String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
  const prop = (cs, name) => String(cs.getPropertyValue(name) || "").trim();
  const tagOf = (el) => String(el.tagName || "").toLowerCase();
  const attr = (el, name) => (el.getAttribute ? el.getAttribute(name) : null);
  const roleOf = (el) => squash(attr(el, "role")).toLowerCase().split(" ")[0] || "";
  const rectOf = (r) => [round(r.left), round(r.top), round(r.width), round(r.height)];

  // A list that is full counts what it leaves out; callers ask room() before measuring.
  const truncated = {};
  const room = (name, list) => {
    if (list.length < LIMITS[name]) return true;
    truncated[name] = (truncated[name] || 0) + 1;
    return false;
  };
  const add = (name, list, item) => {
    if (!room(name, list)) return -1;
    list.push(item);
    return list.length - 1;
  };

  // ---------- selectors ----------

  const parentOf = (el) => el.parentElement || (el.parentNode && el.parentNode.host) || null;
  const classesOf = (el) => {
    const raw = typeof el.className === "string" ? el.className : attr(el, "class") || "";
    return raw.split(/\s+/).filter((c) => c && SAFE_CLASS.test(c) && !STATE_CLASS.test(c));
  };
  // The node whose children are the element's siblings: its parent element, or the shadow root
  // it is a top-level child of.
  const siblingParentOf = (el) => el.parentElement || (el.parentNode && el.parentNode.host ? el.parentNode : null);
  const nthCache = new WeakMap();
  const nthOfType = (el) => {
    const parent = siblingParentOf(el);
    if (!parent) return "";
    let positions = nthCache.get(parent);
    if (!positions) {
      positions = new Map();
      const counts = new Map();
      const kids = Array.from(parent.children || []);
      for (const child of kids) {
        const n = (counts.get(child.tagName) || 0) + 1;
        counts.set(child.tagName, n);
        positions.set(child, n);
      }
      for (const child of kids) if (counts.get(child.tagName) === 1) positions.set(child, 0);
      nthCache.set(parent, positions);
    }
    const n = positions.get(el) || 0;
    return n ? `:nth-of-type(${n})` : "";
  };
  // An id the element's own tree gives to it alone: getElementById returns the first element
  // with an id, so a repeated id names only the first.
  const uniqueId = (node) => {
    if (!node.id || !SAFE_ID.test(node.id) || COUNTER_ID.test(node.id)) return false;
    const tree = typeof node.getRootNode === "function" ? node.getRootNode() : null;
    const finder = tree && typeof tree.getElementById === "function" ? tree : document;
    try {
      return typeof finder.getElementById === "function" && finder.getElementById(node.id) === node;
    } catch {
      return false;
    }
  };
  // From the element up to a unique id or to body: tag, up to two classes, and :nth-of-type
  // when a sibling has the same tag, so the path names one element (lib/visual-audit-states.js
  // names elements the same way). A step out of a shadow root to its host is written " >>> ".
  // Angular's state classes (ng-*, cdk-*) and classes that need escaping (most Tailwind
  // utilities) are left out, so the path survives a re-render.
  const selectorOf = (el) => {
    let out = "";
    let node = el;
    while (node && node.nodeType === 1) {
      const tag = tagOf(node);
      if (uniqueId(node)) {
        out = `#${node.id}${out}`;
        break;
      }
      if ((tag === "body" || tag === "html") && out) break;
      out = tag + classesOf(node).slice(0, 2).map((c) => `.${c}`).join("") + nthOfType(node) + out;
      const shadow = !node.parentElement && node.parentNode && node.parentNode.host;
      node = parentOf(node);
      if (node && node.nodeType === 1) {
        const up = tagOf(node);
        if ((up === "body" || up === "html") && !uniqueId(node)) break;
        out = `${shadow ? " >>> " : " > "}${out}`;
      }
    }
    return out;
  };
  const keyOf = (el) => [tagOf(el), ...classesOf(el).slice(0, 3).sort()].join(".");

  // ---------- colours and backgrounds ----------

  const alphaOf = (color) => {
    const c = String(color || "").trim().toLowerCase();
    if (!c || c === "transparent") return 0;
    const slash = /\/\s*([\d.]+)(%?)\s*\)\s*$/.exec(c);
    if (slash) return slash[2] ? parseFloat(slash[1]) / 100 : parseFloat(slash[1]);
    const legacy = /^(?:rgba|hsla)\(([^)]*)\)$/.exec(c);
    if (legacy) {
      const parts = legacy[1].split(",");
      if (parts.length === 4) {
        const v = parts[3].trim();
        return v.endsWith("%") ? parseFloat(v) / 100 : parseFloat(v);
      }
    }
    return 1;
  };
  // The background a text is painted on, nearest layer first, from the element and its DOM
  // ancestors. An image or gradient makes it unknown unless an opaque colour lies above it.
  const backgroundOf = (cs, inherited) => {
    const image = prop(cs, "background-image");
    if (image && image !== "none") return { layers: [], unknown: /gradient\(/.test(image) ? "gradient" : "image" };
    const color = prop(cs, "background-color");
    const alpha = alphaOf(color);
    if (!(alpha > 0)) return inherited;
    if (alpha >= 1) return { layers: [color], unknown: null };
    return { layers: [color, ...inherited.layers].slice(0, 8), unknown: inherited.unknown };
  };
  const backgroundAbove = (el) => {
    const chain = [];
    for (let node = parentOf(el); node && node.nodeType === 1; node = parentOf(node)) chain.unshift(node);
    let bg = { layers: [], unknown: null };
    for (const node of chain) bg = backgroundOf(getComputedStyle(node), bg);
    return bg;
  };

  // ---------- text ----------

  const firstFamily = (list) => {
    const m = /^\s*(?:"([^"]*)"|'([^']*)'|([^,]*))/.exec(list || "");
    return squash(m ? (m[1] != null ? m[1] : m[2] != null ? m[2] : m[3]) : "").toLowerCase();
  };
  const ownText = (el, tag) => {
    if (tag === "input") {
      const type = squash(attr(el, "type")).toLowerCase();
      if (["checkbox", "radio", "range", "color", "file", "image", "hidden"].includes(type)) return "";
      return squash(el.value != null ? el.value : attr(el, "value"));
    }
    if (tag === "textarea") return squash(el.value);
    if (tag === "select") {
      const option = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
      return option ? squash(option.text) : "";
    }
    let text = "";
    for (const node of Array.from(el.childNodes || [])) if (node.nodeType === 3) text += node.nodeValue;
    return squash(text);
  };
  // The alphabetic baseline of the first line of the element's own text: the top of the
  // text's content area plus 80% of its height (the ascent share of common UI fonts).
  const baselineOf = (el) => {
    if (typeof document.createRange !== "function") return null;
    for (const node of Array.from(el.childNodes || [])) {
      if (node.nodeType !== 3 || !squash(node.nodeValue)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects() || []).filter((r) => r.width > 0 && r.height > 0);
      return rects.length ? round(rects[0].top + rects[0].height * 0.8) : null;
    }
    return null;
  };
  const overflowOf = (el, cs) => {
    const sw = el.scrollWidth;
    const cw = el.clientWidth;
    const sh = el.scrollHeight;
    const ch = el.clientHeight;
    if (!(cw > 0) && !(ch > 0)) return null;
    const ox = prop(cs, "overflow-x");
    const oy = prop(cs, "overflow-y");
    const clampValue = prop(cs, "-webkit-line-clamp");
    const clamped = clampValue && clampValue !== "none";
    if (sw > cw + 1) {
      if (ox === "visible") return "overflow";
      if (ox === "hidden" || ox === "clip") return prop(cs, "text-overflow") === "ellipsis" ? "ellipsis" : "clipped";
    }
    if (sh > ch + 1) {
      if (clamped) return "clamped";
      if (oy === "visible") return "overflow";
      if (oy === "hidden" || oy === "clip") return "clipped";
    }
    return null;
  };

  // ---------- names ----------

  const textOf = (node, depth) => {
    if (depth > 12 || !node) return "";
    if (node.nodeType === 3) return node.nodeValue || "";
    if (node.nodeType !== 1) return "";
    const tag = tagOf(node);
    if (SKIP_TAGS.has(tag) || attr(node, "aria-hidden") === "true") return "";
    if (depth > 0) {
      if (prop(getComputedStyle(node), "display") === "none") return "";
      const label = squash(attr(node, "aria-label"));
      if (label) return ` ${label} `;
    }
    if (tag === "img" || tag === "area") return ` ${attr(node, "alt") || ""} `;
    if (tag === "svg") {
      const title = Array.from(node.children || []).find((c) => tagOf(c) === "title");
      return title ? ` ${title.textContent || ""} ` : "";
    }
    let text = "";
    for (const child of Array.from(node.childNodes || [])) text += textOf(child, depth + 1);
    return text;
  };
  const labelsOf = (el) => {
    if (el.labels && el.labels.length) return Array.from(el.labels);
    for (let node = el.parentElement; node; node = node.parentElement) if (tagOf(node) === "label") return [node];
    return [];
  };
  const nameOf = (el, tag, role) => {
    const labelledby = squash(attr(el, "aria-labelledby"));
    if (labelledby) {
      const text = squash(labelledby.split(" ").map((id) => textOf(document.getElementById(id), 1)).join(" "));
      if (text) return [text, "aria-labelledby"];
    }
    const label = squash(attr(el, "aria-label"));
    if (label) return [label, "aria-label"];
    const type = squash(attr(el, "type")).toLowerCase();
    if (tag === "input" && BUTTON_INPUTS.has(type)) {
      const value = squash(el.value != null ? el.value : attr(el, "value"));
      if (value) return [value, "value"];
      if (type !== "button") return [type === "submit" ? "Submit" : "Reset", "default"];
    }
    if (tag === "img" || tag === "area" || (tag === "input" && type === "image")) {
      const alt = squash(attr(el, "alt"));
      if (alt) return [alt, "alt"];
    }
    if (CONTROL_TAGS.has(tag)) {
      const text = squash(labelsOf(el).map((l) => textOf(l, 1)).join(" "));
      if (text) return [text, "label"];
    }
    if (NAME_FROM_CONTENT_TAGS.has(tag) || NAME_FROM_CONTENT_ROLES.has(role)) {
      const text = squash(textOf(el, 0));
      if (text) return [text, "content"];
    }
    const title = squash(attr(el, "title"));
    if (title) return [title, "title"];
    if (CONTROL_TAGS.has(tag) || CONTROL_ROLES.has(role)) {
      const placeholder = squash(attr(el, "placeholder"));
      if (placeholder) return [placeholder, "placeholder"];
    }
    return ["", null];
  };

  // ---------- classification ----------

  const isInteractive = (el, tag, role) => {
    if (INTERACTIVE_ROLES.has(role)) return true;
    if (tag === "a" || tag === "area") return el.hasAttribute("href");
    if (tag === "button" || tag === "select" || tag === "textarea" || tag === "summary") return true;
    if (tag === "input") return squash(attr(el, "type")).toLowerCase() !== "hidden";
    const tabindex = attr(el, "tabindex");
    if (tabindex !== null && squash(tabindex) !== "" && Number(tabindex) >= 0) return true;
    const editable = attr(el, "contenteditable");
    return editable === "" || editable === "true";
  };
  const kidsOf = (el) =>
    el.shadowRoot
      ? Array.from(el.shadowRoot.children)
      : tagOf(el) === "slot" && typeof el.assignedElements === "function"
        ? el.assignedElements({ flatten: true })
        : Array.from(el.children || []);
  // Whether an element has an interactive element inside it (a card with a link stays a
  // container; the link is the control).
  const hasInteractiveInside = (el) => {
    const stack = kidsOf(el);
    let seen = 0;
    while (stack.length && seen < 200) {
      const n = stack.pop();
      seen += 1;
      if (SKIP_TAGS.has(tagOf(n))) continue;
      if (isInteractive(n, tagOf(n), roleOf(n))) return true;
      stack.push(...kidsOf(n));
    }
    return false;
  };
  // A clickable a keyboard can't reach: cursor: pointer set on the element itself (its parent's
  // cursor differs), outside any interactive element, with none inside it, not a label (a
  // label forwards its click to its control). As in lib/visual-audit-states.js.
  const isPointerOnly = (el, tag, cs, insideInteractive) => {
    if (insideInteractive || tag === "label" || tag === "body" || tag === "html" || prop(cs, "cursor") !== "pointer") return false;
    const parent = parentOf(el);
    if (parent && parent.nodeType === 1 && prop(getComputedStyle(parent), "cursor") === "pointer") return false;
    return !hasInteractiveInside(el);
  };
  const isControl = (el, tag, role) => {
    if (tag === "input") return !NOT_CONTROL_INPUTS.has(squash(attr(el, "type")).toLowerCase());
    return tag === "select" || tag === "textarea" || CONTROL_ROLES.has(role);
  };
  const headingLevel = (el, tag, role) => {
    const m = /^h([1-6])$/.exec(tag);
    if (m) return Number(m[1]);
    if (role === "heading") {
      const level = parseInt(attr(el, "aria-level"), 10);
      return level >= 1 ? level : 2;
    }
    return 0;
  };
  const isClippedAway = (cs) =>
    /^rect\(\s*0(px)?[ ,]+0(px)?[ ,]+0(px)?[ ,]+0(px)?\s*\)$/.test(prop(cs, "clip")) || /^inset\(\s*50%/.test(prop(cs, "clip-path"));
  const isInline = (el, display) => {
    if (display !== "inline") return false;
    const parent = el.parentElement;
    if (!parent) return false;
    return Array.from(parent.childNodes || []).some((n) => n.nodeType === 3 && squash(n.nodeValue));
  };

  // ---------- visibility ----------

  // An element's overflow clip: its padding box on each axis whose overflow is hidden or clip,
  // or null. html and body are left out: content past the viewport is layout.outside-viewport's.
  const clipBoxOf = (el, cs, tag, rect, display) => {
    if (tag === "html" || tag === "body" || display === "inline" || display === "contents") return null;
    const ox = prop(cs, "overflow-x");
    const oy = prop(cs, "overflow-y");
    const x = ox === "hidden" || ox === "clip";
    const y = oy === "hidden" || oy === "clip";
    if (!x && !y) return null;
    const left = rect.left + (el.clientLeft || 0);
    const top = rect.top + (el.clientTop || 0);
    return { el, x: x ? [left, left + (el.clientWidth || 0)] : null, y: y ? [top, top + (el.clientHeight || 0)] : null };
  };
  const containsFixed = (cs) =>
    ["transform", "perspective", "filter"].some((n) => {
      const v = prop(cs, n);
      return v !== "" && v !== "none";
    }) || /paint|layout|strict|content/.test(prop(cs, "contain"));
  // The clips that apply to an element: all clips above it, but an absolutely positioned
  // element escapes those below its containing block (the nearest positioned ancestor), and a
  // fixed one those below the nearest transformed ancestor (all, when there is none).
  const clipsFor = (state, position) =>
    position === "fixed" ? state.clips.filter((c) => c.depth <= state.fixDepth) : position === "absolute" ? state.clips.filter((c) => c.depth <= state.posDepth) : state.clips;
  const descend = (state, el, cs, tag, rect, display, depth, position) => {
    const own = clipBoxOf(el, cs, tag, rect, display);
    const applied = clipsFor(state, position);
    const fixedBlock = containsFixed(cs);
    return {
      clips: own ? [...applied, { ...own, depth }] : applied,
      posDepth: (position && position !== "static") || fixedBlock ? depth : state.posDepth,
      fixDepth: fixedBlock ? depth : state.fixDepth,
    };
  };
  // How much of a box the clips cut off: [top, right, bottom, left] in px, the share still
  // visible, and the clipping ancestor that cuts most. Null when nothing is cut.
  const cutOf = (r, clips) => {
    const right = r.left + r.width;
    const bottom = r.top + r.height;
    const cutBy = (c) => [
      c.y ? Math.max(0, c.y[0] - r.top) : 0,
      c.x ? Math.max(0, right - c.x[1]) : 0,
      c.y ? Math.max(0, bottom - c.y[1]) : 0,
      c.x ? Math.max(0, c.x[0] - r.left) : 0,
    ];
    let worst = null;
    let worstCut = 0;
    const cut = [0, 0, 0, 0];
    for (const c of clips) {
      const own = cutBy(c);
      own.forEach((v, i) => {
        cut[i] = Math.max(cut[i], v);
      });
      if (Math.max(...own) > worstCut) {
        worstCut = Math.max(...own);
        worst = c;
      }
    }
    if (worstCut <= 0.5) return null;
    const w = Math.min(r.width, Math.max(0, r.width - cut[1] - cut[3]));
    const h = Math.min(r.height, Math.max(0, r.height - cut[0] - cut[2]));
    const visible = r.width * r.height > 0 ? (w * h) / (r.width * r.height) : 0;
    return { cut: cut.map(round), visible: round(visible), by: selectorOf(worst.el) };
  };
  // The box of an element's own text (its text nodes' line boxes), else its border box.
  const textBoxOf = (el, rect) => {
    if (typeof document.createRange !== "function") return rect;
    let box = null;
    for (const node of Array.from(el.childNodes || [])) {
      if (node.nodeType !== 3 || !squash(node.nodeValue)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of Array.from(range.getClientRects() || [])) {
        if (!(r.width > 0 && r.height > 0)) continue;
        if (!box) box = { left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + r.height };
        else {
          box.left = Math.min(box.left, r.left);
          box.top = Math.min(box.top, r.top);
          box.right = Math.max(box.right, r.left + r.width);
          box.bottom = Math.max(box.bottom, r.top + r.height);
        }
      }
    }
    return box ? { left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top } : rect;
  };
  const canProbe = typeof document.elementFromPoint === "function";
  const occlusion = { probed: 0, outsideViewport: 0, notHitTestable: 0 };
  const topAt = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    for (let i = 0; hit && hit.shadowRoot && typeof hit.shadowRoot.elementFromPoint === "function" && i < 10; i += 1) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  };
  const isWithin = (node, ancestor) => {
    for (let n = node; n; n = parentOf(n)) if (n === ancestor) return true;
    return false;
  };
  const REPLACED = new Set(["img", "svg", "video", "canvas", "iframe", "picture", "object", "embed", "input", "textarea", "select"]);
  const paintsSomething = (cs) => alphaOf(prop(cs, "background-color")) > 0 || (prop(cs, "background-image") || "none") !== "none";
  // Whether an element paints anything that hides what is under it: a background, a replaced
  // element, its own text, or a pseudo-element with a background.
  const paints = (el) => {
    if (paintsSomething(getComputedStyle(el)) || REPLACED.has(tagOf(el)) || ownText(el, tagOf(el))) return true;
    return ["::before", "::after"].some((p) => {
      const ps = getComputedStyle(el, p);
      const content = prop(ps, "content");
      return content !== "" && content !== "none" && content !== "normal" && paintsSomething(ps);
    });
  };
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  // The element covering `el` (a text or an interactive element), or null. It is probed at the
  // centre of `box` and at a quarter and three quarters across its middle line; it is covered
  // when the element on top at the centre, and at one inner point in the viewport (when any is),
  // is neither it, inside it, around it, nor its own label. For text only an element that
  // paints counts; for an interactive element any element counts, because it takes the click.
  const coverOf = (el, box, kind) => {
    if (!canProbe) return null;
    const cy = box.top + box.height / 2;
    const points = [box.left + box.width / 2, box.left + box.width * 0.25, box.left + box.width * 0.75].map((x) => [x, cy]);
    const inView = ([x, y]) => x >= 0 && y >= 0 && x < viewportWidth && y < viewportHeight;
    if (!inView(points[0])) {
      occlusion.outsideViewport += 1;
      return null;
    }
    occlusion.probed += 1;
    const labels = Array.from(el.labels || []);
    const covering = ([x, y]) => {
      const hit = topAt(x, y);
      if (!hit || hit === el || isWithin(hit, el) || isWithin(el, hit) || labels.some((l) => isWithin(hit, l))) return null;
      return kind === "text" && !paints(hit) ? null : hit;
    };
    const centre = covering(points[0]);
    if (!centre) return null;
    const inner = points.slice(1).filter(inView);
    return inner.length && !inner.some((p) => covering(p)) ? null : centre;
  };
  const rendered = (el) => {
    if (typeof el.checkVisibility !== "function") return true;
    try {
      return el.checkVisibility();
    } catch {
      return true;
    }
  };

  // ---------- boxes ----------

  const sides = (cs, map, name, suffix) => {
    const values = ["top", "right", "bottom", "left"].map((side) => {
      const property = suffix ? `${name}-${side}-${suffix}` : `${name}-${side}`;
      if (map) {
        const typed = map.get(property);
        if (typed && (String(typed) === "auto" || typed.unit === "percent")) return null;
      }
      return num(prop(cs, property));
    });
    return values.some((v) => v !== 0) ? values : null;
  };
  const radiusOf = (cs, w, h) => {
    const corners = ["top-left", "top-right", "bottom-right", "bottom-left"].map((corner) => {
      const value = prop(cs, `border-${corner}-radius`).split(/\s+/)[0] || "0";
      return value.endsWith("%") ? round((Math.min(w, h) * parseFloat(value)) / 100) : num(value);
    });
    return corners.some((v) => v > 0) ? corners : null;
  };
  const boxOf = (el, cs, tag, display, rect, parent) => {
    const box = { selector: selectorOf(el), key: keyOf(el), tag, parent, rect: rectOf(rect), display };
    let map = null;
    if (typeof el.computedStyleMap === "function") {
      try {
        map = el.computedStyleMap();
      } catch {
        map = null;
      }
    }
    const position = prop(cs, "position");
    if (position && position !== "static") box.position = position;
    if (/flex|grid/.test(display)) {
      const grid = /grid/.test(display);
      const gap = (name) => {
        const value = prop(cs, name);
        if (map) {
          const typed = map.get(name);
          if (typed && typed.unit === "percent") return null;
        }
        return value === "normal" ? 0 : num(value);
      };
      box.layout = {
        type: grid ? "grid" : "flex",
        direction: grid ? "grid" : prop(cs, "flex-direction") || "row",
        wrap: grid ? "wrap" : prop(cs, "flex-wrap") || "nowrap",
        alignItems: prop(cs, "align-items") || "normal",
        gap: [gap("row-gap"), gap("column-gap")],
      };
    }
    const alignSelf = prop(cs, "align-self");
    if (alignSelf && alignSelf !== "auto" && alignSelf !== "normal") box.alignSelf = alignSelf;
    const margin = sides(cs, map, "margin");
    if (margin) box.margin = margin;
    const padding = sides(cs, map, "padding");
    if (padding) box.padding = padding;
    const border = sides(cs, null, "border", "width");
    if (border) {
      box.border = border;
      const side = ["top", "right", "bottom", "left"][border.findIndex((v) => v > 0)];
      box.borderColor = prop(cs, `border-${side}-color`);
    }
    const bg = prop(cs, "background-color");
    if (alphaOf(bg) > 0) box.bg = bg;
    const radius = radiusOf(cs, rect.width, rect.height);
    if (radius) box.radius = radius;
    const shadow = prop(cs, "box-shadow");
    if (shadow && shadow !== "none") box.shadow = shadow;
    const ox = prop(cs, "overflow-x") || "visible";
    const oy = prop(cs, "overflow-y") || "visible";
    if (ox !== "visible" || oy !== "visible") box.overflow = [ox, oy];
    if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) {
      if (el.clientWidth > 0 || el.clientHeight > 0) box.scroll = [el.scrollWidth, el.clientWidth, el.scrollHeight, el.clientHeight];
    }
    return box;
  };

  // ---------- the walk ----------

  const root = document.documentElement;
  const start = scope && scope.nodeType === 1 ? scope : document.body || root;
  const boxes = [];
  const texts = [];
  const interactive = [];
  const images = [];
  const controls = [];
  const headings = [];
  const occluded = [];
  const clipped = [];
  const families = new Map();
  let visited = 0;

  let disabledAbove = false;
  let hiddenAbove = false;
  let opacityAbove = 1;
  const chainAbove = [];
  for (let node = parentOf(start); node && node.nodeType === 1; node = parentOf(node)) {
    chainAbove.unshift(node);
    if (node.disabled === true && tagOf(node) === "fieldset") disabledAbove = true;
    if (attr(node, "aria-disabled") === "true") disabledAbove = true;
    if (attr(node, "aria-hidden") === "true" || (node.hasAttribute && node.hasAttribute("inert"))) hiddenAbove = true;
    opacityAbove *= num(prop(getComputedStyle(node), "opacity"), 1);
  }
  let clipsAbove = { clips: [], posDepth: -1, fixDepth: -1 };
  chainAbove.forEach((node, depth) => {
    const cs = getComputedStyle(node);
    clipsAbove = descend(clipsAbove, node, cs, tagOf(node), node.getBoundingClientRect(), prop(cs, "display"), depth, prop(cs, "position"));
  });

  const stack = [
    {
      el: start,
      parent: -1,
      interactiveParent: -1,
      ariaHidden: hiddenAbove,
      disabled: disabledAbove,
      opacity: opacityAbove,
      bg: backgroundAbove(start),
      baselineOwners: [],
      depth: chainAbove.length,
      clip: clipsAbove,
      collapsedAbove: false,
      inside: chainAbove.some((node) => isInteractive(node, tagOf(node), roleOf(node))),
    },
  ];
  while (stack.length) {
    if (visited >= LIMITS.nodes) {
      truncated.nodes = stack.length;
      break;
    }
    const item = stack.pop();
    const { el } = item;
    visited += 1;
    const tag = tagOf(el);
    if (SKIP_TAGS.has(tag)) continue;
    const cs = getComputedStyle(el);
    const display = prop(cs, "display");
    if (display === "none") continue;
    const role = roleOf(el);
    const ariaHidden = item.ariaHidden || attr(el, "aria-hidden") === "true" || (el.hasAttribute && el.hasAttribute("inert"));
    const disabled =
      item.disabled || el.disabled === true || attr(el, "aria-disabled") === "true";
    const opacity = item.opacity * num(prop(cs, "opacity"), 1);
    const bg = backgroundOf(cs, item.bg);
    const rect = el.getBoundingClientRect();
    const visible = prop(cs, "visibility") === "visible" && display !== "contents";
    const sized = rect.width > 0 && rect.height > 0;
    const hiddenVisually = opacity === 0 || isClippedAway(cs) || (rect.width <= 1 && rect.height <= 1);
    const drawn = visible && sized && !hiddenVisually;
    const exposed = visible && !ariaHidden;
    const position = prop(cs, "position");
    const interactiveHere = exposed && display !== "contents" && isInteractive(el, tag, role);
    const pointerOnly = !interactiveHere && exposed && display !== "contents" && !isInteractive(el, tag, role) && isPointerOnly(el, tag, cs, item.inside);
    const clickable = interactiveHere || pointerOnly;

    let boxIndex = -1;
    let selector = null;
    if (drawn && room("boxes", boxes)) {
      const box = boxOf(el, cs, tag, display, rect, item.parent);
      selector = box.selector;
      boxes.push(box);
      boxIndex = boxes.length - 1;
    }
    const select = () => selector || (selector = selectorOf(el));

    const level = exposed ? headingLevel(el, tag, role) : 0;
    if (level && room("headings", headings)) headings.push({ level, selector: select(), text: clip(squash(textOf(el, 0)), LIMITS.text), hiddenVisually: !drawn });

    let baselineOwners = item.baselineOwners;
    if (drawn && !ariaHidden) {
      const text = ownText(el, tag);
      if (text && room("texts", texts)) {
        const family = firstFamily(prop(cs, "font-family"));
        families.set(family, (families.get(family) || 0) + 1);
        const lineHeight = prop(cs, "line-height");
        const letterSpacing = prop(cs, "letter-spacing");
        const entry = {
          box: boxIndex,
          selector: select(),
          tag,
          role,
          family,
          size: num(prop(cs, "font-size")),
          weight: num(prop(cs, "font-weight"), 400),
          lineHeight: lineHeight === "normal" ? null : num(lineHeight),
          letterSpacing: letterSpacing === "normal" ? 0 : num(letterSpacing),
          color: prop(cs, "color"),
          background: { layers: bg.layers.slice(), unknown: bg.unknown },
          length: text.length,
          align: prop(cs, "text-align") || "start",
        };
        const headingOf = headingLevel(el, tag, role);
        if (headingOf) entry.level = headingOf;
        if (opacity < 1) entry.opacity = round(opacity);
        if (disabled) entry.disabled = true;
        const overflow = overflowOf(el, cs);
        if (overflow) entry.overflow = overflow;
        texts.push(entry);
        const baseline = baselineOf(el);
        if (baseline !== null) {
          if (boxIndex >= 0) boxes[boxIndex].baseline = baseline;
          for (const owner of baselineOwners) if (boxes[owner].baseline === undefined) boxes[owner].baseline = baseline;
          baselineOwners = [];
        }
      }
    }
    if (boxIndex >= 0 && boxes[boxIndex].baseline === undefined) baselineOwners = [...baselineOwners, boxIndex];

    // Visibility: content (own text, or an interactive element) that is covered, cut off by an
    // ancestor's overflow clip, or collapsed to no size inside its own clip, while it is not
    // hidden from everyone. A disabled control counts as text.
    let collapsed = item.collapsedAbove;
    if (exposed && !collapsed) {
      const hasText = Boolean(ownText(el, tag));
      const kind = clickable && !disabled ? "interactive" : hasText ? "text" : null;
      if (kind && drawn) {
        const box = kind === "text" ? textBoxOf(el, rect) : rect;
        if (prop(cs, "pointer-events") === "none") occlusion.notHitTestable += 1;
        else {
          const cover = coverOf(el, box, kind);
          if (cover) add("occluded", occluded, { selector: select(), kind, by: selectorOf(cover), rect: rectOf(box) });
        }
        const cut = cutOf(box, clipsFor(item.clip, position));
        if (cut) add("clipped", clipped, { selector: select(), kind, reason: "clipped", ...cut });
      } else if (kind && !drawn && visible && opacity > 0 && !isClippedAway(cs) && (rect.width <= 1 || rect.height <= 1)) {
        const ox = prop(cs, "overflow-x");
        const oy = prop(cs, "overflow-y");
        const clipsWidth = rect.width <= 1 && (ox === "hidden" || ox === "clip");
        const clipsHeight = rect.height <= 1 && (oy === "hidden" || oy === "clip");
        const visuallyHidden = position === "absolute" && rect.width <= 1 && rect.height <= 1;
        if ((clipsWidth || clipsHeight) && !visuallyHidden && rendered(el)) {
          add("clipped", clipped, { selector: select(), kind, reason: "collapsed", cut: null, visible: 0, by: select() });
          collapsed = true;
        }
      }
    }

    let interactiveIndex = item.interactiveParent;
    if (clickable && room("interactive", interactive)) {
      const [name, nameSource] = nameOf(el, tag, role);
      const tabindexAttr = attr(el, "tabindex");
      const tabindex = tabindexAttr !== null && squash(tabindexAttr) !== "" ? Number(tabindexAttr) : null;
      const entry = {
        selector: select(),
        tag,
        role,
        name: clip(name, LIMITS.name),
        nameSource,
        focusable: typeof el.tabIndex === "number" ? el.tabIndex >= 0 && !disabled : tabindex !== null && tabindex >= 0,
        tabindex: Number.isFinite(tabindex) ? tabindex : null,
        rect: rectOf(rect),
        parent: item.interactiveParent,
        box: boxIndex,
      };
      const type = squash(attr(el, "type")).toLowerCase();
      if (type) entry.type = type;
      if (isInline(el, display)) entry.inline = true;
      if (disabled) entry.disabled = true;
      if (!drawn) entry.hiddenVisually = true;
      if (pointerOnly) entry.pointerOnly = true;
      interactive.push(entry);
      interactiveIndex = interactive.length - 1;
      if (interactiveHere && isControl(el, tag, role)) {
        add("controls", controls, { selector: select(), tag, role, type: type || null, label: clip(name, LIMITS.name), labelSource: nameSource });
      }
    } else if (exposed && isControl(el, tag, role) && room("controls", controls)) {
      const [name, nameSource] = nameOf(el, tag, role);
      controls.push({ selector: select(), tag, role, type: squash(attr(el, "type")).toLowerCase() || null, label: clip(name, LIMITS.name), labelSource: nameSource });
    }

    const imageLike = tag === "img" || role === "img" || (tag === "input" && squash(attr(el, "type")).toLowerCase() === "image");
    if (exposed && imageLike && room("images", images)) {
      const alt = attr(el, "alt");
      const named = Boolean(
        squash(attr(el, "aria-label")) || squash(attr(el, "aria-labelledby")) || squash(attr(el, "title")) || (tag === "svg" && squash(textOf(el, 0))),
      );
      images.push({
        selector: select(),
        tag,
        role,
        alt,
        decorative: alt === "" || role === "presentation" || role === "none",
        named,
        rect: rectOf(rect),
      });
    }

    const childList = el.shadowRoot
      ? Array.from(el.shadowRoot.children)
      : tag === "slot" && typeof el.assignedElements === "function"
        ? el.assignedElements({ flatten: true })
        : Array.from(el.children || []);
    const state = {
      parent: boxIndex >= 0 ? boxIndex : item.parent,
      interactiveParent: interactiveIndex,
      ariaHidden,
      disabled,
      opacity,
      bg,
      baselineOwners,
      depth: item.depth + 1,
      clip: descend(item.clip, el, cs, tag, rect, display, item.depth, position),
      collapsedAbove: collapsed,
      inside: item.inside || (display !== "contents" && (isInteractive(el, tag, role) || pointerOnly)),
    };
    for (let i = childList.length - 1; i >= 0; i -= 1) stack.push({ el: childList[i], ...state });
  }

  // ---------- document ----------

  const rootStyle = getComputedStyle(root);
  const tokenNames = new Set();
  for (let i = 0; i < rootStyle.length && tokenNames.size < LIMITS.tokens; i += 1) {
    const name = rootStyle[i];
    if (typeof name === "string" && name.startsWith("--")) tokenNames.add(name);
  }
  let rulesRead = 0;
  const rootSelector = (text) => String(text || "").split(",").some((s) => /^(:root|html)$/.test(s.trim()));
  const readRules = (rules) => {
    for (const rule of Array.from(rules || [])) {
      if (rulesRead >= LIMITS.rules || tokenNames.size >= LIMITS.tokens) return;
      rulesRead += 1;
      if (rule.style && rootSelector(rule.selectorText)) {
        for (let i = 0; i < rule.style.length; i += 1) {
          const name = rule.style[i];
          if (name.startsWith("--") && tokenNames.size < LIMITS.tokens) tokenNames.add(name);
        }
      }
      let inner = null;
      try {
        inner = rule.cssRules;
      } catch {
        inner = null;
      }
      if (inner) readRules(inner);
    }
  };
  for (const sheet of Array.from(document.styleSheets || [])) {
    let rules = null;
    try {
      rules = sheet.cssRules;
    } catch {
      rules = null;
    }
    if (rules) readRules(rules);
  }
  const tokens = {};
  for (const name of Array.from(tokenNames).sort()) {
    const value = squash(rootStyle.getPropertyValue(name));
    if (value) tokens[name] = clip(value, LIMITS.tokenValue);
  }

  const fonts = {};
  for (const [family, uses] of Array.from(families.entries()).sort()) {
    let available = null;
    if (!GENERIC_FAMILIES.has(family) && document.fonts && typeof document.fonts.check === "function") {
      try {
        available = document.fonts.check(`16px "${family}"`);
      } catch {
        available = null;
      }
    }
    fonts[family] = { uses, available };
  }

  const scroller = document.scrollingElement || root;
  const body = document.body;
  const rootOverflow = prop(rootStyle, "overflow-x");
  const overflowX = rootOverflow && rootOverflow !== "visible" ? rootOverflow : body ? prop(getComputedStyle(body), "overflow-x") : "visible";
  const colorScheme = prop(rootStyle, "color-scheme") || "normal";
  let prefersDark = false;
  try {
    prefersDark = Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  } catch {
    prefersDark = false;
  }
  const schemes = colorScheme.split(/\s+/);
  const canvasDark = schemes.includes("dark") && (!schemes.includes("light") || prefersDark);

  return {
    kind: "angular-kit/visual-audit",
    version: VERSION,
    url: location.origin && location.origin !== "null" ? `${location.origin}${location.pathname}${location.hash}` : location.protocol,
    viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 },
    scroll: { x: round(window.scrollX || 0), y: round(window.scrollY || 0) },
    scope: start === document.body || start === root ? null : selectorOf(start),
    document: {
      lang: squash(attr(root, "lang")),
      title: clip(squash(document.title), LIMITS.text),
      dir: prop(rootStyle, "direction") || "ltr",
      colorScheme,
      canvasDark,
      rootFontSize: num(prop(rootStyle, "font-size"), 16),
      scrollWidth: scroller.scrollWidth,
      clientWidth: scroller.clientWidth,
      scrollHeight: scroller.scrollHeight,
      overflowX: overflowX || "visible",
    },
    tokens,
    fonts,
    headings,
    boxes,
    texts,
    interactive,
    images,
    controls,
    occluded,
    clipped,
    occlusion,
    counts: {
      visited,
      boxes: boxes.length,
      texts: texts.length,
      interactive: interactive.length,
      images: images.length,
      controls: controls.length,
      headings: headings.length,
      occluded: occluded.length,
      clipped: clipped.length,
      tokens: Object.keys(tokens).length,
    },
    limits: LIMITS,
    truncated,
  };
}
