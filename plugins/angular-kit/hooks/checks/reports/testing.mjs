// testing-agent's report, per the mode master-agent started the run for (lib/testing.mjs
// testingRun). Refused until the run has read its hand-off files (read-gate.mjs). In run and
// verify mode it must carry each of its testers' reports verbatim (verbatim.mjs), as
// developer-agent carries its developers'. Only a valid COMPLETED report is recorded:
//   plan    the architecture's test plan, and test-plan.md written from it
//   run     the test round: each acceptance criterion's result, its scenarios and the issues
//           the testers of this run recorded
//   verify  the verification: each issue's result, as the testers recorded it
// A BLOCKED report, or one let through after the send-back limit, records nothing.
//
// The contract (top-level keys; no others):
//   status: COMPLETED | BLOCKED     blockers: [text]  (non-empty with BLOCKED, else empty or absent)
//   mode: plan | run | verify       the run's mode
//   summary_for_master: text
//   plan:    scenarios: [{ id: S-<n>, ac: [AC-<n>, ...], kind: logic | e2e | visual, title, steps: [text, ...], expected }]
//   run:     ac_results: [{ ac, result: pass | fail, scenarios: [S-<n>, ...], issues: [ISS-<n>, ...] }]
//            tester_reports: [each tester run's report, verbatim]
//   verify:  verified: [{ id, result: verified | reopened }]
//            tester_reports: [each tester run's report, verbatim]
// With BLOCKED the mode's own keys are optional and unchecked, except that the tester reports
// must still be carried verbatim; another mode's keys are refused.

import { contractYaml } from "../../../lib/contract-yaml.mjs";
import { EVIDENCE_DIR, safeSegment } from "../../../lib/evidence.mjs";
import {
  addTestRound,
  addTestVerification,
  KIND_ROLE,
  SCENARIO_ID,
  SCENARIO_KINDS,
  saveTestPlan,
  scenarioResults,
  TESTING_MODES,
  testerResults,
  testingRun,
  testPlanFor,
  writeTestPlanHandoff,
} from "../../../lib/testing.mjs";
import { loadState, saveState } from "../../../lib/workflow-state.mjs";
import { issueRecords } from "../fix-rounds.mjs";
import { unreadRequired } from "../read-gate.mjs";
import { listLines } from "../util.mjs";
import { missingReports } from "./verbatim.mjs";

export const TESTING_STATUSES = ["COMPLETED", "BLOCKED"];
const COMMON_KEYS = ["status", "mode", "summary_for_master", "blockers"];
const MODE_KEYS = { plan: ["scenarios"], run: ["ac_results", "tester_reports"], verify: ["verified", "tester_reports"] };
const SCENARIO_KEYS = ["id", "ac", "kind", "title", "steps", "expected"];
const AC_RESULT_KEYS = ["ac", "result", "scenarios", "issues"];

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => (typeof value === "string" ? value.trim() : "");
const show = (value) => (value === undefined ? "nothing" : JSON.stringify(value));
const isTextList = (value) => Array.isArray(value) && value.length > 0 && value.every((item) => text(item) !== "");
const textList = (value) => (Array.isArray(value) ? value.map(text) : []);

const NO_REPORT =
  "end your response with your Testing Report YAML block (status: COMPLETED or BLOCKED, mode, summary_for_master, and for your mode " +
  "scenarios (plan), ac_results and tester_reports (run), or verified and tester_reports (verify)).";

function unknownKeys(map, allowed, label) {
  return Object.keys(map)
    .filter((key) => !allowed.includes(key))
    .map((key) => `${label} has an unknown key ${show(key)}; its keys are ${allowed.join(", ")}`);
}

