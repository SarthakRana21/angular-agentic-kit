// Per-session workflow state shared by the guardrails and SubagentStart hooks:
// the verified plan, the proposed architecture, which architecture the human
// approved, the developer runs and their reports, the ticket statuses, the fix rounds,
// and evidence of the hooks' checks (final checks, let-throughs).
// Everything lives in the plugin's data folder. The issues themselves are in lib/issues.mjs.
//
// sessions/<session>.json (loadState / saveState)
//   verifiedPlan     { id, at, acIds, text, security } set when plan-agent stops with a valid VERIFIED_PLAN
//                    (+ approvedByHumanAt, note)       or when architect-agent starts on a candidate plan
//                                                      the human was asked about (lib/plan-runs.mjs)
//   lastPlanReport, lastPlanParts, planRun, planAgentIds, candidatePlan, architectRun, architectPlans
//                                                      plan-agent's runs, the human's approval of a
//                                                      draft and the plan each architect-agent run
//                                                      started on (lib/plan-runs.mjs)
//   architecture     { id, planId, at, files, tickets, componentMap, presentational, text }
//                                                      set when architect-agent stops with a valid ARCHITECTURE_PROPOSED
//                    files: { "typescript-developer": [...], "ui-developer": [...] }
//                    componentMap: the rendered component map (lib/component-tree.mjs), null without components
//                    presentational: [{ name, file }] the contract components its tree marks presentational
//   approvedArchitectureId                             set when developer-agent starts, which only happens
//                                                      after the human approved the dispatch
//   developerAgentRun { agentId, at, architectureId }  the latest developer-agent run, so a TaskStop of it
//                                                      can be recognised, and the architecture it builds
//   pendingFixBatch  { toolUseId, architectureId, round, issueIds, at }
//                                                      a fix round master-agent asked for; the human is asked
//                                                      to confirm it, and it becomes fixBatch when developer-agent
//                                                      starts. A dispatch that isn't a fix round clears it.
//   fixBatch         { round, issueIds, leadRunId, architectureId, toolUseId, at,
//                      endedAt, ended, notReturned }   the current fix round's batch; once ended (endedAt set,
//                                                      ended says why) it stays as the last batch;
//                                                      notReturned [{ id, error }]: its issues that couldn't
//                                                      be returned to open when it ended
//   fixRounds        { <architectureId>: n }           fix rounds completed for each architecture: developer-agent's
//                                                      report reached master-agent
//   security         security-agent's dispatches, runs, threat reviews, code reviews and
//                    verifications (lib/security-review.mjs)
//   testing          testing-agent's runs, the test plans, the human's test-files decisions,
//                    the test rounds and verifications (lib/testing.mjs)
//
// SubagentStart fires again, with the same agent_id, each time a background agent
// resumes. Records are written at the start of a new agent_id only, so a resume
// changes none of them (see knownDeveloperRun).
//
// reports/<session>/<agent_id>.md                      each developer run's final report, verbatim
// running/<session>/<agent_id>                         a developer run that has started and not yet reported;
//                                                      the file holds its role
// stopped/<session>/<agent_id>.json                    a run that was stopped instead of finishing:
//                                                      { agentId, role, by, at }
// pending/<session>/<tool_use_id>.json                 a developer run developer-agent asked for that has not
//                                                      started yet: { role, seq, at }
// locks/<session>                                      held while a developer slot is reserved or claimed
// tickets/<session>/<architecture>/<ticket>.json       { id, status, by, at } for each ticket of an architecture
// blocks/<session>/<agent_id>                          how often a check of its report sent that agent run back;
//                                                      reset when the run resumes, except for developers
// blocks/<session>/<agent_id>.noreport                 how often developer-agent was sent back for giving no
//                                                      Development Report, or one without developer reports it
//                                                      may not have received yet; a separate allowance, reset
//                                                      with the other
// finalchecks/<session>/<developer-agent id>.json      each end-of-task check (build gate) of that developer-agent
//                                                      run, oldest first: [{ at, event, build, duplicates, injections, outcome }]
// letthrough/<session>/<agent_id>.json                 each refusal let through after the send-back limit, oldest
//                                                      first: [{ at, agent, agentId, event, allowance, reason }]
// audits/<session>/<agent_id>.json                     each dependency audit the guardrail let that security-agent
//                                                      run start, oldest first: [{ at, command }]
// planasks/<session>/<agent_id>.json                   each AskUserQuestion that plan-agent run got an answer to,
//                                                      oldest first: [{ at, answers }] (lib/plan-runs.mjs)
//
// Several hook processes can run at the same instant (developer-agent may start
// several developers in one message). Each run and each ticket has its own file,
// every file a reader may read while it changes is written whole (lib/write-whole.mjs),
// and the only read-count-write sequence (reserving a slot) runs under the lock.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readIssues, setIssueStatus } from "./issues.mjs";
import { dataDir } from "./npm-install.mjs";
import { writeWhole } from "./write-whole.mjs";

