// Fix rounds (issues in lib/issues.mjs, the batch in lib/workflow-state.mjs): reading
// the issue records, the dispatch checks for a fix round (master-agent starting
// developer-agent with an Issues: line, developer-agent giving a developer its batch
// issues), and ending a round when developer-agent's report reaches master-agent.

import { ownerRole, readIssues, unreadableReason } from "../../lib/issues.mjs";
import {
  approvedArchitecture,
  completedFixRounds,
  currentFixBatch,
  endFixBatch,
  fixRoundLabel,
  loadState,
  MAX_FIX_ROUNDS,
  returnStrandedIssues,
  saveState,
} from "../../lib/workflow-state.mjs";
import { ACCEPT_FORMAT, ACCEPT_HEADER, ACCEPT_LABEL } from "./constants.mjs";
import { ask, deny } from "./output.mjs";
import { asArray, listLines, shortId } from "./util.mjs";

export const OPEN_STATUSES = ["open", "reopened"];

// Ids listed after a label, in one spelling: "ISS-1, ISS-4." -> ["ISS-1", "ISS-4"].
export const idList = (text) => [...new Set(text.split(/[\s,;]+/).map((id) => id.replace(/\.+$/, "")).filter(Boolean))];

// The issues an Agent prompt names: its first non-empty line is `Issues: ISS-1, ISS-4`.
// acceptedLine: a later `Accepted:` line, which fix-round prompts no longer carry; the
// human accepts issues by answering an "Accept ISS" question. null when the first
// line isn't an Issues line.
export function promptIssues(args) {
  const lines = String(args.prompt ?? "").split(/\r?\n/);
  const first = lines.findIndex((line) => line.trim() !== "");
  const issues = first < 0 ? null : /^\s*Issues:(.*)$/i.exec(lines[first]);
  if (!issues) return null;
  return { issueIds: idList(issues[1]), acceptedLine: lines.slice(first + 1).some((line) => /^\s*Accepted:/i.test(line)) };
}

const oneLine = (value) => String(value ?? "").replace(/\s*\r?\n\s*/g, " ").trim();

// The session's issues by id, and `unreadable`: null when every issue file could be read,
// otherwise why not (lib/issues.mjs unreadableReason). Every decision made from the
// records is refused while one can't be read, rather than made from the issues that could.
export function issueRecords(sessionId) {
  const { issues, unreadable } = readIssues(sessionId);
  return { issues: new Map(issues.map((issue) => [issue.id, issue])), unreadable: unreadableReason(unreadable) };
}

// Before a decision that needs issues open or reopened, issues left fixing by a round
// that has ended go back to open (lib/workflow-state.mjs returnStrandedIssues). Returns
// the ones that couldn't be returned, as problems.
export const strandedProblems = (sessionId) =>
  returnStrandedIssues(sessionId, { by: "guardrail" }).failed.map(
    ({ id, error }) => `${id} is fixing, but its fix round has ended, and it couldn't be returned to open: ${error}`,
  );
const acTicket = (issue) => `${asArray(issue.ac).length ? issue.ac.join(", ") : "-"} / ${issue.ticket || "-"}`;
const describeIssue = (issue) =>
  `${issue.id}: severity ${issue.severity}, blocking ${issue.blocking ? "yes" : "no"}, ${issue.category}, ` +
  `"${oneLine(issue.title)}", AC / ticket ${acTicket(issue)}`;

