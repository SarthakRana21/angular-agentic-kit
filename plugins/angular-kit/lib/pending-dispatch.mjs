// Pending dispatches: an Agent call the guardrail let through whose run hasn't started yet.
// SubagentStart doesn't see the prompt, so a new run can only take a dispatch by order.
// With two pending, two runs started together could take each other's, so a dispatch is
// let through only while no other of its kind is pending. Several hook processes can run at
// once (an agent may start several agents in one message), so each dispatch is its own file:
// a dispatch writes its file first and then looks for others. Of two racing dispatches the
// later one to look always sees the other's file, so at most one is let through (both may
// be refused). A new run takes its dispatch by renaming the file, which only one run can do.
//
// <kind>/<session>/<toolUseId>.json   { toolUseId, ...entry, at }
//
// Used for security-agent (kind "security-pending", lib/security-review.mjs),
// testing-agent (kind "testing-pending", lib/testing.mjs), and the human's approval of a
// plan at architect-agent's dispatch and of dropping the old plan at a new request
// (kinds "plan-approval-pending" and "plan-reset-pending", lib/plan-runs.mjs). Those two
// wait on a permission prompt, so they pass a longer ttlMs, and an `ended` test that drops
// a dispatch whose Agent call already got its result (a refused prompt) before it expires.

import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./npm-install.mjs";
import { renameWhole, writeWhole } from "./write-whole.mjs";

// A dispatch older than this belongs to an Agent call that never started its run: it was
// refused or cancelled after the guardrail let it through. In a recorded session (Claude
// Code 2.1.337, 52 Agent calls, up to 7 in one message) the subagent's SubagentStart hook had
// finished at most 2.3 s after the message holding its Agent call, whenever no human was
// asked to permit the call. 30 s is 13 times that. A dispatch that waits longer (a
// permission prompt) expires, and its run reports BLOCKED for want of a dispatch.
export const PENDING_TTL_MS = 30 * 1000;

const PENDING_FILE = /^[\w-]+\.json$/;
const safeName = (value) => String(value || "unknown").replace(/[^\w-]/g, "_");

function pendingDir(kind, sessionId) {
  const dir = path.join(dataDir(), kind, safeName(sessionId));
  mkdirSync(dir, { recursive: true });
  return dir;
}

function readPending(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// Removes a file another process may already have removed.
const removeFile = (file) => rmSync(file, { force: true });

// options: { ttlMs, ended }. ttlMs: how long a dispatch waits for its run (PENDING_TTL_MS
// by default). ended(entry): true when the dispatch's Agent call is known to be over
// without its run taking the dispatch; such a dispatch is removed like an expired one.
const DEFAULTS = { ttlMs: PENDING_TTL_MS, ended: () => false };

// The fresh pending dispatches of a kind, oldest first, each { file, entry }. An expired
// or ended one is removed and left out.
function freshPending(kind, sessionId, now, options = {}) {
  const { ttlMs, ended } = { ...DEFAULTS, ...options };
  const dir = pendingDir(kind, sessionId);
  const fresh = [];
  for (const name of readdirSync(dir).filter((n) => PENDING_FILE.test(n))) {
    const file = path.join(dir, name);
    const entry = readPending(file);
    if (!entry) continue;
    if (now - Date.parse(entry.at) < ttlMs && !ended(entry)) fresh.push({ file, entry });
    else removeFile(file);
  }
  return fresh.sort((a, b) => Date.parse(a.entry.at) - Date.parse(b.entry.at) || a.file.localeCompare(b.file));
}

// The dispatches of a kind waiting for their run to start, oldest first.
export const pendingDispatches = (kind, sessionId, now = Date.now(), options = {}) => freshPending(kind, sessionId, now, options).map((p) => p.entry);

// Records a dispatch the guardrail let through: { toolUseId, ... }. One Agent call holds one
// entry. Returns null when it is recorded; when another fresh dispatch of the kind is
// pending, records nothing and returns that one, the oldest.
export function recordPendingDispatch(kind, sessionId, entry, now = Date.now(), options = {}) {
  const file = path.join(pendingDir(kind, sessionId), `${safeName(entry.toolUseId)}.json`);
  writeWhole(file, JSON.stringify({ ...entry, at: new Date(now).toISOString() }, null, 2));
  const other = freshPending(kind, sessionId, now, options).find((p) => p.file !== file);
  if (!other) return null;
  removeFile(file);
  return other.entry;
}

// Called at the start of a new run: takes the oldest fresh pending dispatch of the kind.
// Returns the entry, its `at` renamed `dispatchedAt`, or null when none was pending.
export function claimPendingDispatch(kind, sessionId, agentId, now = Date.now(), options = {}) {
  for (const { file } of freshPending(kind, sessionId, now, options)) {
    const taken = `${file}.${safeName(agentId)}.taken`;
    try {
      renameWhole(file, taken);
    } catch (error) {
      if (error.code === "ENOENT") continue; // another run took it first
      throw error;
    }
    const { at, ...rest } = readPending(taken);
    removeFile(taken);
    return { ...rest, dispatchedAt: at };
  }
  return null;
}

// Removes the pending dispatches of a kind, fresh or not, for which which(entry) is true:
// by default every one.
export function clearPendingDispatches(kind, sessionId, which = () => true) {
  const dir = pendingDir(kind, sessionId);
  for (const name of readdirSync(dir).filter((n) => PENDING_FILE.test(n))) {
    const file = path.join(dir, name);
    const entry = readPending(file);
    if (entry && which(entry)) removeFile(file);
  }
}