export const PLUGIN = "angular-agentic-kit";
// Agents in agents/developer-agent/ register as angular-agentic-kit:developer-agent:<name>, and
// those in agents/testing-agent/ as angular-agentic-kit:testing-agent:<name>.
const TEAM_FOLDERS = ["developer-agent", "testing-agent"];

// "angular-agentic-kit:developer-agent:ui-developer" -> "ui-developer", "angular-agentic-kit:plan-agent" -> "plan-agent",
// "angular-agentic-kit:testing-agent:e2e-tester" -> "e2e-tester"
export function agentName(name = "") {
  let bare = name || "";
  if (bare.startsWith(`${PLUGIN}:`)) bare = bare.slice(PLUGIN.length + 1);
  const team = TEAM_FOLDERS.find((folder) => bare.startsWith(`${folder}:`));
  if (team) bare = bare.slice(team.length + 1);
  return bare;
}

export const DEVELOPERS = ["typescript-developer", "ui-developer"];
export const TESTING_AGENT = "testing-agent";
export const TESTERS = ["logic-tester", "e2e-tester", "visual-tester"];
export const TICKET_STATUSES = ["todo", "done", "blocked"];

// A running marker older than this belongs to a run that ended without a SubagentStop.
const RUNNING_TTL_MS = 2 * 60 * 60 * 1000;
// A reservation older than this belongs to an Agent call that never started a developer.
const PENDING_TTL_MS = 10 * 60 * 1000;
const LOCK_TIMEOUT_MS = 3000;
const LOCK_RETRY_MS = 15;
// A holder keeps the lock for a few file operations. A lock this old was left by a
// process that died while holding it, so a waiter may take it over.
const LOCK_ABANDONED_MS = 2000;
const LOCK_HELD = ["EEXIST", "EPERM", "EACCES"];

const safeName = (value) => String(value || "unknown").replace(/[^\w-]/g, "_");
const oneLine = (value) => String(value ?? "").replace(/\s*\r?\n\s*/g, " ").trim();

function sessionDir(kind, sessionId) {
  const dir = path.join(dataDir(), kind, safeName(sessionId));
  mkdirSync(dir, { recursive: true });
  return dir;
}

const readOrNull = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

function statePath(sessionId) {
  const dir = path.join(dataDir(), "sessions");
  mkdirSync(dir, { recursive: true });
  return path.join(dir, `${safeName(sessionId)}.json`);
}

export function loadState(sessionId) {
  try {
    return JSON.parse(readFileSync(statePath(sessionId), "utf8"));
  } catch {
    return {};
  }
}

// Every hook reads the state, often while another hook process saves it. Written whole,
// so a reader never parses half a file, takes it for no state at all, and saves that.
export function saveState(sessionId, state) {
  writeWhole(statePath(sessionId), JSON.stringify(state, null, 2));
}

export const snapshotDir = (sessionId) => path.join(dataDir(), "snapshots", safeName(sessionId));

// One role can have several runs at once, so reports are keyed by the run's agent id.
export function saveReport(sessionId, agentId, text) {
  writeWhole(path.join(sessionDir("reports", sessionId), `${safeName(agentId)}.md`), text);
}

export function readReports(sessionId) {
  const dir = sessionDir("reports", sessionId);
  const reports = {};
  for (const name of readdirSync(dir)) {
    if (!/^[\w-]+\.md$/.test(name)) continue;
    const text = readOrNull(path.join(dir, name));
    if (text !== null) reports[name.slice(0, -3)] = text;
  }
  return reports;
}

