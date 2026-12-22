// architect-agent's report: refused until the agent has read its hand-off files
// (read-gate.mjs); its Output Contract needs valid tickets (lib/tickets.mjs) and a valid
// component tree (lib/component-tree.mjs), and is fact-checked against the project and
// the verified plan (lib/integrity.mjs checkArchitecture). The plan is the one the run
// started on, stamped at its SubagentStart (lib/plan-runs.mjs startArchitectRun): a report
// from a run with no start on record, or one that started on another plan, is refused.
// Only an architecture that checks out is recorded, with its rendered component map and
// its presentational components, which the final checks hold the built code to.

import { writeHandoff } from "../../../lib/handoff.mjs";
import { checkArchitecture, contractBlock } from "../../../lib/integrity.mjs";
import { loadState, saveState } from "../../../lib/workflow-state.mjs";
import { unreadRequired } from "../read-gate.mjs";
import { listLines, projectRoot, shortId } from "../util.mjs";

export function checkArchitectReport(input, message, reject) {
  const unread = unreadRequired(input, "architect-agent");
  if (unread.length > 0) reject(input, `read these files in full (Read tool) before delivering your architecture:${listLines(unread)}`);
  const status = /status:\s*["']?(ARCHITECTURE_PROPOSED|NEEDS_PLAN_REVISION)\b/.exec(message)?.[1];
  const state = loadState(input.session_id);
  const plan = state.verifiedPlan;

  const plans = state.architectPlans && typeof state.architectPlans === "object" ? state.architectPlans : {};
  const agentId = String(input.agent_id || "main");
  const startedOn = Object.hasOwn(plans, agentId) ? plans[agentId] : undefined;
  let problems = [];
  if (status === "ARCHITECTURE_PROPOSED") {
    if (plan && startedOn === undefined) {
      problems = ["no start of this architect-agent run is on record, so the plan it designed from is unknown; master-agent must start a new architect-agent run"];
      state.architecture = null;
    } else if (plan && startedOn !== plan.id) {
      problems = [
        `this run started on ${startedOn ? `plan ${startedOn}` : "no verified plan"}, and the verified plan is now ${plan.id}; ` +
          "an architecture designed from another plan doesn't apply. master-agent must start a new architect-agent run on the current plan",
      ];
      state.architecture = null;
    } else if (plan) {
      const result = checkArchitecture(message, projectRoot(input), plan.acIds || []);
      problems = result.problems;
      const tickets = result.tickets.map(({ id, title, layer, role, dependsOn, covers, files, testFiles }) => ({
        id, title, layer, role, dependsOn, covers, files, testFiles,
      }));
      state.architecture =
        problems.length === 0
          ? {
              id: shortId(message),
              planId: plan.id,
              at: new Date().toISOString(),
              files: result.files,
              tickets,
              componentMap: result.componentMap,
              presentational: result.presentational,
              text: contractBlock(message),
            }
          : null;
    } else {
      problems = ["this session has no verified plan, so there is nothing to design from"];
      state.architecture = null;
    }
  } else {
    state.architecture = null;
  }
  saveState(input.session_id, state);
  writeHandoff(input.session_id, { plan: state.verifiedPlan, architecture: state.architecture });

  if (!status) {
    reject(input, "end your response with the Output Contract YAML block (status: ARCHITECTURE_PROPOSED or NEEDS_PLAN_REVISION, design, shared_contract, tickets, ...).");
  }
  if (problems.length > 0) {
    reject(input, `the architecture doesn't check out: ${listLines(problems)}\nRe-read the files, fix the contract, and return it again.`);
  }
}
