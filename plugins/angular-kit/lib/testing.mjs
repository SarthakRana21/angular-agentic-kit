// The testing team's records: testing-agent's dispatches and runs (mode plan, run or
// verify), the test plan of each architecture, the human's test-files decision, the testers'
// dispatches and results, the qa specs logic-tester created, the test rounds and the
// verifications. The guardrail decides (hooks/checks/testing.mjs, hooks/checks/test-files.mjs,
// hooks/checks/reports/testing.mjs, hooks/checks/reports/tester.mjs); this module keeps the facts.
//
// state.testing (lib/workflow-state.mjs loadState/saveState; written by one hook at a time:
// testing-agent's start and reports, and the human's answer)
//   runs           { <agentId>: { agentId, mode, architectureId, issueIds, toolUseId, dispatchedAt, startedAt } }
//   current        agent id of the latest testing-agent run started in run or verify mode;
//                  testers' reports are matched against its dispatches
//   plans          { <architectureId>: { architectureId, run, at, summary, scenarios: [{ id, ac, kind, title, steps, expected }] } }
//   testFiles      { <architectureId>: { keep, at, by, history: [{ keep, at }] } }   the human's answer
//   rounds         [{ round, architectureId, run, at, acResults: [{ ac, result, scenarios, issues }],
//                     issueIds, testers, evidenceRoot }]                              each COMPLETED run report
//   verifications  [{ run, at, architectureId, results: [{ id, result }], testers }]  each COMPLETED verify report
//
// Files, one per entry, because testers run in parallel and each report is its own hook process:
// testing-pending/<session>/<toolUseId>.json                     testing-agent dispatches (lib/pending-dispatch.mjs)
// tester-dispatches/<session>/<testingRun>/<toolUseId>.json      { toolUseId, role, mode, scenarioIds, issueIds, testingRun, at }
//                                                                 a tester dispatch testing-agent made; renamed to
//                                                                 <toolUseId>.<testerRun>.claimed when that tester's
//                                                                 valid report takes it
// tester-results/<session>/<testerRun>.json                      { run, role, testingRun, architectureId, mode, dispatch,
//                                                                   at, status, valid, report, scenarios, verified, issues,
//                                                                   audits, dismissed, blockers }
// qa-specs/<session>/<sha256 of path>.json                       { file, run, architectureId, at }  a src/**/*.qa.spec.ts
//                                                                 logic-tester created (Keep decision)
// handoff/<session>/test-plan.md                                 the current architecture's test plan
// handoff/<session>/testing-issues-<agentId>.md                  the issues a verify run re-tests

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { handoffDir, writeHandoffFile } from "./handoff.mjs";
import { dataDir } from "./npm-install.mjs";
import { claimPendingDispatch, PENDING_TTL_MS, pendingDispatches, recordPendingDispatch } from "./pending-dispatch.mjs";
import { renameWhole, writeWhole } from "./write-whole.mjs";

export const TESTING_MODES = ["plan", "run", "verify"];
export const SCENARIO_KINDS = ["logic", "e2e", "visual"];
export const KIND_ROLE = { logic: "logic-tester", e2e: "e2e-tester", visual: "visual-tester" };
// The issue categories each tester reports. logic-tester runs unit and component specs:
// wrong results (logic) and wrong behaviour of a unit (functional). e2e-tester drives the
// app like a user: wrong behaviour (functional) and what a keyboard or screen reader user
// meets on the way (accessibility). visual-tester measures the rendered page: visual defects
// and the accessibility rules the audit measures. A visual-tester finding tied to an audit
// check takes that check's own category (lib/visual-audit.mjs CHECKS, checkCategory), so the
// overlap check and a failing visibility.occluded (a covered control) stay functional.
export const TESTER_CATEGORIES = {
  "logic-tester": ["logic", "functional"],
  "e2e-tester": ["functional", "accessibility"],
  "visual-tester": ["visual", "accessibility"],
};
export const SCENARIO_ID = /^S-[1-9]\d*$/;
// A qa spec: a new spec file logic-tester keeps in the repo (Keep decision), named apart from
// the developers' *.spec.ts so they stay read-only for the testers.
export const QA_SPEC = /^src\/(?:[^/]+\/)*[^/]+\.qa\.spec\.ts$/;
export { PENDING_TTL_MS };

const safeName = (value) => String(value || "unknown").replace(/[^\w-]/g, "_");
const idList = (text) => [...new Set(text.split(/[\s,;]+/).map((id) => id.replace(/\.+$/, "")).filter(Boolean))];

