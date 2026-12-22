// developer-agent's Development Report. It must carry each developer run's report
// verbatim; a reply with no report is sent back under its own allowance, naming the
// runs that finished. A STOPPED report names each stopped run. COMPLETED needs every
// ticket done and every acceptance criterion mapped to a test (in a fix round: every
// batch issue fixed), then the end-of-task checks (build passes, no duplicate interface,
// no presentational component that injects), each run of which is recorded. Once the checks return, a fix round it ran is complete.

import { buildRecord, duplicateInterfaces, runBuild } from "../../../lib/build-gate.mjs";
import { presentationalInjections } from "../../../lib/component-tree.mjs";
import { contractYaml } from "../../../lib/contract-yaml.mjs";
import { contractBlock } from "../../../lib/integrity.mjs";
import {
  approvedArchitecture,
  currentFixBatch,
  finishedDeveloperRuns,
  fixRoundLabel,
  loadState,
  readReports,
  recordFinalCheck,
  runningDevelopers,
  stoppedRuns,
  ticketStatuses,
} from "../../../lib/workflow-state.mjs";
import { DEVELOPER_SET } from "../constants.mjs";
import { completeFixRound, issueRecords } from "../fix-rounds.mjs";
import { asArray, listLines, projectRoot } from "../util.mjs";
import { missingReports } from "./verbatim.mjs";

// COMPLETED, BLOCKED, or STOPPED when a developer run was stopped before it reported.
const DEVELOPMENT_STATUSES = ["COMPLETED", "BLOCKED", "STOPPED"];

