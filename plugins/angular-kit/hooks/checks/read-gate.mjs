// Read before work, and the session files outside the project that angular-agentic-kit's agents
// may read. architect-agent, developer-agent, the developers, security-agent, testing-agent
// and the testers must first read in full the hand-off files their start context lists
// (plan, architecture, issues.md in a fix round, the issues to verify or re-test, the test
// plan, skill, rules): until then their real work is refused. The records file
// (lib/records.mjs) is rewritten before every Read of it, so master-agent sees the
// hooks' current records.

import { existsSync } from "node:fs";
import path from "node:path";
import { handoffFiles, markRead, unreadFiles, writeRulesCopy } from "../../lib/handoff.mjs";
import { integrityRules } from "../../lib/integrity.mjs";
import { isAuditCommand } from "../../lib/check-commands.mjs";
import { canonicalPath, comparablePath, isOwnHookContext, isSessionTaskOutput } from "../../lib/paths.mjs";
import { recordsFile, writeRecords } from "../../lib/records.mjs";
import { securityIssuesFile } from "../../lib/security-review.mjs";
import { skillFile } from "../../lib/skills.mjs";
import { currentTestingRun, testingIssuesFile, testingRun, testPlanFile } from "../../lib/testing.mjs";
import { agentName, currentFixBatch, loadState } from "../../lib/workflow-state.mjs";
import { browserTool } from "./browser.mjs";
import { DEVELOPER_SET, FILE_WRITE_TOOLS, GUARDED, SECURITY_AGENT, SHELL_TOOLS, TESTER_SET, TESTING_AGENT } from "./constants.mjs";
import { deny } from "./output.mjs";
import { listLines } from "./util.mjs";

// ---------- records file ----------
// master-agent reads the hooks' records from lib/records.mjs's file. It is rewritten
// here, before the Read runs, so every Read returns the records as they are now.

const isRecordsFile = (abs, input) => Boolean(input.session_id) && comparablePath(abs) === comparablePath(recordsFile(input.session_id));

export function refreshRecords(ctx) {
  const { input } = ctx;
  const target = input.tool_input?.file_path;
  if (!target || !isRecordsFile(path.resolve(input.cwd || process.cwd(), target), input)) return;
  writeRecords(input.session_id);
}

// ---------- read before work ----------

// The integrity rules are read from a copy in the session's hand-off folder; the
// plugin's own folder, beyond its skills, stays unreadable.
const rulesCopy = (input) => writeRulesCopy(input.session_id, integrityRules());

// The issues the testing team re-tests: for testing-agent those of its own run, for a tester
// those of the current testing-agent run; null outside verify mode.
function retestIssues(input, agent, state) {
  const run = agent === TESTING_AGENT ? testingRun(state, input.agent_id || "main") : currentTestingRun(state);
  return run?.mode === "verify" ? testingIssuesFile(input.session_id, run.agentId) : null;
}

// The files an agent must read in full before its real work: the hand-off documents
// (issues.md while a fix round is current; for a security-agent verify run, the issues it
// re-checks; for testing-agent in run and verify mode and its testers, the test plan, and in
// verify mode the issues they re-test), its skill and the integrity rules. Only files that
// exist count, so a skill is required once it is added.
function requiredReads(input, agent) {
  const { plan, architecture, issues } = handoffFiles(input.session_id);
  const state = loadState(input.session_id);
  const fixIssues = currentFixBatch(state) ? issues : null;
  const RULES_FILE = rulesCopy(input);
  const testingMode = testingRun(state, input.agent_id || "main")?.mode;
  const testPlan = testPlanFile(input.session_id);
  const files = {
    "architect-agent": [plan, RULES_FILE],
    "developer-agent": [plan, architecture, fixIssues, RULES_FILE],
    "typescript-developer": [plan, architecture, fixIssues, skillFile("typescript-developer"), RULES_FILE],
    "ui-developer": [plan, architecture, fixIssues, skillFile("ui-developer"), RULES_FILE],
    [SECURITY_AGENT]: [plan, architecture, securityIssuesFile(input.session_id, input.agent_id || "main"), skillFile(SECURITY_AGENT), RULES_FILE],
    [TESTING_AGENT]: [plan, architecture, testingMode && testingMode !== "plan" ? testPlan : null, retestIssues(input, agent, state), skillFile(TESTING_AGENT), RULES_FILE],
    ...Object.fromEntries([...TESTER_SET].map((role) => [role, [plan, architecture, testPlan, retestIssues(input, role, state), skillFile(role), RULES_FILE]])),
  }[agent];
  return (files || []).filter((file) => file && existsSync(file));
}

