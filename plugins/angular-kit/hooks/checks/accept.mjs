// Accepting issues unfixed. The human accepts issues by answering master-agent's
// AskUserQuestion headed "Accept ISS". The question is checked before it is asked
// (PreToolUse), so the human is never asked something the hook can't record, and the
// answer is recorded after it (PostToolUse), from the tool result.

import { setIssueStatus } from "../../lib/issues.mjs";
import { approvedArchitecture, completedFixRounds, currentFixBatch, fixRoundLabel, loadState, MAX_FIX_ROUNDS } from "../../lib/workflow-state.mjs";
import { ACCEPT_FORMAT, ACCEPT_HEADER, ACCEPT_LABEL } from "./constants.mjs";
import { idList, issueRecords, OPEN_STATUSES, strandedProblems } from "./fix-rounds.mjs";
import { deny } from "./output.mjs";
import { asArray, listLines } from "./util.mjs";

const ACCEPT_LINE = /^\s*Accept unfixed:(.*)$/i;

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const acceptQuestions = (toolInput) => asArray(toolInput?.questions).filter((q) => isMap(q) && q.header === ACCEPT_HEADER);
// The main session is master-agent when Claude Code runs with --agent, and a plain session otherwise.
const mayAccept = (input, agent) => agent === "master-agent" || !input.agent_id;

// Problems that keep an "Accept ISS" question from being recorded: its form, and its
// issues checked against the records as they are now. ids: the issues it would accept;
// unreadable: why the records can't be read (issueRecords), which is also a problem.
function acceptProblems(input, question) {
  const lines = String(question.question ?? "").split(/\r?\n/).map((line) => ACCEPT_LINE.exec(line)).filter(Boolean);
  const ids = [...new Set(lines.flatMap((m) => idList(m[1])))];
  const problems = [];
  if (lines.length === 0) problems.push("the question text has no `Accept unfixed: ISS-3, ISS-7` line");
  else if (ids.length === 0) problems.push("the Accept unfixed: line lists no issue");
  const labels = asArray(question.options).map((option) => option?.label);
  if (!labels.includes(ACCEPT_LABEL)) problems.push(`no option is labelled exactly \`${ACCEPT_LABEL}\``);
  if (!labels.some((label) => label !== ACCEPT_LABEL)) problems.push(`there is no option besides \`${ACCEPT_LABEL}\`; add one that leaves the issues as they are, for example \`Keep open\``);
  if (question.multiSelect === true) problems.push("multiSelect is true; the human gives one answer, so set it to false");

  const state = loadState(input.session_id);
  const architecture = approvedArchitecture(state);
  const rounds = architecture ? completedFixRounds(state, architecture.id) : 0;
  const batch = currentFixBatch(state);
  problems.push(...strandedProblems(input.session_id));
  const { issues, unreadable } = issueRecords(input.session_id);
  if (unreadable) problems.push(unreadable);
  for (const id of ids) {
    const issue = issues.get(id);
    if (!issue) problems.push(`${id} is not an issue on record`);
    else if (batch?.issueIds.includes(id)) problems.push(`${id} is in the batch of ${fixRoundLabel(batch.round)}, which is in progress`);
    else if (!OPEN_STATUSES.includes(issue.status)) problems.push(`${id} is ${issue.status}; only open or reopened issues can be accepted`);
    else if (issue.blocking && rounds < MAX_FIX_ROUNDS) {
      problems.push(
        `${id} is blocking, so the human can accept it unfixed only after ${MAX_FIX_ROUNDS} completed fix rounds of the approved architecture, ` +
          (architecture ? `and ${rounds} ${rounds === 1 ? "has" : "have"} completed` : "and this session has no approved architecture"),
      );
    }
  }
  return { ids, problems, unreadable };
}

// PreToolUse of AskUserQuestion. Only questions headed "Accept ISS" are checked.
export function checkAcceptQuestion(ctx) {
  const { input, agent } = ctx;
  const questions = acceptQuestions(input.tool_input);
  if (questions.length === 0) return;
  if (!mayAccept(input, agent)) {
    deny(`only master-agent or the main session asks the human to accept issues, so ${agent || "this agent"} may not ask an '${ACCEPT_HEADER}' question.`);
  }
  if (questions.length > 1) {
    deny(`ask one '${ACCEPT_HEADER}' question per AskUserQuestion call, with every issue on its Accept unfixed: line; this call has ${questions.length}.`);
  }
  const { problems } = acceptProblems(input, questions[0]);
  if (problems.length > 0) {
    deny(`this '${ACCEPT_HEADER}' question can't be recorded, so it isn't asked:${listLines(problems)}\nAsk ${ACCEPT_FORMAT}`);
  }
}

// Records one "Accept ISS" question's answer and returns what Claude is told. Claude
// Code's tool result for AskUserQuestion is { questions, answers, annotations? }, answers
// mapping each question's text to the label the human chose (or the text they typed).
function recordAcceptance(input, agent, question) {
  const notRecorded = (why) => `angular-agentic-kit guardrail: Not recorded: ${why}\nNo issue was marked accepted.`;
  if (!mayAccept(input, agent)) return notRecorded(`only master-agent or the main session records accepted issues, not ${agent || "this agent"}.`);
  const answers = input.tool_response?.answers;
  const answer = isMap(answers) && Object.hasOwn(answers, question.question) ? answers[question.question] : undefined;
  if (typeof answer !== "string") return notRecorded(`the human's answer to the '${ACCEPT_HEADER}' question wasn't found in the tool result.`);
  if (answer !== ACCEPT_LABEL) return notRecorded(`the human answered ${JSON.stringify(answer)}, not ${JSON.stringify(ACCEPT_LABEL)}.`);
  const { ids, problems, unreadable } = acceptProblems(input, question);
  if (unreadable) return notRecorded(`the human answered ${ACCEPT_LABEL}, but ${unreadable}, then ask again.`);
  if (problems.length > 0) {
    return notRecorded(`the human answered ${ACCEPT_LABEL}, but the question no longer checks out against the records:${listLines(problems)}\nAsk again with the issues that are still open or reopened.`);
  }
  const recorded = [];
  const failed = [];
  for (const id of ids) {
    try {
      setIssueStatus(input.session_id, id, "accepted", { by: "human", note: `accepted by the human: ${ACCEPT_HEADER}` });
      recorded.push(id);
    } catch (error) {
      // The issue changed since it was checked above, or its lock wasn't free in time;
      // the error says which.
      failed.push(`${id}: ${error.message}`);
    }
  }
  const lines = [];
  if (recorded.length > 0) lines.push(`angular-agentic-kit guardrail: Recorded as accepted: ${recorded.join(", ")}.`);
  if (failed.length > 0) lines.push(`angular-agentic-kit guardrail: Not recorded:${listLines(failed)}`);
  return lines.join("\n");
}

// PostToolUse of AskUserQuestion: what was recorded, as lines for Claude's context, next to
// the tool result; the tool has already run, so nothing is blocked.
export function acceptAnswerLines(ctx) {
  const { input, agent } = ctx;
  return acceptQuestions(input.tool_input).map((question) => {
    try {
      return recordAcceptance(input, agent, question);
    } catch (error) {
      return `angular-agentic-kit guardrail: Not recorded: guardrail error: ${error.message}\nNo issue was marked accepted.`;
    }
  });
}
