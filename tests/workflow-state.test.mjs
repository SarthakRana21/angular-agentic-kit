// Tests for plugins/angular-kit/lib/workflow-state.mjs. Run: node --test tests/
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-state-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;
const LIB = path.resolve("plugins/angular-kit/lib/workflow-state.mjs");
const state = await import(pathToFileURL(LIB).href);
const issuesLib = await import(pathToFileURL(path.resolve("plugins/angular-kit/lib/issues.mjs")).href);
const {
  activeDevelopers,
  agentName,
  approvedArchitecture,
  claimDeveloperSlot,
  clearReports,
  completedFixRounds,
  countBlock,
  currentFixBatch,
  DEVELOPERS,
  endFixBatch,
  finalChecks,
  finishedDeveloperRuns,
  fixRoundLabel,
  knownDeveloperRun,
  letThroughs,
  loadState,
  markRunning,
  markStopped,
  MAX_FIX_ROUNDS,
  readReports,
  recordFinalCheck,
  recordLetThrough,
  reserveDeveloperSlot,
  resetRunChecks,
  returnStrandedIssues,
  runningDevelopers,
  saveReport,
  saveState,
  setTicketStatus,
  snapshotDir,
  STRANDED_NOTE,
  ticketStatuses,
} = state;

let sessionCounter = 0;
const newSession = () => `state-${process.pid}-${++sessionCounter}`;
const pendingFile = (session, toolUseId) => path.join(DATA, "pending", session, `${toolUseId}.json`);
const lockDir = (session) => path.join(DATA, "locks", session);
const ageFile = (file, ms) => {
  const when = new Date(Date.now() - ms);
  utimesSync(file, when, when);
};

// Runs a module script in a child process with the same data folder; resolves with its stdout.
function runChild(source) {
  const dir = mkdtempSync(path.join(tmpdir(), "angular-kit-child-"));
  const script = path.join(dir, "child.mjs");
  writeFileSync(script, source);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA } });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`child exited ${code}: ${err}`))));
  });
}

test("agentName strips the plugin and team prefixes", () => {
  assert.equal(agentName("angular-agentic-kit:developer-agent:ui-developer"), "ui-developer");
  assert.equal(agentName("angular-agentic-kit:plan-agent"), "plan-agent");
  assert.equal(agentName("general-purpose"), "general-purpose");
  assert.equal(agentName(), "");
  assert.deepEqual(DEVELOPERS, ["typescript-developer", "ui-developer"]);
});

test("loadState and saveState round-trip, and a missing state is empty", () => {
  const session = newSession();
  assert.deepEqual(loadState(session), {});
  saveState(session, { approvedArchitectureId: "a1" });
  assert.deepEqual(loadState(session), { approvedArchitectureId: "a1" });
  assert.equal(snapshotDir(session), path.join(DATA, "snapshots", session));
});

test("approvedArchitecture needs the current plan's architecture and the approval", () => {
  const verifiedPlan = { id: "p1" };
  const architecture = { id: "a1", planId: "p1" };
  assert.equal(approvedArchitecture({ verifiedPlan, architecture, approvedArchitectureId: "a1" }), architecture);
  assert.equal(approvedArchitecture({ verifiedPlan, architecture }), null);
  assert.equal(approvedArchitecture({ verifiedPlan, architecture: { id: "a1", planId: "p0" }, approvedArchitectureId: "a1" }), null);
  assert.equal(approvedArchitecture({}), null);
});

test("countBlock counts per agent run", () => {
  const session = newSession();
  assert.equal(countBlock(session, "agent-1"), 1);
  assert.equal(countBlock(session, "agent-1"), 2);
  assert.equal(countBlock(session, "agent-2"), 1);
});

test("countBlock keeps the no-report allowance apart, and a resume resets both", () => {
  const session = newSession();
  for (let i = 1; i <= 3; i++) assert.equal(countBlock(session, "lead", "noreport"), i);
  assert.equal(countBlock(session, "lead"), 1, "the report allowance is untouched");
  assert.throws(() => countBlock(session, "lead", "other"), /unknown send-back allowance other/);
  assert.equal(knownDeveloperRun(session, "dev"), false);
  countBlock(session, "dev", "noreport");
  assert.equal(knownDeveloperRun(session, "dev"), false, "only the report allowance's file marks a known developer run");

  resetRunChecks(session, "dev", { keepBlocks: true });
  assert.equal(countBlock(session, "dev", "noreport"), 2, "a developer's resume keeps its counts");
  resetRunChecks(session, "lead");
  assert.equal(countBlock(session, "lead", "noreport"), 1, "a resume resets the no-report allowance");
  assert.equal(countBlock(session, "lead"), 1, "and the report allowance");
});