function commonProblems(data, run) {
  const problems = [];
  if (!TESTING_STATUSES.includes(data.status)) problems.push(`status must be COMPLETED or BLOCKED (got ${show(data.status)})`);
  if (!TESTING_MODES.includes(data.mode)) problems.push(`mode must be one of ${TESTING_MODES.join(", ")} (got ${show(data.mode)})`);
  else if (data.mode !== run.mode) problems.push(`mode is ${data.mode}, but master-agent started this run with \`Mode: ${run.mode}\``);
  if (!text(data.summary_for_master)) problems.push("summary_for_master is missing");
  const blockers = data.blockers;
  if (data.status === "BLOCKED" && !isTextList(blockers)) problems.push("status is BLOCKED, so blockers must list what stopped the testing, as text");
  if (data.status === "COMPLETED" && blockers !== undefined && blockers !== null && !(Array.isArray(blockers) && blockers.length === 0)) {
    problems.push("status is COMPLETED but blockers lists something; report BLOCKED, or leave blockers empty");
  }
  const own = MODE_KEYS[run.mode];
  for (const key of Object.keys(data)) {
    if (COMMON_KEYS.includes(key) || own.includes(key)) continue;
    const mode = TESTING_MODES.find((m) => MODE_KEYS[m].includes(key));
    problems.push(
      mode
        ? `${key} belongs to ${mode} mode, and this run's mode is ${run.mode}; leave it out`
        : `the report has an unknown key ${show(key)}; its keys are ${[...COMMON_KEYS, ...own].join(", ")}`,
    );
  }
  return problems;
}

// ---------- plan ----------

function planProblems(data, run, state) {
  const plan = state.verifiedPlan;
  const acIds = plan?.acIds || [];
  const architecture = plan && state.architecture?.planId === plan.id ? state.architecture : null;
  const problems = [];
  if (architecture?.id !== run.architectureId) {
    problems.push(
      `this run plans for architecture ${run.architectureId}, and the current architecture is ${architecture?.id ?? "none"}; ` +
        "report BLOCKED, so master-agent starts a test plan for the current one",
    );
  }
  if (!Array.isArray(data.scenarios) || data.scenarios.length === 0) {
    return [...problems, `scenarios must be a non-empty list of { ${SCENARIO_KEYS.join(", ")} } (got ${show(data.scenarios)})`];
  }
  const seen = [];
  data.scenarios.forEach((scenario, i) => {
    const label = `scenarios entry ${i + 1}${isMap(scenario) && text(scenario.id) ? ` (${text(scenario.id)})` : ""}`;
    if (!isMap(scenario)) {
      problems.push(`${label} must be a mapping with ${SCENARIO_KEYS.join(", ")}`);
      return;
    }
    problems.push(...unknownKeys(scenario, SCENARIO_KEYS, label));
    const id = text(scenario.id);
    if (!SCENARIO_ID.test(id)) problems.push(`${label}: id must look like S-1 (got ${show(scenario.id)})`);
    else if (seen.includes(id)) problems.push(`${label}: ${id} is used by another scenario; ids are unique`);
    seen.push(id);
    const acs = textList(scenario.ac);
    if (!Array.isArray(scenario.ac) || acs.length === 0) problems.push(`${label}: ac must list the acceptance criteria it covers (got ${show(scenario.ac)})`);
    for (const ac of acs) if (!acIds.includes(ac)) problems.push(`${label}: ${show(ac)} is not an acceptance criterion of the approved plan (${acIds.join(", ")})`);
    if (new Set(acs).size !== acs.length) problems.push(`${label}: ac lists a criterion more than once`);
    if (!SCENARIO_KINDS.includes(scenario.kind)) problems.push(`${label}: kind must be one of ${SCENARIO_KINDS.join(", ")} (got ${show(scenario.kind)})`);
    for (const key of ["title", "expected"]) if (!text(scenario[key])) problems.push(`${label}: ${key} is missing`);
    if (!isTextList(scenario.steps)) problems.push(`${label}: steps must be a non-empty list of text`);
  });
  const covered = new Set(data.scenarios.filter(isMap).flatMap((s) => textList(s.ac)));
  const uncovered = acIds.filter((ac) => !covered.has(ac));
  if (uncovered.length) problems.push(`no scenario covers ${uncovered.join(", ")}; every acceptance criterion needs at least one`);
  return problems;
}

