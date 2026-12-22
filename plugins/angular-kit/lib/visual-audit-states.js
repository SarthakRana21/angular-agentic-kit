// angular-agentic-kit visual audit: the state probe. Its whole text is one function expression for the
// Chrome DevTools MCP tool evaluate_script: pass this file's path as `sourcePath`. It has two
// modes, chosen by the argument:
//   - no argument: the states collection of the page as it is now ("angular-kit/visual-states").
//     It lists the interactive elements a user can hover: the visible, enabled ones; the
//     clickables that only have cursor: pointer; hidden native controls (opacity: 0, or the
//     visually-hidden pattern) by the label, sibling or parent that stands in for them; and
//     controls hidden until a :hover rule on them or an ancestor reveals them (opacity or
//     visibility), with that ancestor. It focuses each visible, enabled one in turn with
//     focus() and reads its computed styles before and after (the focus indicator, the text
//     contrast while focused, layout that moves); it reads the stylesheets for :hover,
//     :active and :focus-visible rules and predicts the hovered and pressed colours from
//     them with the cascade (importance, layers, specificity, order, inline styles); it reads
//     transitions, animations and prefers-reduced-motion rules. Run it after one real Tab key
//     press, so Chrome's :focus-visible heuristic applies to the script's focus() calls. Focus
//     is put back where it was. A page with more than LIMITS.elements such elements is
//     collected in batches: each run at the same width continues where the last stopped
//     (`batch.next`), until `batch.next` is null. The first batch at a width starts a fresh
//     hover store for that width (below).
//   - one element uid in `args`: the hover record ("angular-kit/visual-hover"). Hover the element
//     (or the stand-in the states file names) with the MCP hover tool first. It finds the
//     innermost :hover element at or inside it, finishes running transitions, reads the
//     computed text and icon colours with every layer under them (background colours,
//     images, opacity) and the paint it can't compose (pseudo-element fills, positioned
//     layers, inset shadows, filters, blend modes), the rect of each and of the element at
//     the device pixel ratio, for the screenshot of the element that follows, adds the result
//     to the store of this width on `window`, and returns the whole store, so the same
//     filePath always holds every element hovered at that width.
// Elements are identified by their selector: a path of tag, two classes and :nth-of-type
// from the element up to a unique id or to body, so no two elements share one. The states run
// remembers each listed element's selector and order (its position among the page's exposed
// interactive elements in document order) in a WeakMap on `window`, and a hover record names
// the element by the selector and order it had there, even when the hover changed the page.
// It loads nothing, uses no timers or randomness, and changes no DOM node. Besides focus() and
// blur(), it finishes running CSS transitions on the element it reads (Animation.finish()),
// so the values read are the end state, not a frame of the transition.
(target) => {
  const VERSION = 2;
  const LIMITS = {
    nodes: 20000,
    elements: 300,
    members: 10,
    rules: 20000,
    stateRules: 3000,
    baseRules: 8000,
    matched: 5000,
    descendants: 12,
    changes: 40,
    inks: 20,
    inkNodes: 200,
    stack: 24,
    paints: 6,
    layerNodes: 60,
    text: 80,
    unreadable: 20,
  };
  const SKIP_TAGS = new Set(["script", "style", "template", "noscript", "head", "title", "meta", "link", "base"]);
  const INTERACTIVE_ROLES = new Set([
    "button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio",
    "option", "slider", "spinbutton", "textbox", "searchbox", "combobox", "treeitem",
  ]);
  const SHAPE_TAGS = new Set(["path", "circle", "rect", "polygon", "polyline", "line", "ellipse", "use", "text"]);
  const GLYPH_INPUTS = new Set(["checkbox", "radio", "range", "color", "file"]);
  const ICON_FONT = /material icons|material symbols|font ?awesome|bootstrap-icons|icomoon|lucide|tabler|remixicon|phosphor|ionicons|feather/i;
  const STATE_CLASS = /^(ng|cdk)-/;
  const SAFE_CLASS = /^-?[A-Za-z_][\w-]*$/;
  const SAFE_ID = /^[A-Za-z][\w-]*$/;
  const COUNTER_ID = /\d$/;
  const STATE_NAMES = { hover: "hover", active: "active", "focus-visible": "focusVisible" };
  const PSEUDO_ELEMENTS = /^(before|after|first-line|first-letter)$/;
  const LAYOUT_PROPERTY =
    /^(width|height|min-width|min-height|max-width|max-height|margin(-(top|right|bottom|left|inline|block)(-(start|end))?)?|padding(-(top|right|bottom|left|inline|block)(-(start|end))?)?|border(-(top|right|bottom|left|inline|block)(-(start|end))?)?-width|position|font-size|font-weight|letter-spacing|flex-basis|row-gap|column-gap)$/;
  const MOTION_PROPERTY = /^(transition|animation)(-|$)/;
  const PREDICTED = ["color", "background-color", "opacity", "fill", "stroke"];
  const REVEAL = ["opacity", "visibility"];
  const PSEUDO_PAINT = ["background-color", "background-image", "background", "opacity", "box-shadow", "transform", "width", "height", "inset", "left", "right", "top", "bottom"];
  const LAYOUT_SNAP = [
    "margin-top", "margin-right", "margin-bottom", "margin-left", "padding-top", "padding-right", "padding-bottom", "padding-left",
    "border-top-width", "border-right-width", "border-bottom-width", "border-left-width", "position", "font-size", "font-weight", "letter-spacing",
  ];
  const SIDES = ["top", "right", "bottom", "left"];

  const round = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : 0);
  const num = (value, fallback = 0) => {
    const n = parseFloat(value);
    return Number.isFinite(n) ? round(n) : fallback;
  };
  const squash = (text) => String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
  const prop = (cs, name) => String((cs && cs.getPropertyValue(name)) || "").trim();
  const tagOf = (el) => String(el.tagName || "").toLowerCase();
  const attr = (el, name) => (el.getAttribute ? el.getAttribute(name) : null);
  const roleOf = (el) => squash(attr(el, "role")).toLowerCase().split(" ")[0] || "";
  const rectOf = (r) => [round(r.left), round(r.top), round(r.width), round(r.height)];
  const truncated = {};
  const note = (name, n = 1) => {
    truncated[name] = (truncated[name] || 0) + n;
  };
  const styleCache = new Map();
  const styleOf = (el, pseudo) => {
    const key = pseudo || "";
    let byPseudo = styleCache.get(el);
    if (!byPseudo) {
      byPseudo = new Map();
      styleCache.set(el, byPseudo);
    }
    if (!byPseudo.has(key)) byPseudo.set(key, pseudo ? getComputedStyle(el, pseudo) : getComputedStyle(el));
    return byPseudo.get(key);
  };
  // Computed styles change when focus moves; the cache is dropped then.
  const fresh = () => styleCache.clear();

  // ---------- selectors (as in visual-audit-page.js, so both name an element alike) ----------

  const parentOf = (el) => el.parentElement || (el.parentNode && el.parentNode.host) || null;
  // The node whose children are the element's siblings: its parent element, or the shadow root
  // it is a top-level child of.
  const siblingParentOf = (el) => el.parentElement || (el.parentNode && el.parentNode.host ? el.parentNode : null);
  const classesOf = (el) => {
    const raw = typeof el.className === "string" ? el.className : attr(el, "class") || "";
    return raw.split(/\s+/).filter((c) => c && SAFE_CLASS.test(c) && !STATE_CLASS.test(c));
  };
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
  // when a sibling has the same tag, so the path names one element. A step out of a shadow
  // root to its host is written " >>> ". Angular's state classes (ng-*, cdk-*) and classes
  // that need escaping are left out, so the path survives a re-render.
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
  const groupOf = (el) => [tagOf(el), ...classesOf(el).sort()].join(".");

  // ---------- colours ----------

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
  // A colour expression in one spelling the analyser parses: canvas normalises modern colour
  // functions (color-mix, oklch) to rgb or hex when the browser has OffscreenCanvas.
  let canvas;
  const normalColor = (value) => {
    try {
      if (canvas === undefined) canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1).getContext("2d") : null;
      if (!canvas) return value;
      canvas.fillStyle = "#010203";
      canvas.fillStyle = value;
      const out = String(canvas.fillStyle);
      return out === "#010203" && !/^#010203$/i.test(value.trim()) ? value : out;
    } catch {
      return value;
    }
  };
  const none = (value) => !value || value === "none" || value === "normal";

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
  const isClippedAway = (cs) =>
    /^rect\(\s*0(px)?[ ,]+0(px)?[ ,]+0(px)?[ ,]+0(px)?\s*\)$/.test(prop(cs, "clip")) || /^inset\(\s*50%/.test(prop(cs, "clip-path"));
  const childrenOf = (el) =>
    el.shadowRoot
      ? Array.from(el.shadowRoot.children)
      : tagOf(el) === "slot" && typeof el.assignedElements === "function"
        ? el.assignedElements({ flatten: true })
        : Array.from(el.children || []);
  const within = (node, ancestor) => {
    for (let n = node; n; n = parentOf(n)) if (n === ancestor) return true;
    return false;
  };
  // Whether an element has an interactive element inside it (a card with a link stays a
  // container; the link is the control).
  const hasInteractiveInside = (el) => {
    const stack = childrenOf(el);
    let seen = 0;
    while (stack.length && seen < 200) {
      const n = stack.pop();
      seen += 1;
      if (SKIP_TAGS.has(tagOf(n))) continue;
      if (isInteractive(n, tagOf(n), roleOf(n))) return true;
      stack.push(...childrenOf(n));
    }
    return false;
  };
  // A clickable a keyboard can't reach: cursor: pointer set on the element itself (its parent's
  // cursor differs), outside any interactive element, with none inside it, not a label (a
  // label forwards its click to its control).
  const isPointerOnly = (el, tag, cs, insideInteractive) => {
    if (insideInteractive || tag === "label" || tag === "body" || tag === "html" || prop(cs, "cursor") !== "pointer") return false;
    const parent = parentOf(el);
    if (parent && parent.nodeType === 1 && prop(styleOf(parent), "cursor") === "pointer") return false;
    return !hasInteractiveInside(el);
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
  // Drawn: visible, with an area, not transparent through its ancestors, not clipped away.
  const isDrawn = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const cs = styleOf(el);
    if (prop(cs, "display") === "none" || prop(cs, "visibility") !== "visible" || isClippedAway(cs)) return false;
    const r = el.getBoundingClientRect();
    if (!(r.width > 1 || r.height > 1) || !(r.width > 0 && r.height > 0)) return false;
    for (let n = el; n && n.nodeType === 1; n = parentOf(n)) if (num(prop(styleOf(n), "opacity"), 1) === 0) return false;
    return true;
  };

  // ---------- the interactive elements, in document order ----------

  // Every exposed interactive element (not under aria-hidden or inert, not display:none), with
  // its order, whether it is drawn, why not, whether it is disabled, and whether it is a
  // pointer-only clickable. Shadow roots are walked and remembered, for their stylesheets.
  const roots = [];
  const enumerate = () => {
    const all = [];
    const body = document.body || document.documentElement;
    const stack = [{ el: body, disabled: false, opacity: 1, inside: false }];
    let visited = 0;
    while (stack.length) {
      if (visited >= LIMITS.nodes) {
        note("nodes", stack.length);
        break;
      }
      const { el, disabled: disabledAbove, opacity: opacityAbove, inside } = stack.pop();
      visited += 1;
      const tag = tagOf(el);
      if (SKIP_TAGS.has(tag)) continue;
      if (attr(el, "aria-hidden") === "true" || (el.hasAttribute && el.hasAttribute("inert"))) continue;
      const cs = styleOf(el);
      const display = prop(cs, "display");
      if (display === "none") continue;
      const role = roleOf(el);
      const disabled = disabledAbove || el.disabled === true || attr(el, "aria-disabled") === "true";
      const opacity = opacityAbove * num(prop(cs, "opacity"), 1);
      const interactive = display !== "contents" && isInteractive(el, tag, role);
      const pointerOnly = display !== "contents" && !interactive && isPointerOnly(el, tag, cs, inside);
      if (interactive || pointerOnly) {
        const rect = el.getBoundingClientRect();
        const hiddenBy =
          prop(cs, "visibility") !== "visible"
            ? "visibility"
            : opacity === 0
              ? "opacity"
              : isClippedAway(cs) || (rect.width <= 1 && rect.height <= 1)
                ? "clip"
                : !(rect.width > 0 && rect.height > 0)
                  ? "size"
                  : null;
        all.push({ el, order: all.length, tag, role, disabled, drawn: hiddenBy === null, hiddenBy, pointerOnly });
      }
      if (el.shadowRoot && !roots.includes(el.shadowRoot)) roots.push(el.shadowRoot);
      const kids = childrenOf(el);
      for (let i = kids.length - 1; i >= 0; i -= 1) stack.push({ el: kids[i], disabled, opacity, inside: inside || interactive || pointerOnly });
    }
    return all;
  };

  // The stand-in a hover and a screenshot use for a hidden native control: the control itself
  // when only its opacity hides it and it has an area to hover (Material's native inputs cover
  // their visual box); else its drawn label, the drawn sibling after it (a Tailwind `peer`) or
  // its drawn parent.
  const proxyOf = (e) => {
    if (e.drawn || e.disabled) return null;
    if (!(e.tag === "input" || e.tag === "select" || e.tag === "textarea" || ["checkbox", "radio", "switch", "slider"].includes(e.role))) return null;
    const r = e.el.getBoundingClientRect();
    if (e.hiddenBy === "opacity" && r.width >= 8 && r.height >= 8) return e.el;
    const candidates = [...Array.from(e.el.labels || [])];
    for (let n = parentOf(e.el), depth = 0; n && n.nodeType === 1 && depth < 3; n = parentOf(n), depth += 1) if (tagOf(n) === "label") candidates.push(n);
    if (e.el.nextElementSibling) candidates.push(e.el.nextElementSibling);
    candidates.push(parentOf(e.el));
    return candidates.find((c) => c && isDrawn(c)) || null;
  };

  // ---------- ink: the text and icon colours a user sees, and what they sit on ----------

  const radiusOf = (cs) => Math.max(0, ...["top-left", "top-right", "bottom-right", "bottom-left"].map((c) => num(prop(cs, `border-${c}-radius`))));
  const pseudoContent = (cs) => {
    const content = prop(cs, "content");
    if (none(content) || content === '""' || content === "''") return null;
    if (/^url\(/i.test(content)) return { image: true };
    const m = /^(["'])(.*)\1$/.exec(content);
    return { text: m ? m[2] : content };
  };
  const isIconText = (text, family) =>
    ICON_FONT.test(family) || /^[\uE000-\uF8FF\u2190-\u21FF\u2300-\u27BF\u2B00-\u2BFF]/.test(text) || /^\\[ef][0-9a-f]{3}$/i.test(text) || (text.length <= 2 && !/[\p{L}\p{N}]/u.test(text));

  // The colours of the text and icons at or inside `el`, each with every node from it up to the
  // root that paints under it (`stack`, nearest first: background colour, a background image,
  // opacity), the paint the analyser can't compose (`paints`), and its rect. `override(node,
  // property, pseudo)` gives a predicted value that replaces the computed one (the stylesheet
  // prediction); it returns null when no rule wins. Returns { inks, overridden, content }.
  const inkOf = (el, override, paintsExtra) => {
    let overridden = false;
    const ov = (node, name, pseudo) => {
      if (!override) return null;
      const value = override(node, name, pseudo || null);
      if (value === null || value === undefined) return null;
      overridden = true;
      return value;
    };
    // A predicted value of an inherited property (color, fill, stroke): the node's own, or an
    // ancestor's it inherits. Inheritance stops at a node whose computed value differs from its
    // parent's: that node sets its own value, so a value set above it doesn't reach it.
    const inherited = (node, name) => {
      if (!override) return null;
      for (let n = node; n && n.nodeType === 1; n = parentOf(n)) {
        const value = ov(n, name);
        if (value && !/^currentcolor$/i.test(value)) return value;
        if (value) return name === "color" ? null : colorOf(n);
        const parent = parentOf(n);
        if (!parent || parent.nodeType !== 1 || prop(styleOf(n), name) !== prop(styleOf(parent), name)) break;
      }
      return null;
    };
    const colorOf = (node) => inherited(node, "color") || prop(styleOf(node), "color");
    // An SVG shape's fill or stroke; one that equals the shape's colour is taken to be
    // currentColor, so it follows a predicted colour change.
    const shapePaint = (node, name) => {
      const value = inherited(node, name);
      if (value) return /^currentcolor$/i.test(value) ? colorOf(node) : value;
      const cs = styleOf(node);
      const own = prop(cs, name);
      return override && own === prop(cs, "color") ? colorOf(node) : own;
    };
    const paint = (node, name) => {
      const value = ov(node, name);
      if (value === null) return prop(styleOf(node), name);
      return /^currentcolor$/i.test(value) ? colorOf(node) : value;
    };
    const stackOf = (node) => {
      const stack = [];
      for (let n = node; n && n.nodeType === 1; n = parentOf(n)) {
        const cs = styleOf(n);
        const entry = {};
        const image = prop(cs, "background-image");
        if (!none(image)) entry.image = /gradient\(/.test(image) ? "gradient" : "image";
        const color = paint(n, "background-color");
        if (alphaOf(color) > 0) entry.bg = color;
        const opacity = num(ov(n, "opacity") ?? prop(cs, "opacity"), 1);
        if (opacity !== 1) entry.opacity = round(opacity);
        if (!entry.bg && !entry.image && entry.opacity === undefined) continue;
        if (stack.length >= LIMITS.stack) {
          note("stack");
          break;
        }
        stack.push(entry);
      }
      return stack;
    };
    // What paints between the ink and the page that the stack doesn't hold, from the ink's node
    // up to the interactive element: pseudo-element fills, inset shadows, filters, blend modes,
    // text effects, and positioned layers inside the element (a ripple or state layer).
    const paintsOf = (node) => {
      const out = new Set(paintsExtra || []);
      const ncs = styleOf(node);
      if (!none(prop(ncs, "text-shadow"))) out.add("text-shadow");
      if (num(prop(ncs, "-webkit-text-stroke-width")) > 0) out.add("text stroke");
      if (/text/.test(prop(ncs, "-webkit-background-clip") + prop(ncs, "background-clip"))) out.add("background-clip: text");
      for (let n = node; n && n.nodeType === 1; n = parentOf(n)) {
        const cs = styleOf(n);
        for (const pseudo of ["::before", "::after"]) {
          const ps = styleOf(n, pseudo);
          if (none(prop(ps, "content")) || prop(ps, "display") === "none") continue;
          if (alphaOf(prop(ps, "background-color")) > 0 || !none(prop(ps, "background-image")) || /inset/.test(prop(ps, "box-shadow"))) out.add(`${pseudo} fill`);
        }
        if (/\binset\b/.test(prop(cs, "box-shadow"))) out.add("inset box-shadow");
        if (!none(prop(cs, "filter"))) out.add("filter");
        if (!none(prop(cs, "backdrop-filter"))) out.add("backdrop-filter");
        if (!none(prop(cs, "mix-blend-mode"))) out.add("mix-blend-mode");
        if (n === el) break;
      }
      const chain = new Set();
      for (let n = node; n && n !== el; n = parentOf(n)) chain.add(n);
      const walk = childrenOf(el);
      let seen = 0;
      while (walk.length && seen < LIMITS.layerNodes) {
        const n = walk.shift();
        seen += 1;
        if (chain.has(n) || n === node || SKIP_TAGS.has(tagOf(n))) continue;
        const cs = styleOf(n);
        if (prop(cs, "display") === "none") continue;
        const position = prop(cs, "position");
        if (position === "absolute" || position === "fixed") {
          const fills = alphaOf(prop(cs, "background-color")) > 0 || !none(prop(cs, "background-image"));
          const pseudoFills = ["::before", "::after"].some((p) => {
            const ps = styleOf(n, p);
            return !none(prop(ps, "content")) && (alphaOf(prop(ps, "background-color")) > 0 || !none(prop(ps, "background-image")));
          });
          if (fills || pseudoFills) out.add(`layer ${groupOf(n)}`);
        }
        walk.push(...childrenOf(n));
      }
      return Array.from(out).slice(0, LIMITS.paints);
    };
    const textRect = (node) => {
      let box = null;
      if (typeof document.createRange === "function") {
        for (const child of Array.from(node.childNodes || [])) {
          if (child.nodeType !== 3 || !squash(child.nodeValue)) continue;
          const range = document.createRange();
          range.selectNodeContents(child);
          for (const r of Array.from(range.getClientRects() || [])) {
            if (!(r.width > 0 && r.height > 0)) continue;
            box = box
              ? { left: Math.min(box.left, r.left), top: Math.min(box.top, r.top), right: Math.max(box.right, r.left + r.width), bottom: Math.max(box.bottom, r.top + r.height) }
              : { left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + r.height };
          }
        }
      }
      return box ? rectOf({ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top }) : rectOf(node.getBoundingClientRect());
    };
    const inks = [];
    const content = { text: false, icon: false, image: false, pseudo: false, placeholder: false, control: false };
    const push = (node, ink) => {
      if (inks.length >= LIMITS.inks) return;
      inks.push({ selector: selectorOf(node), ...ink, stack: stackOf(ink.under || node), paints: paintsOf(node) });
      delete inks[inks.length - 1].under;
    };
    const stack = [el];
    let seen = 0;
    while (stack.length && inks.length < LIMITS.inks) {
      const node = stack.pop();
      if (seen++ >= LIMITS.inkNodes) {
        note("inkNodes");
        break;
      }
      const tag = tagOf(node);
      // aria-hidden icons and text are still seen, so they are measured too.
      if (SKIP_TAGS.has(tag)) continue;
      const cs = styleOf(node);
      if (prop(cs, "display") === "none") continue;
      const rect = node.getBoundingClientRect();
      // Visually hidden text (clipped, or 1 px) is for screen readers, not seen.
      const shown = prop(cs, "visibility") === "visible" && rect.width > 0 && rect.height > 0 && !isClippedAway(cs) && !(rect.width <= 1 && rect.height <= 1);
      const size = num(prop(cs, "font-size"));
      const weight = num(prop(cs, "font-weight"), 400);
      if (tag === "svg") {
        if (shown) {
          let color = null;
          const walk = [node];
          while (walk.length && !color) {
            const n = walk.shift();
            if (SHAPE_TAGS.has(tagOf(n))) {
              const fill = shapePaint(n, "fill");
              const stroke = shapePaint(n, "stroke");
              if (fill && fill !== "none" && alphaOf(fill) > 0) color = fill;
              else if (stroke && stroke !== "none" && alphaOf(stroke) > 0) color = stroke;
            }
            walk.push(...Array.from(n.children || []));
          }
          if (color) {
            content.icon = true;
            push(node, { kind: "icon", color, size, weight, length: 0, rect: rectOf(rect), under: parentOf(node) || node });
          }
        }
        continue;
      }
      if (tag === "img" || (tag === "input" && squash(attr(node, "type")).toLowerCase() === "image")) {
        if (shown) {
          content.image = true;
          push(node, { kind: "image", color: null, size, weight, length: 0, rect: rectOf(rect), under: parentOf(node) || node });
        }
        continue;
      }
      const mask = prop(cs, "mask-image") || prop(cs, "-webkit-mask-image");
      if (shown && !none(mask)) {
        content.icon = true;
        push(node, { kind: "icon", color: paint(node, "background-color"), size, weight, length: 0, rect: rectOf(rect), under: parentOf(node) || node });
        continue;
      }
      const image = prop(cs, "background-image");
      if (shown && node !== el && /url\(/i.test(image) && rect.width <= 96 && rect.height <= 96) {
        content.image = true;
        push(node, { kind: "image", color: null, size, weight, length: 0, rect: rectOf(rect) });
      }
      const text = ownText(node, tag);
      if (shown && text) {
        const icon = tag === "mat-icon" || ICON_FONT.test(prop(cs, "font-family")) || classesOf(node).some((c) => /^(material-icons|material-symbols)/.test(c));
        content[icon ? "icon" : "text"] = true;
        push(node, { kind: icon ? "icon" : "text", color: colorOf(node), size, weight, length: text.length, text: clip(text, LIMITS.text), rect: tag === "input" || tag === "textarea" || tag === "select" ? rectOf(rect) : textRect(node) });
      } else if (shown && (tag === "input" || tag === "textarea") && squash(attr(node, "placeholder"))) {
        const ph = styleOf(node, "::placeholder");
        content.placeholder = true;
        push(node, { kind: "placeholder", color: ov(node, "color", "placeholder") || prop(ph, "color") || colorOf(node), size, weight, length: squash(attr(node, "placeholder")).length, text: clip(squash(attr(node, "placeholder")), LIMITS.text), rect: rectOf(rect) });
      }
      if (shown && tag === "input" && GLYPH_INPUTS.has(squash(attr(node, "type")).toLowerCase())) content.control = true;
      if (shown && tag === "select") content.control = true;
      if (shown) {
        for (const pseudo of ["::before", "::after"]) {
          const ps = styleOf(node, pseudo);
          if (prop(ps, "display") === "none" || prop(ps, "visibility") === "hidden") continue;
          const glyph = pseudoContent(ps);
          if (!glyph) continue;
          content.pseudo = true;
          const name = pseudo.slice(2);
          if (glyph.image) {
            content.image = true;
            push(node, { kind: "image", color: null, size, weight, length: 0, pseudo: name, rect: rectOf(rect) });
            continue;
          }
          const psize = num(prop(ps, "font-size"), size);
          const icon = isIconText(glyph.text, prop(ps, "font-family"));
          content[icon ? "icon" : "text"] = true;
          const pcolor = ov(node, "color", name);
          push(node, {
            kind: icon ? "icon" : "text",
            color: pcolor ? (/^currentcolor$/i.test(pcolor) ? colorOf(node) : pcolor) : prop(ps, "color"),
            size: psize,
            weight: num(prop(ps, "font-weight"), weight),
            length: glyph.text.length,
            text: clip(glyph.text, LIMITS.text),
            pseudo: name,
            rect: rectOf(rect),
          });
        }
      }
      const kids = childrenOf(node);
      for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]);
    }
    return { inks, overridden, content };
  };

  // ---------- transitions ----------

  const finishTransitions = (el) => {
    const finish = (list) => {
      for (const a of list) {
        if (typeof a.transitionProperty !== "string" && !(a.constructor && a.constructor.name === "CSSTransition")) continue;
        try {
          a.finish();
        } catch {
          // An animation that can't finish keeps its current frame.
        }
      }
    };
    try {
      if (typeof el.getAnimations === "function") finish(el.getAnimations({ subtree: true }));
      for (let n = parentOf(el); n && n.nodeType === 1; n = parentOf(n)) if (typeof n.getAnimations === "function") finish(n.getAnimations());
    } catch {
      // No Web Animations API: values are read as they are.
    }
    fresh();
  };

  const page = () => ({
    url: location.origin && location.origin !== "null" ? `${location.origin}${location.pathname}${location.hash}` : location.protocol,
    viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 },
  });
  const canvasDark = () => {
    const rootStyle = styleOf(document.documentElement);
    const schemes = (prop(rootStyle, "color-scheme") || "normal").split(/\s+/);
    let prefersDark = false;
    try {
      prefersDark = Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
    } catch {
      prefersDark = false;
    }
    return schemes.includes("dark") && (!schemes.includes("light") || prefersDark);
  };
  // Per-width memory on window: the hover stores, the batches and the states run's names.
  const memory = () => {
    const kept = window.__angularKitStates;
    if (kept && typeof kept === "object" && kept.version === VERSION) return kept;
    window.__angularKitStates = { version: VERSION, hovers: {}, batches: {}, keys: {} };
    return window.__angularKitStates;
  };
  const shotOf = (el) => {
    const cs = styleOf(el);
    return {
      rect: rectOf(el.getBoundingClientRect()),
      dpr: window.devicePixelRatio || 1,
      border: SIDES.map((s) => (prop(cs, `border-${s}-style`) === "none" ? 0 : num(prop(cs, `border-${s}-width`)))),
      padding: SIDES.map((s) => num(prop(cs, `padding-${s}`))),
      radius: radiusOf(cs),
    };
  };

  // ---------- the hover record ----------

  if (target && target.nodeType === 1) {
    const all = enumerate();
    const here = page();
    const mem = memory();
    const width = String(here.viewport.width);
    let entry = null;
    for (let n = target; n && !entry; n = parentOf(n)) entry = all.find((e) => e.el === n) || null;
    let shotEl = entry ? entry.el : null;
    let via = entry ? (entry.el === target ? "element" : "descendant") : null;
    if (entry && !entry.drawn) {
      const proxy = proxyOf(entry);
      if (proxy && proxy !== entry.el) {
        via = "hidden";
        shotEl = entry.el;
      }
    }
    if (!entry) {
      for (const e of all) {
        const proxy = proxyOf(e);
        if (proxy && within(target, proxy)) {
          entry = e;
          shotEl = proxy;
          via = proxy === target ? "proxy" : "descendant";
          break;
        }
      }
    }
    const kept = mem.hovers[width];
    const store = kept && kept.url === here.url ? kept : (mem.hovers[width] = { url: here.url, entries: {} });
    let record = null;
    if (entry) {
      finishTransitions(entry.el);
      if (shotEl !== entry.el) finishTransitions(shotEl);
      const remembered = mem.keys[width] && typeof mem.keys[width].get === "function" ? mem.keys[width].get(entry.el) : null;
      let hovered = null;
      const scan = (root) => {
        let list = [];
        try {
          list = Array.from(root.querySelectorAll(":hover"));
        } catch {
          list = [];
        }
        for (const n of list) if (within(n, entry.el) || within(n, shotEl)) hovered = n;
        if (hovered && hovered.shadowRoot && hovered.shadowRoot !== root) scan(hovered.shadowRoot);
      };
      scan(document);
      const measured = hovered ? inkOf(shotEl, null) : { inks: [], content: null };
      record = {
        order: remembered ? remembered.order : entry.order,
        selector: remembered ? remembered.key : selectorOf(entry.el),
        now: { order: entry.order, selector: selectorOf(entry.el) },
        group: groupOf(entry.el),
        tag: entry.tag,
        via,
        through: via === "descendant" ? selectorOf(target) : null,
        shotSelector: selectorOf(shotEl),
        hovered: Boolean(hovered),
        hoveredSelector: hovered ? selectorOf(hovered) : null,
        disabled: entry.disabled,
        drawn: entry.drawn,
        // A native control only its opacity hides is hovered and screenshotted in place: the
        // screenshot shows the visual drawn under it.
        visible: !entry.drawn && shotEl === entry.el && proxyOf(entry) === entry.el ? true : isDrawn(shotEl),
        pointerOnly: entry.pointerOnly,
        shot: shotOf(shotEl),
        scroll: [round(window.scrollX || 0), round(window.scrollY || 0)],
        inks: measured.inks,
        content: measured.content,
      };
      store.entries[record.selector] = record;
    }
    const entries = Object.values(store.entries).sort((a, b) => a.order - b.order);
    return {
      kind: "angular-kit/visual-hover",
      version: VERSION,
      ...here,
      canvasDark: canvasDark(),
      target: record ? record.order : null,
      targetSelector: record ? record.selector : null,
      targetIs: record ? record.via : null,
      targetFound: Boolean(record),
      entries,
      limits: LIMITS,
      truncated,
    };
  }

  // ---------- the states collection ----------

  // ---------- stylesheet rules ----------

  // Removes :hover, :active and :focus-visible from one complex selector, except inside
  // :not(), and pseudo-elements (::before, ::after, legacy :before), so element.matches() can
  // test it; a compound left empty becomes *. Escapes, strings and attribute selectors are
  // kept as they are. `hoverPrefix` is the selector up to the compound that had :hover (the
  // element whose hover the rule waits for). Returns { selector, states, pseudo, hoverPrefix }.
  const stripStates = (text) => {
    let out = "";
    const states = new Set();
    let pseudo = null;
    let hoverSeen = false;
    let hoverPrefix = null;
    const fns = [];
    let i = 0;
    const emptyBefore = () => out === "" || /[\s>+~(,]$/.test(out);
    const star = (next) => (emptyBefore() && (next === undefined || /[\s>+~),]/.test(next)) ? "*" : "");
    while (i < text.length) {
      const ch = text[i];
      if (ch === "\\") {
        out += text.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        let j = i + 1;
        while (j < text.length && text[j] !== ch) j += text[j] === "\\" ? 2 : 1;
        out += text.slice(i, j + 1);
        i = j + 1;
        continue;
      }
      if (ch === "[") {
        let j = i + 1;
        while (j < text.length && text[j] !== "]") {
          if (text[j] === '"' || text[j] === "'") {
            const q = text[j];
            j += 1;
            while (j < text.length && text[j] !== q) j += text[j] === "\\" ? 2 : 1;
          }
          j += 1;
        }
        out += text.slice(i, j + 1);
        i = j + 1;
        continue;
      }
      if (ch === ":") {
        const double = text[i + 1] === ":";
        const m = /^::?([A-Za-z-]+)(\()?/.exec(text.slice(i));
        if (!m) {
          out += ch;
          i += 1;
          continue;
        }
        const name = m[1].toLowerCase();
        const next = text[i + m[0].length];
        if (!m[2] && (double || PSEUDO_ELEMENTS.test(name))) {
          pseudo = name;
          out += star(next);
          i += m[0].length;
          continue;
        }
        if (!double && !m[2] && Object.hasOwn(STATE_NAMES, name) && !fns.includes("not")) {
          states.add(STATE_NAMES[name]);
          if (name === "hover" && fns.length === 0) hoverSeen = true;
          out += star(next);
          i += m[0].length;
          continue;
        }
        if (m[2]) fns.push(name);
        out += m[0];
        i += m[0].length;
        continue;
      }
      if (fns.length === 0 && /[\s>+~]/.test(ch) && hoverSeen && hoverPrefix === null) hoverPrefix = out.trim();
      if (ch === "(") fns.push("");
      if (ch === ")") fns.pop();
      out += ch;
      i += 1;
    }
    if (hoverSeen && hoverPrefix === null) hoverPrefix = out.trim();
    return { selector: out.trim(), states: Array.from(states), pseudo, hoverPrefix };
  };
  // Top-level parts of a selector list.
  const splitList = (text) => {
    const parts = [];
    let depth = 0;
    let current = "";
    let quote = null;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "\\") {
        current += text.slice(i, i + 2);
        i += 1;
        continue;
      }
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "(" || ch === "[") depth += 1;
      else if (ch === ")" || ch === "]") depth -= 1;
      else if (ch === "," && depth === 0) {
        parts.push(current.trim());
        current = "";
        continue;
      }
      current += ch;
    }
    if (current.trim()) parts.push(current.trim());
    return parts;
  };
  // Selectors Level 4 specificity [ids, classes, types] of one complex selector: :is(), :not()
  // and :has() take their most specific argument, :where() counts nothing, :nth-child(… of S)
  // adds S's.
  const specificity = (sel) => {
    const total = [0, 0, 0];
    const add = (s) => {
      total[0] += s[0];
      total[1] += s[1];
      total[2] += s[2];
    };
    const most = (list) => splitList(list).map(specificity).reduce((a, b) => (compareSpec(b, a) > 0 ? b : a), [0, 0, 0]);
    const ident = (j) => {
      while (j < sel.length && (/[\w-]/.test(sel[j]) || sel.charCodeAt(j) > 127 || sel[j] === "\\")) j += sel[j] === "\\" ? 2 : 1;
      return j;
    };
    const balanced = (j) => {
      let depth = 1;
      let k = j;
      while (k < sel.length && depth > 0) {
        if (sel[k] === "\\") k += 1;
        else if (sel[k] === "(") depth += 1;
        else if (sel[k] === ")") depth -= 1;
        k += 1;
      }
      return k;
    };
    let i = 0;
    while (i < sel.length) {
      const ch = sel[i];
      if (ch === "\\") {
        i += 2;
      } else if (ch === "#") {
        total[0] += 1;
        i = ident(i + 1);
      } else if (ch === ".") {
        total[1] += 1;
        i = ident(i + 1);
      } else if (ch === "[") {
        total[1] += 1;
        while (i < sel.length && sel[i] !== "]") i += sel[i] === "\\" ? 2 : 1;
        i += 1;
      } else if (ch === ":") {
        const double = sel[i + 1] === ":";
        const start = i + (double ? 2 : 1);
        const end = ident(start);
        const name = sel.slice(start, end).toLowerCase();
        i = end;
        let args = null;
        if (sel[i] === "(") {
          const close = balanced(i + 1);
          args = sel.slice(i + 1, close - 1);
          i = close;
        }
        if (double || PSEUDO_ELEMENTS.test(name)) total[2] += 1;
        else if (name === "where") continue;
        else if (args !== null && ["is", "not", "has", "matches", "-webkit-any"].includes(name)) add(most(args));
        else if (args !== null && /^nth-(last-)?child$/.test(name) && /\sof\s/i.test(args)) {
          total[1] += 1;
          add(most(args.split(/\sof\s/i)[1]));
        } else total[1] += 1;
      } else if (/[A-Za-z_]/.test(ch) || sel.charCodeAt(i) > 127) {
        total[2] += 1;
        i = ident(i);
      } else i += 1;
    }
    return total;
  };
  const compareSpec = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  // A nested rule's selector made absolute: each unescaped & becomes the parent selector (in
  // :is() when the parent is a list), and a part without & is a descendant of the parent.
  const resolveNested = (text, parent) => {
    const parentText = splitList(parent).length > 1 ? `:is(${parent})` : parent;
    return splitList(text)
      .map((part) => {
        let out = "";
        let found = false;
        for (let i = 0; i < part.length; i += 1) {
          if (part[i] === "\\") {
            out += part.slice(i, i + 2);
            i += 1;
          } else if (part[i] === "&") {
            out += parentText;
            found = true;
          } else out += part[i];
        }
        return found ? out : `${parentText} ${part}`;
      })
      .join(", ");
  };
  const HOVER_ONLY = /^\s*(only\s+)?(screen\s+and\s+)?\(\s*(any-)?(hover\s*:\s*hover|pointer\s*:\s*fine)\s*\)\s*$/i;
  const mediaApplies = (text) => {
    if (!text || /^\s*all\s*$/i.test(text)) return true;
    try {
      if (window.matchMedia && window.matchMedia(text).matches) return true;
    } catch {
      return true;
    }
    return HOVER_ONLY.test(text);
  };
  const motionOf = (text) =>
    /prefers-reduced-motion\s*:\s*reduce/i.test(text || "") ? "reduce" : /prefers-reduced-motion\s*:\s*no-preference/i.test(text || "") ? "no-preference" : null;
  const supportsApplies = (text) => {
    try {
      return typeof CSS === "undefined" || typeof CSS.supports !== "function" || CSS.supports(text);
    } catch {
      return true;
    }
  };

  const stateRules = [];
  const baseRules = [];
  const motionRules = [];
  const sheets = { read: 0, rules: 0, unreadable: [] };
  const layerOrder = [];
  const layerRank = (name) => {
    if (name === null) return Infinity;
    if (!layerOrder.includes(name)) layerOrder.push(name);
    return layerOrder.indexOf(name);
  };
  let ruleOrder = 0;
  const declarations = (style) => {
    const names = [];
    for (let i = 0; i < (style.length || 0); i += 1) if (typeof style[i] === "string") names.push(style[i]);
    return names;
  };
  const important = (style, name, raw) =>
    /!important\s*$/i.test(raw) || (typeof style.getPropertyPriority === "function" && style.getPropertyPriority(name) === "important");
  const record = (style, selectorText, env, root) => {
    const names = declarations(style);
    if (!names.length) return;
    const motion = names.filter((n) => MOTION_PROPERTY.test(n));
    const order = ruleOrder++;
    for (const part of splitList(selectorText)) {
      const stripped = stripStates(part);
      if (!stripped.selector) continue;
      if (env.motion === "reduce") {
        if (motion.length) motionRules.push({ selector: stripped.selector, root, mode: "reduce" });
        continue;
      }
      if (!env.applies) continue;
      if (env.motion === "no-preference" && motion.length) motionRules.push({ selector: stripped.selector, root, mode: "no-preference" });
      const decl = {};
      const imp = {};
      const vars = {};
      for (const n of names) {
        if (n.startsWith("--")) vars[n] = squash(style.getPropertyValue(n));
        else if (PREDICTED.includes(n)) {
          const raw = squash(style.getPropertyValue(n));
          decl[n] = raw.replace(/\s*!important$/i, "");
          if (important(style, n, raw)) imp[n] = true;
        }
      }
      const spec = specificity(part);
      const layer = layerRank(env.layer);
      if (!stripped.states.length) {
        if (!Object.keys(decl).length) continue;
        if (baseRules.length >= LIMITS.baseRules) {
          note("baseRules");
          continue;
        }
        baseRules.push({ order, selector: stripped.selector, pseudo: stripped.pseudo, root, decl, imp, vars, spec, layer });
        continue;
      }
      if (stateRules.length >= LIMITS.stateRules) {
        note("stateRules");
        continue;
      }
      stateRules.push({
        order,
        selector: stripped.selector,
        states: stripped.states,
        pseudo: stripped.pseudo,
        hoverPrefix: stripped.hoverPrefix,
        root,
        properties: names.filter((n) => !n.startsWith("--")),
        decl,
        imp,
        vars,
        spec,
        layer,
        layout: stripped.pseudo ? [] : names.filter((n) => LAYOUT_PROPERTY.test(n)).map((n) => ({ property: n, value: squash(style.getPropertyValue(n)) })),
      });
    }
  };
  const walkRules = (rules, parent, env, root) => {
    for (const rule of Array.from(rules || [])) {
      if (sheets.rules >= LIMITS.rules) {
        note("rules");
        return;
      }
      sheets.rules += 1;
      const cssText = String(rule.cssText || "");
      if (rule.type === 7 || typeof rule.findRule === "function" || rule.type === 5 || rule.type === 6 || /^@(starting-style|font-face|page|keyframes)/i.test(cssText)) continue;
      if (Array.isArray(rule.nameList) || (rule.nameList && typeof rule.nameList.length === "number")) {
        for (const name of Array.from(rule.nameList)) layerRank(env.layer ? `${env.layer}.${name}` : name);
        continue;
      }
      if (rule.styleSheet) {
        const media = rule.media && rule.media.mediaText;
        const motion = motionOf(media);
        const layer = typeof rule.layerName === "string" ? (env.layer ? `${env.layer}.${rule.layerName}` : rule.layerName) : env.layer;
        readSheet(rule.styleSheet, { applies: env.applies && (motion ? true : mediaApplies(media)), motion: motion || env.motion, layer }, root);
        continue;
      }
      if (typeof rule.selectorText === "string" && rule.style) {
        const resolved = parent ? resolveNested(rule.selectorText, parent) : rule.selectorText;
        record(rule.style, resolved, env, root);
        if (rule.cssRules && rule.cssRules.length) walkRules(rule.cssRules, resolved, env, root);
      } else if (rule.style && parent) {
        record(rule.style, parent, env, root);
      } else if (rule.media) {
        const text = rule.media.mediaText || rule.conditionText || "";
        const motion = motionOf(text);
        walkRules(rule.cssRules, parent, { ...env, applies: env.applies && (motion ? true : mediaApplies(text)), motion: motion || env.motion }, root);
      } else if (typeof rule.conditionText === "string" && !rule.containerName && rule.containerQuery === undefined) {
        walkRules(rule.cssRules, parent, { ...env, applies: env.applies && supportsApplies(rule.conditionText) }, root);
      } else if (typeof rule.name === "string" && rule.cssRules) {
        // A layer block: its rules cascade by the layer's order.
        const layer = rule.name ? (env.layer ? `${env.layer}.${rule.name}` : rule.name) : `${env.layer || ""}#anonymous${ruleOrder}`;
        layerRank(layer);
        walkRules(rule.cssRules, parent, { ...env, layer }, root);
      } else if (rule.cssRules) {
        walkRules(rule.cssRules, parent, env, root);
      }
    }
  };
  const readSheet = (sheet, env, root) => {
    let rules = null;
    try {
      rules = sheet.cssRules;
    } catch {
      rules = null;
    }
    if (!rules) {
      if (sheets.unreadable.length < LIMITS.unreadable) sheets.unreadable.push(String(sheet.href || "(inline)"));
      else note("unreadable");
      return;
    }
    sheets.read += 1;
    const media = sheet.media && sheet.media.mediaText;
    const motion = motionOf(media);
    walkRules(rules, null, { applies: env.applies && (motion ? true : mediaApplies(media)), motion: motion || env.motion, layer: env.layer }, root);
  };

  const mem = memory();
  const here = page();
  const width = String(here.viewport.width);
  const all = enumerate();
  for (const root of [document, ...roots]) {
    for (const sheet of [...Array.from(root.styleSheets || []), ...Array.from(root.adoptedStyleSheets || [])]) readSheet(sheet, { applies: true, motion: null, layer: null }, root);
  }

  // The nodes each rule matches, once per selector and root.
  const matchCache = new Map();
  const matchesOf = (rule) => {
    const key = `${roots.indexOf(rule.root)}|${rule.selector}`;
    if (!matchCache.has(key)) {
      let nodes = [];
      try {
        nodes = Array.from(rule.root.querySelectorAll(rule.selector));
      } catch {
        nodes = [];
      }
      if (nodes.length > LIMITS.matched) {
        note("matched");
        nodes = nodes.slice(0, LIMITS.matched);
      }
      matchCache.set(key, new Set(nodes));
    }
    return matchCache.get(key);
  };
  for (const rule of stateRules) rule.nodes = matchesOf(rule);

  // ---------- the elements listed ----------

  // A hidden control a :hover rule reveals: a hover rule declaring opacity or visibility that
  // matches it or an ancestor. Its revealer is the element the rule's :hover is on.
  const revealRules = stateRules.filter((r) => r.states.includes("hover") && !r.pseudo && r.properties.some((p) => REVEAL.includes(p)));
  const revealerOf = (e) => {
    if (e.drawn || e.disabled || !["opacity", "visibility"].includes(e.hiddenBy)) return undefined;
    for (const rule of revealRules) {
      let matched = null;
      for (let n = e.el; n && n.nodeType === 1 && !matched; n = parentOf(n)) if (rule.nodes.has(n)) matched = n;
      if (!matched) continue;
      for (let n = matched; n && n.nodeType === 1; n = parentOf(n)) {
        try {
          if (rule.hoverPrefix && typeof n.matches === "function" && n.matches(rule.hoverPrefix)) return n;
        } catch {
          break;
        }
      }
      return parentOf(matched) || matched;
    }
    return undefined;
  };
  const candidates = [];
  for (const e of all) {
    if (e.disabled) continue;
    if (e.drawn) {
      candidates.push({ ...e, hidden: null });
      continue;
    }
    const revealer = revealerOf(e);
    if (revealer !== undefined) {
      candidates.push({ ...e, hidden: "revealed", revealerEl: revealer });
      continue;
    }
    const proxy = proxyOf(e);
    if (proxy) candidates.push({ ...e, hidden: "proxy", proxyEl: proxy });
  }
  // The batch at this width: a run continues where the last one at this width stopped, until
  // every listed element was in one.
  const keptBatch = mem.batches[width];
  const from = keptBatch && keptBatch.url === here.url && keptBatch.next !== null && keptBatch.next < candidates.length ? keptBatch.next : 0;
  const to = Math.min(candidates.length, from + LIMITS.elements);
  const batch = { index: Math.floor(from / LIMITS.elements), from, to, total: candidates.length, size: LIMITS.elements, next: to < candidates.length ? to : null };
  mem.batches[width] = { url: here.url, next: batch.next };
  if (from === 0) {
    mem.hovers[width] = { url: here.url, entries: {} };
    mem.keys[width] = typeof WeakMap === "function" ? new WeakMap() : null;
  }
  if (candidates.length > LIMITS.elements) note("elements", candidates.length - (to - from));
  const entries = candidates.slice(from, to).map((e) => ({ ...e, selector: selectorOf(e.el), group: groupOf(e.el) }));
  if (mem.keys[width]) for (const e of entries) mem.keys[width].set(e.el, { key: e.selector, order: e.order });
  const byElement = new Map(entries.map((e) => [e.el, e]));

  // Per listed element, the state rules that match it (self) or a node inside it (descendant).
  const summaries = new Map(entries.map((e) => [e, { hover: { self: 0, descendants: 0, properties: new Set(), layout: [] }, active: { self: 0, descendants: 0, properties: new Set() }, focusVisible: { self: 0, descendants: 0, properties: new Set() }, pseudoPaint: new Set() }]));
  const resolveVar = (value, node, vars, depth = 0) => {
    if (depth > 5 || !/var\(/.test(value)) return value;
    const replaced = value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\)[^()]*)*))?\)/g, (whole, name, fallback) => {
      const own = vars && Object.hasOwn(vars, name) ? vars[name] : prop(styleOf(node), name);
      return own || (fallback ? fallback.trim() : whole);
    });
    return replaced === value ? value : resolveVar(replaced, node, vars, depth + 1);
  };
  const toPx = (value, node) => {
    const v = String(value).trim().toLowerCase();
    if (v === "bold") return 700;
    const m = /^(-?\d*\.?\d+)(px|rem|em)?$/.exec(v);
    if (!m) return null;
    const n = parseFloat(m[1]);
    if (!m[2]) return n;
    if (m[2] === "px") return n;
    if (m[2] === "rem") return n * num(prop(styleOf(document.documentElement), "font-size"), 16);
    return n * num(prop(styleOf(node), "font-size"), 16);
  };
  const sameValue = (declared, current, node) => {
    if (declared === current) return true;
    const a = toPx(declared, node);
    const b = toPx(current, node);
    if (a !== null && b !== null) return Math.abs(a - b) < 0.5;
    if (/^normal$/i.test(declared) && /^(400|normal)$/.test(current)) return true;
    return false;
  };
  for (const rule of stateRules) {
    for (const node of rule.nodes) {
      for (let n = node; n; n = parentOf(n)) {
        const entry = byElement.get(n);
        if (!entry) continue;
        const summary = summaries.get(entry);
        if (rule.pseudo && rule.states.includes("hover") && rule.properties.some((p) => PSEUDO_PAINT.includes(p) || p.startsWith("background"))) summary.pseudoPaint.add(`::${rule.pseudo} fill on hover`);
        for (const state of rule.states) {
          const s = summary[state];
          if (n === node) s.self += 1;
          else s.descendants += 1;
          for (const p of rule.properties) s.properties.add(p);
          if (state !== "hover" || rule.states.length !== 1) continue;
          const position = prop(styleOf(node), "position");
          if (position === "absolute" || position === "fixed") continue;
          for (const { property, value } of rule.layout) {
            const declared = resolveVar(value, node, rule.vars);
            const current = prop(styleOf(node), property);
            if (sameValue(declared, current, node)) continue;
            if (s.layout.length < 10) s.layout.push({ property, value: declared, current, part: n === node ? "self" : selectorOf(node) });
          }
        }
        break;
      }
    }
  }

  // ---------- predicted hover and active colours ----------

  // The cascade for one node and property among the state rules allowed and the rules without
  // a state: !important first (layers reversed), then the layer (unlayered last wins), then
  // specificity, then order; an inline style beats every rule but an !important one. The
  // winner's value when it is a state rule; null when a rule without a state (or the inline
  // style) wins, so the computed value stands.
  const rootOfNode = (node) => (typeof node.getRootNode === "function" ? node.getRootNode() : document);
  const baseMatches = (rule, node) => {
    if (rule.root !== rootOfNode(node) && !(rule.root === document && rootOfNode(node) === document)) return false;
    try {
      return typeof node.matches === "function" && node.matches(rule.selector);
    } catch {
      return false;
    }
  };
  const beats = (a, b) => {
    if (Boolean(a.important) !== Boolean(b.important)) return Boolean(a.important);
    if (a.layer !== b.layer) return a.important ? a.layer < b.layer : a.layer > b.layer;
    const spec = compareSpec(a.spec, b.spec);
    if (spec !== 0) return spec > 0;
    return a.order > b.order;
  };
  const predictor = (allowed) => {
    const rules = stateRules.filter((r) => r.states.every((s) => allowed.includes(s)) && Object.keys(r.decl).length);
    return (node, name, pseudo) => {
      const pseudoName = pseudo || null;
      let best = null;
      for (const rule of rules) {
        if (!Object.hasOwn(rule.decl, name) || !rule.decl[name] || rule.pseudo !== pseudoName || !rule.nodes.has(node)) continue;
        const cand = { rule, important: Boolean(rule.imp[name]), layer: rule.layer, spec: rule.spec, order: rule.order };
        if (!best || beats(cand, best)) best = cand;
      }
      if (!best) return null;
      for (const rule of baseRules) {
        if (!Object.hasOwn(rule.decl, name) || rule.pseudo !== pseudoName) continue;
        const cand = { important: Boolean(rule.imp[name]), layer: rule.layer, spec: rule.spec, order: rule.order };
        if (beats(cand, best) && baseMatches(rule, node)) return null;
      }
      const inline = pseudoName ? null : node.style;
      if (inline && typeof inline.getPropertyValue === "function" && inline.getPropertyValue(name)) {
        const inlineImportant = typeof inline.getPropertyPriority === "function" && inline.getPropertyPriority(name) === "important";
        if (inlineImportant || !best.important) return null;
      }
      const value = resolveVar(best.rule.decl[name], node, best.rule.vars);
      return name === "opacity" ? value : /^currentcolor$/i.test(value) ? value : normalColor(value);
    };
  };
  const predictHover = predictor(["hover"]);
  const predictActive = predictor(["hover", "active"]);

  // ---------- motion ----------

  const seconds = (list) =>
    Math.max(0, ...String(list || "").split(",").map((t) => {
      const v = t.trim();
      return v.endsWith("ms") ? parseFloat(v) / 1000 : parseFloat(v) || 0;
    }));
  const prefersReduced = (() => {
    try {
      return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch {
      return false;
    }
  })();
  const motionMatches = new Map();
  for (const rule of motionRules) {
    for (const node of matchesOf(rule)) {
      const entry = byElement.get(node);
      if (entry) motionMatches.set(entry, [...(motionMatches.get(entry) || []), rule.mode]);
    }
  }
  const hasRipple = (el) => {
    const stack = [el];
    let seen = 0;
    while (stack.length && seen < 50) {
      const n = stack.pop();
      seen += 1;
      if (classesOf(n).some((c) => /(^|-)ripple($|-)/.test(c)) || (n.hasAttribute && (n.hasAttribute("matripple") || n.hasAttribute("mat-ripple")))) return true;
      stack.push(...Array.from(n.children || []));
    }
    return false;
  };

  // ---------- focus ----------

  const outlineOf = (cs) => {
    const style = prop(cs, "outline-style");
    const w = num(prop(cs, "outline-width"));
    return style === "none" || !(w > 0) ? "none" : { style, width: w, color: prop(cs, "outline-color"), offset: num(prop(cs, "outline-offset")) };
  };
  const effective = (cs, pseudo) => {
    const out = {};
    if (pseudo) {
      const content = prop(cs, "content");
      if (!content || content === "none" || content === "normal") return { content: "none" };
      out.content = clip(content, 40);
    }
    out.outline = outlineOf(cs);
    out["box-shadow"] = prop(cs, "box-shadow") || "none";
    for (const side of SIDES) {
      const w = num(prop(cs, `border-${side}-width`));
      const style = prop(cs, `border-${side}-style`);
      out[`border-${side}`] = !(w > 0) || style === "none" || style === "hidden" ? "none" : { width: w, style, color: prop(cs, `border-${side}-color`) };
    }
    const bg = prop(cs, "background-color");
    out["background-color"] = alphaOf(bg) > 0 ? bg : "transparent";
    out["background-image"] = prop(cs, "background-image") || "none";
    out.color = prop(cs, "color");
    const line = prop(cs, "text-decoration-line");
    out["text-decoration"] = !line || line === "none" ? "none" : { line, color: prop(cs, "text-decoration-color"), thickness: prop(cs, "text-decoration-thickness") };
    for (const name of ["transform", "scale", "translate", "filter", "opacity", "visibility"]) out[name] = prop(cs, name);
    return out;
  };
  const descendantsOf = (el) => {
    const out = [];
    const stack = childrenOf(el).reverse();
    while (stack.length && out.length < LIMITS.descendants) {
      const n = stack.pop();
      if (SKIP_TAGS.has(tagOf(n))) continue;
      out.push(n);
      const kids = childrenOf(n);
      for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]);
    }
    return out;
  };
  const snapshot = (el, kids) => {
    const cs = styleOf(el);
    return {
      parts: { self: effective(cs, false), "::before": effective(styleOf(el, "::before"), true), "::after": effective(styleOf(el, "::after"), true) },
      kids: kids.map((k) => effective(styleOf(k), false)),
      layout: Object.fromEntries(LAYOUT_SNAP.map((n) => [n, prop(cs, n)])),
      rect: el.getBoundingClientRect(),
      scroll: [window.scrollX || 0, window.scrollY || 0],
    };
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const deepActive = () => {
    let active = document.activeElement || null;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
    return active;
  };
  const focusVisibleNow = (el) => {
    try {
      return el.matches(":focus-visible");
    } catch {
      return null;
    }
  };
  // The background behind an element, from its ancestors (nearest layer first), for the focus
  // indicator's contrast.
  const backgroundOf = (cs, inheritedBg) => {
    const image = prop(cs, "background-image");
    if (!none(image)) return { layers: [], unknown: /gradient\(/.test(image) ? "gradient" : "image" };
    const color = prop(cs, "background-color");
    const alpha = alphaOf(color);
    if (!(alpha > 0)) return inheritedBg;
    if (alpha >= 1) return { layers: [color], unknown: null };
    return { layers: [color, ...inheritedBg.layers].slice(0, 8), unknown: inheritedBg.unknown };
  };
  const backgroundAbove = (el) => {
    const chain = [];
    for (let node = parentOf(el); node && node.nodeType === 1; node = parentOf(node)) chain.unshift(node);
    let bg = { layers: [], unknown: null };
    for (const node of chain) bg = backgroundOf(styleOf(node), bg);
    return bg;
  };
  const initial = deepActive();
  const primedEl = initial && initial !== document.body && initial !== document.documentElement ? initial : null;
  const primed = { selector: primedEl ? selectorOf(primedEl) : null, focusVisible: primedEl ? focusVisibleNow(primedEl) === true : false };
  const focusable = (e) => e.hidden === null && !e.pointerOnly && typeof e.el.focus === "function" && (typeof e.el.tabIndex !== "number" || e.el.tabIndex >= 0);
  const firsts = [];
  const rest = [];
  const seenGroups = new Set();
  for (const e of entries) {
    if (!focusable(e)) continue;
    if (seenGroups.has(e.group)) rest.push(e);
    else {
      seenGroups.add(e.group);
      firsts.push(e);
    }
  }
  const focusOrder = [...firsts, ...rest].sort((a, b) => (a.el === initial ? 1 : 0) - (b.el === initial ? 1 : 0));
  const focusResults = new Map();
  for (const e of focusOrder) {
    const el = e.el;
    const kids = descendantsOf(el);
    finishTransitions(el);
    const before = snapshot(el, kids);
    try {
      el.focus({ preventScroll: true });
    } catch {
      focusResults.set(e, { focused: false });
      continue;
    }
    finishTransitions(el);
    const active = deepActive();
    const focused = Boolean(active) && (active === el || within(active, el));
    if (!focused) {
      focusResults.set(e, { focused: false });
      continue;
    }
    const after = snapshot(el, kids);
    const changes = [];
    const changedParts = new Set();
    for (const part of ["self", "::before", "::after"]) {
      const a = before.parts[part];
      const b = after.parts[part];
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (same(a[key], b[key])) continue;
        changedParts.add(part);
        if (changes.length < LIMITS.changes) changes.push({ part, property: key, before: a[key] ?? "none", after: b[key] ?? "none" });
      }
    }
    kids.forEach((kid, i) => {
      for (const key of Object.keys(after.kids[i])) {
        if (same(before.kids[i][key], after.kids[i][key])) continue;
        if (changes.length < LIMITS.changes) changes.push({ part: "descendant", selector: selectorOf(kid), property: key, before: before.kids[i][key], after: after.kids[i][key] });
      }
    });
    const layout = [];
    const dx = after.scroll[0] - before.scroll[0];
    const dy = after.scroll[1] - before.scroll[1];
    const moved = [
      ["width", before.rect.width, after.rect.width],
      ["height", before.rect.height, after.rect.height],
      ["x", before.rect.left, after.rect.left + dx],
      ["y", before.rect.top, after.rect.top + dy],
    ];
    for (const [name, a, b] of moved) if (Math.abs(a - b) > 0.5) layout.push({ property: name, before: round(a), after: round(b) });
    for (const n of LAYOUT_SNAP) if (before.layout[n] !== after.layout[n]) layout.push({ property: n, before: before.layout[n], after: after.layout[n] });
    const parts = {};
    for (const part of changedParts) parts[part] = { before: before.parts[part], after: after.parts[part] };
    const behind = backgroundAbove(el);
    focusResults.set(e, {
      focused: true,
      focusVisible: focusVisibleNow(active),
      changes,
      parts,
      layout,
      behind,
      own: backgroundOf(styleOf(el), behind),
      inks: inkOf(el, null).inks,
    });
  }
  if (primedEl && typeof primedEl.focus === "function") {
    try {
      primedEl.focus({ preventScroll: true });
    } catch {
      // Focus stays where the last element left it.
    }
  } else {
    const active = deepActive();
    if (active && typeof active.blur === "function") active.blur();
  }
  fresh();

  // ---------- the collection ----------

  const groups = new Map();
  for (const e of entries) {
    if (!groups.has(e.group)) groups.set(e.group, { key: e.group, tag: e.tag, classes: classesOf(e.el).sort(), count: 0, members: [] });
    const g = groups.get(e.group);
    g.count += 1;
    if (g.members.length < LIMITS.members) g.members.push(e.selector);
  }
  const elements = entries.map((e) => {
    const cs = styleOf(e.el);
    const s = summaries.get(e);
    const transition = { property: prop(cs, "transition-property") || "all", duration: round(seconds(prop(cs, "transition-duration"))) };
    const animation = { name: prop(cs, "animation-name") || "none", duration: round(seconds(prop(cs, "animation-duration"))) };
    const moves = (transition.duration > 0 && transition.property !== "none") || (animation.name !== "none" && animation.duration > 0);
    const modes = motionMatches.get(e) || [];
    const pseudoPaint = Array.from(s.pseudoPaint);
    const hover = inkOf(e.el, predictHover, pseudoPaint);
    const pressed = inkOf(e.el, predictActive, pseudoPaint);
    const out = {
      order: e.order,
      selector: e.selector,
      group: e.group,
      tag: e.tag,
      role: e.role,
      rect: rectOf(e.el.getBoundingClientRect()),
      drawn: e.drawn,
      hidden: e.hidden,
      cursor: prop(cs, "cursor") || "auto",
      transition,
      animation,
      ripple: hasRipple(e.el),
      rules: {
        hover: { self: s.hover.self, descendants: s.hover.descendants, properties: Array.from(s.hover.properties).sort(), layout: s.hover.layout },
        active: { self: s.active.self, descendants: s.active.descendants, properties: Array.from(s.active.properties).sort() },
        focusVisible: { self: s.focusVisible.self, descendants: s.focusVisible.descendants, properties: Array.from(s.focusVisible.properties).sort() },
      },
      reducedMotion: moves ? (prefersReduced ? false : modes.length > 0) : null,
      focus: focusResults.get(e) || null,
      predicted: {
        hover: hover.overridden || pseudoPaint.length ? hover.inks : null,
        active: pressed.overridden ? pressed.inks : null,
      },
    };
    if (e.pointerOnly) out.pointerOnly = true;
    if (e.hidden === "proxy") out.proxy = selectorOf(e.proxyEl);
    if (e.hidden === "revealed") out.revealer = e.revealerEl ? selectorOf(e.revealerEl) : null;
    if (e.hidden) out.hiddenBy = e.hiddenBy;
    return out;
  });

  return {
    kind: "angular-kit/visual-states",
    version: VERSION,
    ...here,
    canvasDark: canvasDark(),
    primed,
    prefersReducedMotion: prefersReduced,
    sheets: { read: sheets.read, rules: sheets.rules, unreadable: sheets.unreadable, stateRules: stateRules.length, baseRules: baseRules.length, motionRules: motionRules.length, shadowRoots: roots.length },
    interactiveCount: all.length,
    batch,
    groups: Array.from(groups.values()),
    elements,
    counts: { interactive: all.length, listed: candidates.length, elements: elements.length, groups: groups.size, focused: Array.from(focusResults.values()).filter((f) => f.focused).length },
    limits: LIMITS,
    truncated,
  };
}