// A new developer-agent run starts without the previous run's reports, runs,
// reservations and stopped runs. Ticket statuses stay, so the new run resumes where
// the last one stopped. Final checks and let-throughs stay too: they are evidence of
// what the hooks checked, not state a run works from. Final checks are kept per
// developer-agent run, so the records file shows the current run's without deleting
// older ones; let-throughs cover every agent (plan-agent and architect-agent too), and
// removing them would hide that an earlier report reached its caller unchecked.
export function clearReports(sessionId) {
  for (const kind of ["reports", "running", "pending", "stopped"]) {
    rmSync(sessionDir(kind, sessionId), { recursive: true, force: true });
  }
}

// Developers run in the background, so developer-agent may stop to wait for them.
// One marker file per developer run, so no two runs write the same file.
export function markRunning(sessionId, agentId, role) {
  writeWhole(path.join(sessionDir("running", sessionId), safeName(agentId)), role);
}

export function markStopped(sessionId, agentId) {
  rmSync(path.join(sessionDir("running", sessionId), safeName(agentId)), { force: true });
}

// Fresh running markers as [{ agentId, role }]. Marker names never contain a dot,
// so files still being written are skipped.
function runningMarkers(sessionId) {
  const dir = sessionDir("running", sessionId);
  const cutoff = Date.now() - RUNNING_TTL_MS;
  const markers = [];
  for (const name of readdirSync(dir)) {
    if (name.includes(".")) continue;
    const file = path.join(dir, name);
    let mtimeMs;
    try {
      ({ mtimeMs } = statSync(file));
    } catch {
      continue; // stopped between the listing and the stat
    }
    const role = readOrNull(file);
    if (mtimeMs >= cutoff && role) markers.push({ agentId: name, role, since: mtimeMs });
  }
  return markers;
}

// All reservations as [{ file, toolUseId, role, seq, at, fresh }], oldest first.
function pendingReservations(sessionId) {
  const dir = sessionDir("pending", sessionId);
  const cutoff = Date.now() - PENDING_TTL_MS;
  const reservations = [];
  for (const name of readdirSync(dir)) {
    if (!/^[\w-]+\.json$/.test(name)) continue;
    const file = path.join(dir, name);
    let entry;
    try {
      entry = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue; // claimed between the listing and the read
    }
    reservations.push({ file, toolUseId: name.slice(0, -5), ...entry, fresh: entry.at >= cutoff });
  }
  return reservations.sort((a, b) => a.seq - b.seq);
}

// Developers still running, and developers developer-agent asked for that have not
// started yet: it is waiting for both. One role per run.
export function runningDevelopers(sessionId) {
  return [
    ...runningMarkers(sessionId).map((m) => m.role),
    ...pendingReservations(sessionId)
      .filter((r) => r.fresh)
      .map((r) => r.role),
  ];
}

export function activeDevelopers(sessionId, role) {
  return runningDevelopers(sessionId).filter((r) => r === role).length;
}

// ---------- stopped runs ----------
// SubagentStop doesn't fire for a run that was stopped (TaskStop, or the human's
// /tasks), so its running marker would stay until RUNNING_TTL_MS. Until then
// developer-agent isn't checked and the run holds a developer slot. These functions
// clear the records of stopped runs and keep a note of each one.

// True when the session has developer runs or reservations on record. Checked first,
// so sessions that never ran developers don't get record folders.
export function hasDeveloperRecords(sessionId) {
  return ["running", "pending"].some((kind) => existsSync(path.join(dataDir(), kind, safeName(sessionId))));
}

// Developer runs on record, for the records file master-agent reads:
// running [{ agentId, role, since }] and reserved-but-not-started [{ role, at }], in ms.
export function developerRuns(sessionId) {
  if (!hasDeveloperRecords(sessionId)) return { running: [], reserved: [] };
  return {
    running: runningMarkers(sessionId).sort((a, b) => a.since - b.since),
    reserved: pendingReservations(sessionId)
      .filter((r) => r.fresh)
      .map(({ role, at }) => ({ role, at })),
  };
}

export function recordStopped(sessionId, agentId, role, by) {
  const entry = { agentId: String(agentId), role: String(role), by: String(by), at: new Date().toISOString() };
  writeWhole(path.join(sessionDir("stopped", sessionId), `${safeName(agentId)}.json`), JSON.stringify(entry));
}

