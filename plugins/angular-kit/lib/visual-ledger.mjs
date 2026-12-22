// visual-tester's measurement ledger: which Chrome DevTools calls its run made, in order, and the
// SHA-256 of every file those calls wrote. The guardrail records it at PostToolUse of each
// call (hooks/checks/browser.mjs onBrowserToolDone); it reads the calls back at PreToolUse to
// require hover -> hover record -> screenshot per element, and the report check
// (hooks/checks/reports/tester.mjs) accepts an audit, states or hover file, or a hover
// screenshot, only when the ledger holds it with the same hash: written by the plugin's own
// script or by the screenshot tool, and not changed since.
//
// visual-ledger/<session>/<run>.json   { calls: [{ tool, uid, filePath, sourcePath, args, script, at }],
//                                        files: { <path>: { path, sha256, kind, at } } }
//
// Every read-modify-write runs under the session's slot lock (lib/workflow-state.mjs).

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./npm-install.mjs";
import { comparablePath } from "./paths.mjs";
import { withSlotLock } from "./workflow-state.mjs";
import { writeWhole } from "./write-whole.mjs";

const MAX_CALLS = 40;
const safeName = (value) => String(value || "unknown").replace(/[^\w-]/g, "_");
const ledgerFile = (sessionId, runId) => path.join(dataDir(), "visual-ledger", safeName(sessionId), `${safeName(runId)}.json`);

function read(sessionId, runId) {
  try {
    const data = JSON.parse(readFileSync(ledgerFile(sessionId, runId), "utf8"));
    return { calls: Array.isArray(data.calls) ? data.calls : [], files: data.files && typeof data.files === "object" ? data.files : {} };
  } catch {
    return { calls: [], files: {} };
  }
}

function write(sessionId, runId, ledger) {
  const file = ledgerFile(sessionId, runId);
  mkdirSync(path.dirname(file), { recursive: true });
  writeWhole(file, JSON.stringify(ledger));
}

// The SHA-256 of a file's bytes, or null when it can't be read.
export function fileHash(file) {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

// Records one finished call, and the file it wrote ({ path, kind }) with its hash when given.
export function recordVisualCall(sessionId, runId, call, written = null) {
  withSlotLock(sessionId, () => {
    const ledger = read(sessionId, runId);
    ledger.calls = [...ledger.calls, { ...call, at: new Date().toISOString() }].slice(-MAX_CALLS);
    if (written) {
      const sha256 = fileHash(written.path);
      if (sha256) ledger.files[comparablePath(written.path)] = { path: written.path, sha256, kind: written.kind, at: new Date().toISOString() };
    }
    write(sessionId, runId, ledger);
  });
}

// The run's calls, oldest first.
export function visualCalls(sessionId, runId) {
  return read(sessionId, runId).calls;
}

// The ledger's entry for a file, or null.
export function visualFile(sessionId, runId, file) {
  return read(sessionId, runId).files[comparablePath(file)] ?? null;
}

// Why a file isn't a measurement of this run, or null: not in the ledger, of another kind, or
// changed since the call that wrote it.
export function provenanceProblem(sessionId, runId, file, kinds) {
  const entry = visualFile(sessionId, runId, file);
  if (!entry) return "wasn't written by this run's Chrome DevTools calls (the plugin's scripts through evaluate_script, or take_screenshot)";
  if (!kinds.includes(entry.kind)) return `was written as ${entry.kind}, not ${kinds.join(" or ")}`;
  if (fileHash(file) !== entry.sha256) return "changed after the call that wrote it";
  return null;
}
