// The records file: what the plugin's hooks have recorded for a session, as Markdown
// for master-agent to read. It holds facts from the hooks (approvals, ticket statuses,
// the architecture's component map, developer runs, stopped runs, final checks, refusals
// let through after the send-back limit, issues, the issues the human accepted unfixed,
// the current fix batch, security-agent's reviews, the testing team's plan, decision,
// rounds and slots, and testing-agent's test servers), not agents' claims about their
// own work.
//
// handoff/<session>/records.md
//
// The guardrail rewrites it at PreToolUse of every Read of it, so a Read always
// returns the records as they are at that moment. Reading it any other way (cat, Grep)
// gives the version written at the last Read.

import path from "node:path";
import { fenced, handoffDir, writeHandoffFile } from "./handoff.mjs";
import { issuesTable, readIssues, SEVERITIES } from "./issues.mjs";
import { openPlanQuestions } from "./plan-runs.mjs";
import { codeReviews, describeRequirement, threatReviewFor, threatReviewRequirement, verifications } from "./security-review.mjs";
import { heldBrowserSlots } from "./browser-slots.mjs";
import { heldLogicSlots } from "./logic-slots.mjs";
import { parallelLimit } from "./settings.mjs";
import { testServers } from "./test-servers.mjs";
import {
  coverage,
  currentTestingRun,
  kindCounts,
  qaSpecs,
  SCENARIO_KINDS,
  testerResults,
  testFilesDecision,
  testPlanFor,
  testRounds,
  testVerifications,
} from "./testing.mjs";
import {
  approvedArchitecture,
  completedFixRounds,
  currentFixBatch,
  developerRuns,
  finalChecks,
  fixRoundLabel,
  letThroughs,
  loadState,
  MAX_FIX_ROUNDS,
  stoppedRuns,
  ticketStatuses,
} from "./workflow-state.mjs";

const NAME = "records.md";

export const recordsFile = (sessionId) => path.join(handoffDir(sessionId), NAME);

const iso = (ms) => new Date(ms).toISOString();
const list = (lines, none) => (lines.length ? lines.join("\n") : none);

function approvals(state) {
  const { verifiedPlan: plan, architecture, approvedArchitectureId, developerAgentRun: lead } = state;
  let architectureLine = "none";
  if (architecture) {
    const forPlan = plan && architecture.planId === plan.id;
    const approved = forPlan && approvedArchitectureId === architecture.id;
    architectureLine =
      `${architecture.id}, recorded ${architecture.at}: ` +
      (!forPlan ? "belongs to an older plan" : approved ? "approved by the human" : "proposed, not approved yet");
  }
  const questions = openPlanQuestions(state);
  const candidate = state.candidatePlan;
  return [
    `- Verified plan: ${plan ? `${plan.id}, recorded ${plan.at}${plan.approvedByHumanAt ? `, approved by the human at ${plan.approvedByHumanAt} when architect-agent started` : ""}` : "none"}`,
    ...(candidate
      ? [`- Plan awaiting the human's approval: ${candidate.id}, recorded ${candidate.at} (${candidate.replan ? "a re-plan" : "a draft"}); approved when the human allows architect-agent's start`]
      : []),
    ...(questions.length
      ? [`- Open plan questions: ${questions.join(", ")}, from DRAFT_PLAN ${state.lastPlanReport.id}; plan-agent's next start needs a "Human answers" line for each`]
      : []),
    `- Architecture: ${architectureLine}`,
    `- developer-agent: ${lead?.agentId ? `latest run ${lead.agentId}, started ${lead.at}` : "not started"}`,
  ].join("\n");
}

function tickets(sessionId, state) {
  const { verifiedPlan: plan, architecture } = state;
  if (!architecture || !plan || architecture.planId !== plan.id) return "No architecture for the current plan.";
  const all = architecture.tickets || [];
  if (all.length === 0) return "The architecture has no tickets.";
  const statuses = ticketStatuses(sessionId, architecture.id);
  // A title is free text; a `|` in it would end its table cell early.
  const cell = (text) => String(text ?? "-").replace(/\|/g, "\\|");
  const rows = all.map((t) => {
    const s = statuses[t.id];
    return `| ${t.id} | ${cell(t.title)} | ${t.layer} | ${s?.status || "todo"} | ${s?.by || "-"} | ${s?.at || "-"} |`;
  });
  return ["| Ticket | Title | Layer | Status | Recorded by | At |", "| :--- | :--- | :--- | :--- | :--- | :--- |", ...rows].join("\n");
}

