// Guardrails for angular-agentic-kit's agents, wired up in hooks.json for PreToolUse,
// PostToolUse, SubagentStop and Stop. What they enforce, and why, is in GUARDRAILS.md
// next to this file; the checks are in checks/.
//
// This file only routes: it reads the hook input and calls the checks in a fixed order.
// deny, ask, allow and block exit the process, so the first decision ends the hook and
// the order below is part of the behaviour.

import { readFileSync } from "node:fs";
import { recordPlanQuestionAnswer } from "../lib/plan-runs.mjs";
import { agentName } from "../lib/workflow-state.mjs";
import { acceptAnswerLines, checkAcceptQuestion } from "./checks/accept.mjs";
import { browserTool, checkBrowserTool, onBrowserToolDone } from "./checks/browser.mjs";
import { GUARDED, SECURITY_AGENT, TESTER_SET, TESTING_AGENT, TESTING_TEAM } from "./checks/constants.mjs";
import { checkDispatch } from "./checks/dispatch.mjs";
import { checkPlanQuestion, checkResumeMessage } from "./checks/plan-gate.mjs";
import { checkEditContent } from "./checks/edits.mjs";
import { checkDeploy, checkProtectedConfig, isAllowedSkillRead, onGuardedPreToolUse } from "./checks/files.mjs";
import { allow, ask, deny } from "./checks/output.mjs";
import { checkReadBeforeWork, isAllowedSessionRead, refreshRecords } from "./checks/read-gate.mjs";
import { CONTRACT_AGENTS, onHandback, onSubagentStop } from "./checks/reports/delivery.mjs";
import { checkTaskStop, onTaskStop, reconcileRuns } from "./checks/runs.mjs";
import { checkSecurityTools, isAllowedAudit, recordAuditRun } from "./checks/security.mjs";
import { checkDeletion, checkShellChanges, isAllowedCheck, snapshotShell } from "./checks/shell.mjs";
import { checkTestFilesQuestion, testFilesAnswerLines } from "./checks/test-files.mjs";
import { checkServeCommand, isAllowedServe, isAllowedServerStop, onServeStarted, onServerStopped } from "./checks/test-server.mjs";
import { checkTestingTools, isAllowedBrowserCall, isAllowedVisualAudit, onTesterStop, recordQaSpecWrite } from "./checks/testing.mjs";

let input;
try {
  input = JSON.parse(readFileSync(0, "utf8"));
} catch {
  process.exit(0); // not our input; never break the session
}
// Claude Code sends an object whose agent_type, when set, is a string. Other valid JSON
// (null, an array, a string, a number) isn't ours either, and would throw below,
// outside the try.
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
if (!isObject(input) || (input.agent_type != null && typeof input.agent_type !== "string")) process.exit(0);

const agent = agentName(input.agent_type);
const event = input.hook_event_name;
// Per-call context for the checks. asks: things the human is asked about in this tool
// call, collected so one prompt lists them all; a deny anywhere still wins, because
// deny exits straight away.
const ctx = { input, agent, event, asks: [] };

try {
  if (event === "PreToolUse") {
    if (input.tool_name === "SubagentHandback") {
      if (CONTRACT_AGENTS.has(agent)) onHandback(ctx);
      process.exit(0);
    }
    if (input.tool_name === "Read") refreshRecords(ctx);
    if (input.tool_name === "TaskStop") checkTaskStop(ctx);
    if (GUARDED.has(agent)) checkReadBeforeWork(ctx);
    if (GUARDED.has(agent)) onGuardedPreToolUse(ctx);
    if (agent === SECURITY_AGENT) checkSecurityTools(ctx);
    if (TESTING_TEAM.has(agent)) checkTestingTools(ctx);
    if (browserTool(input.tool_name)) checkBrowserTool(ctx);
    if (agent === TESTING_AGENT) checkServeCommand(ctx);
    if (input.tool_name === "Agent") checkDispatch(ctx);
    if (input.tool_name === "SendMessage") checkResumeMessage(ctx);
    if (input.tool_name === "AskUserQuestion") {
      checkPlanQuestion(ctx);
      checkAcceptQuestion(ctx);
      checkTestFilesQuestion(ctx);
    }
    checkEditContent(ctx);
    checkProtectedConfig(ctx);
    checkDeletion(ctx);
    checkDeploy(ctx);
    if (ctx.asks.length > 0) ask(ctx.asks.join("\n\n"));
    recordQaSpecWrite(ctx);
    snapshotShell(ctx);
    // Last: allow exits, and PostToolUse needs the snapshot taken above.
    if (isAllowedCheck(ctx)) allow("allowed check command");
    if (isAllowedAudit(ctx)) {
      recordAuditRun(ctx);
      allow("allowed dependency audit");
    }
    if (isAllowedServe(ctx)) allow("testing-agent's test server, recorded");
    if (isAllowedServerStop(ctx)) allow("testing-agent stops the test server it started; recorded for master-agent to report");
    if (isAllowedBrowserCall(ctx)) allow("tester's browser call within its browser rules");
    if (isAllowedVisualAudit(ctx)) allow("visual-tester's audit of its evidence files");
    if (isAllowedSkillRead(ctx)) allow("angular-agentic-kit skill read");
    if (isAllowedSessionRead(ctx)) allow("angular-agentic-kit session file read");
  }
  if (event === "PostToolUse") {
    if (input.tool_name === "TaskStop") {
      onServerStopped(ctx);
      onTaskStop(ctx);
    } else if (input.tool_name === "AskUserQuestion") {
      // plan-agent's answered questions are recorded first: they back its
      // intent_confirmed_by_human. What was recorded for master-agent goes into Claude's
      // context, next to the tool result; the tool has already run, so nothing is blocked.
      recordPlanQuestionAnswer(ctx);
      const lines = [...acceptAnswerLines(ctx), ...testFilesAnswerLines(ctx)];
      if (lines.length > 0) {
        console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: lines.join("\n") } }));
        process.exit(0);
      }
    } else if (browserTool(input.tool_name)) {
      // visual-tester's calls and the files they wrote, for its measurement ledger.
      onBrowserToolDone(ctx);
    } else {
      onServeStarted(ctx);
      checkShellChanges(ctx);
    }
  }
  // A report check that sends the run back exits the hook, so a tester's slot is freed only
  // when its run really ends.
  if (event === "SubagentStop" && CONTRACT_AGENTS.has(agent)) onSubagentStop(ctx);
  if (event === "SubagentStop" && TESTER_SET.has(agent)) onTesterStop(ctx);
  if (event === "Stop") reconcileRuns(ctx);
} catch (error) {
  // Fail closed for angular-agentic-kit's agents and for starting them: block the tool call rather
  // than let it through unchecked. Everyone else fails
  // open, so a guard bug never breaks normal sessions.
  const target = input.tool_input?.subagent_type;
  const ours = (name) => GUARDED.has(name);
  const guardedCall = ours(agent) || (input.tool_name === "Agent" && typeof target === "string" && ours(agentName(target)));
  if (guardedCall && event === "PreToolUse") deny(`guardrail error: ${error.message}`);
  console.error(`angular-agentic-kit guardrail error: ${error.message}`);
}
process.exit(0);
