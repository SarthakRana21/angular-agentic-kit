// The human's test-files decision. Per architecture, the human decides whether the new specs
// logic-tester writes (src/**/*.qa.spec.ts) stay in the repo (Keep) or its tests and their
// output stay in the git-ignored evidence folder (Evidence only), by answering master-agent's
// AskUserQuestion headed "Test files". Like the "Accept ISS" question (accept.mjs), it is
// checked before it is asked (PreToolUse), so the human is never asked something the hook
// can't record, and the answer is recorded after it (PostToolUse), from the tool result.
// testing-agent's `Mode: run` is refused until the architecture has an answer
// (checks/testing.mjs); logic-tester's file tools follow it.

import { recordTestFiles } from "../../lib/testing.mjs";
import { loadState, saveState } from "../../lib/workflow-state.mjs";
import { TEST_FILES_EVIDENCE, TEST_FILES_FORMAT, TEST_FILES_HEADER, TEST_FILES_KEEP, TEST_FILES_LINE } from "./constants.mjs";
import { deny } from "./output.mjs";
import { asArray, listLines } from "./util.mjs";

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const testFilesQuestions = (toolInput) => asArray(toolInput?.questions).filter((q) => isMap(q) && q.header === TEST_FILES_HEADER);
// The main session is master-agent when Claude Code runs with --agent, and a plain session otherwise.
const mayAsk = (input, agent) => agent === "master-agent" || !input.agent_id;

// The architecture the decision is for: the current plan's, proposed or approved.
function currentArchitecture(state) {
  const plan = state.verifiedPlan;
  return plan && state.architecture?.planId === plan.id ? state.architecture : null;
}

function questionProblems(question, state) {
  const problems = [];
  const lines = String(question.question ?? "").split(/\r?\n/).map((line) => line.trim());
  if (!lines.includes(TEST_FILES_LINE)) problems.push(`the question text has no line \`${TEST_FILES_LINE}\``);
  const labels = asArray(question.options).map((option) => option?.label);
  const expected = [TEST_FILES_KEEP, TEST_FILES_EVIDENCE];
  if (labels.length !== 2 || !expected.every((label) => labels.includes(label))) {
    problems.push(`the options must be exactly \`${TEST_FILES_KEEP}\` and \`${TEST_FILES_EVIDENCE}\` (got ${labels.map((l) => JSON.stringify(l)).join(", ") || "none"})`);
  }
  if (question.multiSelect === true) problems.push("multiSelect is true; the human gives one answer, so set it to false");
  if (!currentArchitecture(state)) problems.push("this session has no architecture for the current plan, so there is nothing to decide for yet");
  return problems;
}

// PreToolUse of AskUserQuestion. Only questions headed "Test files" are checked.
export function checkTestFilesQuestion(ctx) {
  const { input, agent } = ctx;
  const questions = testFilesQuestions(input.tool_input);
  if (questions.length === 0) return;
  if (!mayAsk(input, agent)) {
    deny(`only master-agent or the main session asks the human about test files, so ${agent || "this agent"} may not ask a '${TEST_FILES_HEADER}' question.`);
  }
  if (questions.length > 1) deny(`ask one '${TEST_FILES_HEADER}' question per AskUserQuestion call; this call has ${questions.length}.`);
  const problems = questionProblems(questions[0], loadState(input.session_id));
  if (problems.length > 0) {
    deny(`this '${TEST_FILES_HEADER}' question can't be recorded, so it isn't asked:${listLines(problems)}\nAsk ${TEST_FILES_FORMAT}`);
  }
}

// Records one "Test files" answer and returns what Claude is told. The tool result is
// { questions, answers, annotations? }, answers mapping each question's text to the label
// the human chose (or the text they typed).
function recordAnswer(input, agent, question) {
  const notRecorded = (why) => `angular-agentic-kit guardrail: Test files not recorded: ${why}`;
  if (!mayAsk(input, agent)) return notRecorded(`only master-agent or the main session records the test-files decision, not ${agent || "this agent"}.`);
  const answers = input.tool_response?.answers;
  const answer = isMap(answers) && Object.hasOwn(answers, question.question) ? answers[question.question] : undefined;
  if (typeof answer !== "string") return notRecorded(`the human's answer to the '${TEST_FILES_HEADER}' question wasn't found in the tool result.`);
  if (![TEST_FILES_KEEP, TEST_FILES_EVIDENCE].includes(answer)) {
    return notRecorded(`the human answered ${JSON.stringify(answer)}, neither ${JSON.stringify(TEST_FILES_KEEP)} nor ${JSON.stringify(TEST_FILES_EVIDENCE)}; ask again.`);
  }
  const state = loadState(input.session_id);
  const problems = questionProblems(question, state);
  if (problems.length > 0) return notRecorded(`the question no longer checks out:${listLines(problems)}`);
  const architecture = currentArchitecture(state);
  const keep = answer === TEST_FILES_KEEP;
  recordTestFiles(state, architecture.id, keep);
  saveState(input.session_id, state);
  return (
    `angular-agentic-kit guardrail: Recorded for architecture ${architecture.id}: ${answer}. ` +
    (keep
      ? "logic-tester may add new src/**/*.qa.spec.ts files, which stay in the repo; the developers' files and specs stay read-only for it."
      : "logic-tester writes only inside its evidence run folder; no test file stays in the repo.")
  );
}

// PostToolUse of AskUserQuestion: what was recorded, as lines for Claude's context. The tool
// has already run, so nothing is blocked.
export function testFilesAnswerLines(ctx) {
  const { input, agent } = ctx;
  return testFilesQuestions(input.tool_input).map((question) => {
    try {
      return recordAnswer(input, agent, question);
    } catch (error) {
      return `angular-agentic-kit guardrail: Test files not recorded: guardrail error: ${error.message}`;
    }
  });
}