// developer-agent's own status. Top-level key only: the embedded developer reports
// have their own, indented status.
export function developmentStatus(message) {
  const { data } = contractYaml(message);
  if (DEVELOPMENT_STATUSES.includes(data?.status)) return data.status;
  return /^status:\s*["']?(COMPLETED|BLOCKED|STOPPED)\b/m.exec(contractBlock(message))?.[1];
}

// A STOPPED report names each stopped run's tickets and what developer-agent saw. In a
// fix round a run may name the batch's issues instead of tickets.
function stoppedReportProblems(data, architecture, batch) {
  const runs = asArray(data?.stopped_runs);
  if (runs.length === 0) {
    return [`status is STOPPED, but stopped_runs names no stopped run (each entry: ${batch ? "tickets or issues" : "tickets"}, seen)`];
  }
  const problems = [];
  runs.forEach((run, i) => {
    const tickets = asArray(run?.tickets);
    const issueIds = asArray(run?.issues);
    if (tickets.length === 0 && (!batch || issueIds.length === 0)) problems.push(`stopped_runs entry ${i + 1} lists no ${batch ? "tickets or issues" : "tickets"}`);
    for (const id of tickets) {
      if (architecture && !architecture.tickets?.some((t) => t.id === id)) problems.push(`stopped_runs entry ${i + 1}: ${id} is not a ticket in the approved architecture`);
    }
    for (const id of issueIds) {
      if (!batch) problems.push(`stopped_runs entry ${i + 1}: ${id} is an issue, but no fix round is in progress`);
      else if (!batch.issueIds.includes(id)) problems.push(`stopped_runs entry ${i + 1}: ${id} is not in the batch of ${fixRoundLabel(batch.round)}`);
    }
    if (typeof run?.seen !== "string" || run.seen.trim() === "") {
      problems.push(`stopped_runs entry ${i + 1} doesn't say what you saw (seen), for example the interrupted result or the killed notice`);
    }
  });
  return problems;
}

const NO_REPORT =
  "end your response with the Development Report YAML block (status: COMPLETED, BLOCKED or STOPPED, verification, developer_reports, ...).";

// The reason developer-agent is sent back for giving no Development Report. A developer
// run's SubagentStop clears its running marker before Claude Code delivers the run's task
// notification to developer-agent; queued notifications arrive at its next tool round.
// So when no run is running or waiting to start, developer-agent may have ended its turn
// to wait for a notification that is on the way. Then the reason names, from the hook's
// records, each run that finished or was stopped, so it doesn't keep waiting.
function noDevelopmentReport(input) {
  if (runningDevelopers(input.session_id).length > 0) return NO_REPORT;
  const architecture = approvedArchitecture(loadState(input.session_id));
  const finished = finishedDeveloperRuns(input.session_id, architecture?.id);
  const stopped = stoppedRuns(input.session_id).filter((run) => DEVELOPER_SET.has(run.role));
  if (finished.length === 0 && stopped.length === 0) return NO_REPORT;

  // In a fix round a run's work is the batch issues it recorded as fixed.
  const batch = currentFixBatch(loadState(input.session_id));
  const fixedBy = new Map();
  const { issues, unreadable } = batch ? issueRecords(input.session_id) : { issues: new Map(), unreadable: null };
  for (const issue of issues.values()) {
    if (!batch.issueIds.includes(issue.id)) continue;
    for (const entry of issue.history.filter((h) => h.status === "fixed")) {
      const run = String(entry.by).replace(/[^\w-]/g, "_");
      fixedBy.set(run, [...(fixedBy.get(run) || []), issue.id]);
    }
  }
  const tickets = (run) => {
    const fixed = fixedBy.get(run.agentId) || [];
    if (batch && run.tickets.length === 0) return fixed.length ? fixed.map((id) => `${id} fixed`).join(", ") : "no issue recorded as fixed";
    return run.tickets.length ? run.tickets.map((t) => `${t.id} ${t.status}`).join(", ") : "no ticket status recorded";
  };
  const lines = ["you ended your turn without your Development Report, and by the hook's records no developer run is running or waiting to start."];
  if (finished.length > 0) lines.push(`These runs have finished:${listLines(finished.map((run) => `${run.agentId} (${run.role}): ${tickets(run)}`))}`);
  if (stopped.length > 0) lines.push(`These runs were stopped before they reported:${listLines(stopped.map((run) => `${run.agentId} (${run.role})`))}`);
  if (unreadable) lines.push(`The issues listed as fixed may be incomplete: ${unreadable}.`);
  lines.push(
    "Their task notifications may still be on the way; they will arrive while you work. " +
      (stopped.length > 0
        ? "Don't end your turn to wait for them: start nothing new (rule 8), and deliver your Development Report with status: STOPPED " +
          "(stopped_runs, developer_reports, ...) once you have each finished run's report."
        : "Don't end your turn to wait for them: run the wave check now (Step 3), then start the next wave if tickets remain, " +
          "or deliver your Development Report (status: COMPLETED, BLOCKED or STOPPED, verification, developer_reports, ...) once you have each run's report."),
  );
  return lines.join("\n");
}

// developer-agent's report is the only thing master-agent sees, so it must carry
// each developer's report unchanged. Every refusal that sends it back exits the hook, so
// once the checks return, the reply goes on to master-agent and a fix round it ran is over.
export function checkDevelopmentReport(input, message, reject) {
  checkDevelopmentReportContent(input, message, reject);
  completeFixRound(input);
}

function checkDevelopmentReportContent(input, message, reject) {
  const { data } = contractYaml(message);
  const status = developmentStatus(message);
  if (!status) {
    // No report, so nothing to check further. Counted apart from refusals of a real
    // report, so these can't use up the allowance for checking it.
    reject(input, noDevelopmentReport(input), { allowance: "noreport" });
    return;
  }
  const state = loadState(input.session_id);
  const batch = currentFixBatch(state);
  if (status === "STOPPED") {
    const problems = stoppedReportProblems(data, approvedArchitecture(state), batch);
    if (problems.length > 0 && reject(input, `your STOPPED report doesn't check out:${listLines(problems)}`)) return;
  }
  const { absent, changed } = missingReports(message, readReports(input.session_id), "developer");
  if (absent.length > 0 || changed.length > 0) {
    const notYet =
      "By the hook's records these runs have finished; their task notifications may still be on the way and will arrive while you work. " +
      "Deliver your report once you have each of these runs' reports";
    const reason =
      changed.length === 0
        ? `your report must include each developer run's final report verbatim, and these runs' reports aren't in it: ${absent.join(", ")}. ` +
          `${notYet}, copied exactly as written under developer_reports.`
        : `your report must include each developer run's final report verbatim, so master-agent loses nothing. Missing or changed: ${changed.join(", ")}. ` +
          "Copy each developer's YAML report exactly as written, under developer_reports: same characters, no HTML escaping (keep < and >)." +
          (absent.length > 0 ? `\nNot in your report at all: ${absent.join(", ")}. ${notYet}.` : "");
    // A report that lacks only reports it may not have received yet can't be complete,
    // so it counts like no report; a changed report counts against the report checks.
    reject(input, reason, { allowance: changed.length === 0 ? "noreport" : "report" });
    return;
  }
  if (status === "COMPLETED") {
    // In a fix round the tickets are already done; the batch's issues are the work.
    if (batch ? issuesUnfixed(input, batch, reject) : ticketsUnfinished(input, data, reject)) return;
    checkBuildGate(input, reject);
  }
}

// COMPLETED in a fix round means every issue of the batch is fixed in the issue records.
// Returns true when the agent was sent back.
function issuesUnfixed(input, batch, reject) {
  const { issues, unreadable } = issueRecords(input.session_id);
  if (unreadable) {
    return reject(input, `you reported COMPLETED, but the batch of ${fixRoundLabel(batch.round)} can't be checked: ${unreadable}. Report BLOCKED with this reason under blockers.`);
  }
  const problems = batch.issueIds
    .filter((id) => issues.get(id)?.status !== "fixed")
    .map((id) => `${id} is ${issues.get(id)?.status ?? "missing"} in the hook's records`);
  if (problems.length === 0) return false;
  return reject(
    input,
    `you reported COMPLETED, but not every issue of ${fixRoundLabel(batch.round)} is fixed:${listLines(problems)}\n` +
      "Send each one to the developer who owns it, or report BLOCKED with each such issue and its reason under blockers.",
  );
}

// COMPLETED means every ticket is done in the hook's records and every acceptance
// criterion has evidence. Returns true when the agent was sent back.
function ticketsUnfinished(input, data, reject) {
  const state = loadState(input.session_id);
  const architecture = approvedArchitecture(state);
  if (!architecture) return false;
  const statuses = ticketStatuses(input.session_id, architecture.id);
  const problems = [];
  for (const ticket of architecture.tickets || []) {
    const status = statuses[ticket.id]?.status || "todo";
    if (status !== "done") problems.push(`${ticket.id} is ${status} in the hook's records`);
  }
  const evidence = Array.isArray(data?.ac_evidence) ? data.ac_evidence : [];
  for (const ac of state.verifiedPlan?.acIds || []) {
    if (!evidence.some((e) => e?.ac === ac && e?.test)) problems.push(`${ac} has no ac_evidence entry with a test`);
  }
  if (problems.length === 0) return false;
  return reject(
    input,
    `you reported COMPLETED, but:${listLines(problems)}\nFinish the open tickets (or report BLOCKED with the reason), and map every acceptance criterion to its test.`,
  );
}

// End-of-task gate: the build passes, no duplicate interface was added, and no component
// the approved component tree marks presentational injects anything, its file a file of a
// ui ticket that exists (lib/component-tree.mjs presentationalInjections). Each run is recorded with its outcome (lib/workflow-state.mjs
// recordFinalCheck), because nothing else keeps evidence of it: a later build overwrites
// the build output.
function checkBuildGate(input, reject) {
  const root = projectRoot(input);
  const problems = [];
  const build = runBuild(root);
  if (!build.skipped && !build.ok) {
    const how = build.timedOut ? "timed out" : build.exitCode === null ? "did not finish" : `failed (exit code ${build.exitCode})`;
    problems.push(`\`${build.command}\` ${how}:\n${build.output}`);
  }
  const duplicates = duplicateInterfaces(root);
  problems.push(...duplicates);
  const approved = approvedArchitecture(loadState(input.session_id));
  const injections = presentationalInjections(root, approved?.presentational || [], approved?.tickets || []);
  problems.push(...injections);
  const record = (outcome) =>
    recordFinalCheck(input.session_id, input.agent_id || "main", {
      event: input.hook_event_name === "PreToolUse" ? "SubagentHandback" : "SubagentStop",
      build: buildRecord(build),
      duplicates,
      injections,
      outcome,
    });
  if (problems.length === 0) {
    record("passed");
    return;
  }
  reject(
    input,
    `you reported COMPLETED, but the end-of-task checks failed:${listLines(problems)}\n` +
      "Find the root cause, send the fix to the developer who owns the file, and report again with the real output.",
    { onOutcome: (sentBack) => record(sentBack ? "sent back" : "let through after the send-back limit") },
  );
}
