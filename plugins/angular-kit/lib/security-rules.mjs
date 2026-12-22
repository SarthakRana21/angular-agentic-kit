// Security rules checked on edits: no sanitizer bypasses, no running strings as code,
// no unsanitized HTML written into the DOM, and no hard-coded secrets. Only patterns
// that are dangerous wherever they appear are reported; anything that needs judgement
// is left to review. Like the Angular rules, only what an edit adds is reported.
// Script and HTML files get every rule; config files (JSON, YAML, .env, .properties,
// .ini, TOML, .npmrc) only the secret rules, read with each format's key/value syntax.

import { createHash } from "node:crypto";

const SCRIPT_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const HTML_FILE = /\.html$/i;
const TEST_FILE = /(?:[.-]spec|\.test|\.cy)\.(?:[cm]?[jt]s|[jt]sx)$/i;

// ---------- reading the code ----------

const blank = (text) => text.replace(/[^\r\n]/g, " ");

// A keyword or punctuation after which a `/` starts a regular expression, not a division.
const REGEX_AFTER_WORD = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const REGEX_AFTER_CHAR = new Set([..."(,=:[!&|?{};+-*%<>~^"]);
const LITERAL = "\0literal";

// Reads JavaScript or TypeScript: `code` is the text with comments and regular
// expressions blanked and the text inside string and template literals blanked (their
// quotes, and the code in `${}`, are kept), so offsets still match the text. `literals`
// lists each string and template literal: its offsets, its quote, its text and whether
// it has `${}`. A quote with no closing quote (an edit can start or end inside a
// literal) is read as code, and so is a template literal nested deeper than
// MAX_TEMPLATE_NESTING (real code nests two or three).
const MAX_TEMPLATE_NESTING = 16;