// Runs that were stopped, oldest first.
export function stoppedRuns(sessionId) {
  if (!existsSync(path.join(dataDir(), "stopped", safeName(sessionId)))) return [];
  const dir = sessionDir("stopped", sessionId);
  const runs = [];
  for (const name of readdirSync(dir)) {
    if (!/^[\w-]+\.json$/.test(name)) continue;
    try {
      runs.push(JSON.parse(readFileSync(path.join(dir, name), "utf8")));
    } catch {
      continue;
    }
  }
  return runs.sort((a, b) => a.at.localeCompare(b.at));
}

// Clears one developer run that was stopped. Returns false when no such run is running.
export function stopDeveloperRun(sessionId, agentId, by) {
  const run = runningMarkers(sessionId).find((m) => m.agentId === safeName(agentId));
  if (!run) return false;
  recordStopped(sessionId, agentId, run.role, by);
  markStopped(sessionId, agentId);
  return true;
}

// Clears every developer run not in `keep` (a Set of agent ids) and every reservation:
// with developer-agent gone, no reserved run will start. Returns the runs it cleared.
export function stopDeveloperRunsExcept(sessionId, keep, by) {
  return withSlotLock(sessionId, () => {
    const kept = new Set([...keep].map(safeName));
    const cleared = runningMarkers(sessionId).filter((m) => !kept.has(m.agentId));
    for (const run of cleared) {
      recordStopped(sessionId, run.agentId, run.role, by);
      markStopped(sessionId, run.agentId);
    }
    for (const r of pendingReservations(sessionId)) rmSync(r.file, { force: true });
    return cleared;
  });
}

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

// Runs fn while holding the session's slot lock (developer slots, lib/browser-slots.mjs). Creating a directory is atomic, so
// exactly one process succeeds; the others retry until it is removed. On Windows,
// creating the lock just as the last holder removes it can fail with EPERM instead of
// EEXIST: the removed folder can still be pending delete (see lib/issues.mjs). EPERM and
// EACCES count as held too; a lasting one ends in the timeout, whose message names it.
export function withSlotLock(sessionId, fn) {
  const parent = path.join(dataDir(), "locks");
  mkdirSync(parent, { recursive: true });
  const lock = path.join(parent, safeName(sessionId));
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
      throw new Error(`angular-agentic-kit: could not lock the run slots of session ${sessionId} within ${LOCK_TIMEOUT_MS} ms${why}`);
    }
    breakAbandonedLock(lock);
    sleep(LOCK_RETRY_MS + Math.floor(Math.random() * LOCK_RETRY_MS));
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

// Called while holding the lock: drops expired reservations and returns the rest.
function freshReservations(sessionId) {
  const all = pendingReservations(sessionId);
  for (const r of all) if (!r.fresh) rmSync(r.file, { force: true });
  return all.filter((r) => r.fresh);
}

// Called at PreToolUse of developer-agent's Agent call. Reserves a slot for the run
// when fewer than `limit` runs of the role are running or reserved. `active` is the
// number of active runs of the role after the call, this reservation included.
// A tool call that already holds a reservation keeps it.
export function reserveDeveloperSlot(sessionId, role, toolUseId, limit) {
  return withSlotLock(sessionId, () => {
    const reservations = freshReservations(sessionId);
    const active =
      runningMarkers(sessionId).filter((m) => m.role === role).length +
      reservations.filter((r) => r.role === role).length;
    if (reservations.some((r) => r.toolUseId === safeName(toolUseId))) return { ok: true, active };
    if (active >= limit) return { ok: false, active };
    const seq = Math.max(0, ...reservations.map((r) => r.seq)) + 1;
    writeWhole(
      path.join(sessionDir("pending", sessionId), `${safeName(toolUseId)}.json`),
      JSON.stringify({ role, seq, at: Date.now() }),
    );
    return { ok: true, active: active + 1 };
  });
}

// True when this developer run is already on record: running, reported, stopped, or
// sent back at SubagentStop. Then its SubagentStart is a resume, not a new run. Only
// checks for files, so it creates no session folders.
export function knownDeveloperRun(sessionId, agentId) {
  const name = safeName(agentId);
  return [
    ["running", name],
    ["reports", `${name}.md`],
    ["stopped", `${name}.json`],
    ["blocks", name],
  ].some(([kind, file]) => existsSync(path.join(dataDir(), kind, safeName(sessionId), file)));
}