// The current plan's architecture's component map, rendered by the hook from its
// component_tree (lib/component-tree.mjs), for master-agent to show the human verbatim.
function componentMap(state) {
  const { verifiedPlan: plan, architecture } = state;
  if (!architecture || !plan || architecture.planId !== plan.id) return "No architecture for the current plan.";
  if (!architecture.componentMap) return `Architecture ${architecture.id} has no components.`;
  const approved = state.approvedArchitectureId === architecture.id ? "approved" : "proposed";
  return [
    `Architecture ${architecture.id} (${approved}), rendered by the hook from its component_tree. Show it to the human verbatim, in a code block, after the design.`,
    "",
    fenced(architecture.componentMap, "text").trimEnd(),
  ].join("\n");
}

function runs(sessionId) {
  const { running, reserved } = developerRuns(sessionId);
  return [
    "Running:",
    list(running.map((r) => `- ${r.agentId} (${r.role}), started ${iso(r.since)}`), "- none"),
    "",
    "Requested by developer-agent, not started yet:",
    list(reserved.map((r) => `- ${r.role}, requested ${iso(r.at)}`), "- none"),
    "",
    "A developer started in the foreground and stopped from /tasks stays listed as running until developer-agent ends.",
  ].join("\n");
}

function stopped(sessionId) {
  return list(
    stoppedRuns(sessionId).map((r) => `- ${r.agentId} (${r.role}), ${r.by}, at ${r.at}`),
    "None since the current developer-agent run started.",
  );
}

// build: { command, result, exitCode, reason }, from lib/build-gate.mjs buildRecord.
function buildText({ command, result, exitCode, reason }) {
  if (result === "skipped") return `build skipped: ${reason}`;
  if (result === "failed") return `build \`${command}\` failed (exit code ${exitCode})`;
  if (result === "timed out") return `build \`${command}\` timed out and was stopped`;
  if (result === "did not finish") return `build \`${command}\` did not finish: ${reason}`;
  return `build \`${command}\` passed`;
}

// The end-of-task checks the hook ran for the current developer-agent run.
function finals(sessionId, state) {
  const lead = state.developerAgentRun?.agentId;
  const checks = lead ? finalChecks(sessionId, lead) : [];
  return list(
    checks.map((c) => {
      const duplicates = c.duplicates?.length ? c.duplicates.join("; ") : "none";
      // Checks recorded before the presentational-injection check existed have no `injections`.
      const injections = c.injections ? `; presentational components that inject: ${c.injections.length ? c.injections.join("; ") : "none"}` : "";
      return `- ${c.at}, at ${c.event}: ${buildText(c.build)}; duplicate interfaces: ${duplicates}${injections}; outcome: ${c.outcome}`;
    }),
    "None yet.",
  );
}

// A reason can span lines (build output); its later lines are indented into the item.
function letThrough(sessionId) {
  return list(
    letThroughs(sessionId).map((l) => {
      const what = l.allowance === "noreport" ? "no complete report yet" : "report check";
      const reason = String(l.reason).trimEnd().split("\n").join("\n  ");
      return `- ${l.at}: ${l.agent} run ${l.agentId}, at ${l.event} (${what}). Let through: ${reason}`;
    }),
    "None.",
  );
}

// The current fix round's batch with each issue's status, or the last batch. Completed
// rounds are counted for the approved architecture.
function fixBatch(sessionId, state, issues) {
  const architecture = approvedArchitecture(state);
  const completed = architecture
    ? [`Completed fix rounds for the approved architecture: ${completedFixRounds(state, architecture.id)} of ${MAX_FIX_ROUNDS}.`]
    : [];
  const batch = currentFixBatch(state);
  if (!batch) {
    const last = state.fixBatch;
    const lastLine = last?.endedAt ? [`Last batch: round ${last.round}, ended ${last.endedAt} (${last.ended}).`] : [];
    return ["None.", ...lastLine, ...completed].join("\n");
  }
  const status = new Map(issues.map((i) => [i.id, i.status]));
  const label = fixRoundLabel(batch.round);
  return [
    `${label[0].toUpperCase()}${label.slice(1)}, started ${batch.at} by developer-agent run ${batch.leadRunId ?? "-"}.`,
    ...batch.issueIds.map((id) => `- ${id}: ${status.get(id) ?? "not on record"}`),
    ...completed,
  ].join("\n");
}

