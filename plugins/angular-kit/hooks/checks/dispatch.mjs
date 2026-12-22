// Dispatch: who may start which agent (PreToolUse of Agent). master-agent starts only
// plan-agent, architect-agent, developer-agent, security-agent and testing-agent;
// developer-agent starts only the developers, testing-agent only the testers. plan-agent
// needs a "Human answers" entry in its prompt for every question of plan-agent's last
// DRAFT_PLAN, unless its prompt's first line is `Request: new`, which asks the human to drop
// the old plan work first; architect-agent needs a verified plan, or a candidate plan the
// human approves at this dispatch, one such dispatch at a time (lib/plan-runs.mjs),
// developer-agent an architecture for it (the human approves each new
// one) with an accepted threat review when the plan needs one, the developers the approved
// architecture and a free slot of their layer's parallel limit, security-agent its mode's
// preconditions (security.mjs), testing-agent its mode's (testing.mjs), and the testers a
// testing-agent run in run or verify mode, scenarios or issues of their own, and a free slot:
// up to the parallel limit for logic-tester, one run per browser for e2e-tester and
// visual-tester (testing.mjs, browser.mjs).

import {
  clearPlanResets,
  describeCandidate,
  describeReset,
  isNewRequest,
  NEW_REQUEST_LINE,
  oldPlanWork,
  openPlanQuestions,
  PLAN_PROMPT_TTL_MS,
  recordPlanApprovalDispatch,
  recordPlanResetDispatch,
  unansweredQuestions,
} from "../../lib/plan-runs.mjs";
import { parallelLimit } from "../../lib/settings.mjs";
import { agentName, approvedArchitecture, loadState, reserveDeveloperSlot, saveState } from "../../lib/workflow-state.mjs";
import { DEVELOPER_SET, GUARDED, MAY_START, SECURITY_AGENT, TESTER_SET, TESTING_AGENT } from "./constants.mjs";
import { checkFixRoundDeveloper, checkFixRoundDispatch, promptIssues } from "./fix-rounds.mjs";
import { ask, deny } from "./output.mjs";
import { checkSecurityDispatch, checkThreatReviewDone } from "./security.mjs";
import { checkTesterDispatch, checkTestingDispatch } from "./testing.mjs";
import { shortId } from "./util.mjs";

const describeTickets = (architecture) =>
  (architecture.tickets || []).map((t) => `\n  - ${t.id} (${t.layer}): ${t.files.join(", ")}`).join("");