function recordPlan(input, data, run) {
  const state = loadState(input.session_id);
  saveTestPlan(state, {
    architectureId: run.architectureId,
    run: String(input.agent_id || "main"),
    at: new Date().toISOString(),
    summary: text(data.summary_for_master),
    scenarios: data.scenarios.map((s) => ({ id: text(s.id), ac: textList(s.ac), kind: s.kind, title: text(s.title), steps: textList(s.steps), expected: text(s.expected) })),
  });
  saveState(input.session_id, state);
  writeTestPlanHandoff(input.session_id, state);
}

// ---------- run ----------

// The round's facts from the testers' records: the latest result of each scenario and the
// issues the testers of this run recorded.
function roundFacts(input, run) {
  const results = testerResults(input.session_id, run.agentId).filter((r) => r.valid && r.status === "DONE");
  const issues = results.flatMap((r) => r.issues ?? []);
  return { results, latest: scenarioResults(results), issues: new Map(issues.map((i) => [i.id, i])) };
}

function runProblems(input, data, run, state) {
  const acIds = state.verifiedPlan?.acIds || [];
  const plan = testPlanFor(state, run.architectureId);
  if (!plan) return [`no test plan is recorded for architecture ${run.architectureId}; report BLOCKED`];
  const { latest, issues } = roundFacts(input, run);
  const problems = [];
  for (const scenario of plan.scenarios) {
    const result = latest[scenario.id]?.result;
    if (!["pass", "fail"].includes(result)) {
      problems.push(
        `${scenario.id} (${scenario.kind}) has ${result ? `only a ${result} result` : "no result"} from a tester of this run; ` +
          `start ${KIND_ROLE[scenario.kind]} for it, or report BLOCKED with the reason`,
      );
    }
  }
  if (!Array.isArray(data.ac_results)) return [...problems, `ac_results must be a list with one entry per acceptance criterion (got ${show(data.ac_results)})`];
  const seen = [];
  data.ac_results.forEach((entry, i) => {
    const label = `ac_results entry ${i + 1}${isMap(entry) && text(entry.ac) ? ` (${text(entry.ac)})` : ""}`;
    if (!isMap(entry)) {
      problems.push(`${label} must be a mapping with ${AC_RESULT_KEYS.join(", ")}`);
      return;
    }
    problems.push(...unknownKeys(entry, AC_RESULT_KEYS, label));
    const ac = text(entry.ac);
    if (!acIds.includes(ac)) {
      problems.push(`${label}: ${show(entry.ac)} is not an acceptance criterion of the approved plan (${acIds.join(", ")})`);
      return;
    }
    if (seen.includes(ac)) problems.push(`${label}: ${ac} has more than one entry`);
    seen.push(ac);
    if (!["pass", "fail"].includes(entry.result)) problems.push(`${label}: result must be pass or fail (got ${show(entry.result)})`);
    const planned = plan.scenarios.filter((s) => s.ac.includes(ac)).map((s) => s.id);
    const listed = textList(entry.scenarios);
    if (!Array.isArray(entry.scenarios)) problems.push(`${label}: scenarios must list the scenarios that cover ${ac} (${planned.join(", ")})`);
    else {
      const extra = listed.filter((id) => !planned.includes(id));
      const missing = planned.filter((id) => !listed.includes(id));
      if (extra.length) problems.push(`${label}: ${extra.join(", ")} ${extra.length === 1 ? "doesn't" : "don't"} cover ${ac} in the test plan`);
      if (missing.length) problems.push(`${label}: scenarios leaves out ${missing.join(", ")}, which cover ${ac} in the test plan`);
    }
    const listedIssues = textList(entry.issues);
    if (entry.issues !== undefined && entry.issues !== null && !Array.isArray(entry.issues)) problems.push(`${label}: issues must be a list of issue ids`);
    for (const id of listedIssues) {
      if (!issues.has(id)) problems.push(`${label}: ${show(id)} is not an issue the testers of this run recorded (${[...issues.keys()].join(", ") || "none"})`);
    }
    const failed = planned.filter((id) => latest[id]?.result === "fail");
    const blocking = [...issues.values()].filter((i) => i.blocking && (i.ac ?? []).includes(ac)).map((i) => i.id);
    const expected = failed.length || blocking.length ? "fail" : "pass";
    if (["pass", "fail"].includes(entry.result) && entry.result !== expected) {
      problems.push(
        expected === "fail"
          ? `${label}: result is pass, but ${[failed.length ? `${failed.join(", ")} failed` : "", blocking.length ? `the blocking issues ${blocking.join(", ")} name ${ac}` : ""].filter(Boolean).join(" and ")}`
          : `${label}: result is fail, but every scenario covering ${ac} passed and no blocking issue of this run names it; report pass, or have the tester report the failure`,
      );
    }
    if (entry.result === "fail" && listedIssues.length === 0) problems.push(`${label}: result is fail, so issues must name the issues of this run behind it`);
  });
  const missing = acIds.filter((ac) => !seen.includes(ac));
  if (missing.length) problems.push(`ac_results has no entry for ${missing.join(", ")}`);
  return problems;
}

