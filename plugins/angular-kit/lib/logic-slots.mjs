// logic-tester runs in parallel, at most parallelLimit() at once (lib/settings.mjs), like
// each developer layer. Its slots are kept apart from the developers' (lib/workflow-state.mjs),
// whose running runs developer-agent waits for and whose records a new developer-agent run
// clears; and from the browser slots (lib/browser-slots.mjs), one per browser server.
//
// logic-slots/<session>/<name>.json   { toolUseId, reservedAt, agentId, startedAt }
//   <name> is the Agent call's tool_use_id while the run hasn't started (a reservation), and
//   run-<agentId> once it has.
//
// A slot is reserved when testing-agent's Agent call is let through (PreToolUse), taken by
// the run when it starts (SubagentStart), and freed when it ends: at its SubagentStop, at a
// TaskStop of it, or when the main session stops and it is no longer running. Every
// read-check-write runs under the session's slot lock.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { RESERVATION_TTL_MS, RUN_TTL_MS } from "./browser-slots.mjs";
import { dataDir } from "./npm-install.mjs";
import { withSlotLock } from "./workflow-state.mjs";
import { writeWhole } from "./write-whole.mjs";

export const LOGIC_TESTER = "logic-tester";

const safeName = (value) => String(value || "unknown").replace(/[^\w-]/g, "_");
const slotDir = (sessionId) => path.join(dataDir(), "logic-slots", safeName(sessionId));
const runName = (agentId) => `run-${safeName(agentId)}`;

function readSlots(sessionId) {
  const dir = slotDir(sessionId);
  if (!existsSync(dir)) return [];
  const slots = [];
  for (const name of readdirSync(dir).filter((n) => /^[\w-]+\.json$/.test(n))) {
    try {
      slots.push({ file: path.join(dir, name), name: name.slice(0, -5), ...JSON.parse(readFileSync(path.join(dir, name), "utf8")) });
    } catch {
      continue; // freed between the listing and the read
    }
  }
  return slots;
}

function isHeld(slot, now = Date.now()) {
  if (slot.agentId) return now - Date.parse(slot.startedAt) < RUN_TTL_MS;
  return now - Date.parse(slot.reservedAt) < RESERVATION_TTL_MS;
}

function writeSlot(sessionId, name, entry) {
  mkdirSync(slotDir(sessionId), { recursive: true });
  writeWhole(path.join(slotDir(sessionId), `${name}.json`), JSON.stringify(entry));
}

// The held slots: started runs and fresh reservations, oldest first.
export function heldLogicSlots(sessionId, now = Date.now()) {
  return readSlots(sessionId)
    .filter((slot) => isHeld(slot, now))
    .map(({ file, name, ...slot }) => slot)
    .sort((a, b) => String(a.startedAt ?? a.reservedAt).localeCompare(String(b.startedAt ?? b.reservedAt)));
}

// Reserves a slot for the Agent call toolUseId while fewer than `limit` are held. Returns
// { ok, active } (active: held slots after the call, this one included). A call that already
// holds a reservation keeps it. Expired slots are removed.
export function reserveLogicSlot(sessionId, toolUseId, limit) {
  return withSlotLock(sessionId, () => {
    const slots = readSlots(sessionId);
    for (const slot of slots.filter((s) => !isHeld(s))) rmSync(slot.file, { force: true });
    const held = slots.filter((s) => isHeld(s));
    if (held.some((s) => !s.agentId && s.toolUseId === String(toolUseId))) return { ok: true, active: held.length };
    if (held.length >= limit) return { ok: false, active: held.length };
    writeSlot(sessionId, safeName(toolUseId), { toolUseId: String(toolUseId), reservedAt: new Date().toISOString(), agentId: null, startedAt: null });
    return { ok: true, active: held.length + 1 };
  });
}

// Called at every SubagentStart of logic-tester. A new run takes the oldest fresh
// reservation; a resume keeps its slot. A run started without a reservation (it expired)
// still takes a slot, so it counts towards the limit while it runs. Returns
// { reserved }: whether a reservation was taken (or the run already held its slot).
export function claimLogicSlot(sessionId, agentId) {
  return withSlotLock(sessionId, () => {
    const slots = readSlots(sessionId);
    if (slots.some((s) => s.agentId === String(agentId))) return { reserved: true };
    const reservation = slots
      .filter((s) => !s.agentId && isHeld(s))
      .sort((a, b) => a.reservedAt.localeCompare(b.reservedAt))[0];
    if (reservation) rmSync(reservation.file, { force: true });
    writeSlot(sessionId, runName(agentId), {
      toolUseId: reservation?.toolUseId ?? null,
      reservedAt: reservation?.reservedAt ?? null,
      agentId: String(agentId),
      startedAt: new Date().toISOString(),
    });
    return { reserved: Boolean(reservation) };
  });
}

// Frees the slot of the run agentId. Returns true when it held one.
export function releaseLogicSlot(sessionId, agentId) {
  const file = path.join(slotDir(sessionId), `${runName(agentId)}.json`);
  if (!existsSync(file)) return false;
  return withSlotLock(sessionId, () => {
    const held = existsSync(file);
    rmSync(file, { force: true });
    return held;
  });
}

// Frees every slot held by a started run not in keep (a Set of agent ids). Returns the runs it freed.
export function releaseLogicSlotsExcept(sessionId, keep) {
  if (!existsSync(slotDir(sessionId))) return [];
  return withSlotLock(sessionId, () => {
    const freed = [];
    for (const slot of readSlots(sessionId)) {
      if (slot.agentId && !keep.has(slot.agentId)) {
        rmSync(slot.file, { force: true });
        freed.push(slot);
      }
    }
    return freed;
  });
}