test("final checks and let-throughs are kept per run, oldest first, and survive clearReports", () => {
  const session = newSession();
  assert.deepEqual(letThroughs(session), []);
  assert.equal(existsSync(path.join(DATA, "letthrough", session)), false, "reading creates no folder");
  recordFinalCheck(session, "lead-1", { event: "SubagentStop", build: { result: "skipped", reason: "none" }, duplicates: [], outcome: "passed" });
  recordFinalCheck(session, "lead-1", { event: "SubagentHandback", build: { command: "npm run build", result: "passed", exitCode: 0 }, duplicates: [], outcome: "passed" });
  // Recorded in name order too, so two entries written in the same millisecond keep this order.
  recordLetThrough(session, "lead-1", { agent: "developer-agent", event: "SubagentStop", allowance: "noreport", reason: "first" });
  recordLetThrough(session, "plan:1", { agent: "plan-agent", event: "SubagentStop", allowance: "report", reason: "second" });
  clearReports(session);
  assert.deepEqual(finalChecks(session, "lead-1").map((c) => c.event), ["SubagentStop", "SubagentHandback"]);
  assert.deepEqual(finalChecks(session, "lead-2"), []);
  assert.deepEqual(letThroughs(session).map((l) => [l.agentId, l.reason]), [["lead-1", "first"], ["plan:1", "second"]]);
});

test("finishedDeveloperRuns lists reported runs with the tickets they recorded", () => {
  const session = newSession();
  saveReport(session, "ts:1", "status: DONE\nrole: typescript-developer\n");
  saveReport(session, "ui-1", "status: DONE\nrole: ui-developer\n");
  setTicketStatus(session, "arch", "T-10", "done", "ts:1");
  setTicketStatus(session, "arch", "T-2", "blocked", "ts:1");
  setTicketStatus(session, "arch", "T-3", "done", "someone-else");
  const runs = finishedDeveloperRuns(session, "arch").sort((a, b) => a.agentId.localeCompare(b.agentId));
  assert.deepEqual(
    runs.map(({ agentId, role, tickets }) => ({ agentId, role, tickets })),
    [
      { agentId: "ts_1", role: "typescript-developer", tickets: [{ id: "T-2", status: "blocked" }, { id: "T-10", status: "done" }] },
      { agentId: "ui-1", role: "ui-developer", tickets: [] },
    ],
  );
});

test("reports are keyed by agent run, so two runs of one role keep both reports", () => {
  const session = newSession();
  assert.deepEqual(readReports(session), {});
  saveReport(session, "agent-a", "first ui report");
  saveReport(session, "agent-b", "second ui report");
  saveReport(session, "agent-a", "first ui report, revised");
  assert.deepEqual(readReports(session), { "agent-a": "first ui report, revised", "agent-b": "second ui report" });
});

test("markRunning and markStopped track running developers; old markers expire", () => {
  const session = newSession();
  markRunning(session, "agent-1", "ui-developer");
  markRunning(session, "agent-2", "ui-developer");
  markRunning(session, "agent-3", "typescript-developer");
  assert.deepEqual(runningDevelopers(session).sort(), ["typescript-developer", "ui-developer", "ui-developer"]);
  markStopped(session, "agent-1");
  assert.deepEqual(runningDevelopers(session).sort(), ["typescript-developer", "ui-developer"]);
  ageFile(path.join(DATA, "running", session, "agent-3"), 3 * 60 * 60 * 1000);
  assert.deepEqual(runningDevelopers(session), ["ui-developer"]);
});