function recordRound(input, data, run) {
  const { results, issues } = roundFacts(input, run);
  const state = loadState(input.session_id);
  addTestRound(state, {
    architectureId: run.architectureId,
    run: String(input.agent_id || "main"),
    at: new Date().toISOString(),
    acResults: data.ac_results.map((e) => ({ ac: text(e.ac), result: e.result, scenarios: textList(e.scenarios), issues: textList(e.issues) })),
    issueIds: [...issues.keys()],
    testers: results.map((r) => r.run),
    evidenceRoot: `${EVIDENCE_DIR}/${safeSegment(run.architectureId)}`,
  });
  saveState(input.session_id, state);
}

// ---------- verify ----------

function verifyProblems(input, data, run) {
  if (!Array.isArray(data.verified)) return [`verified must be a list with one entry per issue (${run.issueIds.join(", ")}) (got ${show(data.verified)})`];
  const testers = new Set(testerResults(input.session_id, run.agentId).filter((r) => r.valid && r.status === "DONE").map((r) => r.run));
  const { issues, unreadable } = issueRecords(input.session_id);
  const problems = unreadable ? [unreadable] : [];
  const seen = [];
  data.verified.forEach((entry, i) => {
    const label = `verified entry ${i + 1}`;
    if (!isMap(entry)) {
      problems.push(`${label} must be a mapping with id and result`);
      return;
    }
    problems.push(...unknownKeys(entry, ["id", "result"], label));
    const id = text(entry.id);
    if (!run.issueIds.includes(id)) problems.push(`${label}: ${show(entry.id)} is not one of this run's issues (${run.issueIds.join(", ")})`);
    else if (seen.includes(id)) problems.push(`${id} is listed more than once`);
    else if (!unreadable) {
      const issue = issues.get(id);
      const last = issue?.history?.at(-1);
      if (!["verified", "reopened"].includes(issue?.status) || !testers.has(String(last?.by))) {
        problems.push(`${id} is ${issue?.status ?? "not on record"}, and no tester of this run recorded it verified or reopened; start its tester with \`Mode: verify\``);
      } else if (entry.result !== issue.status) {
        problems.push(`${label}: ${id} is ${issue.status} by tester run ${last.by}'s report, not ${show(entry.result)}`);
      }
    }
    seen.push(id);
    if (!["verified", "reopened"].includes(entry.result)) problems.push(`${label}: result must be verified or reopened (got ${show(entry.result)})`);
  });
  const missing = run.issueIds.filter((id) => !seen.includes(id));
  if (missing.length) problems.push(`verified has no entry for ${missing.join(", ")}`);
  return problems;
}