// Applies to every caller, so a normal session can't skip the gates by starting
// developer-agent or a developer itself.
export function checkDispatch(ctx) {
  const { input, agent: caller } = ctx;
  const args = input.tool_input || {};
  const requested = args.subagent_type || "general-purpose";
  const target = agentName(requested);

  if (GUARDED.has(caller) && !(MAY_START[caller] || []).includes(target)) {
    const allowed = MAY_START[caller];
    deny(
      allowed
        ? `${caller} may only start ${allowed.join(", ")}; blocked "${requested}"`
        : `${caller} may not start other agents; report back to the agent that started you instead`,
    );
  }

  const state = loadState(input.session_id);
  const plan = state.verifiedPlan;
  const architecture = plan && state.architecture?.planId === plan.id ? state.architecture : null;

  const toolUseId = input.tool_use_id || shortId(JSON.stringify(args));
  const expiry = (entry) => new Date(Date.parse(entry.at) + PLAN_PROMPT_TTL_MS).toISOString();
  if (target === "plan-agent" && isNewRequest(args.prompt)) {
    // A new request drops the old plan work, open questions included, once the human
    // allows it; with none on record it needs no prompt.
    const work = oldPlanWork(input.session_id, state, input.transcript_path);
    if (work) {
      // Recorded before asking: plan-agent's start drops the old work only for a dispatch
      // the human was asked about (hooks/subagent-start.mjs).
      const waiting = recordPlanResetDispatch(input.session_id, { toolUseId, key: work.key }, input.transcript_path);
      if (waiting) {
        deny(
          `another new-request dispatch of plan-agent (made at ${waiting.at}) is waiting for the human's answer or for its run to start, ` +
            "and a new run can't tell two dispatches apart. Wait for that Agent call to return, then start this one again. " +
            `If it was never answered, it expires at ${expiry(waiting)}.`,
        );
      }
      ask(describeReset(work));
    }
  } else if (target === "plan-agent") {
    const missing = unansweredQuestions(state, args.prompt);
    if (missing.length > 0) {
      const asked = openPlanQuestions(state);
      deny(
        `plan-agent's last plan (DRAFT_PLAN ${state.lastPlanReport.id}) asked ${asked.join(", ")}, and this prompt has no answer for ${missing.join(", ")}. ` +
          'Get the human\'s answer to every question first, then add a "Human answers" section to the prompt with one line per question, ' +
          'for example Q-1: "<the human\'s answer, word for word>". ' +
          `If the human asked for new work instead, put \`${NEW_REQUEST_LINE}\` on the prompt's first line: the human is then asked to drop the old plan and its questions.`,
      );
    }
    // Only once the dispatch passed the answer check, so a refused one changes nothing.
    clearPlanResets(input.session_id);
  }
  if (target === "architect-agent" && !plan) {
    const candidate = state.candidatePlan;
    if (!candidate) {
      deny("architect-agent designs from a verified plan, and this session has none. Run plan-agent and get the human to confirm the plan first.");
    }
    // Recorded before asking: architect-agent's start promotes this candidate only if the
    // human was asked about it (hooks/subagent-start.mjs). One such dispatch at a time,
    // like security-agent's (lib/pending-dispatch.mjs).
    const waiting = recordPlanApprovalDispatch(input.session_id, { toolUseId, planId: candidate.id }, input.transcript_path);
    if (waiting) {
      deny(
        `another architect-agent dispatch on plan ${waiting.planId} (made at ${waiting.at}) is waiting for the human's answer or for its run to start, ` +
          "and a new run can't tell two dispatches apart. Start architect-agent once, in the foreground: start it again after that Agent call has returned. " +
          `If it was never answered, it expires at ${expiry(waiting)}.`,
      );
    }
    ask(describeCandidate(candidate));
  }
  if (target === "developer-agent") {
    if (!plan) deny("developer-agent needs a verified plan and an approved architecture; this session has no verified plan.");
    if (!architecture) {
      deny("developer-agent needs an architecture for the current plan. Run architect-agent and get the human to approve its architecture first.");
    }
    checkThreatReviewDone(state, architecture);
    const fixRound = promptIssues(args);
    if (fixRound) checkFixRoundDispatch(input, state, fixRound);
    if (state.pendingFixBatch) {
      state.pendingFixBatch = null;
      saveState(input.session_id, state);
    }
    if (state.approvedArchitectureId !== architecture.id) {
      ask(
        `start developer-agent to build architecture ${architecture.id}? Its developers will edit these files, ` +
          `ticket by ticket, several runs in parallel:${describeTickets(architecture)}\n` +
          "Approve only if the human has confirmed this architecture.",
      );
    }
  }
  if (target === SECURITY_AGENT) checkSecurityDispatch(ctx, state);
  if (target === TESTING_AGENT) checkTestingDispatch(ctx, state);
  if (DEVELOPER_SET.has(target)) {
    if (caller !== "developer-agent") deny(`${target} works under developer-agent; only developer-agent may start it.`);
    if (!approvedArchitecture(state)) {
      deny(`${target} needs an approved architecture for the current plan, and this session has none.`);
    }
    const fixIssues = promptIssues(args);
    if (fixIssues) checkFixRoundDeveloper(input, state, target, fixIssues);
    // Reserved last, so a dispatch that another check refuses never holds a slot.
    const limit = parallelLimit();
    const slot = reserveDeveloperSlot(input.session_id, target, input.tool_use_id || shortId(JSON.stringify(args)), limit);
    if (!slot.ok) {
      deny(
        `${slot.active} ${target} runs are already active or starting, and the limit is ${limit} per layer. ` +
          "Wait for one to finish, then start the next batch. The limit is maxParallelDevelopers (see the README).",
      );
    }
  }
  // Its slot is reserved last, like a developer slot.
  if (TESTER_SET.has(target)) checkTesterDispatch(ctx, state, target);
}