test("reserveDeveloperSlot admits up to the limit per role, counting running runs too", () => {
  const session = newSession();
  markRunning(session, "agent-1", "ui-developer");
  assert.deepEqual(reserveDeveloperSlot(session, "ui-developer", "tool-1", 3), { ok: true, active: 2 });
  assert.deepEqual(reserveDeveloperSlot(session, "ui-developer", "tool-2", 3), { ok: true, active: 3 });
  assert.deepEqual(reserveDeveloperSlot(session, "ui-developer", "tool-3", 3), { ok: false, active: 3 });
  assert.equal(existsSync(pendingFile(session, "tool-3")), false);
  // The other role has its own slots.
  assert.deepEqual(reserveDeveloperSlot(session, "typescript-developer", "tool-4", 3), { ok: true, active: 1 });
  // The same tool call asking again keeps its reservation instead of taking another.
  assert.deepEqual(reserveDeveloperSlot(session, "ui-developer", "tool-2", 3), { ok: true, active: 3 });
  assert.equal(activeDevelopers(session, "ui-developer"), 3);
  assert.equal(activeDevelopers(session, "typescript-developer"), 1);
  // Pending reservations count as developers developer-agent is waiting for.
  assert.deepEqual(runningDevelopers(session).sort(), ["typescript-developer", "ui-developer", "ui-developer", "ui-developer"]);
  // A stopped run frees its slot.
  markStopped(session, "agent-1");
  assert.deepEqual(reserveDeveloperSlot(session, "ui-developer", "tool-3", 3), { ok: true, active: 3 });
});

test("reservations older than 10 minutes don't count and are dropped", () => {
  const session = newSession();
  reserveDeveloperSlot(session, "ui-developer", "tool-old", 1);
  const file = pendingFile(session, "tool-old");
  const entry = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...entry, at: Date.now() - 11 * 60 * 1000 }));
  assert.equal(activeDevelopers(session, "ui-developer"), 0);
  assert.deepEqual(runningDevelopers(session), []);
  assert.deepEqual(reserveDeveloperSlot(session, "ui-developer", "tool-new", 1), { ok: true, active: 1 });
  assert.equal(existsSync(file), false);
});

test("claimDeveloperSlot consumes the role's oldest fresh reservation and marks the run as running", () => {
  const session = newSession();
  reserveDeveloperSlot(session, "ui-developer", "tool-1", 5);
  reserveDeveloperSlot(session, "typescript-developer", "tool-2", 5);
  reserveDeveloperSlot(session, "ui-developer", "tool-3", 5);
  reserveDeveloperSlot(session, "ui-developer", "tool-4", 5);

  assert.equal(claimDeveloperSlot(session, "ui-developer", "agent-a"), "tool-1");
  assert.equal(existsSync(pendingFile(session, "tool-1")), false);
  assert.equal(existsSync(pendingFile(session, "tool-3")), true);
  assert.equal(readFileSync(path.join(DATA, "running", session, "agent-a"), "utf8"), "ui-developer");
  assert.equal(activeDevelopers(session, "ui-developer"), 3);

  assert.equal(claimDeveloperSlot(session, "ui-developer", "agent-b"), "tool-3");
  assert.equal(claimDeveloperSlot(session, "typescript-developer", "agent-c"), "tool-2");
  assert.equal(claimDeveloperSlot(session, "ui-developer", "agent-d"), "tool-4");
  // No reservation left: the run is still recorded as running.
  assert.equal(claimDeveloperSlot(session, "ui-developer", "agent-e"), null);
  assert.equal(activeDevelopers(session, "ui-developer"), 4);
  assert.equal(activeDevelopers(session, "typescript-developer"), 1);
});

test("claimDeveloperSlot skips an expired reservation", () => {
  const session = newSession();
  reserveDeveloperSlot(session, "ui-developer", "tool-old", 5);
  reserveDeveloperSlot(session, "ui-developer", "tool-new", 5);
  const file = pendingFile(session, "tool-old");
  const entry = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...entry, at: Date.now() - 11 * 60 * 1000 }));
  assert.equal(claimDeveloperSlot(session, "ui-developer", "agent-a"), "tool-new");
  assert.equal(existsSync(file), false);
});

