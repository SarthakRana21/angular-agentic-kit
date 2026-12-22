// One run at a time per browser server. Two agents driving one Playwright MCP server share
// its one browser and interfere with each other, even with --isolated; the same holds for
// one Chrome DevTools MCP server. So each browser-testing role holds a slot of its own
// server, and a second run of the role is refused while the slot is held:
//
//   e2e-tester      Playwright MCP        (the plugin's "playwright" server)
//   visual-tester   Chrome DevTools MCP   (the plugin's "chrome-devtools" server)
//
// browser-slots/<session>/<role>.json   { role, server, toolUseId, reservedAt, agentId, startedAt }
//
// Like the developer slots (lib/workflow-state.mjs), a slot is reserved when the Agent
// call that starts the run is let through (PreToolUse, reserveBrowserSlot), taken by the
// run when it starts (SubagentStart, claimBrowserSlot), and freed when it ends: at its
// SubagentStop, at a TaskStop of it, or when the main session stops and it is no longer
// running (releaseBrowserSlot, releaseBrowserSlotsExcept). Every read-check-write runs
// under the session's slot lock.

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./npm-install.mjs";
import { withSlotLock } from "./workflow-state.mjs";
import { writeWhole } from "./write-whole.mjs";

export const BROWSER_TESTERS = { "e2e-tester": "playwright", "visual-tester": "chrome-devtools" };

// A reservation older than this belongs to an Agent call that never started its run (it
// was refused or cancelled after the guardrail let it through). The same bound as
// security-agent's pending dispatch (lib/security-review.mjs PENDING_TTL_MS): in a recorded
// session a subagent's SubagentStart hook had finished at most 2.3 s after the message
// holding its Agent call.
export const RESERVATION_TTL_MS = 30 * 1000;
// A run older than this ended without any of the events that free its slot.
export const RUN_TTL_MS = 2 * 60 * 60 * 1000;

const safeName = (value) => String(value || "unknown").replace(/[^\w-]/g, "_");

// Reads create no folder, so sessions that never start a browser tester get none.
const slotDir = (sessionId) => path.join(dataDir(), "browser-slots", safeName(sessionId));
const slotFile = (sessionId, role) => path.join(slotDir(sessionId), `${safeName(role)}.json`);

function writeSlot(sessionId, role, entry) {
  mkdirSync(slotDir(sessionId), { recursive: true });
  writeWhole(slotFile(sessionId, role), JSON.stringify(entry));
}

function readSlot(sessionId, role) {
  try {
    return JSON.parse(readFileSync(slotFile(sessionId, role), "utf8"));
  } catch {
    return null;
  }
}

// A slot is held by a run that started less than RUN_TTL_MS ago, or by a reservation
// made less than RESERVATION_TTL_MS ago whose run hasn't started.
function isHeld(slot, now = Date.now()) {
  if (!slot) return false;
  if (slot.agentId) return now - Date.parse(slot.startedAt) < RUN_TTL_MS;
  return now - Date.parse(slot.reservedAt) < RESERVATION_TTL_MS;
}

function checkRole(role) {
  if (!Object.hasOwn(BROWSER_TESTERS, role)) throw new Error(`angular-agentic-kit: ${role} is not a browser tester`);
}

// Reserves the role's slot for the Agent call toolUseId. Returns { ok: true } or, while
// another run or reservation holds it, { ok: false, holder }. A call that already holds
// the reservation keeps it.
export function reserveBrowserSlot(sessionId, role, toolUseId) {
  checkRole(role);
  return withSlotLock(sessionId, () => {
    const slot = readSlot(sessionId, role);
    if (isHeld(slot) && !(slot.toolUseId === String(toolUseId) && !slot.agentId)) return { ok: false, holder: slot };
    const entry = { role, server: BROWSER_TESTERS[role], toolUseId: String(toolUseId), reservedAt: new Date().toISOString(), agentId: null, startedAt: null };
    writeSlot(sessionId, role, entry);
    return { ok: true };
  });
}

// Called at every SubagentStart of a browser tester. A new run takes the slot; a resume
// (the same agent id) keeps it. Returns { ok: true } or, when another started run still
// holds the slot (this run started after its reservation had expired, or it is a resumed
// run whose slot another run took meanwhile), { ok: false, holder } and leaves that run's
// slot alone.
export function claimBrowserSlot(sessionId, role, agentId) {
  checkRole(role);
  return withSlotLock(sessionId, () => {
    const slot = readSlot(sessionId, role);
    if (slot?.agentId === String(agentId)) return { ok: true };
    if (isHeld(slot) && slot.agentId) return { ok: false, holder: slot };
    const entry = {
      role,
      server: BROWSER_TESTERS[role],
      toolUseId: slot && !slot.agentId ? slot.toolUseId : null,
      reservedAt: slot && !slot.agentId ? slot.reservedAt : null,
      agentId: String(agentId),
      startedAt: new Date().toISOString(),
    };
    writeSlot(sessionId, role, entry);
    return { ok: true };
  });
}

// The run holding the role's slot: { role, server, agentId, startedAt, ... }, or null while
// no started run holds it.
export function browserSlotHolder(sessionId, role) {
  checkRole(role);
  const slot = readSlot(sessionId, role);
  return slot?.agentId && isHeld(slot) ? slot : null;
}

// Every held slot, started runs and fresh reservations alike: [{ role, server, toolUseId,
// reservedAt, agentId, startedAt }]. Creates no folder.
export function heldBrowserSlots(sessionId, now = Date.now()) {
  return Object.keys(BROWSER_TESTERS)
    .map((role) => readSlot(sessionId, role))
    .filter((slot) => isHeld(slot, now));
}

// Frees the slot held by the run agentId. Returns the role it held, or null.
export function releaseBrowserSlot(sessionId, agentId) {
  if (!existsSync(slotDir(sessionId))) return null;
  return withSlotLock(sessionId, () => {
    for (const role of Object.keys(BROWSER_TESTERS)) {
      const slot = readSlot(sessionId, role);
      if (slot?.agentId && slot.agentId === String(agentId)) {
        rmSync(slotFile(sessionId, role), { force: true });
        return role;
      }
    }
    return null;
  });
}

// Frees every slot held by a started run not in keep (a Set of agent ids). Returns the
// runs it freed.
export function releaseBrowserSlotsExcept(sessionId, keep) {
  if (!existsSync(slotDir(sessionId))) return [];
  return withSlotLock(sessionId, () => {
    const freed = [];
    for (const role of Object.keys(BROWSER_TESTERS)) {
      const slot = readSlot(sessionId, role);
      if (slot?.agentId && !keep.has(slot.agentId)) {
        rmSync(slotFile(sessionId, role), { force: true });
        freed.push(slot);
      }
    }
    return freed;
  });
}