// Issues the human accepted unfixed, each with when its status became accepted.
function acceptedIssues(issues) {
  return list(
    issues
      .filter((i) => i.status === "accepted")
      .map((i) => {
        const at = asList(i.history).findLast((h) => h.status === "accepted")?.at ?? "-";
        const title = String(i.title ?? "").replace(/\s*\r?\n\s*/g, " ");
        return `- ${i.id}: ${title} (${i.severity}, ${i.blocking ? "blocking" : "not blocking"}), accepted ${at}`;
      }),
    "None.",
  );
}

const asList = (value) => (Array.isArray(value) ? value : []);

// Issue files that couldn't be read are named under the table, so a missing issue is
// never mistaken for one that doesn't exist.
function issuesSection(issues, unreadable) {
  if (unreadable.length === 0) return issuesTable(issues);
  return [
    issuesTable(issues),
    "",
    "These issue files could not be read, so their issues are missing above. Read the records file again; if a file stays unreadable, it is damaged:",
    ...unreadable.map((u) => `- ${u.file}: ${String(u.error).replace(/\s*\r?\n\s*/g, " ")}`),
  ].join("\n");
}

// security-agent: whether the verified plan needs a threat review, the current
// architecture's accepted threat review, the code reviews and the verifications.
const oneLine = (value) => String(value ?? "").replace(/\s*\r?\n\s*/g, " ").trim();

function threatReviewLines(state) {
  const plan = state.verifiedPlan;
  const requirement = threatReviewRequirement(plan);
  const lines = [
    !requirement
      ? "- Threat review required: no verified plan."
      : requirement.required
        ? `- Threat review required: yes, the plan touches ${describeRequirement(requirement)}.`
        : "- Threat review required: no; the plan declares no security area and names none of the keywords.",
  ];
  const architecture = plan && state.architecture?.planId === plan.id ? state.architecture : null;
  if (!architecture) {
    lines.push("- Threat review of the current architecture: no architecture for the current plan.");
    return lines;
  }
  const review = threatReviewFor(state, architecture.id);
  if (!review) {
    const need = requirement?.required ? "; developer-agent can't start for it until one is recorded" : "";
    lines.push(`- Threat review of architecture ${architecture.id}: none yet${need}.`);
    return lines;
  }
  const counts = SEVERITIES.map((s) => `${s} ${review.threats.filter((t) => t.severity === s).length}`).join(", ");
  const changes = review.threats.filter((t) => t.design_change).map((t) => `"${oneLine(t.title)}"`);
  lines.push(
    `- Threat review of architecture ${architecture.id}: ${review.at}, run ${review.run}: ${review.threats.length} threat${review.threats.length === 1 ? "" : "s"} (${counts}); ` +
      `design changes: ${changes.length ? changes.join("; ") : "none"}.`,
  );
  return lines;
}

function codeReviewLines(state) {
  return codeReviews(state).map((review) => {
    const bySeverity = SEVERITIES.map((s) => {
      const ids = review.issues.filter((i) => i.severity === s).map((i) => i.id);
      return `${s}: ${ids.length ? ids.join(", ") : "none"}`;
    }).join("; ");
    const { command, exit_code: exitCode, counts } = review.audit;
    const audit = `audit \`${command}\` exit code ${exitCode}: critical ${counts.critical}, high ${counts.high}, moderate ${counts.moderate}, low ${counts.low}`;
    return `- ${review.at}, run ${review.run}, architecture ${review.architectureId ?? "-"}: findings ${bySeverity}; ${audit}`;
  });
}

function verificationLines(state) {
  return verifications(state).map((v) => {
    const results = v.results.map((r) => (r.recorded ? `${r.id} ${r.result}` : `${r.id} not recorded as ${r.result} (${oneLine(r.error)})`));
    return `- ${v.at}, run ${v.run}: ${results.join(", ")}`;
  });
}

function securityReview(state) {
  return [
    ...threatReviewLines(state),
    "",
    "Code reviews:",
    list(codeReviewLines(state), "- none"),
    "",
    "Verifications:",
    list(verificationLines(state), "- none"),
  ].join("\n");
}