// ---------- dispatch prompts ----------

// The mode a testing-agent prompt asks for: its first non-empty line is `Mode: plan`,
// `Mode: run` or `Mode: verify`; a verify prompt's next non-empty line is
// `Issues: ISS-3, ISS-5`. Returns { mode, issueIds } (issueIds null outside verify), or { problem }.
export function testingDispatch(prompt) {
  const lines = String(prompt ?? "").split(/\r?\n/).filter((line) => line.trim() !== "");
  const first = lines[0]?.trim() ?? "";
  const mode = /^Mode:\s*(\S+)\s*$/i.exec(first)?.[1]?.toLowerCase();
  if (!mode) return { problem: `the prompt's first line must be its mode line, and it is ${first ? `"${first}"` : "missing"}` };
  if (!TESTING_MODES.includes(mode)) return { problem: `"${first}" names an unknown mode; the modes are ${TESTING_MODES.join(", ")}` };
  if (mode !== "verify") return { mode, issueIds: null };
  const issues = /^Issues:(.*)$/i.exec(lines[1]?.trim() ?? "");
  if (!issues) return { problem: "a verify prompt's second line must be `Issues: ISS-3, ISS-5`, naming the fixed issues to re-test" };
  return { mode, issueIds: idList(issues[1]) };
}

// What a tester prompt gives the run: its first non-empty line is `Scenarios: S-1, S-4`
// (mode run), or `Mode: verify` followed by `Issues: ISS-3` (mode verify). Returns
// { mode, scenarioIds, issueIds } or { problem }.
export function testerDispatch(prompt) {
  const lines = String(prompt ?? "").split(/\r?\n/).filter((line) => line.trim() !== "");
  const first = lines[0]?.trim() ?? "";
  const scenarios = /^Scenarios:(.*)$/i.exec(first);
  if (scenarios) return { mode: "run", scenarioIds: idList(scenarios[1]), issueIds: null };
  if (/^Mode:\s*verify\s*$/i.test(first)) {
    const issues = /^Issues:(.*)$/i.exec(lines[1]?.trim() ?? "");
    if (!issues) return { problem: "a verify prompt's second line must be `Issues: ISS-3, ISS-5`, naming the fixed issues to re-test" };
    return { mode: "verify", scenarioIds: null, issueIds: idList(issues[1]) };
  }
  return { problem: `the prompt's first line must be \`Scenarios: S-1, S-4\` or \`Mode: verify\`, and it is ${first ? `"${first}"` : "missing"}` };
}

// ---------- state ----------

const testing = (state) => {
  state.testing = { runs: {}, current: null, plans: {}, testFiles: {}, rounds: [], verifications: [], ...state.testing };
  return state.testing;
};

export const testingRun = (state, agentId) => (agentId ? (state.testing?.runs?.[agentId] ?? null) : null);
export const currentTestingRun = (state) => testingRun(state, state.testing?.current);
export const testPlanFor = (state, architectureId) => (architectureId ? (state.testing?.plans?.[architectureId] ?? null) : null);
export const testFilesDecision = (state, architectureId) => (architectureId ? (state.testing?.testFiles?.[architectureId] ?? null) : null);
export const testRounds = (state, architectureId) => (state.testing?.rounds ?? []).filter((r) => !architectureId || r.architectureId === architectureId);
export const testVerifications = (state) => state.testing?.verifications ?? [];

export function saveTestPlan(state, plan) {
  testing(state).plans[plan.architectureId] = plan;
}

// The human's answer to the "Test files" question for an architecture. A later answer
// replaces an earlier one; each is kept in history.
export function recordTestFiles(state, architectureId, keep, at = new Date().toISOString()) {
  const records = testing(state);
  const before = records.testFiles[architectureId];
  records.testFiles[architectureId] = { keep, at, by: "human", history: [...(before?.history ?? []), { keep, at }] };
  return records.testFiles[architectureId];
}

export function addTestRound(state, round) {
  const records = testing(state);
  const number = records.rounds.filter((r) => r.architectureId === round.architectureId).length + 1;
  const entry = { round: number, ...round };
  records.rounds.push(entry);
  return entry;
}

export function addTestVerification(state, verification) {
  testing(state).verifications.push(verification);
}

// ---------- testing-agent's pending dispatches ----------
// One at a time, like security-agent's (lib/pending-dispatch.mjs explains why).

