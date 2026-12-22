// Issue records: every finding a tester (logic-tester, e2e-tester, visual-tester) or
// security-agent reports becomes one issue once the hook has checked its evidence.
// developer-agent gets the open issues in one batch to fix, then they are re-tested.
//
// issues/<session>/ISS-<n>.json      one issue, written whole:
//   { id, number, source, runId, architectureId, title, severity, category, ac: [..],
//     ticket, files: [..], location: [..], steps: [..], expected, actual, fix?, evidence: [..],
//     status, blocking, duplicateOf, duplicateCheck: { complete, unreadable: [..] },
//     history: [{ status, by, at, note }], createdAt, scenario?, check? }
//   fix: the change the reporter suggests (security-agent's findings); absent when none was given
//   scenario: the test plan scenario a tester found it in (lib/testing.mjs); check: the visual
//   audit check it reports (lib/visual-audit.mjs CHECKS); each absent when none was given
// issues/<session>/.lock             held while numbers are allocated or a status changes
//
// Several hook processes can record findings at the same instant. Numbers are allocated
// and every read-change-write runs under the session's issue lock, and every file is
// written whole (lib/write-whole.mjs), so readers never see half a file. The next number
// comes from the ISS-<n>.json names in the folder, not from the files that could be read,
// and a new issue never replaces an existing file, so no number is given out twice.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import path from "node:path";
import { EVIDENCE_DIR } from "./evidence.mjs";
import { toProjectPath } from "./integrity.mjs";
import { dataDir } from "./npm-install.mjs";
import { isInsidePath } from "./paths.mjs";
import { writeWhole } from "./write-whole.mjs";

export const SEVERITIES = ["critical", "high", "medium", "low"];
export const CATEGORIES = ["logic", "functional", "visual", "accessibility", "security"];
export const SOURCES = ["logic-tester", "e2e-tester", "visual-tester", "security-agent"];
export const ISSUE_STATUSES = ["open", "fixing", "fixed", "verified", "reopened", "accepted"];
export { EVIDENCE_DIR };

const SECURITY_SOURCE = "security-agent";
const SECURITY_CATEGORY = "security";
const ISSUE_ID = /^ISS-([1-9]\d*)$/;
const ISSUE_FILE = /^ISS-(\d+)\.json$/;
const LOCATION = /^(.+):(\d+)(?:-(\d+))?$/;
// Issues in these statuses are settled: a new finding like them is a new problem.
const SETTLED = ["verified", "accepted"];

// from -> statuses it may move to
const TRANSITIONS = {
  open: ["fixing", "accepted"],
  reopened: ["fixing", "accepted"],
  fixing: ["fixed", "open"],
  fixed: ["verified", "reopened"],
  verified: [],
  accepted: [],
};

const LOCK_TIMEOUT_MS = 3000;
const LOCK_RETRY_MS = 15;
// A holder keeps the lock for a few file operations and refreshes it after each issue
// it writes. A lock this old was left by a process that died while holding it. Writing
// one issue, retries included, stays well under it (lib/write-whole.mjs WRITE_RETRIES).
const LOCK_ABANDONED_MS = 2000;
const LOCK_HELD = ["EEXIST", "EPERM", "EACCES"];

const safeName = (value) => String(value || "unknown").replace(/[^\w-]/g, "_");
const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const show = (value) => (value === undefined ? "nothing" : JSON.stringify(value));
const unique = (items) => [...new Set(items)];

// A list field as an array: a single value counts as a one-item list, nothing as none.
const asList = (value) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);
// A list field of a validated finding as trimmed, non-empty strings.
const texts = (value) => asList(value).map(text).filter((s) => s !== "");

// A project path in one spelling: forward slashes, no "./", no doubled slashes.
const normPath = (value) => path.posix.normalize(text(value).replace(/\\/g, "/"));