// The testing team (lib/testing.mjs): the current architecture's test plan (scenarios per kind,
// coverage of each acceptance criterion), the human's test-files decision and the qa specs
// logic-tester created, the test rounds, the verifications, the current testing-agent run's
// testers and the issues their valid reports recorded (the ids testing-agent's ac_results
// may name), and the tester slots in use.
function testPlanLines(state) {
  const plan = state.verifiedPlan;
  const architecture = plan && state.architecture?.planId === plan.id ? state.architecture : null;
  if (!architecture) return ["- Test plan: no architecture for the current plan."];
  const testPlan = testPlanFor(state, architecture.id);
  if (!testPlan) return [`- Test plan of architecture ${architecture.id}: none yet.`];
  const counts = kindCounts(testPlan);
  return [
    `- Test plan of architecture ${architecture.id}: ${testPlan.scenarios.length} scenarios (${SCENARIO_KINDS.map((k) => `${k} ${counts[k]}`).join(", ")}), ` +
      `recorded ${testPlan.at} from run ${testPlan.run}. Coverage:`,
    ...coverage(testPlan, plan.acIds || []).map(({ ac, scenarios }) => `  - ${ac}: ${scenarios.length ? scenarios.join(", ") : "⚠️ none"}`),
  ];
}

function testFilesLines(sessionId, state) {
  const architecture = approvedArchitecture(state) ?? (state.verifiedPlan && state.architecture?.planId === state.verifiedPlan.id ? state.architecture : null);
  if (!architecture) return ["- Test files: no architecture for the current plan."];
  const decision = testFilesDecision(state, architecture.id);
  const answer = !decision
    ? "not decided yet; testing-agent's `Mode: run` waits for the human's answer"
    : `${decision.keep ? "Keep" : "Evidence only"}, answered by the human ${decision.at}` +
      (decision.history.length > 1 ? ` (earlier answers: ${decision.history.slice(0, -1).map((h) => `${h.keep ? "Keep" : "Evidence only"} ${h.at}`).join(", ")})` : "");
  const specs = qaSpecs(sessionId).filter((q) => q.architectureId === architecture.id);
  return [
    `- Test files for architecture ${architecture.id}: ${answer}.`,
    `- qa specs logic-tester created: ${specs.length ? specs.map((q) => `\`${q.file}\` (run ${q.run})`).join(", ") : "none"}.`,
  ];
}

function roundLines(state) {
  return testRounds(state).map((r) => {
    const pass = r.acResults.filter((a) => a.result === "pass").map((a) => a.ac);
    const fail = r.acResults.filter((a) => a.result === "fail").map((a) => `${a.ac} (${a.issues.join(", ") || "-"})`);
    return (
      `- Round ${r.round} of architecture ${r.architectureId}, ${r.at}, run ${r.run}: pass ${pass.join(", ") || "none"}; fail ${fail.join(", ") || "none"}; ` +
      `issues recorded ${r.issueIds.join(", ") || "none"}; testers ${r.testers.join(", ") || "none"}; evidence \`${r.evidenceRoot}/\``
    );
  });
}

function testVerificationLines(state) {
  return testVerifications(state).map((v) => `- ${v.at}, run ${v.run}: ${v.results.map((r) => `${r.id} ${r.result}`).join(", ")}`);
}

// The issues the current run's testers recorded: the same set testing-agent's report check
// accepts in ac_results[].issues (reports/testing.mjs roundFacts). Each line takes its fields
// from the issue record when it can be read, else from the tester's saved result.
function runIssueLines(results, issues) {
  const records = new Map(issues.map((i) => [i.id, i]));
  const recorded = results
    .filter((r) => r.valid && r.status === "DONE")
    .flatMap((r) => (r.issues ?? []).map((saved) => ({ ...saved, ...(records.get(saved.id) ?? {}), run: r.run, role: r.role })));
  const lines = ["- This run's issues (recorded by its testers; the ids ac_results[].issues may name):"];
  if (recorded.length === 0) lines.push("  - none recorded");
  for (const i of recorded) {
    lines.push(
      `  - ${i.id}: scenario ${i.scenario ?? "-"}, check ${i.check ?? "-"}, severity ${i.severity}, blocking ${i.blocking ? "yes" : "no"}, ` +
        `AC ${asList(i.ac).join(", ") || "-"} (${i.role} run ${i.run})`,
    );
  }
  return lines;
}

function testerLines(sessionId, state, issues) {
  const run = currentTestingRun(state);
  if (!run) return ["- Current testing-agent run: none in run or verify mode."];
  const lines = [`- Current testing-agent run: ${run.agentId}, \`Mode: ${run.mode}\`${run.issueIds?.length ? ` (${run.issueIds.join(", ")})` : ""}, started ${run.startedAt}. Its testers:`];
  const results = testerResults(sessionId, run.agentId);
  if (results.length === 0) lines.push("  - none has reported yet");
  for (const r of results) {
    const what = [
      r.scenarios?.length ? r.scenarios.map((x) => `${x.id} ${x.result}`).join(", ") : "",
      r.verified?.length ? r.verified.map((x) => `${x.id} ${x.recorded ? x.result : `not recorded as ${x.result}`}`).join(", ") : "",
      r.issues?.length ? `issues ${r.issues.map((i) => i.id).join(", ")}` : "",
    ].filter(Boolean);
    const status = r.valid ? r.status : `${r.status ?? "no report"}, let through after the send-back limit (nothing recorded)`;
    lines.push(`  - ${r.run} (${r.role}), ${r.at}: ${status}${what.length ? `; ${what.join("; ")}` : ""}`);
  }
  return [...lines, ...runIssueLines(results, issues)];
}

