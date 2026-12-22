// plan-agent's report: its Output Contract, with valid acceptance criteria, fact-checked
// against the project (lib/integrity.mjs checkPlan), with question ids and, on a re-plan,
// the changes from the previous plan (lib/plan-runs.mjs). Only a confirmed, fact-checked
// VERIFIED_PLAN of a first plan is recorded as the verified plan, which unlocks
// architect-agent: its run's last answered AskUserQuestion is a `Confirm plan` question,
// answered `Confirm Plan`, that listed exactly the plan's criterion ids. A re-plan (a run
// that started while a plan-agent report was on record) must be a DRAFT_PLAN, and its
// changes_from_previous must name every part the hook finds changed since the previous
// fact-checked plan, and no compared part that didn't change. A fact-checked DRAFT_PLAN
// with no pending questions is recorded as the candidate plan, which the human approves
// when master-agent starts architect-agent (checks/dispatch.mjs, hooks/subagent-start.mjs).
// With a plan the hook records whether it needs a threat review
// (lib/security-review.mjs securityRelevance): it declares security areas, or its text
// names security keywords.

import { writeHandoff } from "../../../lib/handoff.mjs";
import { checkPlan, contractBlock } from "../../../lib/integrity.mjs";
import {
  checkChangesFromPrevious,
  checkPendingQuestions,
  clearPlanApprovals,
  CONFIRM_FORMAT,
  CONFIRM_HEADER,
  confirmationProblem,
  criteriaOf,
  currentPlanRun,
  diffPlanParts,
  ownQuestionIds,
  planParts,
  recordPlanReport,
} from "../../../lib/plan-runs.mjs";
import { securityRelevance } from "../../../lib/security-review.mjs";
import { loadState, saveState } from "../../../lib/workflow-state.mjs";
import { listLines, projectRoot, shortId } from "../util.mjs";

export function checkPlanReport(input, message, reject) {
  const status = /status:\s*["']?(VERIFIED_PLAN|DRAFT_PLAN)\b/.exec(message)?.[1];
  const confirmed = /intent_confirmed_by_human:\s*true\b/.test(message);
  const { problems, acIds, data } = checkPlan(message, projectRoot(input));
  const sessionId = input.session_id;
  const state = loadState(sessionId);
  const agentId = input.agent_id || "main";

  const run = currentPlanRun(sessionId, state, agentId);
  const replan = Boolean(run.previous);
  const previousQuestionIds = run.previous?.status === "DRAFT_PLAN" ? run.previous.questionIds || [] : [];
  const previous = run.previousParts ?? null;
  const parts = data ? planParts(data) : null;
  const diff = replan && previous && parts ? diffPlanParts(previous.parts, parts) : null;
  const questions = checkPendingQuestions(data, status);
  const changes = checkChangesFromPrevious(data, {
    replan,
    previousQuestionIds,
    ownQuestionIds: ownQuestionIds(sessionId, agentId),
    diff,
    previousId: previous?.id ?? null,
  });
  const shape = data ? [...questions.problems, ...changes.problems] : [];
  const unconfirmed = status === "VERIFIED_PLAN" && confirmed && !replan ? confirmationProblem(sessionId, agentId, acIds) : null;
  const valid = problems.length === 0 && shape.length === 0;

  // Any new plan replaces the old one, and an architecture for an older plan no longer
  // applies.
  const id = shortId(message);
  const at = new Date().toISOString();
  const security = valid ? securityRelevance(data) : null;
  state.verifiedPlan =
    status === "VERIFIED_PLAN" && confirmed && !replan && !unconfirmed && valid
      ? { id, at, acIds, text: contractBlock(message), security }
      : null;
  state.candidatePlan =
    status === "DRAFT_PLAN" && valid && questions.questionIds.length === 0
      ? {
          id,
          at,
          acIds,
          text: contractBlock(message),
          security,
          replan,
          acs: criteriaOf(data),
          changes: changes.changes,
          previousId: previous?.id ?? null,
          diff,
        }
      : null;
  // An approval asked for another plan no longer applies.
  clearPlanApprovals(sessionId, state.candidatePlan?.id ?? null);
  if (status && valid && parts) state.lastPlanParts = { id, parts };
  if (status) recordPlanReport(state, { agentId, id, status, questionIds: questions.questionIds });
  if (state.architecture && state.architecture.planId !== state.verifiedPlan?.id) state.architecture = null;
  saveState(sessionId, state);
  writeHandoff(sessionId, { plan: state.verifiedPlan, architecture: state.architecture });

  const reasons = [];
  if (!status) {
    reasons.push(
      "end your response with the Output Contract YAML block " +
        "(status: VERIFIED_PLAN or DRAFT_PLAN, intent_confirmed_by_human, summary_for_master, ...).",
    );
  }
  if (status === "VERIFIED_PLAN" && !confirmed) {
    reasons.push("status is VERIFIED_PLAN but intent_confirmed_by_human is not true. Confirm the plan with the human, or return status: DRAFT_PLAN.");
  }
  if (status === "VERIFIED_PLAN" && replan) {
    reasons.push(
      `this run is a re-plan: a plan-agent report (${run.previous.status}, ${run.previous.at}) was on record when it started. ` +
        "A re-plan is always a DRAFT_PLAN: return status: DRAFT_PLAN with intent_confirmed_by_human: false, and list in " +
        "changes_from_previous every part that changed. master-agent shows it to the human, who approves it.",
    );
  } else if (unconfirmed) {
    reasons.push(
      `intent_confirmed_by_human is true, but ${unconfirmed}. ` +
        `End the conversation with the human with the \`${CONFIRM_HEADER}\` AskUserQuestion: ${CONFIRM_FORMAT}. ` +
        "Or return status: DRAFT_PLAN with intent_confirmed_by_human: false.",
    );
  }
  if (problems.length > 0) {
    reasons.push(`the plan doesn't match the project: ${listLines(problems)}\nRe-read the files, correct the claims and evidence, and return the plan again.`);
  }
  if (shape.length > 0) reasons.push(`the plan's questions or changes don't check out: ${listLines(shape)}`);
  if (reasons.length > 0) reject(input, reasons.join("\n\n"));
}