export const unreadRequired = (input, agent) => unreadFiles(input.session_id, input.agent_id || "main", requiredReads(input, agent));

// This session's hand-off files: the plan, the architecture, the fix round's issues, the
// records file, the copy of the integrity rules, the issues the calling security-agent run
// verifies, the test plan, and the issues the calling testing-agent run (or, for anyone
// else, the current one) re-tests.
function isHandoffFile(abs, input) {
  const agent = agentName(input.agent_type);
  return (
    isRecordsFile(abs, input) ||
    [
      ...Object.values(handoffFiles(input.session_id)),
      rulesCopy(input),
      securityIssuesFile(input.session_id, input.agent_id || "main"),
      testPlanFile(input.session_id),
      retestIssues(input, agent, loadState(input.session_id)),
    ].some(
      (file) => file && canonicalPath(file).toLowerCase() === canonicalPath(abs).toLowerCase(),
    )
  );
}

export function isReadableOutside(abs, input) {
  return isOwnHookContext(abs, input.session_id) || isSessionTaskOutput(abs, input.session_id) || isHandoffFile(abs, input);
}

// A Read, by one of angular-agentic-kit's agents, of a session file outside the project that
// isReadableOutside lets through: its saved start context, this session's background
// task output, or a hand-off file. Called only after every other check has passed, so
// the read is allowed without asking the human each time.
export function isAllowedSessionRead(ctx) {
  const { input, agent } = ctx;
  const target = input.tool_input?.file_path;
  if (!GUARDED.has(agent) || input.tool_name !== "Read" || !target) return false;
  return isReadableOutside(path.resolve(input.cwd || process.cwd(), target), input);
}

// Records required reads, and refuses work that needs them first.
export function checkReadBeforeWork(ctx) {
  const { input, agent } = ctx;
  const tool = input.tool_name;
  if (tool === "Read" && input.tool_input?.file_path) {
    markRead(input.session_id, input.agent_id || "main", path.resolve(input.cwd || process.cwd(), input.tool_input.file_path));
    return;
  }
  const gated =
    (DEVELOPER_SET.has(agent) && (FILE_WRITE_TOOLS.has(tool) || SHELL_TOOLS.has(tool))) ||
    (agent === "developer-agent" && (tool === "Agent" || SHELL_TOOLS.has(tool))) ||
    (agent === SECURITY_AGENT && SHELL_TOOLS.has(tool) && isAuditCommand(input.tool_input?.command)) ||
    (agent === TESTING_AGENT && tool === "Agent") ||
    (TESTER_SET.has(agent) && (FILE_WRITE_TOOLS.has(tool) || SHELL_TOOLS.has(tool) || Boolean(browserTool(tool))));
  if (!gated) return;
  const unread = unreadRequired(input, agent);
  if (unread.length > 0) {
    const BEFORE = { "developer-agent": "starting developers", [TESTING_AGENT]: "starting testers" };
    const before =
      tool === "Agent"
        ? BEFORE[agent]
        : agent === SECURITY_AGENT
          ? "running the audit"
          : TESTER_SET.has(agent)
            ? "testing"
            : "changing or running anything";
    deny(`read these files in full (Read tool) before ${before}:${listLines(unread)}`);
  }
}