function slotLines(sessionId) {
  const browser = heldBrowserSlots(sessionId).map((s) =>
    s.agentId ? `- ${s.role}: run ${s.agentId}, started ${s.startedAt}` : `- ${s.role}: requested ${s.reservedAt}, not started yet`,
  );
  const logic = heldLogicSlots(sessionId);
  const logicLine = `- logic-tester: ${logic.length} of ${parallelLimit()}${
    logic.length ? `: ${logic.map((s) => (s.agentId ? `run ${s.agentId}, started ${s.startedAt}` : `requested ${s.reservedAt}`)).join("; ")}` : ""
  }`;
  return [...browser, logicLine];
}

function testing(sessionId, state, issues) {
  return [
    ...testPlanLines(state),
    ...testFilesLines(sessionId, state),
    "",
    "Rounds:",
    list(roundLines(state), "- none"),
    "",
    "Verifications:",
    list(testVerificationLines(state), "- none"),
    "",
    ...testerLines(sessionId, state, issues),
    "",
    "Tester slots in use:",
    ...slotLines(sessionId),
  ].join("\n");
}

// testing-agent's test servers (lib/test-servers.mjs): those running, and those stopped,
// each stop marked ⚠️ for master-agent to tell the human.
function testServerLines(sessionId) {
  const servers = testServers(sessionId);
  if (servers.length === 0) return "None.";
  const started = (s) => `port ${s.port} (${s.host}), task ${s.taskId ?? "id not recorded"}, started ${s.at} by ${s.agent} run ${s.run ?? "-"}: \`${s.command}\``;
  const running = servers.filter((s) => !s.stopped);
  const stopped = servers.filter((s) => s.stopped);
  return [
    "Running (no stop recorded):",
    list(running.map((s) => `- ${started(s)}`), "- none"),
    "",
    "Stopped:",
    list(
      stopped.map((s) => `- ⚠️ port ${s.stopped.port}, task ${s.stopped.taskId}, stopped ${s.stopped.at} by ${s.stopped.by}${s.stopped.run ? ` run ${s.stopped.run}` : ""} (started ${s.at} by ${s.agent} run ${s.run ?? "-"})`),
      "- none",
    ),
    ...(stopped.length ? ["", "Tell the human about each ⚠️ line: testing-agent stops its own test servers without asking them."] : []),
  ].join("\n");
}

export function recordsText(sessionId, now = Date.now()) {
  const state = loadState(sessionId);
  const { issues, unreadable } = readIssues(sessionId);
  return [
    "# angular-agentic-kit workflow records",
    "",
    `Session ${sessionId}, written ${iso(now)} from the plugin's hook records when this file was read. ` +
      "These are what the hooks recorded, not agents' claims. Read the file again for a newer view.",
    "",
    "## Approvals",
    "",
    approvals(state),
    "",
    "## Tickets",
    "",
    tickets(sessionId, state),
    "",
    "## Component map",
    "",
    componentMap(state),
    "",
    "## Developer runs",
    "",
    runs(sessionId),
    "",
    "## Stopped runs",
    "",
    stopped(sessionId),
    "",
    "## Final checks",
    "",
    finals(sessionId, state),
    "",
    "## Let through after the send-back limit",
    "",
    letThrough(sessionId),
    "",
    "## Issues",
    "",
    issuesSection(issues, unreadable),
    "",
    "## Accepted by the human",
    "",
    acceptedIssues(issues),
    "",
    "## Current fix batch",
    "",
    fixBatch(sessionId, state, issues),
    "",
    "## Security review",
    "",
    securityReview(state),
    "",
    "## Testing",
    "",
    testing(sessionId, state, issues),
    "",
    "## Test servers",
    "",
    testServerLines(sessionId),
    "",
  ].join("\n");
}

export const writeRecords = (sessionId) => writeHandoffFile(sessionId, NAME, recordsText(sessionId));