const PENDING_KIND = "testing-pending";

export const pendingTestingDispatches = (sessionId, now = Date.now()) => pendingDispatches(PENDING_KIND, sessionId, now);

// { toolUseId, mode, architectureId, issueIds }. Returns null when recorded, or the other
// pending dispatch that kept it from being recorded.
export const recordTestingDispatch = (sessionId, entry, now = Date.now()) => recordPendingDispatch(PENDING_KIND, sessionId, entry, now);

// Called at the start of a new testing-agent run: the oldest pending dispatch becomes the
// run's, and a run in run or verify mode becomes the current one. A resumed run keeps its
// own. Returns the run, or null when no dispatch was pending. Changes `state`; the caller saves it.
export function claimTestingDispatch(sessionId, state, agentId, now = Date.now()) {
  const records = testing(state);
  if (records.runs[agentId]) return records.runs[agentId];
  const entry = claimPendingDispatch(PENDING_KIND, sessionId, agentId, now);
  if (!entry) return null;
  records.runs[agentId] = { agentId: String(agentId), ...entry, startedAt: new Date(now).toISOString() };
  if (entry.mode !== "plan") records.current = String(agentId);
  return records.runs[agentId];
}

// ---------- hand-off ----------

const PLAN_NAME = "test-plan.md";
const issuesName = (agentId) => `testing-issues-${safeName(agentId)}.md`;

export function testPlanFile(sessionId) {
  const file = path.join(handoffDir(sessionId), PLAN_NAME);
  return existsSync(file) ? file : null;
}

export function testingIssuesFile(sessionId, agentId) {
  if (!agentId) return null;
  const file = path.join(handoffDir(sessionId), issuesName(agentId));
  return existsSync(file) ? file : null;
}
export const writeTestingIssues = (sessionId, agentId, markdown) => writeHandoffFile(sessionId, issuesName(agentId), markdown);

const oneLine = (value) => String(value ?? "").replace(/\s*\r?\n\s*/g, " ").trim();
const cell = (value) => oneLine(value).replace(/\|/g, "\\|") || "-";

// The scenarios covering each acceptance criterion, in the plan's order.
export function coverage(plan, acIds) {
  return acIds.map((ac) => ({ ac, scenarios: plan.scenarios.filter((s) => s.ac.includes(ac)).map((s) => s.id) }));
}

export function kindCounts(plan) {
  return Object.fromEntries(SCENARIO_KINDS.map((kind) => [kind, plan.scenarios.filter((s) => s.kind === kind).length]));
}

// The test plan as Markdown, for testing-agent's run and verify modes and for the testers.
export function testPlanText(plan, acIds = []) {
  const counts = kindCounts(plan);
  const kinds = new Map(plan.scenarios.map((s) => [s.id, s.kind]));
  const rows = coverage(plan, acIds).map(({ ac, scenarios }) => `| ${ac} | ${cell(scenarios.map((id) => `${id} (${kinds.get(id)})`).join(", "))} |`);
  const sections = plan.scenarios.map((s) =>
    [
      `## ${s.id}: ${oneLine(s.title)}`,
      "",
      `- Kind: ${s.kind} (${KIND_ROLE[s.kind]})`,
      `- Covers: ${s.ac.join(", ")}`,
      "- Steps:",
      ...s.steps.map((step, i) => `  ${i + 1}. ${String(step).trimEnd().split(/\r?\n/).join("\n     ")}`),
      `- Expected: ${String(s.expected).trimEnd().split(/\r?\n/).join("\n  ")}`,
    ].join("\n"),
  );
  return [
    `# Test plan (architecture ${plan.architectureId})`,
    "",
    `Recorded ${plan.at} from testing-agent run ${plan.run}: ${plan.scenarios.length} scenarios (` +
      `${SCENARIO_KINDS.map((k) => `${k} ${counts[k]}`).join(", ")}). ` +
      "Each tester runs the scenarios of its kind that testing-agent gives it on the first line of its prompt.",
    "",
    "## Coverage",
    "",
    "| AC | Scenarios |",
    "| :--- | :--- |",
    ...rows,
    "",
    ...sections.flatMap((s) => [s, ""]),
  ].join("\n");
}