test("six processes reserving at once: exactly the limit get a slot", async () => {
  const session = newSession();
  const startAt = Date.now() + 1500;
  const source = (id) => `
    import { reserveDeveloperSlot } from ${JSON.stringify(pathToFileURL(LIB).href)};
    while (Date.now() < ${startAt}) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    process.stdout.write(JSON.stringify(reserveDeveloperSlot(${JSON.stringify(session)}, "ui-developer", ${JSON.stringify(id)}, 3)));
  `;
  const outputs = await Promise.all(Array.from({ length: 6 }, (_, i) => runChild(source(`tool-${i}`))));
  const results = outputs.map((out) => JSON.parse(out));
  assert.equal(results.filter((r) => r.ok).length, 3, JSON.stringify(results));
  assert.deepEqual(results.filter((r) => r.ok).map((r) => r.active).sort(), [1, 2, 3]);
  assert.ok(results.filter((r) => !r.ok).every((r) => r.active === 3));
  assert.equal(activeDevelopers(session, "ui-developer"), 3);
  assert.equal(existsSync(lockDir(session)), false);
});

test("a lock left by a dead process is taken over", () => {
  const session = newSession();
  mkdirSync(lockDir(session), { recursive: true });
  ageFile(lockDir(session), 10_000);
  assert.deepEqual(reserveDeveloperSlot(session, "ui-developer", "tool-1", 3), { ok: true, active: 1 });
  assert.equal(existsSync(lockDir(session)), false);
});

test("a lock held by a live process makes the call fail after about 3 seconds", async () => {
  const session = newSession();
  const lock = lockDir(session);
  // The child holds the lock for 5 s and keeps it fresh, the way a live holder's lock looks.
  const holder = runChild(`
    import { mkdirSync, rmSync, utimesSync } from "node:fs";
    const lock = ${JSON.stringify(lock)};
    mkdirSync(lock, { recursive: true });
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      const now = new Date();
      utimesSync(lock, now, now);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
    rmSync(lock, { recursive: true, force: true });
  `);
  while (!existsSync(lock)) await new Promise((resolve) => setTimeout(resolve, 20));
  const started = Date.now();
  assert.throws(() => reserveDeveloperSlot(session, "ui-developer", "tool-1", 3), /could not lock/);
  const waited = Date.now() - started;
  assert.ok(waited >= 2900 && waited < 4500, `waited ${waited} ms`);
  await holder;
  assert.deepEqual(reserveDeveloperSlot(session, "ui-developer", "tool-1", 3), { ok: true, active: 1 });
});

test("a slot lock that can't be created for a moment counts as held; one that never can ends in the timeout, named", async () => {
  const session = newSession();
  // Creating the lock folder fails with EPERM the first `failures` times, as Windows does
  // when the last holder's lock is still being removed.
  const child = (failures) => `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const realMkdir = fs.mkdirSync;
    let left = ${failures};
    fs.mkdirSync = (dir, options) => {
      if (dir === ${JSON.stringify(lockDir(session))} && left-- > 0) throw Object.assign(new Error("EPERM: operation not permitted, mkdir"), { code: "EPERM" });
      return realMkdir(dir, options);
    };
    syncBuiltinESMExports();
    const { reserveDeveloperSlot } = await import(${JSON.stringify(pathToFileURL(LIB).href)});
    try {
      process.stdout.write(JSON.stringify(reserveDeveloperSlot(${JSON.stringify(session)}, "ui-developer", "tool-${failures}", 3)));
    } catch (error) {
      process.stdout.write(error.message);
    }
  `;
  assert.deepEqual(JSON.parse(await runChild(child(3))), { ok: true, active: 1 });
  assert.match(await runChild(child(Infinity)), /^angular-agentic-kit: could not lock the run slots of session [\w-]+ within 3000 ms \(EPERM: operation not permitted, mkdir\)$/);
  assert.equal(existsSync(lockDir(session)), false);
});

test("clearReports clears reports, running markers and reservations, but not ticket statuses", () => {
  const session = newSession();
  saveReport(session, "agent-a", "report");
  markRunning(session, "agent-a", "ui-developer");
  reserveDeveloperSlot(session, "typescript-developer", "tool-1", 3);
  setTicketStatus(session, "arch-1", "T-1", "done", "agent-a");
  clearReports(session);
  assert.deepEqual(readReports(session), {});
  assert.deepEqual(runningDevelopers(session), []);
  assert.equal(activeDevelopers(session, "typescript-developer"), 0);
  assert.equal(ticketStatuses(session, "arch-1")["T-1"].status, "done");
});

