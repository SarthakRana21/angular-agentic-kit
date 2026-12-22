// The plan gate's checks outside the Agent dispatch (dispatch.mjs) and the report
// (reports/plan.mjs):
//   - plan-agent's AskUserQuestion: a `Confirm plan` question must be in the form the hook
//     records (lib/plan-runs.mjs planQuestionProblems), checked before the human is asked;
//   - SendMessage: a plan-agent or architect-agent run is never resumed by a message, which
//     would skip the checks of its dispatch (the answer gate, a new request's prompt, the
//     human's approval of a draft plan) and the plan stamped at architect-agent's start.

import { CONFIRM_FORMAT, CONFIRM_HEADER, gatedRecipient, planQuestionProblems } from "../../lib/plan-runs.mjs";
import { agentName, loadState } from "../../lib/workflow-state.mjs";
import { deny } from "./output.mjs";
import { listLines } from "./util.mjs";

// PreToolUse of AskUserQuestion by plan-agent.
export function checkPlanQuestion(ctx) {
  const { input, agent } = ctx;
  if (agent !== "plan-agent") return;
  const run = loadState(input.session_id).planRun;
  const previous = run?.agentId === String(input.agent_id) && run.previous?.status === "DRAFT_PLAN" ? run.previous.questionIds || [] : [];
  const problems = planQuestionProblems(input.tool_input, previous);
  if (problems.length > 0) {
    deny(`this question can't be recorded, so it isn't asked:${listLines(problems)}\nA \`${CONFIRM_HEADER}\` question is ${CONFIRM_FORMAT}.`);
  }
}

// PreToolUse of SendMessage, from any caller.
export function checkResumeMessage(ctx) {
  const { input } = ctx;
  const to = input.tool_input?.to;
  if (typeof to !== "string") return;
  const target = gatedRecipient(loadState(input.session_id), to, agentName);
  if (target === "plan-agent") {
    deny(
      `${to} is a plan-agent run, and a message would resume it without the checks of a plan-agent dispatch. ` +
        'Start a new plan-agent run with the Agent tool instead: with the human\'s answers under "Human answers", ' +
        "or with `Request: new` on the prompt's first line for new work.",
    );
  }
  if (target === "architect-agent") {
    deny(
      `${to} is an architect-agent run, and a message would resume it without the checks of an architect-agent dispatch ` +
        "(the human's approval of a draft plan, and the plan the run started on). Start a new architect-agent run with the Agent tool instead.",
    );
  }
}
