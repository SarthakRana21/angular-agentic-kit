// Hand-off files: the approved plan and architecture, and the issues of the current fix
// round, written as Markdown files that an agent reads with the Read tool, instead of
// receiving them inside its start context, and a record of which agent has read which file.
//
// handoff/<session>/plan.md                         the approved plan
// handoff/<session>/architecture.md                 the approved architecture, with its component map
// handoff/<session>/issues.md                       the current fix round's batch of issues
//                                                   (lib/issues.mjs issueBatchText)
// handoff-reads/<session>/<agent_id>/<sha256>       agent_id has read the file whose comparable path hashes to <sha256>
//
// Several hook processes can record reads at the same instant, so each (agent, file)
// pair has its own marker file and only its existence counts.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./npm-install.mjs";
import { comparablePath } from "./paths.mjs";
import { writeWhole } from "./write-whole.mjs";

const safeName = (value) => String(value || "unknown").replace(/[^\w-]/g, "_");

const DOCUMENTS = {
  plan: { file: "plan.md", title: "Approved plan" },
  architecture: { file: "architecture.md", title: "Approved architecture" },
};
const ISSUES_FILE = "issues.md";

export function handoffDir(sessionId) {
  return path.join(dataDir(), "handoff", safeName(sessionId));
}

// A fenced block whose fence is longer than any backtick run in the text, so the text
// cannot close it.
export function fenced(text, lang = "") {
  const body = String(text).replace(/\n+$/, "");
  const longestRun = Math.max(0, ...(body.match(/`+/g) || []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}${lang}\n${body}\n${fence}\n`;
}

// A note, when given, goes between the title and the YAML. An architecture's component
// map (lib/component-tree.mjs), when it has one, follows its contract.
function markdown(title, { id, text, note, componentMap }) {
  const intro = note ? `${String(note).trim()}\n\n` : "";
  const map = componentMap ? `\n## Component map\n\n${fenced(componentMap, "text")}` : "";
  return `# ${title} (id ${id})\n\n${intro}${fenced(text, "yaml")}${map}`;
}

// plan / architecture: { id, text, note?, componentMap? } writes the document, null removes it, and a
// missing key leaves it as it is.
export function writeHandoff(sessionId, { plan, architecture } = {}) {
  const dir = handoffDir(sessionId);
  mkdirSync(dir, { recursive: true });
  for (const [key, doc] of Object.entries({ plan, architecture })) {
    if (doc === undefined) continue;
    const file = path.join(dir, DOCUMENTS[key].file);
    if (doc === null) {
      rmSync(file, { force: true });
      continue;
    }
    if (typeof doc !== "object" || doc.text === undefined || doc.text === null) {
      throw new TypeError(`angular-agentic-kit: writeHandoff needs ${key} as { id, text } or null`);
    }
    writeWhole(file, markdown(DOCUMENTS[key].title, doc));
  }
  return handoffFiles(sessionId);
}

// Writes another file of the session's hand-off folder whole, and returns its path.
export function writeHandoffFile(sessionId, name, text) {
  const dir = handoffDir(sessionId);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeWhole(file, text);
  return file;
}

// The current fix round's issues: text writes the file whole, null removes it.
export function writeIssuesHandoff(sessionId, text) {
  if (text === null) {
    rmSync(path.join(handoffDir(sessionId), ISSUES_FILE), { force: true });
    return handoffFiles(sessionId);
  }
  writeHandoffFile(sessionId, ISSUES_FILE, String(text));
  return handoffFiles(sessionId);
}

// A copy of the integrity rules in the hand-off folder. Agents read the rules from
// here, so the plugin's own folder (beyond its skills) stays unreadable to them.
// Rewritten only when the text differs, so readers rarely race a rename.
export function writeRulesCopy(sessionId, text) {
  const dir = handoffDir(sessionId);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "integrity-rules.md");
  if (!existsSync(file) || readFileSync(file, "utf8") !== text) writeWhole(file, text);
  return file;
}

export function handoffFiles(sessionId) {
  const dir = handoffDir(sessionId);
  const files = {};
  for (const [key, { file }] of Object.entries(DOCUMENTS)) {
    const abs = path.join(dir, file);
    files[key] = existsSync(abs) ? abs : null;
  }
  const issues = path.join(dir, ISSUES_FILE);
  files.issues = existsSync(issues) ? issues : null;
  return files;
}

function readMarker(sessionId, agentId, file) {
  const hash = createHash("sha256").update(comparablePath(file)).digest("hex");
  return path.join(dataDir(), "handoff-reads", safeName(sessionId), safeName(agentId), hash);
}

// Two processes marking the same pair write the same content, and only the marker's
// existence is ever checked, so no lock or rename is needed.
export function markRead(sessionId, agentId, file) {
  const marker = readMarker(sessionId, agentId, file);
  mkdirSync(path.dirname(marker), { recursive: true });
  writeFileSync(marker, comparablePath(file));
}

export function unreadFiles(sessionId, agentId, required) {
  return required.filter((file) => !existsSync(readMarker(sessionId, agentId, file)));
}