test("ticket statuses are kept per architecture, one file per ticket", () => {
  const session = newSession();
  assert.deepEqual(ticketStatuses(session, "arch-1"), {});
  setTicketStatus(session, "arch-1", "T-1", "todo", "developer-agent");
  setTicketStatus(session, "arch-1", "T-2", "blocked", "agent-b");
  setTicketStatus(session, "arch-1", "T-1", "done", "agent-a");
  setTicketStatus(session, "arch-2", "T-1", "todo", "developer-agent");
  const statuses = ticketStatuses(session, "arch-1");
  assert.deepEqual(Object.keys(statuses).sort(), ["T-1", "T-2"]);
  assert.equal(statuses["T-1"].status, "done");
  assert.equal(statuses["T-1"].by, "agent-a");
  assert.equal(statuses["T-2"].status, "blocked");
  assert.ok(!Number.isNaN(Date.parse(statuses["T-1"].at)));
  assert.equal(ticketStatuses(session, "arch-2")["T-1"].status, "todo");
  // A ticket id with characters that can't be in a file name keeps its id.
  setTicketStatus(session, "arch-1", "UI/3.1", "done", "agent-a");
  assert.equal(ticketStatuses(session, "arch-1")["UI/3.1"].status, "done");
  assert.throws(() => setTicketStatus(session, "arch-1", "T-1", "finished", "agent-a"), /must be one of/);
});

// ---------- fix rounds ----------

const approvedState = (extra = {}) => ({
  verifiedPlan: { id: "p1" },
  architecture: { id: "a1", planId: "p1" },
  approvedArchitectureId: "a1",
  ...extra,
});

test("fix round labels, completed rounds and the current batch", () => {
  assert.equal(MAX_FIX_ROUNDS, 3);
  assert.equal(fixRoundLabel(1), "fix round 1 of 3");
  assert.equal(fixRoundLabel(3), "fix round 3 of 3");
  assert.equal(fixRoundLabel(4), "fix round 4, past the limit of 3");
  assert.equal(completedFixRounds({}, "a1"), 0);
  assert.equal(completedFixRounds({ fixRounds: { a1: 2, a0: 3 } }, "a1"), 2);

  const batch = { round: 1, issueIds: ["ISS-1"], leadRunId: "lead", architectureId: "a1", at: "now" };
  assert.equal(currentFixBatch(approvedState({ fixBatch: batch })), batch);
  assert.equal(currentFixBatch(approvedState({ fixBatch: { ...batch, endedAt: "later" } })), null, "an ended batch is the last, not the current one");
  assert.equal(currentFixBatch(approvedState({ fixBatch: { ...batch, architectureId: "a0" } })), null, "a batch of another architecture isn't current");
  assert.equal(currentFixBatch({ ...approvedState({ fixBatch: batch }), approvedArchitectureId: undefined }), null, "nor one without the approval");
  assert.equal(currentFixBatch(approvedState()), null);
});

// A session with `count` open issues, ISS-1 to ISS-<count>, recorded from validated findings.
function sessionWithIssues(count) {
  const root = mkdtempSync(path.join(tmpdir(), "angular-kit-state-project-"));
  const evidence = `${issuesLib.EVIDENCE_DIR}/out.txt`;
  for (const file of ["src/a.ts", evidence]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), "x\n");
  }
  const finding = (n) => ({ title: `issue ${n}`, severity: "high", category: "logic", files: ["src/a.ts"], expected: "a", actual: "b", evidence: [evidence] });
  const findings = Array.from({ length: count }, (_, i) => finding(i + 1));
  for (const f of findings) assert.deepEqual(issuesLib.validateFinding(f, { root, source: "logic-tester" }), []);
  const session = newSession();
  issuesLib.recordFindings(session, { source: "logic-tester", runId: "t", architectureId: "a1", findings });
  return session;
}
const issueFile = (session, id) => path.join(DATA, "issues", session, `${id}.json`);
const statusesOf = (session) => Object.fromEntries(issuesLib.loadIssues(session).map((i) => [i.id, i.status]));