// "src/a.ts:4" or "src/a.ts:4-9" in one spelling; a range of one line becomes "path:line".
function normLocation(value) {
  const m = LOCATION.exec(text(value));
  if (!m) return text(value);
  const [, file, start, end] = m;
  const s = Number(start);
  const e = end === undefined ? s : Number(end);
  return e === s ? `${normPath(file)}:${s}` : `${normPath(file)}:${s}-${e}`;
}

const locationPath = (location) => {
  const m = LOCATION.exec(location);
  return m ? normPath(m[1]) : null;
};

// ---------- validation ----------

// Checks that value names a file inside root, as a relative path. Returns the project
// path and the absolute path, or a problem.
function projectFile(root, value) {
  const raw = text(value).replace(/\\/g, "/");
  if (!raw) return { problem: "is empty" };
  if (path.posix.isAbsolute(raw) || path.win32.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) {
    return { problem: "is an absolute path; give it relative to the project root" };
  }
  if (raw.split("/").includes("..")) return { problem: 'contains ".."' };
  const rel = toProjectPath(root, raw);
  const abs = path.resolve(root, rel);
  if (!isInsidePath(root, abs)) return { problem: "is outside the project" };
  let stat;
  try {
    stat = statSync(abs);
  } catch {
    return { problem: "does not exist in the project" };
  }
  if (!stat.isFile()) return { problem: "is not a file" };
  return { rel, abs };
}

function lineCount(abs) {
  const content = readFileSync(abs, "utf8");
  if (content === "") return 0;
  const lines = content.split(/\r?\n/);
  return lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
}

// Each entry of a list field as text. An entry that isn't a plain value is a problem.
function entries(finding, key, problems) {
  const out = [];
  for (const item of asList(finding[key])) {
    if (item !== null && typeof item === "object") problems.push(`${key} has an entry that isn't a plain value: ${show(item)}`);
    else out.push(text(item));
  }
  return out;
}

// A finding as an agent reports it (parsed YAML):
// { title, severity, category, ac?, ticket?, files, location?, steps?, expected, actual, evidence? }
// Returns the problems found; none means the finding can be recorded.
export function validateFinding(finding, { root, source, acIds = [], ticketIds = [] } = {}) {
  if (!root) throw new Error("angular-agentic-kit: validateFinding needs the project root");
  if (!isMap(finding)) return [`the finding is not a mapping (got ${show(finding)})`];
  const problems = [];

  if (!SOURCES.includes(source)) problems.push(`source must be one of ${SOURCES.join(", ")} (got ${show(source)})`);
  if (!text(finding.title)) problems.push("title is missing");
  const severity = text(finding.severity);
  if (!SEVERITIES.includes(severity)) {
    problems.push(`severity must be one of ${SEVERITIES.join(", ")} (got ${show(finding.severity)})`);
  }
  const category = text(finding.category);
  if (!CATEGORIES.includes(category)) {
    problems.push(`category must be one of ${CATEGORIES.join(", ")} (got ${show(finding.category)})`);
  } else if (category === SECURITY_CATEGORY && source !== SECURITY_SOURCE && SOURCES.includes(source)) {
    problems.push(`category "security" may only be reported by security-agent, not ${source}`);
  } else if (source === SECURITY_SOURCE && category !== SECURITY_CATEGORY) {
    problems.push(`security-agent may only report category "security" (got "${category}")`);
  }
  if (!text(finding.expected)) problems.push("expected is missing");
  if (!text(finding.actual)) problems.push("actual is missing");

  for (const ac of entries(finding, "ac", problems)) {
    if (!acIds.includes(ac)) problems.push(`ac ${show(ac)} is not an acceptance criterion of the approved plan`);
  }
  if (finding.ticket !== undefined && finding.ticket !== null) {
    const ticket = text(finding.ticket);
    if (!ticketIds.includes(ticket)) problems.push(`ticket ${show(finding.ticket)} is not a ticket of the approved architecture`);
  }

  const files = entries(finding, "files", problems);
  if (files.length === 0) problems.push("files is missing; list the project files the issue is in");
  for (const file of files) {
    const { problem } = projectFile(root, file);
    if (problem) problems.push(`files entry ${show(file)} ${problem}`);
  }

  const locations = entries(finding, "location", problems);
  for (const location of locations) {
    const m = LOCATION.exec(location);
    if (!m) {
      problems.push(`location ${show(location)} must look like path:line or path:start-end`);
      continue;
    }
    const { problem, abs } = projectFile(root, m[1]);
    if (problem) {
      problems.push(`location ${show(location)}: the file ${problem}`);
      continue;
    }
    const start = Number(m[2]);
    const end = m[3] === undefined ? start : Number(m[3]);
    const count = lineCount(abs);
    if (start < 1) problems.push(`location ${show(location)}: lines start at 1`);
    else if (end < start) problems.push(`location ${show(location)}: the range ends before it starts`);
    else if (end > count) problems.push(`location ${show(location)}: the file has ${count} lines`);
  }

  const evidence = entries(finding, "evidence", problems);
  for (const item of evidence) {
    const { problem, rel, abs } = projectFile(root, item);
    if (problem) problems.push(`evidence ${show(item)} ${problem}`);
    else if (!rel.startsWith(`${EVIDENCE_DIR}/`) || !isInsidePath(path.join(root, EVIDENCE_DIR), abs)) {
      problems.push(`evidence ${show(item)} is not inside ${EVIDENCE_DIR}/`);
    }
  }
  if (source === SECURITY_SOURCE) {
    if (locations.length === 0) problems.push("location is missing; security-agent findings need at least one path:line");
  } else if (SOURCES.includes(source) && evidence.length === 0) {
    problems.push(`evidence is missing; ${source} findings need at least one file under ${EVIDENCE_DIR}/`);
  }

  entries(finding, "steps", problems);
  return problems;
}