function recordVerification(input, data, run) {
  const testers = testerResults(input.session_id, run.agentId).filter((r) => r.valid && r.status === "DONE").map((r) => r.run);
  const state = loadState(input.session_id);
  addTestVerification(state, {
    run: String(input.agent_id || "main"),
    at: new Date().toISOString(),
    architectureId: run.architectureId,
    results: data.verified.map((e) => ({ id: text(e.id), result: e.result })),
    testers,
  });
  saveState(input.session_id, state);
}

// ---------- the check ----------

// Every refusal below exits the hook when it sends the run back; when it returns, the report
// was let through after the send-back limit, and nothing is recorded.
export function checkTestingReport(input, message, reject) {
  const unread = unreadRequired(input, "testing-agent");
  if (unread.length > 0) {
    reject(input, `read these files in full (Read tool) before delivering your report:${listLines(unread)}`);
    return;
  }
  const state = loadState(input.session_id);
  const run = testingRun(state, input.agent_id || "main");
  if (!run) {
    reject(
      input,
      "no testing-agent dispatch is on record for this run, so its report can't be checked or recorded. " +
        "Report BLOCKED with this reason; master-agent starts testing-agent again with its `Mode:` line.",
    );
    return;
  }
  const { data, error } = contractYaml(message);
  if (!data) {
    // Counted apart from refusals of a real report, like developer-agent's: testing-agent may
    // end its turn while its testers' notifications are still on the way.
    reject(input, `${NO_REPORT}${error && error !== "no ```yaml block" ? ` The YAML block doesn't parse: ${error}.` : ""}`, { allowance: "noreport" });
    return;
  }
  const problems = commonProblems(data, run);
  if (problems.length > 0) {
    reject(input, `your Testing Report doesn't check out:${listLines(problems)}\nCorrect the report and deliver it again.`);
    return;
  }
  if (run.mode !== "plan") {
    const reports = Object.fromEntries(testerResults(input.session_id, run.agentId).map((r) => [r.run, r.report]));
    const { absent, changed } = missingReports(message, reports, "tester");
    if (absent.length > 0 || changed.length > 0) {
      const notYet =
        "By the hook's records these tester runs have reported; their task notifications may still be on the way and will arrive while you work. " +
        "Deliver your report once you have each of them";
      const reason =
        changed.length === 0
          ? `your report must include each tester run's report verbatim under tester_reports, and these aren't in it: ${absent.join(", ")}. ${notYet}.`
          : `your report must include each tester run's report verbatim under tester_reports, so master-agent loses nothing. Missing or changed: ${changed.join(", ")}. ` +
            "Copy each tester's YAML report exactly as written: same characters, no HTML escaping (keep < and >)." +
            (absent.length > 0 ? `\nNot in your report at all: ${absent.join(", ")}. ${notYet}.` : "");
      reject(input, reason, { allowance: changed.length === 0 ? "noreport" : "report" });
      return;
    }
  }
  if (data.status !== "COMPLETED") return;
  const modeProblems = run.mode === "plan" ? planProblems(data, run, state) : run.mode === "run" ? runProblems(input, data, run, state) : verifyProblems(input, data, run);
  if (modeProblems.length > 0) {
    reject(input, `your Testing Report doesn't check out:${listLines(modeProblems)}\nCorrect the report (or the testing) and deliver it again.`);
    return;
  }
  if (run.mode === "plan") recordPlan(input, data, run);
  if (run.mode === "run") recordRound(input, data, run);
  if (run.mode === "verify") recordVerification(input, data, run);
}

// testing-agent's own status, top-level key only: the embedded tester reports have their own.
export function testingStatus(message) {
  const { data } = contractYaml(message);
  return TESTING_STATUSES.includes(data?.status) ? data.status : null;
}