test("endFixBatch returns the batch's issues still fixing to open, keeps the batch, and counts a completed round", () => {
  const session = sessionWithIssues(3);
  for (const id of ["ISS-1", "ISS-2"]) issuesLib.setIssueStatus(session, id, "fixing", { by: "lead", note: "fix round 2" });
  issuesLib.setIssueStatus(session, "ISS-2", "fixed", { by: "dev", note: "spec passes" });

  const batch = { round: 2, issueIds: ["ISS-1", "ISS-2"], leadRunId: "lead", architectureId: "a1", at: "now" };
  const s = approvedState({ fixBatch: batch, fixRounds: { a1: 1 } });
  assert.equal(endFixBatch(session, s, { by: "lead", why: "developer-agent's report reached master-agent", completed: true }), s);
  const byId = Object.fromEntries(issuesLib.loadIssues(session).map((i) => [i.id, i]));
  assert.deepEqual([byId["ISS-1"].status, byId["ISS-2"].status, byId["ISS-3"].status], ["open", "fixed", "open"]);
  assert.deepEqual(byId["ISS-1"].history.at(-1), { ...byId["ISS-1"].history.at(-1), status: "open", by: "lead", note: "fix round 2 ended without a fix" });
  assert.equal(byId["ISS-3"].history.length, 1, "an issue outside the batch is left alone");
  assert.equal(s.fixBatch.ended, "developer-agent's report reached master-agent");
  assert.ok(!Number.isNaN(Date.parse(s.fixBatch.endedAt)));
  assert.deepEqual(s.fixBatch.notReturned, [], "every issue still fixing was returned");
  assert.deepEqual(s.fixRounds, { a1: 2 });

  const endedAt = s.fixBatch.endedAt;
  endFixBatch(session, s, { by: "again", why: "twice", completed: true });
  assert.deepEqual([s.fixBatch.endedAt, s.fixBatch.ended, s.fixRounds.a1], [endedAt, "developer-agent's report reached master-agent", 2], "an ended batch ends once");

  const stopped = approvedState({ fixBatch: { ...batch, issueIds: ["ISS-3"] } });
  endFixBatch(session, stopped, { by: "TaskStop", why: "stopped" });
  assert.equal(stopped.fixRounds, undefined, "a round that didn't complete isn't counted");
  assert.deepEqual(endFixBatch(session, {}, { by: "x", why: "none" }), {}, "no batch, no change");
});

test("endFixBatch ends the round even when a batch issue's file can't be read, and lists the issues it couldn't return", () => {
  const session = sessionWithIssues(4);
  for (const id of ["ISS-1", "ISS-2", "ISS-3"]) issuesLib.setIssueStatus(session, id, "fixing", { by: "lead", note: "fix round 1" });
  const cut = issueFile(session, "ISS-2");
  const whole = readFileSync(cut, "utf8");
  writeFileSync(cut, whole.slice(0, 40)); // cut short
  const aside = `${issueFile(session, "ISS-3")}.aside`;
  renameSync(issueFile(session, "ISS-3"), aside);
  mkdirSync(issueFile(session, "ISS-3")); // a folder in its place

  const batch = { round: 1, issueIds: ["ISS-1", "ISS-2", "ISS-3"], leadRunId: "lead", architectureId: "a1", at: "now" };
  const s = approvedState({ fixBatch: batch });
  endFixBatch(session, s, { by: "TaskStop", why: "developer-agent was stopped before it reported" });
  assert.ok(!Number.isNaN(Date.parse(s.fixBatch.endedAt)), "the round ends");
  assert.equal(s.fixBatch.ended, "developer-agent was stopped before it reported");
  assert.deepEqual(s.fixBatch.notReturned.map((n) => n.id), ["ISS-2", "ISS-3"]);
  assert.match(s.fixBatch.notReturned[0].error, /JSON/);
  assert.match(s.fixBatch.notReturned[1].error, /EISDIR/);
  assert.ok(s.fixBatch.notReturned.every((n) => !/\n/.test(n.error)), "each error is one line");
  assert.deepEqual(statusesOf(session), { "ISS-1": "open", "ISS-4": "open" }, "the readable batch issue went back to open");
  saveState(session, s);

  assert.deepEqual(returnStrandedIssues(session, { by: "guardrail" }), { returned: [], failed: [] }, "a file that still can't be read is left alone");

  writeFileSync(cut, whole);
  rmSync(issueFile(session, "ISS-3"), { recursive: true });
  renameSync(aside, issueFile(session, "ISS-3"));
  assert.deepEqual(statusesOf(session), { "ISS-1": "open", "ISS-2": "fixing", "ISS-3": "fixing", "ISS-4": "open" }, "readable again, both are fixing with no round");
  assert.deepEqual(returnStrandedIssues(session, { by: "guardrail" }), { returned: ["ISS-2", "ISS-3"], failed: [] });
  assert.deepEqual(statusesOf(session), { "ISS-1": "open", "ISS-2": "open", "ISS-3": "open", "ISS-4": "open" });
  const last = issuesLib.loadIssues(session).find((i) => i.id === "ISS-2").history.at(-1);
  assert.deepEqual([last.status, last.by, last.note], ["open", "guardrail", "returned to open: its fix round had ended"]);
  assert.equal(STRANDED_NOTE, "returned to open: its fix round had ended");
  assert.deepEqual(returnStrandedIssues(session, { by: "guardrail" }), { returned: [], failed: [] }, "nothing is left to return");
});