export function scanScript(text = "") {
  const n = text.length;
  const code = text.split("");
  const literals = [];
  // Backticks already read as code rather than a template literal. Each is tried once,
  // so text full of unclosed `${` takes linear time, not exponential.
  const unclosed = new Set();
  let nesting = 0;
  const blankRange = (from, to) => {
    for (let k = from; k < to; k++) if (code[k] !== "\n" && code[k] !== "\r") code[k] = " ";
  };

  // The end (after the closing quote) of the quoted string at i, or -1.
  function quoted(i) {
    for (let j = i + 1; j < n; j++) {
      const c = text[j];
      if (c === "\\") j++;
      else if (c === text[i]) return j + 1;
      else if (c === "\n" || c === "\r") return -1;
    }
    return -1;
  }

  // The end (after the flags) of the regular expression at i, or -1.
  function regexEnd(i) {
    let inClass = false;
    for (let j = i + 1; j < n; j++) {
      const c = text[j];
      if (c === "\\") j++;
      else if (c === "\n" || c === "\r") return -1;
      else if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) {
        let k = j + 1;
        while (k < n && /[a-z]/i.test(text[k])) k++;
        return k;
      }
    }
    return -1;
  }

  // The end (after the closing backtick) of the template literal at i, or -1. On -1
  // nothing it read is kept.
  function template(i) {
    if (unclosed.has(i)) return -1;
    if (nesting >= MAX_TEMPLATE_NESTING) {
      unclosed.add(i);
      return -1;
    }
    nesting++;
    const end = templateEnd(i);
    nesting--;
    return end;
  }

  function templateEnd(i) {
    const literalCount = literals.length;
    let interpolated = false;
    let segment = i + 1;
    for (let j = i + 1; j < n; j++) {
      const c = text[j];
      if (c === "\\") {
        j++;
      } else if (c === "`") {
        blankRange(segment, j);
        literals.push({ start: i, end: j + 1, quote: "`", value: text.slice(i + 1, j), interpolated });
        return j + 1;
      } else if (c === "$" && text[j + 1] === "{") {
        blankRange(segment, j);
        interpolated = true;
        const close = codeUntil(j + 2, true);
        if (close >= n) break;
        j = close;
        segment = close + 1;
      }
    }
    literals.length = literalCount;
    for (let k = i; k < n; k++) code[k] = text[k];
    unclosed.add(i);
    return -1;
  }

  // Reads code from i. Inside `${}` it stops at the closing brace and returns its offset.
  function codeUntil(i, inInterpolation) {
    let depth = 0;
    let prev = "";
    while (i < n) {
      const c = text[i];
      const d = text[i + 1];
      if (c === "/" && d === "/") {
        let e = i;
        while (e < n && text[e] !== "\n" && text[e] !== "\r") e++;
        blankRange(i, e);
        i = e;
        continue;
      }
      if (c === "/" && d === "*") {
        const close = text.indexOf("*/", i + 2);
        const e = close < 0 ? n : close + 2;
        blankRange(i, e);
        i = e;
        continue;
      }
      if (c === "'" || c === '"') {
        const e = quoted(i);
        if (e > 0) {
          literals.push({ start: i, end: e, quote: c, value: text.slice(i + 1, e - 1), interpolated: false });
          blankRange(i + 1, e - 1);
          prev = LITERAL;
          i = e;
          continue;
        }
      }
      if (c === "`") {
        const e = template(i);
        if (e > 0) {
          prev = LITERAL;
          i = e;
          continue;
        }
      }
      if (c === "/" && (prev === "" || REGEX_AFTER_CHAR.has(prev) || REGEX_AFTER_WORD.has(prev))) {
        const e = regexEnd(i);
        if (e > 0) {
          blankRange(i, e);
          prev = LITERAL;
          i = e;
          continue;
        }
      }
      if (inInterpolation) {
        if (c === "{") depth++;
        else if (c === "}" && depth-- === 0) return i;
      }
      if (/[\w$]/.test(c)) {
        let e = i;
        while (e < n && /[\w$]/.test(text[e])) e++;
        prev = text.slice(i, e);
        i = e;
        continue;
      }
      if (!/\s/.test(c)) prev = c;
      i++;
    }
    return n;
  }

  codeUntil(0, false);
  return {
    code: code.join(""),
    literals,
    startingAt: new Map(literals.map((l) => [l.start, l])),
    endingAt: new Map(literals.map((l) => [l.end, l])),
  };
}

// The offset of the `)` closing the `(` at open, or -1.
function closingParen(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "(") depth++;
    else if (code[i] === ")" && --depth === 0) return i;
  }
  return -1;
}

// The arguments of the call whose `(` is at open, as [start, end] offsets.
function callArguments(code, open) {
  const close = closingParen(code, open);
  const end = close < 0 ? code.length : close;
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < end; i++) {
    const c = code[i];
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) {
      args.push([start, i]);
      start = i + 1;
    }
  }
  if (code.slice(start, end).trim() || args.length > 0) args.push([start, end]);
  return args;
}

// The literal without `${}` that is all of code[from, to] (whitespace aside), or null.
function plainLiteralIn(scan, from, to) {
  const text = scan.code.slice(from, to);
  const lead = text.length - text.trimStart().length;
  const trail = text.length - text.trimEnd().length;
  const literal = scan.startingAt.get(from + lead);
  return literal && !literal.interpolated && literal.end === to - trail ? literal : null;
}

// Whether the value assigned at offset `from` is a plain literal: a literal without
// `${}` that ends the expression (followed by `;`, `,`, a closing bracket or a line end).
function assignsPlainLiteral(scan, from) {
  const space = /\s*/y;
  space.lastIndex = from;
  space.exec(scan.code);
  const literal = scan.startingAt.get(space.lastIndex);
  if (!literal || literal.interpolated) return false;
  const ending = /[^\S\r\n]*(?:[;,)\]}\r\n]|$)/y;
  ending.lastIndex = literal.end;
  return ending.test(scan.code);
}