// Writes test-plan.md for the current architecture (proposed or approved, of the verified
// plan) from the records, or removes it when that architecture has no test plan. Returns
// the file, or null.
export function writeTestPlanHandoff(sessionId, state) {
  const plan = state.verifiedPlan;
  const architecture = plan && state.architecture?.planId === plan.id ? state.architecture : null;
  const testPlan = testPlanFor(state, architecture?.id);
  const file = path.join(handoffDir(sessionId), PLAN_NAME);
  if (!testPlan) {
    rmSync(file, { force: true });
    return null;
  }
  return writeHandoffFile(sessionId, PLAN_NAME, testPlanText(testPlan, plan.acIds || []));
}

// ---------- tester dispatches ----------

const dispatchDir = (sessionId, testingRunId) => path.join(dataDir(), "tester-dispatches", safeName(sessionId), safeName(testingRunId));

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// { toolUseId, role, mode, scenarioIds, issueIds, testingRun }
export function recordTesterDispatch(sessionId, entry) {
  const dir = dispatchDir(sessionId, entry.testingRun);
  mkdirSync(dir, { recursive: true });
  writeWhole(path.join(dir, `${safeName(entry.toolUseId)}.json`), JSON.stringify({ ...entry, at: new Date().toISOString() }, null, 2));
}

// The dispatches of `role` that testing-agent run testingRunId made and no tester has taken yet, oldest first.
export function openTesterDispatches(sessionId, testingRunId, role) {
  const dir = dispatchDir(sessionId, testingRunId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^[\w-]+\.json$/.test(name))
    .map((name) => readJson(path.join(dir, name)))
    .filter((entry) => entry && entry.role === role)
    .sort((a, b) => a.at.localeCompare(b.at));
}

// The tester run takes the dispatch: renaming makes sure only one run does. Returns false
// when another run took it first.
export function claimTesterDispatch(sessionId, testingRunId, toolUseId, testerRunId) {
  const file = path.join(dispatchDir(sessionId, testingRunId), `${safeName(toolUseId)}.json`);
  try {
    renameWhole(file, `${file.slice(0, -5)}.${safeName(testerRunId)}.claimed`);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// ---------- tester results ----------

const resultsDir = (sessionId) => path.join(dataDir(), "tester-results", safeName(sessionId));

export function saveTesterResult(sessionId, result) {
  mkdirSync(resultsDir(sessionId), { recursive: true });
  writeWhole(path.join(resultsDir(sessionId), `${safeName(result.run)}.json`), JSON.stringify({ ...result, at: new Date().toISOString() }, null, 2));
}

export const testerResult = (sessionId, runId) => readJson(path.join(resultsDir(sessionId), `${safeName(runId)}.json`));

// The results of the testers of testing-agent run testingRunId (all of them when it is
// null), oldest first.
export function testerResults(sessionId, testingRunId = null) {
  const dir = resultsDir(sessionId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^[\w-]+\.json$/.test(name))
    .map((name) => readJson(path.join(dir, name)))
    .filter((r) => r && (testingRunId === null || r.testingRun === String(testingRunId)))
    .sort((a, b) => a.at.localeCompare(b.at));
}

// The latest result of each scenario among valid results: { <id>: { result, run, evidence, note } }.
export function scenarioResults(results) {
  const latest = {};
  for (const r of results.filter((x) => x.valid && x.mode === "run")) {
    for (const s of r.scenarios ?? []) latest[s.id] = { ...s, run: r.run };
  }
  return latest;
}

// ---------- qa specs ----------

const qaDir = (sessionId) => path.join(dataDir(), "qa-specs", safeName(sessionId));
const qaName = (file) => `${createHash("sha256").update(String(file)).digest("hex").slice(0, 32)}.json`;

// A qa spec (project path, forward slashes) logic-tester is creating: { file, run, architectureId }.
export function recordQaSpec(sessionId, entry) {
  mkdirSync(qaDir(sessionId), { recursive: true });
  const file = path.join(qaDir(sessionId), qaName(entry.file));
  if (existsSync(file)) return;
  writeWhole(file, JSON.stringify({ ...entry, at: new Date().toISOString() }));
}

export const qaSpecRecord = (sessionId, file) => readJson(path.join(qaDir(sessionId), qaName(file)));

// Every qa spec on record, oldest first. Creates no folder.
export function qaSpecs(sessionId) {
  const dir = qaDir(sessionId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^[\w-]+\.json$/.test(name))
    .map((name) => readJson(path.join(dir, name)))
    .filter(Boolean)
    .sort((a, b) => a.at.localeCompare(b.at));
}
