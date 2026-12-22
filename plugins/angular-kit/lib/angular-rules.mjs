// Angular coding rules checked on edits: interfaces kept out of component files,
// no `any` types, built-in control flow instead of structural directives (Angular 17+),
// and the Angular 20 style for class/style bindings, inputs/outputs and effects in tests.
// Like addedShortcuts in integrity.mjs, only what an edit adds is reported.

const TS_FILE = /\.(?:ts|mts|cts)$/i;
const DECLARATION_FILE = /\.d\.(?:ts|mts|cts)$/i;
const HTML_FILE = /\.html$/i;
const COMPONENT_FILE = /\.component\.(?:ts|mts|cts)$/i;
const COMPONENT_DECORATOR = /@Component\s*\(/;

// The major version of "22.3.0", "^20.1.0" or "~17", or null when there is none.
export function angularMajor(version) {
  const m = /(\d+)/.exec(version || "");
  return m ? Number(m[1]) : null;
}

// Replaces each character of a match with a space, keeping line breaks so that
// line-anchored patterns still line up.
const blank = (text) => text.replace(/[^\r\n]/g, " ");

// Comments in TypeScript, matched together with string literals so that a `//`
// inside a string isn't taken for a comment.
const TS_TOKENS = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|'(?:[^'\\\r\n]|\\.)*'|"(?:[^"\\\r\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
const isComment = (token) => token.startsWith("/");

// TypeScript without comments; string and template literals kept (inline templates live there).
const tsWithoutComments = (text) => text.replace(TS_TOKENS, (t) => (isComment(t) ? blank(t) : t));
// TypeScript without comments or literals: only the code itself.
export const tsCodeOnly = (text) => text.replace(TS_TOKENS, blank);
const htmlWithoutComments = (text) => text.replace(/<!--[\s\S]*?-->/g, blank);

// ---------- rules ----------

const INTERFACE = /^[^\S\r\n]*(?:export\s+)?(?:default\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/gm;

function interfaceRule(modelsDir) {
  const dir = modelsDir.replace(/[\\/]+$/, "");
  return (code) =>
    [...code.matchAll(INTERFACE)].map(
      (m) => `interface \`${m[1]}\` in a component file: move it to ${dir} and import it`,
    );
}

// `any` as a type: an annotation (`x: any`, `x: any[]`, `(x: any)`), a cast (`as any`),
// or a type argument or union member (`Promise<any>`, `Map<string, any>`, `string | any`, `() => any`).
const ANY_TYPES = [
  /:\s*any\b(?![\w$])/g,
  /\bas\s+any\b(?![\w$])/g,
  /(?:[<,|&]|=>)\s*any\b(?![\w$.(])/g,
];
const ANY_ADVICE =
  "use a proper type instead of `any`. If it is an API response whose shape you don't know, " +
  "stop and ask for the response object's shape (or report back that you need it) instead of guessing";

function anyRule(code) {
  const found = [];
  for (const re of ANY_TYPES) {
    for (const m of code.matchAll(re)) found.push(`\`${m[0].replace(/\s+/g, " ").trim()}\`: ${ANY_ADVICE}`);
  }
  return found;
}

const DIRECTIVES = /\*ng(?:If|For|SwitchCase|SwitchDefault)\b|\[ngSwitch\]/g;

function directiveRule(text) {
  return [...text.matchAll(DIRECTIVES)].map((m) => `\`${m[0]}\` found: Use @if, @for, and @switch control flow instead.`);
}

const CLASS_STYLE = /\[ng(?:Class|Style)\]|\bng(?:Class|Style)\s*=|\bNg(?:Class|Style)\b/g;
const IO_DECORATOR = /@(Input|Output)\s*\(/g;
const FLUSH_EFFECTS = /\bTestBed\.flushEffects\s*\(/g;

function angular20Rule(text, isTs) {
  const found = [];
  for (const m of text.matchAll(CLASS_STYLE)) {
    const what = m[0].replace(/\s+/g, "");
    found.push(`\`${what}\` found: use \`[class.x]\` / \`[style.x]\` bindings instead of ngClass / ngStyle`);
  }
  if (!isTs) return found;
  for (const m of text.matchAll(IO_DECORATOR)) {
    found.push(`\`@${m[1]}()\` decorator: use input() / output() (and model() for two-way binding) instead`);
  }
  for (const m of text.matchAll(FLUSH_EFFECTS)) {
    found.push("`TestBed.flushEffects()`: use `TestBed.tick()` instead");
  }
  return found;
}

// ---------- added-only comparison ----------

// Items of `after` beyond those already in `before`, counted like addedShortcuts.
function addedItems(before, after) {
  const counts = new Map();
  for (const s of before) counts.set(s, (counts.get(s) || 0) + 1);
  const added = [];
  for (const s of after) {
    const left = counts.get(s) || 0;
    if (left > 0) counts.set(s, left - 1);
    else added.push(s);
  }
  return added;
}

// One line per distinct violation, with the count when the edit adds it more than once.
function collapse(items) {
  const counts = new Map();
  for (const s of items) counts.set(s, (counts.get(s) || 0) + 1);
  return [...counts].map(([s, n]) => (n > 1 ? `${s} (added ${n} times)` : s));
}

// Violations the change adds: a marker is reported only when it occurs more often in
// `after` than in `before`. `fileText` (the whole file after the edit, or "") is used
// only to tell whether a TypeScript file is a component.
export function angularRuleViolations({
  file,
  before = "",
  after = "",
  fileText = "",
  angularVersion = null,
  modelsDir = "src/app/models",
}) {
  const name = String(file || "");
  const isTs = TS_FILE.test(name) && !DECLARATION_FILE.test(name);
  const isHtml = HTML_FILE.test(name);
  if (!isTs && !isHtml) return [];

  const major = angularMajor(angularVersion);
  const isComponent =
    isTs && (COMPONENT_FILE.test(name) || COMPONENT_DECORATOR.test(fileText || "") || COMPONENT_DECORATOR.test(after || ""));
  const checkInterfaces = interfaceRule(modelsDir || "src/app/models");

  const violations = (text) => {
    const found = [];
    const markup = isTs ? tsWithoutComments(text) : htmlWithoutComments(text);
    if (isTs) {
      const code = tsCodeOnly(text);
      if (isComponent) found.push(...checkInterfaces(code));
      found.push(...anyRule(code));
    }
    if (major !== null && major >= 17) found.push(...directiveRule(markup));
    if (major !== null && major >= 20) found.push(...angular20Rule(markup, isTs));
    return found;
  };

  return collapse(addedItems(violations(before || ""), violations(after || "")));
}