// Whether `name(` at index is a method or function definition rather than a call:
// it follows `function`, a modifier or the start of a member, and its `)` is followed
// by a body or a return type.
function isDefinition(code, index, open) {
  const from = Math.max(0, index - 200);
  const before = code.slice(from, index);
  const memberStart = /(?:[{};,*\r\n]|\b(?:function|public|private|protected|static|async|override|get|set|abstract))\s*$/;
  if (!memberStart.test(before) && !(from === 0 && before.trim() === "")) return false;
  const close = closingParen(code, open);
  if (close < 0) return false;
  const body = /\s*[:{]/y;
  body.lastIndex = close + 1;
  return body.test(code);
}

// ---------- code rules ----------

const XSS_ADVICE =
  "the browser parses it as HTML without sanitizing, so anything user-controlled in it runs as script (XSS). " +
  "Bind it with Angular's [innerHTML], which sanitizes, or set textContent; never build HTML from data";

const GLOBAL_PREFIX = String.raw`(?:(?<![\w$.])|(?<=\b(?:window|globalThis|self|global)\s*\.\s*))`;
const BYPASS = /\bbypassSecurityTrust(?:Html|Script|Style|Url|ResourceUrl)\s*\(/g;
const EVAL = new RegExp(`${GLOBAL_PREFIX}eval\\s*\\(`, "g");
const FUNCTION = /(?<![\w$.])(new\s+)?Function\s*\(/g;
const TIMER = new RegExp(`${GLOBAL_PREFIX}(setTimeout|setInterval)\\s*\\(\\s*(?=['"\`])`, "g");
const DOCUMENT_WRITE = /(?<![\w$])document\s*\.\s*(writeln|write)\s*\(/g;
const HTML_PROPERTY = /\.\s*(innerHTML|outerHTML)(?![\w$])\s*(\+?=)(?![=>])/g;
const INSERT_HTML = /\.\s*insertAdjacentHTML\s*\(/g;
const SET_PROPERTY = /(?<![\w$])setProperty\s*\(/g;

// Calls that turn off Angular's sanitization. Tests may build a SafeValue to feed the
// code under test, so spec files are exempt.
function bypassRule(scan) {
  return [...scan.code.matchAll(BYPASS)]
    .filter((m) => !isDefinition(scan.code, m.index, m.index + m[0].length - 1))
    .map((m) => {
      const name = m[0].replace(/\s*\($/, "");
      return (
        `\`${name}()\`: turns off Angular's sanitization for this value, so anything user-controlled in it runs as script (XSS). ` +
        "Use Angular's template binding, which sanitizes, or the sanitizer's sanitize(); never bypassSecurityTrust*"
      );
    });
}

// Strings run as code. No test needs them, so spec files are checked too.
function codeExecutionRule(scan) {
  const { code } = scan;
  const found = [];
  for (const m of code.matchAll(EVAL)) {
    if (isDefinition(code, m.index, m.index + m[0].length - 1)) continue;
    found.push(
      "`eval()`: runs a string as code, so any data that reaches it can execute (code injection), and a strict Content Security Policy blocks it. " +
        "Call the code directly, or parse data with JSON.parse",
    );
  }
  for (const m of code.matchAll(FUNCTION)) {
    const start = m.index + (m[1] ? m[1].length : 0);
    if (isDefinition(code, start, m.index + m[0].length - 1)) continue;
    found.push(
      `\`${m[1] ? "new Function" : "Function"}()\`: compiles a string into code like eval() (code injection, blocked by a strict Content Security Policy). ` +
        "Write the function in the source instead",
    );
  }
  for (const m of code.matchAll(TIMER)) {
    found.push(`\`${m[1]}()\` with a string: the string is compiled and run like eval(). Pass a function instead: ${m[1]}(() => ..., ms)`);
  }
  for (const m of code.matchAll(DOCUMENT_WRITE)) {
    found.push(
      `\`document.${m[1]}()\`: writes raw, unsanitized HTML into the page (XSS) and blocks rendering. ` +
        "Render through Angular templates, or create elements with Renderer2",
    );
  }
  return found;
}

// HTML written into the DOM from anything but a plain string literal. Tests build DOM
// from their own fixtures, so spec files are exempt.
function domHtmlRule(scan) {
  const { code } = scan;
  const found = [];
  for (const m of code.matchAll(HTML_PROPERTY)) {
    if (assignsPlainLiteral(scan, m.index + m[0].length)) continue;
    found.push(`\`.${m[1]} ${m[2]}\` with a value that isn't a plain string literal: ${XSS_ADVICE}`);
  }
  for (const m of code.matchAll(INSERT_HTML)) {
    const html = callArguments(code, m.index + m[0].length - 1)[1];
    if (!html || plainLiteralIn(scan, ...html)) continue;
    found.push(`\`insertAdjacentHTML()\` with HTML that isn't a plain string literal: ${XSS_ADVICE}`);
  }
  for (const m of code.matchAll(SET_PROPERTY)) {
    const [, property, value] = callArguments(code, m.index + m[0].length - 1);
    const name = property && plainLiteralIn(scan, ...property)?.value;
    if ((name !== "innerHTML" && name !== "outerHTML") || !value || plainLiteralIn(scan, ...value)) continue;
    found.push(`\`setProperty(…, '${name}', …)\` with a value that isn't a plain string literal: Renderer2 sets it as is, so ${XSS_ADVICE}`);
  }
  return found;
}

// ---------- secrets ----------

const SECRET_ADVICE =
  "a secret committed to source is readable by everyone with the repository and, in front-end code, by every visitor in the shipped bundle. " +
  "Load secrets from the environment at build/deploy time (keep server-side secrets on the server), never commit them; if this one is real, revoke it";

// A token body that is a documented example or a run of one character, not a real key.
const FAKE_TOKEN = /example|(.)\1{5,}/i;

// Formats specific enough to be secrets wherever they appear, comments included.
const TOKENS = [
  {
    what: (m) => `private key block (\`-----BEGIN ${m[1]}PRIVATE KEY-----\`)`,
    re: /-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY-----(?:\s|\\[rn]|['"`+,])*(?:[A-Za-z-]+:[^\r\n\\'"`]*(?:\s|\\[rn]|['"`+,])+)*[A-Za-z0-9+/]{40,}/g,
    body: () => "",
  },
  { what: (m) => `AWS access key id (\`${m[0].slice(0, 4)}…\`)`, re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, body: (m) => m[0].slice(4) },
  {
    what: (m) => `GitHub token (\`${m[0].startsWith("github_pat_") ? "github_pat_" : m[0].slice(0, 4)}…\`)`,
    re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,251}|github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59,})\b/g,
    body: (m) => m[0].replace(/^(?:gh[pousr]_|github_pat_)/, ""),
  },
  { what: (m) => `Slack token (\`${m[0].slice(0, 5)}…\`)`, re: /\bxox[baprs]-[0-9A-Za-z]{10,}(?:-[0-9A-Za-z]+)+/g, body: (m) => m[0].slice(5) },
  { what: (m) => `Stripe live secret key (\`${m[0].slice(0, 8)}…\`)`, re: /\b[rs]k_live_[0-9A-Za-z]{24,}\b/g, body: (m) => m[0].slice(8) },
  { what: () => "npm access token (`npm_…`)", re: /\bnpm_[A-Za-z0-9]{36}\b/g, body: (m) => m[0].slice(4) },
];

const JWT = /(?<![\w-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{20,}(?![\w-])/g;
// Non-global copies for testing one value, compiled once: config files can hold
// thousands of values.
const TOKEN_TESTS = [...TOKENS.map(({ re }) => new RegExp(re.source)), new RegExp(JWT.source)];

function decodeJson(part) {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// A full signed JWT: a header that decodes to JSON naming a signing algorithm and a
// payload that decodes to JSON. Unsigned tokens (alg "none") authenticate nothing, and
// a Supabase anon key (role "anon") is public by design, so neither is a secret.
function isSecretJwt(token) {
  const [header, payload] = token.split(".");
  const h = decodeJson(header);
  const p = decodeJson(payload);
  return Boolean(h && p && typeof h.alg === "string" && h.alg.toLowerCase() !== "none" && p.role !== "anon");
}

const fingerprint = (value) => createHash("sha256").update(value).digest("hex").slice(0, 12);

// Secrets of a known format in the text, as { key, message }. The key tells two
// different secrets apart, the message never shows the secret.
function tokenSecrets(text, isTest, advice = SECRET_ADVICE) {
  const found = [];
  for (const { what, re, body } of TOKENS) {
    for (const m of text.matchAll(re)) {
      if (FAKE_TOKEN.test(body(m))) continue;
      found.push({ key: `${what(m)} ${fingerprint(m[0])}`, message: `${what(m)}: ${advice}` });
    }
  }
  if (!isTest) {
    for (const m of text.matchAll(JWT)) {
      if (!isSecretJwt(m[0])) continue;
      found.push({
        key: `jwt ${fingerprint(m[0])}`,
        message: `JSON Web Token (\`eyJ…\`): a signed token is a credential anyone can replay until it expires; ${advice}`,
      });
    }
  }
  return found;
}

const hasTokenSecret = (value) => TOKEN_TESTS.some((re) => re.test(value));

// Names whose value is a secret: the name ends with one of these (case and `_`/`-` ignored),
// so `dbPassword` and `API_KEY` count, `passwordPattern` and `apiKeyHeader` don't.
const SECRET_NAME = /(?:password|passwd|secret|secretkey|apikey|accesstoken|authtoken|privatekey|clientsecret)$/;
const isSecretName = (name) => SECRET_NAME.test(name.replace(/[_-]/g, "").toLowerCase());

// Values that stand in for a secret rather than being one: <your-key>, changeme, xxxx,
// your-..., example, build-time substitutions (${API_KEY}, __API_KEY__, %API_KEY%,
// #{ApiKey}#) and Python configparser interpolation (%(api_key)s).
const PLACEHOLDER =
  /<[^>]*>|\$\{|\{\{|__[A-Za-z0-9_]+__|%[A-Za-z0-9_]+%|%\(\w+\)s|#\{[^}]*\}|^\$[A-Za-z_]\w*$|change[-_]?me|x{3,}|\*{3,}|\.{3}|…|(?:^|[-_.])your(?:[-_.]|$)|^your|example|sample|dummy|placeholder|redacted|replace[-_]?(?:me|with|this)|fake|mock/i;
// Values shaped like something other than a secret: a dotted key (i18n, config path),
// a URL or a path.
const NOT_SECRET_SHAPE = /^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)+$|^[a-z][a-z0-9+.-]*:\/\/|^\.{0,2}\//i;
// Keys that are public by design. Google API keys (AIza…: Firebase web config, Maps
// JavaScript) ship to every browser and are restricted by referrer and Security Rules,
// Stripe publishable keys (pk_live_/pk_test_) and Mapbox public tokens (pk.) too.
const PUBLIC_KEY = /^AIza[0-9A-Za-z_-]{35}$|^pk_(?:live|test)_|^pk\./;

const MIN_SECRET_LENGTH = 16;

// A value that can be a real secret: long enough, no whitespace, and not a placeholder,
// another shape, a public key or a known-format token (reported on its own).
const mayBeSecret = (value) =>
  value.length >= MIN_SECRET_LENGTH &&
  !/\s/.test(value) &&
  !PLACEHOLDER.test(value) &&
  !NOT_SECRET_SHAPE.test(value) &&
  !PUBLIC_KEY.test(value) &&
  !hasTokenSecret(value);

// The name a literal is assigned to: `name = '…'`, `name: '…'`, `name: string = '…'`,
// `'name': '…'`, or null.
function assignedName(scan, literal) {
  const from = Math.max(0, literal.start - 200);
  const before = scan.code.slice(from, literal.start);
  const m = /(?:([A-Za-z_$][\w$]*)|(['"]))\s*\??\s*(?::\s*string\s*)?(?:(?<![=!<>+\-*/%&|^])=|:)\s*$/.exec(before);
  if (!m) return null;
  if (m[1]) return m[1];
  const keyEnd = from + m.index + 1;
  const key = scan.endingAt.get(keyEnd);
  return key && !key.interpolated ? key.value : null;
}

// A string literal of a secret-sounding name, long enough to be a real secret.
// Test fixtures use made-up credentials, so spec files are exempt.
function namedSecrets(scan) {
  const found = [];
  for (const literal of scan.literals) {
    if (literal.interpolated) continue;
    const value = literal.value;
    if (!mayBeSecret(value)) continue;
    const name = assignedName(scan, literal);
    if (!name || !isSecretName(name)) continue;
    found.push({
      key: `named ${name} ${fingerprint(value)}`,
      message: `\`${name}\` set to a hard-coded string (${value.length} characters): ${SECRET_ADVICE}`,
    });
  }
  return found;
}

// ---------- per file type ----------

const asItems = (messages) => messages.map((message) => ({ key: message, message }));

function scriptViolations(text, isTest) {
  const scan = scanScript(text);
  const items = asItems(codeExecutionRule(scan));
  if (!isTest) {
    items.push(...asItems(bypassRule(scan)), ...asItems(domHtmlRule(scan)), ...namedSecrets(scan));
  }
  return items;
}

const SCRIPT_ELEMENT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const JS_TYPE = /\btype\s*=\s*["']?\s*(?:(?:text|application)\/(?:java|ecma)script|module)\b/i;

// In a template or index.html: the code rules in <script> elements, secrets anywhere.
// Angular's [innerHTML] binding is sanitized, so markup itself is not checked.
function htmlViolations(text) {
  const markup = text.replace(/<!--[\s\S]*?-->/g, blank);
  const items = [];
  for (const m of markup.matchAll(SCRIPT_ELEMENT)) {
    if (/\btype\s*=/i.test(m[1]) && !JS_TYPE.test(m[1])) continue;
    const scan = scanScript(m[2]);
    items.push(...asItems(codeExecutionRule(scan)), ...asItems(bypassRule(scan)), ...asItems(domHtmlRule(scan)), ...namedSecrets(scan));
  }
  return items;
}

function violations(file, text) {
  if (HTML_FILE.test(file)) return [...htmlViolations(text), ...tokenSecrets(text, false)];
  const isTest = TEST_FILE.test(file);
  return [...scriptViolations(text, isTest), ...tokenSecrets(text, isTest)];
}

// ---------- config files ----------

const CONFIG_ADVICE =
  "a secret in a config file is readable by everyone with the repository once the file is committed. " +
  "Reference it instead (`${VAR}` from the environment, or the CI/deploy platform's secret store) and let a human provide the value; " +
  "if this one is real, revoke it";
const ENV_ADVICE =
  "agents shouldn't write real credentials, and a .env file with real values must never be committed. " +
  "Leave the value empty or a placeholder for a human to fill in, and keep the file git-ignored; " +
  "if this one is real and was ever committed or shared, revoke it";

// Lock files are generated by the package manager, not written by hand, and can be
// megabytes long; their integrity hashes would only be noise. yarn.lock and bun.lock
// don't have a config extension, so only these need leaving out.
const LOCK_FILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml)$/i;
const ENV_FILE = /(?:^|\/)\.env(?:\.[^/]+)?$/i;
const NPMRC_FILE = /(?:^|\/)\.npmrc$/i;
const CONFIG_EXTENSION = /\.(json|ya?ml|properties|ini|toml)$/i;
// .env templates list the variables with sample values; hooks/checks/files.mjs lets
// agents read the same names.
const ENV_TEMPLATE = /(?:^|\/)\.env\.(?:example|sample|template|defaults)$/i;
// Test data: config files in a test, spec or fixture folder, or named like one
// (`users.fixture.json`, `api.spec.json`). Test credentials are made up, so like spec
// files they are exempt from the secrets-by-name and JWT rules, not the other formats.
const TEST_CONFIG = /(?:^|\/)(?:tests?|__tests__|specs?|fixtures?|__fixtures__)\/|[.-](?:spec|test|fixtures?)\.(?:json|ya?ml|properties|ini|toml)$/i;
// Translation files hold display text, and a label such as
// `"CONFIRM_PASSWORD": "Passwortbestätigung"` is long enough to look like a secret.
const TRANSLATION_PATH = /(?:^|\/)(?:i18n|l10n|locales?|translations?)\//i;

function configFormat(file) {
  if (LOCK_FILE.test(file)) return null;
  if (ENV_FILE.test(file)) return "env";
  if (NPMRC_FILE.test(file)) return "npmrc";
  const extension = CONFIG_EXTENSION.exec(file)?.[1].toLowerCase();
  return extension === "yml" ? "yaml" : (extension ?? null);
}

const slashes = (file) => String(file || "").replace(/\\/g, "/");

// Whether the file is a config file checked for secrets.
export const isConfigFile = (file) => configFormat(slashes(file)) !== null;

// The value at the start of `text` (after the separator): the text inside quotes, or
// the plain text up to an inline comment. null when it isn't a one-line scalar: an
// unclosed quote, or (quotedOnly, TOML) an unquoted value, which is a number, date,
// array or table.
function scalar(text, inlineComment, quotedOnly = false) {
  const t = text.trim();
  const quote = t[0];
  if (quote === '"' || quote === "'") {
    for (let i = 1; i < t.length; i++) {
      if (t[i] === "\\" && quote === '"') i++;
      else if (t[i] === quote) return t.slice(1, i);
    }
    return null;
  }
  if (quotedOnly) return null;
  const comment = inlineComment?.exec(t);
  return (comment ? t.slice(0, comment.index) : t).trim();
}

const HASH_COMMENT = /\s#/;
const INI_COMMENT = /\s[;#]/;
const ENV_PAIR = /^(?:export\s+)?([A-Za-z_][\w.-]*)\s*=(.*)$/;

function envPair(line) {
  const m = ENV_PAIR.exec(line);
  if (!m) return null;
  const value = scalar(m[2], HASH_COMMENT);
  return value === null ? null : { name: m[1], value };
}

// `key: value`, `"key": value` and `- key: value`; a list item `- KEY=value` (Docker
// Compose environment lists) is read as env. Block scalars, anchors, aliases, tags and
// flow collections are skipped.
function yamlPair(line) {
  if (line.startsWith("#")) return null;
  const item = /^-(?:\s+|$)/.exec(line);
  const t = item ? line.slice(item[0].length) : line;
  let name;
  let rest;
  if (t[0] === '"' || t[0] === "'") {
    const close = t.indexOf(t[0], 1);
    const separator = close < 0 ? null : /^\s*:(?:\s|$)/.exec(t.slice(close + 1));
    if (!separator) return null;
    name = t.slice(1, close);
    rest = t.slice(close + 1 + separator[0].length);
  } else {
    const separator = /:(?:\s|$)/.exec(t);
    if (!separator) return item ? envPair(t) : null;
    name = t.slice(0, separator.index).trim();
    rest = t.slice(separator.index + 1);
  }
  if (/^\s*[|>&*!{[]/.test(rest)) return null;
  const value = scalar(rest, HASH_COMMENT);
  return value === null ? null : { name, value };
}

// `key=value` or `key: value`, split at the first `=` or `:`; no quoting, no inline comments.
function propertiesPair(line) {
  if (/^[#!]/.test(line)) return null;
  const separator = /[=:]/.exec(line);
  return separator ? { name: line.slice(0, separator.index).trim(), value: line.slice(separator.index + 1).trim() } : null;
}

// `key = value` (or `key: value`) under [sections], split at the first separator; .npmrc
// keys hold `:` (`//host/:_authToken=…`), so there only `=` separates.
function iniPair(line, separators = /[=:]/) {
  if (/^[;#[]/.test(line)) return null;
  const at = separators.exec(line)?.index;
  if (!at) return null;
  const value = scalar(line.slice(at + 1), INI_COMMENT);
  return value === null ? null : { name: line.slice(0, at).trim(), value };
}

// `key = "value"` or `key = 'value'`, keys bare, quoted or dotted (`database.password`).
function tomlPair(line) {
  if (/^[#[]/.test(line)) return null;
  const at = line.indexOf("=");
  if (at <= 0) return null;
  const value = scalar(line.slice(at + 1), null, true);
  return value === null ? null : { name: line.slice(0, at).trim().replace(/["']/g, ""), value };
}

const LINE_READERS = {
  env: envPair,
  yaml: yamlPair,
  properties: propertiesPair,
  ini: (line) => iniPair(line),
  npmrc: (line) => iniPair(line, /=/),
  toml: tomlPair,
};

// `"key": "value"` anywhere: JSON can put several pairs on one line, and an edit can
// start or end mid-object.
const JSON_PAIR = /"((?:[^"\\\r\n]|\\.)*)"\s*:\s*"((?:[^"\\\r\n]|\\.)*)"/g;

function configPairs(format, text) {
  if (format === "json") return [...text.matchAll(JSON_PAIR)].map((m) => ({ name: m[1], value: m[2] }));
  const read = LINE_READERS[format];
  const pairs = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    const pair = read(line.trim());
    if (pair) pairs.push(pair);
  }
  return pairs;
}

// npm's `_auth` holds base64 `user:password`.
const isConfigSecretName = (format, name) => isSecretName(name) || (format === "npmrc" && /(?:^|[:/])_auth$/.test(name));

// Secrets in a config file: the known formats anywhere, comments included, and values
// of secret-sounding keys.
function configViolations(file, format, text) {
  const sample = ENV_TEMPLATE.test(file) || TEST_CONFIG.test(file);
  const advice = format === "env" ? ENV_ADVICE : CONFIG_ADVICE;
  const items = tokenSecrets(text, sample, advice);
  if (sample || TRANSLATION_PATH.test(file)) return items;
  for (const { name, value } of configPairs(format, text)) {
    if (!isConfigSecretName(format, name) || !mayBeSecret(value)) continue;
    items.push({
      key: `named ${name} ${fingerprint(value)}`,
      message: `\`${name}\` set to a hard-coded value (${value.length} characters): ${advice}`,
    });
  }
  return items;
}

// ---------- added-only comparison ----------

// Items of `after` whose key isn't matched by one in `before`, counted like addedShortcuts.
function addedItems(before, after) {
  const counts = new Map();
  for (const { key } of before) counts.set(key, (counts.get(key) || 0) + 1);
  const added = [];
  for (const item of after) {
    const left = counts.get(item.key) || 0;
    if (left > 0) counts.set(item.key, left - 1);
    else added.push(item.message);
  }
  return added;
}

function collapse(messages) {
  const counts = new Map();
  for (const s of messages) counts.set(s, (counts.get(s) || 0) + 1);
  return [...counts].map(([s, n]) => (n > 1 ? `${s} (added ${n} times)` : s));
}

// Security problems the change adds, for script files (.ts, .js, .mjs, .cjs and the
// like), HTML and config files (secrets only). A problem is reported only when it
// occurs more often in `after` than in `before`; a secret replaced by a different
// secret counts as added. Pass the project-relative path: the test-data and
// translation exemptions look at its folders.
export function securityRuleViolations({ file, before = "", after = "" }) {
  const name = slashes(file);
  let check;
  if (SCRIPT_FILE.test(name) || HTML_FILE.test(name)) {
    check = (text) => violations(name, text);
  } else {
    const format = configFormat(name);
    if (!format) return [];
    check = (text) => configViolations(name, format, text);
  }
  return collapse(addedItems(check(before || ""), check(after || "")));
}
