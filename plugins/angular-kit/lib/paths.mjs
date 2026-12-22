// Path comparison for the hooks. On Windows one file can arrive under several
// spellings: either slash, any letter case, and the 8.3 short form of a folder
// (C:\Users\SARTHA~1\...) or its long form. Every comparison here first turns both
// sides into one canonical spelling.

import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const WINDOWS = process.platform === "win32";

// Absolute, canonical form of p: resolved, then the deepest ancestor that exists is
// replaced by its real path (realpathSync.native expands 8.3 names and follows
// symlinks) and the part that does not exist yet is appended unchanged.
export function canonicalPath(p) {
  const resolved = path.resolve(String(p));
  const missing = [];
  let current = resolved;
  for (;;) {
    try {
      return path.join(realpathSync.native(current), ...missing.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

// The canonical path in the form used for equality: lowercase on win32, where file
// names are case-insensitive.
export function comparablePath(p) {
  const canonical = canonicalPath(p);
  return WINDOWS ? canonical.toLowerCase() : canonical;
}

const sameName = (a, b) => (WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b);

// True when target is root or inside it.
export function isInsidePath(root, target) {
  const r = comparablePath(root);
  const t = comparablePath(target);
  if (t === r) return true;
  return t.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

// The segments of target below root, or null when target is not inside root.
function segmentsBelow(root, target) {
  const r = canonicalPath(root);
  const t = canonicalPath(target);
  if (!isInsidePath(r, t)) return null;
  const rel = path.relative(r, t);
  return rel === "" ? [] : rel.split(path.sep);
}

const HOOK_CONTEXT_NAME = WINDOWS
  ? /^hook-(?:.*-)?SubagentStart-(?:.*-)?additionalContext\.txt$/i
  : /^hook-(?:.*-)?SubagentStart-(?:.*-)?additionalContext\.txt$/;
const TASK_OUTPUT_NAME = WINDOWS ? /^.+\.output$/i : /^.+\.output$/;

// The file Claude Code saves a long SubagentStart context to, for this session only:
// <...>/projects/<project>/<sessionId>/tool-results/hook-<...>-SubagentStart-<...>-additionalContext.txt
export function isOwnHookContext(abs, sessionId) {
  if (!abs || !sessionId) return false;
  const parts = canonicalPath(abs).split(path.sep);
  if (parts.length < 5) return false;
  const [projects, project, session, folder, name] = parts.slice(-5);
  return (
    sameName(projects, "projects") &&
    project !== "" &&
    sameName(session, String(sessionId)) &&
    sameName(folder, "tool-results") &&
    HOOK_CONTEXT_NAME.test(name)
  );
}

// This session's background task output: <os.tmpdir()>/claude/<one segment>/<sessionId>/tasks/<name>.output.
// Outputs of other sessions are not.
export function isSessionTaskOutput(abs, sessionId) {
  if (!abs || !sessionId) return false;
  const parts = segmentsBelow(path.join(tmpdir(), "claude"), abs);
  if (!parts || parts.length !== 4) return false;
  const [hash, session, folder, name] = parts;
  return (
    hash !== "" &&
    sameName(session, String(sessionId)) &&
    sameName(folder, "tasks") &&
    TASK_OUTPUT_NAME.test(name)
  );
}