// A failed acceptance criterion blocks, and so does anything critical or high. Security
// findings of medium severity do not.
export function isBlocking(issue) {
  if (issue.severity === "critical" || issue.severity === "high") return true;
  const failedAc = ["logic", "functional"].includes(issue.category) && asList(issue.ac).length > 0;
  return failedAc && issue.severity === "medium";
}

// ---------- storage ----------

const issuesDir = (sessionId) => path.join(dataDir(), "issues", safeName(sessionId));

function sessionDir(sessionId) {
  const dir = issuesDir(sessionId);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const asJson = (issue) => JSON.stringify(issue, null, 2);

const issueFile = (sessionId, number) => path.join(issuesDir(sessionId), `ISS-${number}.json`);

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Takes over a lock left by a dead holder. Renaming is atomic, so of several waiters
// only one moves it away. If the lock it moved turns out to be fresh, another waiter
// took over and re-locked in between, so it is put back.
function breakAbandonedLock(lock) {
  const moved = `${lock}.${process.pid}.${Date.now()}.abandoned`;
  try {
    if (Date.now() - statSync(lock).mtimeMs < LOCK_ABANDONED_MS) return;
    renameSync(lock, moved);
  } catch {
    return; // released or taken over by someone else
  }
  try {
    if (Date.now() - statSync(moved).mtimeMs < LOCK_ABANDONED_MS) {
      renameSync(moved, lock);
      return;
    }
  } catch {
    return;
  }
  rmSync(moved, { recursive: true, force: true });
}

// Runs fn(refresh) while holding the session's issue lock. Creating a directory is
// atomic, so exactly one process succeeds; the others retry until it is removed.
// fn calls refresh() between writes so a long batch never looks abandoned.
// On Windows, creating the lock just as the last holder removes it can fail with EPERM
// instead of EEXIST (seen with six processes recording at once): the removed folder can
// still be pending delete. EPERM and EACCES count as held too; a lasting one ends in the
// timeout, whose message names it.
function withIssueLock(sessionId, fn) {
  const lock = path.join(sessionDir(sessionId), ".lock");
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let lastError;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (!LOCK_HELD.includes(error.code)) throw error;
      lastError = error;
    }
    if (Date.now() >= deadline) {
      const why = lastError.code === "EEXIST" ? "" : ` (${lastError.message})`;
      throw new Error(`angular-agentic-kit: could not lock the issues of session ${sessionId} within ${LOCK_TIMEOUT_MS} ms${why}`);
    }
    breakAbandonedLock(lock);
    sleep(LOCK_RETRY_MS + Math.floor(Math.random() * LOCK_RETRY_MS));
  }
  const refresh = () => {
    const now = new Date();
    utimesSync(lock, now, now);
  };
  try {
    return fn(refresh);
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

// The ISS-<n>.json names in the session's folder. Creates no folder.
function issueFileNames(sessionId) {
  try {
    return readdirSync(issuesDir(sessionId)).filter((name) => ISSUE_FILE.test(name));
  } catch {
    return [];
  }
}

// Every issue of the session that could be read, ISS-1 first, and the issue files that
// couldn't be, as unreadable: [{ file, error }] (a file being replaced at that moment on
// Windows, or a damaged one). Creates no folder.
export function readIssues(sessionId) {
  const issues = [];
  const unreadable = [];
  for (const name of issueFileNames(sessionId)) {
    try {
      issues.push(JSON.parse(readFileSync(path.join(issuesDir(sessionId), name), "utf8")));
    } catch (error) {
      unreadable.push({ file: name, error: error.message });
    }
  }
  return { issues: issues.sort((a, b) => a.number - b.number), unreadable };
}

// Every issue of the session that could be read, ISS-1 first (readIssues lists the rest).
export const loadIssues = (sessionId) => readIssues(sessionId).issues;

const oneLine = (value) => String(value ?? "").replace(/\s*\r?\n\s*/g, " ").trim();

// Why the issue records can't be read, from readIssues' unreadable list, or null when
// every issue file could be. An issue file that can't be read could hold any issue, an
// open blocking one included, so the hooks decide nothing from the rest while one can't be.
export function unreadableReason(unreadable) {
  if (unreadable.length === 0) return null;
  const files = unreadable.map((u) => `${u.file} (${oneLine(u.error)})`).join("; ");
  return `issue records can't be read: ${files}; fix or remove them before continuing`;
}

// The lowest-numbered unsettled issue the new one repeats: same category, and either an
// identical location or a shared acceptance criterion plus a shared file.
function duplicateOf(issue, existing) {
  const match = existing.find((other) => {
    if (SETTLED.includes(other.status) || other.category !== issue.category) return false;
    if (issue.location.some((l) => other.location.includes(l))) return true;
    return issue.ac.some((a) => other.ac.includes(a)) && issue.files.some((f) => other.files.includes(f));
  });
  return match ? match.id : null;
}

// Records findings the caller already validated (validateFinding). Each becomes an open
// issue with the next number of the session: one past the highest ISS-<n>.json name in
// its folder, whether or not that file can be read. A finding that repeats an unsettled
// issue is still recorded, flagged with duplicateOf, and listed in `duplicates`. Throws,
// with code EEXIST, rather than replace an issue file that already has the number.
//
// An issue file that can't be read can't be compared, so the duplicate check may miss a
// match. A finding is recorded all the same: duplicateOf is a note for the people reading
// the issues and gates nothing, while dropping or delaying the finding would lose a
// reported problem. Each new issue's duplicateCheck says whether the check was complete
// and which files it couldn't compare against; `unreadable` returns those files.
export function recordFindings(sessionId, { source, runId, architectureId, findings = [] }) {
  if (findings.length === 0) return { created: [], duplicates: [], unreadable: [] };
  return withIssueLock(sessionId, (refresh) => {
    const { issues: existing, unreadable } = readIssues(sessionId);
    const duplicateCheck = { complete: unreadable.length === 0, unreadable: unreadable.map((u) => u.file) };
    let next = Math.max(0, ...issueFileNames(sessionId).map((name) => Number(ISSUE_FILE.exec(name)[1]))) + 1;
    const created = [];
    const duplicates = [];
    for (const finding of findings) {
      const number = next++;
      const at = new Date().toISOString();
      const issue = {
        id: `ISS-${number}`,
        number,
        source: String(source),
        runId: String(runId),
        architectureId: architectureId == null ? null : String(architectureId),
        title: text(finding.title),
        severity: text(finding.severity),
        category: text(finding.category),
        ac: unique(texts(finding.ac)),
        ticket: finding.ticket == null ? null : text(finding.ticket),
        files: unique(texts(finding.files).map(normPath)),
        location: unique(texts(finding.location).map(normLocation)),
        steps: texts(finding.steps),
        expected: text(finding.expected),
        actual: text(finding.actual),
        ...(text(finding.fix) ? { fix: text(finding.fix) } : {}),
        ...(text(finding.scenario) ? { scenario: text(finding.scenario) } : {}),
        ...(text(finding.check) ? { check: text(finding.check) } : {}),
        evidence: unique(texts(finding.evidence).map(normPath)),
        status: "open",
        blocking: false,
        duplicateOf: null,
        duplicateCheck: { ...duplicateCheck, unreadable: [...duplicateCheck.unreadable] },
        history: [{ status: "open", by: String(runId), at, note: `reported by ${source}` }],
        createdAt: at,
      };
      issue.blocking = isBlocking(issue);
      issue.duplicateOf = duplicateOf(issue, existing);
      writeWhole(issueFile(sessionId, number), asJson(issue), { overwrite: false });
      refresh();
      existing.push(issue);
      created.push(issue);
      if (issue.duplicateOf) duplicates.push({ id: issue.id, of: issue.duplicateOf });
    }
    return { created, duplicates, unreadable: duplicateCheck.unreadable };
  });
}

// Moves an issue to a new status and adds the change to its history. Throws on an
// unknown issue or a move the workflow does not allow.
export function setIssueStatus(sessionId, id, status, { by, note } = {}) {
  const m = ISSUE_ID.exec(String(id));
  if (!m) throw new Error(`angular-agentic-kit: unknown issue ${id} (issue ids look like ISS-1)`);
  if (!ISSUE_STATUSES.includes(status)) {
    throw new Error(`angular-agentic-kit: issue status must be one of ${ISSUE_STATUSES.join(", ")}, got ${status}`);
  }
  const file = issueFile(sessionId, Number(m[1]));
  if (!existsSync(file)) throw new Error(`angular-agentic-kit: unknown issue ${id} in session ${sessionId}`);
  return withIssueLock(sessionId, () => {
    let issue;
    try {
      issue = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw new Error(`angular-agentic-kit: unknown issue ${id} in session ${sessionId}`);
    }
    if (!TRANSITIONS[issue.status]?.includes(status)) {
      const allowed = TRANSITIONS[issue.status]?.length ? TRANSITIONS[issue.status].join(", ") : "nothing (it is settled)";
      throw new Error(`angular-agentic-kit: ${issue.id} is ${issue.status} and cannot move to ${status}; it can move to ${allowed}`);
    }
    const entry = { status, by: String(by), at: new Date().toISOString(), note: note == null ? null : String(note) };
    const updated = { ...issue, status, history: [...issue.history, entry] };
    writeWhole(file, asJson(updated));
    return updated;
  });
}

// The developer who owns every file the issue names (its files and location paths),
// or null when they span both developers' files or include a file neither owns.
export function ownerRole(issue, architecture) {
  const owned = architecture?.files || {};
  const paths = unique([...asList(issue.files).map(normPath), ...asList(issue.location).map(locationPath).filter(Boolean)]);
  if (paths.length === 0) return null;
  const all = (role) => {
    const list = new Set(asList(owned[role]).map(normPath));
    return paths.every((p) => list.has(p));
  };
  const ts = all("typescript-developer");
  const ui = all("ui-developer");
  if (ts && !ui) return "typescript-developer";
  if (ui && !ts) return "ui-developer";
  return null;
}

// ---------- text ----------

// A table cell: a `|` would end the cell early and a line break would end the row.
const cell = (value) => {
  const s = String(value ?? "").replace(/\s*\r?\n\s*/g, " ").trim();
  return s === "" ? "-" : s.replace(/\|/g, "\\|");
};

function acTicket(issue) {
  const ac = asList(issue.ac);
  const parts = [ac.length ? ac.join(", ") : "-", issue.ticket || "-"];
  return parts.every((p) => p === "-") ? "-" : parts.join(" / ");
}

const byNumber = (issues) => [...issues].sort((a, b) => a.number - b.number);

// What the duplicate check couldn't compare the issue against, or "" when it was complete.
// Issues recorded before duplicateCheck existed have none.
function duplicateGap(issue) {
  if (!issue.duplicateCheck || issue.duplicateCheck.complete !== false) return "";
  return `duplicates not fully checked: ${asList(issue.duplicateCheck.unreadable).join(", ")} could not be read`;
}

// The issues as a table for the records file. Scenario is the test plan scenario a tester
// found the issue in; "-" for security-agent's issues and verify-mode findings.
export function issuesTable(issues) {
  if (!issues.length) return "None.";
  const rows = byNumber(issues).map((i) =>
    [
      i.id,
      i.severity,
      i.blocking ? "yes" : "no",
      i.category,
      i.title,
      acTicket(i),
      i.scenario,
      i.status,
      i.source,
      [i.duplicateOf ? `possible duplicate of ${i.duplicateOf}` : "", duplicateGap(i)].filter(Boolean).join("; "),
    ]
      .map(cell)
      .join(" | "),
  );
  return [
    "| Issue | Severity | Blocking | Category | Title | AC / Ticket | Scenario | Status | Source | Notes |",
    "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
    ...rows.map((r) => `| ${r} |`),
  ].join("\n");
}

const UNASSIGNED = "unassigned: files span both layers or none — developer-agent decides or reports BLOCKED";

// Free text in a list item: later lines are indented into the item.
const indented = (value) => String(value ?? "").trimEnd().split(/\r?\n/).join("\n  ");
const codeList = (items) => (items.length ? items.map((i) => `\`${i}\``).join(", ") : "none");

// The hand-off document developer-agent gets for a fix round: every issue with what was
// expected, what happened, where, and who owns it.
export function issueBatchText(issues, architecture) {
  const sections = byNumber(issues).map((i) => {
    const steps = asList(i.steps);
    const lines = [
      `## ${i.id}: ${String(i.title).replace(/\s*\r?\n\s*/g, " ")}`,
      "",
      `- Severity: ${i.severity} (${i.blocking ? "blocking" : "not blocking"})`,
      `- Category: ${i.category}`,
      `- AC / Ticket: ${acTicket(i)}`,
      `- Owner: ${ownerRole(i, architecture) || UNASSIGNED}`,
      `- Reported by: ${i.source}, run ${i.runId}`,
      `- Status: ${i.status}`,
    ];
    if (i.duplicateOf) lines.push(`- Possible duplicate of ${i.duplicateOf}`);
    const gap = duplicateGap(i);
    if (gap) lines.push(`- Note: ${gap}`);
    lines.push(
      `- Files: ${codeList(asList(i.files))}`,
      `- Location: ${codeList(asList(i.location))}`,
      steps.length ? ["- Steps:", ...steps.map((s, n) => `  ${n + 1}. ${String(s).trimEnd().split(/\r?\n/).join("\n     ")}`)].join("\n") : "- Steps: none given",
      `- Expected: ${indented(i.expected)}`,
      `- Actual: ${indented(i.actual)}`,
      ...(i.fix ? [`- Suggested fix: ${indented(i.fix)}`] : []),
      `- Evidence: ${codeList(asList(i.evidence))}`,
    );
    return lines.join("\n");
  });
  return ["# Issues to fix", "", ...(sections.length ? sections.flatMap((s) => [s, ""]) : ["No issues.", ""])].join("\n");
}
