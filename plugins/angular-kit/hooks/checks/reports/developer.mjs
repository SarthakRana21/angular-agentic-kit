// A developer's report (typescript-developer, ui-developer): it may only list tickets of
// its layer, and only those tickets' files; in a fix round, its batch issues (fixed or
// blocked, with evidence or a reason, files of its layer only). The reported ticket
// statuses are recorded, so developer-agent can resume, and each fixed issue that checks
// out is recorded as fixed.

import { contractYaml } from "../../../lib/contract-yaml.mjs";
import { contractBlock, toProjectPath } from "../../../lib/integrity.mjs";
import { ownerRole, setIssueStatus } from "../../../lib/issues.mjs";
import { approvedArchitecture, currentFixBatch, fixRoundLabel, loadState, markStopped, saveReport, setTicketStatus } from "../../../lib/workflow-state.mjs";
import { issueRecords } from "../fix-rounds.mjs";
import { asArray, hasText, listLines, projectRoot } from "../util.mjs";

// Problems with one issue entry of a developer's report in a fix round.
function issueEntryProblems(entry, agent, architecture, root, batch, issues) {
  const id = entry?.id;
  if (!batch.issueIds.includes(id)) return [`${id ?? "(no id)"} is not in the batch of ${fixRoundLabel(batch.round)} (${batch.issueIds.join(", ")})`];
  if (!issues.has(id)) return [`${id} is not an issue on record`];
  const problems = [];
  const owner = ownerRole(issues.get(id), architecture);
  if (owner && owner !== agent) problems.push(`${id} is ${owner}'s issue, so it isn't ${agent}'s`);
  if (!["fixed", "blocked"].includes(entry.status)) problems.push(`${id}: status must be fixed or blocked`);
  const own = architecture.files?.[agent] || [];
  for (const file of asArray(entry.files_changed)) {
    const normalized = toProjectPath(root, String(file));
    if (!own.includes(normalized)) problems.push(`${id}: ${normalized} is not one of ${agent}'s files in the approved architecture`);
  }
  if (entry.status === "blocked" && !hasText(entry.blocked_reason)) problems.push(`${id}: status is blocked, so blocked_reason must give the root cause and evidence`);
  if (entry.status === "fixed" && !hasText(entry.evidence)) problems.push(`${id}: status is fixed, so evidence must name the test or check that shows it is fixed`);
  return problems;
}

// Problems in a developer's report: tickets that aren't this developer's, files
// reported for a ticket that aren't that ticket's, and in a fix round, issue entries
// that don't check out (issueEntryProblems). issues: the session's issues by id.
function developerReportProblems(data, agent, architecture, root, batch, issues) {
  if (!architecture) return [];
  const problems = [];
  const reported = asArray(data?.tickets);
  const reportedIssues = asArray(data?.issues);
  if (batch) {
    if (reported.length === 0 && reportedIssues.length === 0) problems.push("the report lists no issues (and no tickets)");
    for (const entry of reportedIssues) problems.push(...issueEntryProblems(entry, agent, architecture, root, batch, issues));
  } else {
    if (reported.length === 0) problems.push("the report lists no tickets");
    if (reportedIssues.length > 0) problems.push("the report lists issues, but no fix round is in progress");
  }
  for (const entry of reported) {
    const ticket = architecture.tickets?.find((t) => t.id === entry?.id);
    if (!ticket) {
      problems.push(`${entry?.id ?? "(no id)"} is not a ticket in the approved architecture`);
      continue;
    }
    if (ticket.role !== agent) problems.push(`${ticket.id} is a ${ticket.layer} ticket, so it isn't ${agent}'s`);
    if (!["done", "blocked"].includes(entry.status)) problems.push(`${ticket.id}: status must be done or blocked`);
    for (const file of Array.isArray(entry.files_changed) ? entry.files_changed : []) {
      const normalized = toProjectPath(root, String(file));
      if (!ticket.files.includes(normalized)) problems.push(`${ticket.id}: ${normalized} is not one of this ticket's files`);
    }
  }
  return problems;
}

export function checkDeveloperReport(input, agent, message, reject) {
  const { data } = contractYaml(message);
  const status = ["DONE", "BLOCKED"].includes(data?.status) ? data.status : /status:\s*["']?(DONE|BLOCKED)\b/.exec(message)?.[1];
  if (!status) {
    const sentBack = reject(input, "end your response with the Developer Report YAML block (status: DONE or BLOCKED, role, tickets, ...).");
    if (!sentBack) markStopped(input.session_id, input.agent_id);
    return;
  }
  const state = loadState(input.session_id);
  const architecture = approvedArchitecture(state);
  const batch = currentFixBatch(state);
  const root = projectRoot(input);
  const { issues, unreadable } = batch ? issueRecords(input.session_id) : { issues: new Map(), unreadable: null };
  // Sent back, so a file that was only being replaced is read on the next try. Let
  // through after the limit, the report is saved but no issue is recorded as fixed.
  if (unreadable && reject(input, `your report can't be checked against your issues: ${unreadable}. No issue was recorded as fixed. End with your report again; if this persists, developer-agent reports BLOCKED with this reason.`)) {
    return;
  }
  const problems = developerReportProblems(data, agent, architecture, root, batch, issues);
  const work = batch ? "your issues" : "your tickets";
  if (problems.length > 0 && reject(input, `your report doesn't match ${work}:${listLines(problems)}\nCorrect the report (or the work) and end with it again.`)) {
    return;
  }
  saveReport(input.session_id, input.agent_id || agent, contractBlock(message));
  if (architecture) {
    for (const entry of Array.isArray(data?.tickets) ? data.tickets : []) {
      const ticket = architecture.tickets?.find((t) => t.id === entry?.id && t.role === agent);
      if (ticket && ["done", "blocked"].includes(entry.status)) {
        setTicketStatus(input.session_id, architecture.id, ticket.id, entry.status, input.agent_id || agent);
      }
    }
  }
  // A fixed issue is recorded only when its own entry checks out, also when the report
  // as a whole was let through after the send-back limit.
  for (const entry of batch && !unreadable ? asArray(data?.issues) : []) {
    const valid = entry?.status === "fixed" && issueEntryProblems(entry, agent, architecture, root, batch, issues).length === 0;
    if (valid && issues.get(entry.id).status === "fixing") {
      const evidence = Array.isArray(entry.evidence) ? entry.evidence.filter(hasText).join("; ") : entry.evidence.trim();
      try {
        setIssueStatus(input.session_id, entry.id, "fixed", { by: input.agent_id || agent, note: evidence });
      } catch (error) {
        // Another run of the round given the same issue may have recorded it fixed
        // since the issues were read; any other refusal is a real error.
        if (issueRecords(input.session_id).issues.get(entry.id)?.status !== "fixed") throw error;
      }
    }
  }
  markStopped(input.session_id, input.agent_id);
}