test("returnStrandedIssues leaves the issues of the saved unended batch fixing, whatever its architecture", () => {
  const session = sessionWithIssues(3);
  for (const id of ["ISS-1", "ISS-2", "ISS-3"]) issuesLib.setIssueStatus(session, id, "fixing", { by: "lead", note: "fix round 2" });
  saveState(session, approvedState({ fixBatch: { round: 2, issueIds: ["ISS-2"], leadRunId: "lead", architectureId: "a0", at: "now" } }));
  assert.deepEqual(returnStrandedIssues(session, { by: "lead-2" }), { returned: ["ISS-1", "ISS-3"], failed: [] });
  assert.deepEqual(statusesOf(session), { "ISS-1": "open", "ISS-2": "fixing", "ISS-3": "open" });

  saveState(session, approvedState({ fixBatch: { round: 2, issueIds: ["ISS-2"], leadRunId: "lead", architectureId: "a1", at: "now", endedAt: "later" } }));
  assert.deepEqual(returnStrandedIssues(session, { by: "lead-2" }).returned, ["ISS-2"], "once that batch has ended, its issue is returned too");
  const unknown = newSession();
  assert.deepEqual(returnStrandedIssues(unknown, { by: "x" }), { returned: [], failed: [] });
  assert.equal(existsSync(path.join(DATA, "issues", unknown)), false, "and no issue folder is made");
});

test("an issue whose move back to open fails is listed, by endFixBatch and by returnStrandedIssues, and the round still ends", async () => {
  const session = sessionWithIssues(2);
  for (const id of ["ISS-1", "ISS-2"]) issuesLib.setIssueStatus(session, id, "fixing", { by: "lead", note: "fix round 1" });
  // The child can't replace ISS-2.json: the system keeps refusing, as a held file on Windows does.
  const out = await runChild(`
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const real = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (String(to).endsWith("ISS-2.json")) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
      return real(from, to);
    };
    syncBuiltinESMExports();
    const { endFixBatch, returnStrandedIssues, saveState } = await import(${JSON.stringify(pathToFileURL(LIB).href)});
    const s = { fixBatch: { round: 1, issueIds: ["ISS-1", "ISS-2"], leadRunId: "lead", architectureId: "a1", at: "now" } };
    endFixBatch(${JSON.stringify(session)}, s, { by: "lead", why: "a new developer-agent run started" });
    saveState(${JSON.stringify(session)}, s);
    const healed = returnStrandedIssues(${JSON.stringify(session)}, { by: "guardrail" });
    process.stdout.write(JSON.stringify({ batch: s.fixBatch, healed }));
  `);
  const { batch, healed } = JSON.parse(out);
  assert.equal(batch.ended, "a new developer-agent run started");
  assert.deepEqual(batch.notReturned.map((n) => n.id), ["ISS-2"]);
  assert.match(batch.notReturned[0].error, /EPERM/);
  assert.deepEqual(healed.returned, []);
  assert.deepEqual(healed.failed.map((f) => f.id), ["ISS-2"]);
  assert.match(healed.failed[0].error, /EPERM/);
  assert.deepEqual(statusesOf(session), { "ISS-1": "open", "ISS-2": "fixing" });
  assert.deepEqual(returnStrandedIssues(session, { by: "guardrail" }).returned, ["ISS-2"], "once the file can be replaced, it is returned");
});