// master-agent starts developer-agent for a fix round. Denies a batch the records don't
// support; otherwise records it as the pending batch and asks the human to confirm it.
// developer-agent's start (hooks/subagent-start.mjs) makes the pending batch current,
// so each try asks again until a run actually starts.
export function checkFixRoundDispatch(input, state, { issueIds, acceptedLine }) {
  const architecture = approvedArchitecture(state);
  if (!architecture) {
    deny("a fix round needs an approved architecture, and the human hasn't approved this session's architecture. Start developer-agent for the architecture first.");
  }
  if (acceptedLine) {
    deny(
      "a fix-round prompt no longer has an `Accepted:` line, so this one isn't started. " +
        `Record acceptance first with an AskUserQuestion headed '${ACCEPT_HEADER}': ${ACCEPT_FORMAT} ` +
        `When the human answers ${ACCEPT_LABEL}, the hook records those issues as accepted. Then start the fix round with the Issues: line only.`,
    );
  }
  const stranded = strandedProblems(input.session_id);
  const { issues, unreadable } = issueRecords(input.session_id);
  if (unreadable) deny(`this fix round can't start: ${unreadable}.`);
  const rounds = completedFixRounds(state, architecture.id);
  const problems = [...stranded];
  if (issueIds.length === 0) problems.push("the Issues: line lists no issue");
  for (const id of issueIds) {
    const issue = issues.get(id);
    if (!issue) problems.push(`${id} is not an issue on record`);
    else if (!OPEN_STATUSES.includes(issue.status)) problems.push(`${id} is ${issue.status}; only open or reopened issues go into a fix round`);
  }
  for (const issue of issues.values()) {
    if (issue.blocking && OPEN_STATUSES.includes(issue.status) && !issueIds.includes(issue.id)) {
      problems.push(`${issue.id} is ${issue.status} and blocking, so it must be in the Issues: line`);
    }
  }
  if (problems.length > 0) {
    deny(
      `this fix round can't start:${listLines(problems)}\n` +
        "The first line of the prompt is `Issues: ISS-1, ISS-4`: every open or reopened blocking issue, plus the non-blocking ones the human chose. " +
        `Issues the human chose to leave unfixed are recorded as accepted beforehand, through an AskUserQuestion headed '${ACCEPT_HEADER}'; ` +
        `blocking ones only after ${MAX_FIX_ROUNDS} completed fix rounds. ` +
        "Read the records file's ## Issues section for the current statuses.",
    );
  }
  const round = rounds + 1;
  state.pendingFixBatch = {
    toolUseId: input.tool_use_id || shortId(JSON.stringify(input.tool_input || {})),
    architectureId: architecture.id,
    round,
    issueIds,
    at: new Date().toISOString(),
  };
  saveState(input.session_id, state);
  ask(
    `start developer-agent for a fix round of architecture ${architecture.id}? Its developers will fix these issues:` +
      `${listLines(issueIds.map((id) => describeIssue(issues.get(id))))}\n` +
      `This is ${fixRoundLabel(round)}.\n` +
      "Approve only if the human has confirmed this batch.",
  );
}

// developer-agent gives a developer issues of the current batch: that developer's, or
// unassigned ones (their files span both layers or none), which developer-agent assigns.
export function checkFixRoundDeveloper(input, state, target, { issueIds }) {
  const batch = currentFixBatch(state);
  if (!batch) {
    deny(`the prompt starts with an Issues: line, but no fix round is in progress. Give ${target} its tickets on the first line instead (Tickets: T-1, T-3).`);
  }
  const architecture = approvedArchitecture(state);
  const { issues, unreadable } = issueRecords(input.session_id);
  const problems = unreadable ? [unreadable] : [];
  if (issueIds.length === 0) problems.push("the Issues: line lists no issue");
  for (const id of issueIds) {
    if (!batch.issueIds.includes(id)) {
      problems.push(`${id} is not in the batch of ${fixRoundLabel(batch.round)} (${batch.issueIds.join(", ")})`);
      continue;
    }
    const owner = issues.has(id) ? ownerRole(issues.get(id), architecture) : null;
    if (owner && owner !== target) problems.push(`${id} is ${owner}'s: every file it names is ${owner}'s in the approved architecture`);
  }
  if (problems.length > 0) deny(`${target} can't take these issues:${listLines(problems)}`);
}

// developer-agent's reply for a fix round reached master-agent, whatever its status: the
// round is complete. It counts towards the architecture's limit, and its issues still
// fixing go back to open. Only the round's own developer-agent run ends it.
export function completeFixRound(input) {
  const state = loadState(input.session_id);
  const batch = currentFixBatch(state);
  if (!batch || String(batch.leadRunId ?? "") !== String(input.agent_id ?? "")) return;
  endFixBatch(input.session_id, state, { by: input.agent_id || "developer-agent", why: "developer-agent's report reached master-agent", completed: true });
  saveState(input.session_id, state);
}
