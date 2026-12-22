// The guardrail's hook outputs. deny, ask and allow answer a PreToolUse call and block
// answers SubagentStop and PostToolUse; each writes its JSON and exits the process, so
// the first decision made ends the hook. refuse is the shared send-back machinery that
// limits how often one agent run's report is refused (stopBlock at SubagentStop,
// handbackReject at SubagentHandback).

import { agentName, countBlock, recordLetThrough } from "../../lib/workflow-state.mjs";
import { MAX_BLOCKS } from "./constants.mjs";

function preToolUse(decision, reason) {
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision,
        permissionDecisionReason: `angular-agentic-kit guardrail: ${reason}`,
      },
    }),
  );
  process.exit(0);
}
export const deny = (reason) => preToolUse("deny", reason);
export const ask = (reason) => preToolUse("ask", reason);
// Skips the human's permission prompt, so it is only given after every deny and ask check:
// for plain check commands, and for reads of angular-agentic-kit's skills folder and of the
// session files outside the project that angular-agentic-kit's agents may read.
export const allow = (reason) => preToolUse("allow", reason);

// SubagentStop: sends the agent back to work. PostToolUse: the tool already ran;
// the reason is given to Claude as feedback.
export function block(reason) {
  console.log(JSON.stringify({ decision: "block", reason: `angular-agentic-kit guardrail: ${reason}` }));
  process.exit(0);
}

// Refuses a report: sends the agent back at SubagentStop (stopBlock) or denies its
// handback (handbackReject). Each agent run is refused at most MAX_BLOCKS times per
// allowance (lib/workflow-state.mjs ALLOWANCES), so a check can't loop. Past the limit
// the refusal is let through and recorded. onOutcome(sentBack) runs before a refusal
// exits the hook, so a check can record its outcome either way.
// Claude Code's stop_hook_active flag isn't used for this: it stays set after the
// first block, which would switch the checks off for the agent's real final answer.
function refuse(input, reason, { allowance = "report", onOutcome } = {}, event, send, letThroughNote) {
  const agentId = input.agent_id || "main";
  const sentBack = countBlock(input.session_id, agentId, allowance) <= MAX_BLOCKS;
  if (!sentBack) {
    recordLetThrough(input.session_id, agentId, { agent: agentName(input.agent_type) || "main session", event, allowance, reason });
  }
  onOutcome?.(sentBack);
  if (!sentBack) {
    console.error(`angular-agentic-kit guardrail: ${letThroughNote}: ${reason}`);
    return false;
  }
  send(reason);
  return true;
}

export const stopBlock = (input, reason, options) =>
  refuse(input, reason, options, "SubagentStop", block, `not sending ${agentName(input.agent_type)} back again after ${MAX_BLOCKS} tries`);

// Refuses a handback; see refuse().
export const handbackReject = (input, reason, options) =>
  refuse(
    input,
    reason,
    options,
    "SubagentHandback",
    (text) => deny(`${text}\nFix this, then deliver your report again.`),
    `letting ${agentName(input.agent_type)}'s report through after ${MAX_BLOCKS} refusals`,
  );