// Called at SubagentStart of a new developer run. SubagentStart does not say which
// Agent call started the run, so the role's oldest reservation becomes this run.
// Returns the tool_use_id of the reservation it used, or null when the role had none.
export function claimDeveloperSlot(sessionId, role, agentId) {
  return withSlotLock(sessionId, () => {
    const oldest = freshReservations(sessionId).find((r) => r.role === role);
    if (oldest) rmSync(oldest.file, { force: true });
    markRunning(sessionId, agentId, role);
    return oldest ? oldest.toolUseId : null;
  });
}

// Ticket statuses of an approved architecture. One file per ticket, so parallel
// runs working on different tickets never write the same file.
function ticketDir(sessionId, architectureId) {
  const dir = path.join(sessionDir("tickets", sessionId), safeName(architectureId));
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function setTicketStatus(sessionId, architectureId, ticketId, status, by) {
  if (!TICKET_STATUSES.includes(status)) {
    throw new Error(`angular-agentic-kit: ticket status must be one of ${TICKET_STATUSES.join(", ")}, got ${status}`);
  }
  const entry = { id: String(ticketId), status, by: String(by), at: new Date().toISOString() };
  writeWhole(path.join(ticketDir(sessionId, architectureId), `${safeName(ticketId)}.json`), JSON.stringify(entry));
}

export function ticketStatuses(sessionId, architectureId) {
  const dir = ticketDir(sessionId, architectureId);
  const statuses = {};
  for (const name of readdirSync(dir)) {
    if (!/^[\w-]+\.json$/.test(name)) continue;
    try {
      const { id, status, by, at } = JSON.parse(readFileSync(path.join(dir, name), "utf8"));
      statuses[id] = { status, by, at };
    } catch {
      continue;
    }
  }
  return statuses;
}

// Send-back allowances. "report": refusals of a report's content. "noreport":
// developer-agent gave no Development Report at all, or one that lacks developer
// reports it may not have received yet (their task notifications not delivered yet);
// counted apart, so those can never use up the allowance for checking its real report.
export const ALLOWANCES = ["report", "noreport"];

// safeName never yields a dot, so "<agent>.noreport" can't be another run's file, and
// knownDeveloperRun's check of blocks/<agent_id> sees only the "report" allowance.
const blockFile = (agentId, allowance) => (allowance === "report" ? safeName(agentId) : `${safeName(agentId)}.${allowance}`);

// Counts one more send-back of this agent run against the allowance and returns the new count.
// Written whole: a count cut short reads as 0 and would hand the run its allowance again.
export function countBlock(sessionId, agentId, allowance = "report") {
  if (!ALLOWANCES.includes(allowance)) throw new Error(`angular-agentic-kit: unknown send-back allowance ${allowance}`);
  const file = path.join(sessionDir("blocks", sessionId), blockFile(agentId, allowance));
  let count = 0;
  try {
    count = Number(readFileSync(file, "utf8")) || 0;
  } catch {
    count = 0;
  }
  writeWhole(file, String(count + 1));
  return count + 1;
}

// True when the current architecture belongs to the current plan and the human approved it.
export function approvedArchitecture(state) {
  const { verifiedPlan, architecture, approvedArchitectureId } = state;
  if (!verifiedPlan || !architecture || architecture.planId !== verifiedPlan.id) return null;
  return approvedArchitectureId === architecture.id ? architecture : null;
}

// ---------- fix rounds ----------

// The human may accept a blocking issue unfixed only after this many completed fix rounds.
export const MAX_FIX_ROUNDS = 3;

export const completedFixRounds = (state, architectureId) => Number(state.fixRounds?.[architectureId]) || 0;

// "fix round 2 of 3"; a round past the limit says so.
export const fixRoundLabel = (round) =>
  round <= MAX_FIX_ROUNDS ? `fix round ${round} of ${MAX_FIX_ROUNDS}` : `fix round ${round}, past the limit of ${MAX_FIX_ROUNDS}`;

// The current fix round's batch: started for the approved architecture and not ended.
export function currentFixBatch(state) {
  const architecture = approvedArchitecture(state);
  const batch = state.fixBatch;
  return architecture && batch && !batch.endedAt && batch.architectureId === architecture.id ? batch : null;
}

// Ends the fix round of an unended batch: its issues still fixing go back to open, and
// the batch stays in state as the last one. `why` is recorded on the batch; `completed`
// counts the round towards its architecture's limit. Changes `state`; the caller saves it.
// The round always ends, even when one of its issues can't be returned: its file can't be
// read, or the move fails. Those are listed on the ended batch as notReturned
// [{ id, error }]; such an issue stays fixing until returnStrandedIssues finds it.
export function endFixBatch(sessionId, state, { by, why, completed = false }) {
  const batch = state.fixBatch;
  if (!batch || batch.endedAt) return state;
  const { issues, unreadable } = readIssues(sessionId);
  const statuses = new Map(issues.map((i) => [i.id, i.status]));
  const unreadableErrors = new Map(unreadable.map((u) => [u.file, u.error]));
  const notReturned = [];
  for (const id of batch.issueIds || []) {
    if (unreadableErrors.has(`${id}.json`)) {
      notReturned.push({ id, error: oneLine(unreadableErrors.get(`${id}.json`)) });
      continue;
    }
    if (statuses.get(id) !== "fixing") continue;
    try {
      setIssueStatus(sessionId, id, "open", { by, note: `fix round ${batch.round} ended without a fix` });
    } catch (error) {
      // The issue's lock wasn't free in time, or its file became unreadable or changed
      // since it was read; the error says which.
      notReturned.push({ id, error: oneLine(error.message) });
    }
  }
  state.fixBatch = { ...batch, endedAt: new Date().toISOString(), ended: why, notReturned };
  if (completed) {
    state.fixRounds = { ...state.fixRounds, [batch.architectureId]: completedFixRounds(state, batch.architectureId) + 1 };
  }
  return state;
}

export const STRANDED_NOTE = "returned to open: its fix round had ended";

// Returns to open every issue left fixing outside the active batch: one whose round ended
// while its file couldn't be read (endFixBatch's notReturned), or whose end was cut short.
// Such an issue has no round to finish it, and can be neither dispatched nor accepted,
// since both need it open or reopened. Called before the decisions that need those
// statuses. The active batch is the saved state's unended one, of any architecture: its
// issues are being fixed. Issues are read before the state, and a round's batch is saved
// before its issues become fixing (hooks/subagent-start.mjs), so an issue seen fixing here
// is always seen with its batch. Files that can't be read are left to the caller's check.
// Returns { returned: [ids], failed: [{ id, error }] }.
export function returnStrandedIssues(sessionId, { by }) {
  const fixing = readIssues(sessionId).issues.filter((i) => i.status === "fixing");
  if (fixing.length === 0) return { returned: [], failed: [] };
  const batch = loadState(sessionId).fixBatch;
  const active = new Set(batch && !batch.endedAt ? batch.issueIds || [] : []);
  const returned = [];
  const failed = [];
  for (const { id } of fixing) {
    if (active.has(id)) continue;
    try {
      setIssueStatus(sessionId, id, "open", { by, note: STRANDED_NOTE });
      returned.push(id);
    } catch (error) {
      failed.push({ id, error: oneLine(error.message) });
    }
  }
  return { returned, failed };
}

// A run whose handed-back report passed the checks isn't checked again at SubagentStop,
// so the build gate doesn't run twice. Only the mark's existence counts (reportChecked),
// never its content, so it needs no temporary file.
export function markReportChecked(sessionId, agentId) {
  writeFileSync(path.join(sessionDir("checked", sessionId), safeName(agentId)), new Date().toISOString());
}

export function reportChecked(sessionId, agentId) {
  try {
    statSync(path.join(sessionDir("checked", sessionId), safeName(agentId)));
    return true;
  } catch {
    return false;
  }
}

// Called at every SubagentStart. A resumed run (same agent id) will deliver a new report,
// so its earlier "checked" mark no longer applies. Agents other than the developers also
// get a fresh block allowance per resume: developer-agent resumes after every developer
// it waits for. Both of its allowances are reset. A developer's block count stays,
// because knownDeveloperRun() reads it as a record of the run.
export function resetRunChecks(sessionId, agentId, { keepBlocks = false } = {}) {
  if (!agentId) return;
  const files = [["checked", safeName(agentId)]];
  if (!keepBlocks) for (const allowance of ALLOWANCES) files.push(["blocks", blockFile(agentId, allowance)]);
  for (const [kind, file] of files) {
    const dir = path.join(dataDir(), kind, safeName(sessionId));
    if (existsSync(dir)) rmSync(path.join(dir, file), { force: true });
  }
}

// Developer runs that reported, from the saved reports, oldest report first:
// [{ agentId, role, at, tickets: [{ id, status }] }]. A run's tickets are those whose
// status it recorded in the architecture's ticket records (by = its agent id).
export function finishedDeveloperRuns(sessionId, architectureId) {
  const dir = sessionDir("reports", sessionId);
  const statuses = architectureId ? ticketStatuses(sessionId, architectureId) : {};
  const runs = [];
  for (const [agentId, text] of Object.entries(readReports(sessionId))) {
    let at;
    try {
      at = statSync(path.join(dir, `${agentId}.md`)).mtimeMs;
    } catch {
      continue; // cleared between the read and the stat
    }
    const tickets = Object.entries(statuses)
      .filter(([, s]) => safeName(s.by) === agentId)
      .map(([id, s]) => ({ id, status: s.status }))
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    runs.push({ agentId, role: /^role:\s*["']?([\w-]+)/m.exec(text)?.[1] || "developer", at, tickets });
  }
  return runs.sort((a, b) => a.at - b.at);
}

// ---------- evidence of checks ----------
// One file per agent run, holding that run's entries oldest first and written whole.
// A run's checks happen one after another (its stops and handbacks are sequential),
// so no two processes add to the same file at once.

function readEntries(kind, sessionId, agentId) {
  const file = path.join(dataDir(), kind, safeName(sessionId), `${safeName(agentId)}.json`);
  try {
    const entries = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

function addEntry(kind, sessionId, agentId, entry) {
  const entries = [...readEntries(kind, sessionId, agentId), { at: new Date().toISOString(), ...entry }];
  writeWhole(path.join(sessionDir(kind, sessionId), `${safeName(agentId)}.json`), JSON.stringify(entries, null, 2));
}

// An end-of-task check of a developer-agent run: { event, build, duplicates, outcome }.
// build, from lib/build-gate.mjs buildRecord: { command, exitCode, reason,
//   result: "passed" | "failed" | "timed out" | "did not finish" | "skipped" }.
export const recordFinalCheck = (sessionId, leadRunId, entry) => addEntry("finalchecks", sessionId, leadRunId, entry);
export const finalChecks = (sessionId, leadRunId) => readEntries("finalchecks", sessionId, leadRunId);

// A dependency audit command (lib/check-commands.mjs isAuditCommand) the guardrail let a
// security-agent run start without a prompt: { command }. Recorded at PreToolUse, because
// an audit that finds vulnerabilities exits non-zero and so may get no PostToolUse.
export const recordAudit = (sessionId, agentId, command) => addEntry("audits", sessionId, agentId, { command: String(command) });
export const auditsRun = (sessionId, agentId) => readEntries("audits", sessionId, agentId);

// An AskUserQuestion a plan-agent run asked and the human answered: { answers }. Recorded at
// PostToolUse, so intent_confirmed_by_human can be checked against what the run really asked.
export const recordPlanAnswer = (sessionId, agentId, entry) => addEntry("planasks", sessionId, agentId, entry);
export const planAnswers = (sessionId, agentId) => readEntries("planasks", sessionId, agentId);

// A refusal let through after the send-back limit: { agent, agentId, event, allowance, reason }.
export const recordLetThrough = (sessionId, agentId, entry) => addEntry("letthrough", sessionId, agentId, { agentId: String(agentId), ...entry });

// Every let-through of the session, oldest first. Creates no folder.
export function letThroughs(sessionId) {
  const dir = path.join(dataDir(), "letthrough", safeName(sessionId));
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^[\w-]+\.json$/.test(name))
    .flatMap((name) => readEntries("letthrough", sessionId, name.slice(0, -5)))
    .sort((a, b) => a.at.localeCompare(b.at));
}
