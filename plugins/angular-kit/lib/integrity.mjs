// Integrity checks shared by the hooks: the rules text injected into sessions and
// subagents, shortcut detection for edits, and fact checks for plan-agent plans
// and architect-agent architectures.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkComponentTree, presentationalOwnership } from "./component-tree.mjs";
import { contractYaml } from "./contract-yaml.mjs";
import { projectPackage } from "./project-versions.mjs";
import { checkSecurityRelevance } from "./security-review.mjs";
import { isConfigFile } from "./security-rules.mjs";
import { checkAcceptanceCriteria, checkTickets, LAYER_ROLE } from "./tickets.mjs";

const RULES_FILE = fileURLToPath(new URL("../rules/integrity.md", import.meta.url));

export const integrityRules = () => readFileSync(RULES_FILE, "utf8");

// ---------- shortcut markers in edits ----------

// Code, templates and styles get the shortcut, Angular and security rules; config files
// (lib/security-rules.mjs isConfigFile) only the security rules' secret checks.
const CHECKED_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|html|scss|sass|less|css)$/i;
export const isCheckedFile = (file) => CHECKED_FILE.test(file);
export const isContentChecked = (file) => CHECKED_FILE.test(file) || isConfigFile(file);

const SHORTCUTS = [
  { what: "TypeScript error suppression", re: /@ts-(?:ignore|nocheck|expect-error)\b/g },
  { what: "lint suppression", re: /eslint-disable(?:-next-line|-line)?\b/g },
  { what: "`any` cast", re: /\bas\s+any\b|<any>/g },
  { what: "double cast through `unknown`", re: /\bas\s+unknown\s+as\b/g },
  {
    what: "skipped or focused test",
    re: /\b(?:it|test|describe)\.(?:skip|only)\s*\(|(?<![.\w$])(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/g,
  },
  { what: "empty catch block", re: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g },
];

// `//` comments (not the `//` in URLs or strings), block comments and HTML comments.
const COMMENT = /\/\*[\s\S]*?(?:\*\/|$)|<!--[\s\S]*?(?:-->|$)|(?<![:"'`\\\w])\/\/.*$/gm;
const SHORTCUT_COMMENT =
  /\b(?:TODO|FIXME|HACK|XXX|temporar(?:y|ily)|workaround|work around|for now|quick fix|stopgap|band-?aid|placeholder|not implemented)\b/i;

// Every shortcut in the text, as "<kind>: <matched text>".
export function findShortcuts(text = "") {
  const found = [];
  for (const { what, re } of SHORTCUTS) {
    for (const m of text.matchAll(re)) found.push(`${what}: ${m[0].replace(/\s+/g, " ").trim()}`);
  }
  for (const m of text.matchAll(COMMENT)) {
    if (SHORTCUT_COMMENT.test(m[0])) found.push(`comment excusing a shortcut: ${m[0].replace(/\s+/g, " ").trim()}`);
  }
  return found;
}

// Shortcuts the change adds: those found more often after it than before it, so
// editing a line next to an existing marker, or removing one, isn't flagged.
export function addedShortcuts(before, after) {
  const counts = new Map();
  for (const s of findShortcuts(before)) counts.set(s, (counts.get(s) || 0) + 1);
  const added = [];
  for (const s of findShortcuts(after)) {
    const left = counts.get(s) || 0;
    if (left > 0) counts.set(s, left - 1);
    else added.push(s);
  }
  return added;
}

// The text an Edit, MultiEdit or Write replaces and the text it writes, for the
// file types worth checking (isContentChecked). Returns null for other tools and file types.
export function editChange(tool, args = {}, cwd = process.cwd()) {
  const file = args.file_path;
  if (!file || !isContentChecked(file)) return null;
  if (tool === "Edit") return { file, before: args.old_string || "", after: args.new_string || "" };
  if (tool === "MultiEdit") {
    const edits = args.edits || [];
    return {
      file,
      before: edits.map((e) => e.old_string || "").join("\n"),
      after: edits.map((e) => e.new_string || "").join("\n"),
    };
  }
  if (tool === "Write") {
    const abs = path.resolve(cwd, file);
    return { file, before: existsSync(abs) ? readFileSync(abs, "utf8") : "", after: args.content || "" };
  }
  return null;
}

// ---------- plan and architecture fact checks ----------

const unquote = (value) => {
  const v = value.trim();
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1).replace(/\\(["\\])/g, "$1");
  return v;
};
export const squash = (text) => text.replace(/\s+/g, " ").trim();

// The last ```yaml fenced block of an agent's reply (its output contract), or the
// whole reply when it has none.
export function contractBlock(message = "") {
  const blocks = [...message.matchAll(/```ya?ml[^\S\r\n]*\r?\n([\s\S]*?)```/g)];
  return blocks.length > 0 ? blocks[blocks.length - 1][1].trimEnd() : message.trim();
}

// The text under a YAML key: the rest of its line plus every following line that is
// indented deeper (or is a list item at the same indent). Null when the key is absent.
export function sectionText(text, key) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = new RegExp(`^(\\s*)${key}:(.*)$`).exec(lines[i]);
    if (!m) continue;
    const indent = m[1].length;
    const body = [m[2]];
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      const lead = /^\s*/.exec(line)[0].length;
      if (line.trim() === "" || lead > indent || (lead === indent && /^\s*-\s/.test(line))) body.push(line);
      else break;
    }
    return body.join("\n");
  }
  return null;
}

// evidence entries read straight from the text, for replies whose YAML doesn't parse:
// { source: "path:line", quote: "..." }, quote single- or double-quoted, as a block
// mapping (quote on the next line) or a flow mapping ({ ..., source: "...", quote: '...' }).
function evidenceFromText(message) {
  const re = /source:\s*["']?([^"'\n,{}]+?):(\d+)["']?\s*,?\s*quote:\s*('(?:[^']|'')*'|"(?:[^"\\]|\\.)*")/g;
  return [...message.matchAll(re)].map((m) => ({ file: m[1].trim(), line: Number(m[2]), quote: unquote(m[3]) }));
}

// evidence entries from the parsed contract, with problems for malformed ones.
function evidenceFromData(list, problems) {
  const entries = [];
  (Array.isArray(list) ? list : []).forEach((entry, i) => {
    const source = /^(.+):(\d+)$/.exec(String(entry?.source ?? "").trim());
    const quote = entry?.quote;
    if (!source || quote === undefined || quote === null || typeof quote === "object") {
      problems.push(`evidence entry ${i + 1} needs source: "path:line" and quote: '<the exact text of that line>'`);
    } else {
      entries.push({ file: source[1].trim(), line: Number(source[2]), quote: String(quote) });
    }
  });
  return entries;
}

function inside(root, abs) {
  const rel = path.relative(root, abs);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function readLines(abs) {
  try {
    return readFileSync(abs, "utf8").split(/\r?\n/);
  } catch {
    return null;
  }
}

const VERSION = /^\s*version:\s*["']?(\d+(?:\.\d+){0,2})/m;

// The Angular version the contract claims. A parsed string is used as is; an unquoted
// version like 19.10 parses as a number, so it is read from the text instead.
function claimedVersion(message, data) {
  if (!data) return VERSION.exec(message)?.[1];
  const version = data.angular_context?.version;
  if (typeof version === "string") return /^\d+(?:\.\d+){0,2}/.exec(version.trim())?.[0];
  if (typeof version === "number") return VERSION.exec(sectionText(contractBlock(message), "angular_context") || "")?.[1];
  return undefined;
}

// Checks the evidence citations and the Angular version an agent's reply claims. With
// the parsed contract (`data`) it reads its `evidence` list; without one (the YAML
// doesn't parse) it reads the entries from the text.
function checkFacts(message, root, who, data) {
  const problems = [];

  const evidence = data ? evidenceFromData(data.evidence, problems) : evidenceFromText(message);
  if (evidence.length === 0 && problems.length === 0) {
    problems.push(`the ${who} has no \`evidence\` entries (source: "path:line", quote: '...') backing its claims`);
  }
  for (const { file, line, quote } of evidence) {
    const abs = path.resolve(root, file);
    const lines = inside(root, abs) ? readLines(abs) : null;
    if (!lines) {
      problems.push(`evidence ${file}:${line}: file not found in the project`);
    } else if (line < 1 || line > lines.length) {
      problems.push(`evidence ${file}:${line}: the file has only ${lines.length} lines`);
    } else if (!squash(lines.slice(Math.max(0, line - 3), line + 2).join("\n")).includes(squash(quote))) {
      problems.push(`evidence ${file}:${line}: the quote "${quote}" is not at that line (actual: "${squash(lines[line - 1])}")`);
    }
  }

  const planned = claimedVersion(message, data);
  const actual = projectPackage("@angular/core", root)?.version;
  if (planned && actual) {
    const a = actual.split(".");
    if (planned.split(".").some((part, i) => part !== a[i])) {
      problems.push(`angular_context.version is ${planned}, but the project's @angular/core is ${actual}`);
    }
  }
  return problems;
}

// The parsed output contract, with a problem when it doesn't parse.
function parsedContract(message) {
  const { data, error } = contractYaml(message);
  return { data, problems: error ? [`the YAML block doesn't parse: ${error}`] : [] };
}

// Checks a plan's factual claims, its acceptance criteria and its optional
// security_relevance field (lib/security-review.mjs). Returns the problems found, the
// acceptance criteria ids and the parsed contract (null when it doesn't parse).
export function checkPlan(message, root) {
  const { data, problems } = parsedContract(message);
  problems.push(...checkFacts(message, root, "plan", data));
  if (!data) return { problems, acIds: [], data };
  const criteria = checkAcceptanceCriteria(data);
  problems.push(...criteria.problems, ...checkSecurityRelevance(data));
  return { problems, acIds: criteria.acIds, data };
}

// Checks an architecture's factual claims, its tickets and its component tree against
// the project and the approved plan's acceptance criteria; each presentational
// component's file must be in a ui ticket (lib/component-tree.mjs presentationalOwnership).
// Returns the problems found,
// the tickets, each developer role's files, the component map and the presentational
// components (lib/component-tree.mjs; null and [] without a valid tree) and the parsed
// contract (null when it doesn't parse).
export function checkArchitecture(message, root, acIds = []) {
  const { data, problems } = parsedContract(message);
  problems.push(...checkFacts(message, root, "architecture", data));
  if (!data) {
    const files = Object.fromEntries(Object.values(LAYER_ROLE).map((role) => [role, []]));
    return { problems, tickets: [], files, componentMap: null, presentational: [], data };
  }
  const result = checkTickets(data, { root, acIds });
  const tree = checkComponentTree(data, root);
  problems.push(...result.problems, ...tree.problems, ...presentationalOwnership(root, tree.presentational, result.tickets));
  return { problems, tickets: result.tickets, files: result.files, componentMap: tree.map, presentational: tree.presentational, data };
}

// Project-relative path with forward slashes, for comparing planned and edited files.
export const toProjectPath = (root, file) => path.relative(root, path.resolve(root, file)).split(path.sep).join("/");
