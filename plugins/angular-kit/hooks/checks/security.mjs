// security-agent (PreToolUse). Its tools: it reads like the read-only agents, never uses
// the file tools, and its only shell command is a dependency audit (lib/check-commands.mjs
// isAuditCommand) run inside the project, which gets "allow" and is recorded for its report.
// Its dispatch: only master-agent starts it, with a `Mode:` line (threat, code, verify)
// whose preconditions the records must show, and only while no other dispatch of it waits
// for its run to start; each let-through dispatch is recorded so the run that takes it
// knows its mode (lib/security-review.mjs). And the threat review gate:
// while the verified plan needs a threat review, developer-agent isn't started for an
// architecture that has no accepted threat review of its own.

import path from "node:path";
import { auditCommandKey, isAuditCommand } from "../../lib/check-commands.mjs";
import { isInsidePath } from "../../lib/paths.mjs";
import {
  describeRequirement,
  PENDING_TTL_MS,
  recordSecurityDispatch,
  threatReviewFor,
  threatReviewRequirement,
  securityDispatch,
} from "../../lib/security-review.mjs";
import { approvedArchitecture, finalChecks, recordAudit } from "../../lib/workflow-state.mjs";
import { FILE_WRITE_TOOLS, SECURITY_AGENT, SHELL_TOOLS } from "./constants.mjs";
import { issueRecords } from "./fix-rounds.mjs";
import { deny } from "./output.mjs";
import { listLines, projectRoot, shortId } from "./util.mjs";

const MODES_HELP =
  "Start security-agent with its mode on the first line of the prompt: `Mode: threat` (threat review of the proposed architecture, " +
  "before the human approves it), `Mode: code` (review of the built change and a dependency audit, after the build gate passed) or " +
  "`Mode: verify` followed by a line `Issues: ISS-3, ISS-5` (re-check fixed security issues).";

const AUDIT_HELP =
  "Its only shell command is one dependency audit: `npm audit` [--json] [--omit=dev] [--audit-level=<low|moderate|high|critical>], " +
  "`pnpm audit` [--json] [--prod] [--audit-level <level>], `yarn audit` [--json] [--groups dependencies] [--level <level>], " +
  "`yarn npm audit` [--json] [--all] [--recursive] [--environment production] [--severity <level>] or " +
  "`bun audit` [--json] [--audit-level=<level>], nothing chained.";

const cwdInProject = (input) => isInsidePath(projectRoot(input), path.resolve(input.cwd || projectRoot(input)));

// security-agent's tools: no file tools, no shell command but an audit in the project.
export function checkSecurityTools(ctx) {
  const { input } = ctx;
  const tool = input.tool_name;
  if (FILE_WRITE_TOOLS.has(tool)) deny(`security-agent is read-only; ${tool} is not allowed. Report what should change as a finding instead.`);
  if (!SHELL_TOOLS.has(tool)) return;
  const command = input.tool_input?.command;
  if (!isAuditCommand(command)) deny(`security-agent may not run "${String(command ?? "")}". ${AUDIT_HELP}`);
  if (!cwdInProject(input)) deny(`security-agent audits only this project (${projectRoot(input)}); the command would run in ${input.cwd}.`);
}

// Called last, after every other check passed: the audit runs without a prompt, and is
// recorded as run by this security-agent run, so its report can name it.
export function isAllowedAudit(ctx) {
  const { input, agent } = ctx;
  return agent === SECURITY_AGENT && SHELL_TOOLS.has(input.tool_name) && isAuditCommand(input.tool_input?.command) && cwdInProject(input);
}

export function recordAuditRun(ctx) {
  const { input } = ctx;
  recordAudit(input.session_id, input.agent_id || "main", auditCommandKey(input.tool_input.command));
}

// The latest developer-agent run of the approved architecture, and whether its latest
// end-of-task check passed (workflow-state.mjs recordFinalCheck). Returns why not, or null.
// Also the gate of testing-agent's run and verify modes (testing.mjs).
export function buildGatePassed(input, state, architecture) {
  const lead = state.developerAgentRun;
  // Runs recorded before developerAgentRun kept its architecture started together with
  // approvedArchitectureId, so that id is theirs.
  const leadArchitecture = lead?.architectureId ?? state.approvedArchitectureId;
  if (!lead?.agentId || leadArchitecture !== architecture.id) {
    return `no developer-agent run of architecture ${architecture.id} is on record`;
  }
  const last = finalChecks(input.session_id, lead.agentId).at(-1);
  if (!last) return `developer-agent run ${lead.agentId} (the latest, for architecture ${architecture.id}) has no end-of-task check on record yet: it hasn't reported COMPLETED`;
  if (last.outcome !== "passed") return `the latest end-of-task check of developer-agent run ${lead.agentId} (${last.at}) didn't pass: ${last.outcome}`;
  return null;
}

// Problems with a verify dispatch's issues: each must be a security issue that is fixed.
function verifyProblems(input, issueIds) {
  const { issues, unreadable } = issueRecords(input.session_id);
  if (unreadable) return [unreadable];
  const problems = issueIds.length === 0 ? ["the Issues: line lists no issue"] : [];
  for (const id of issueIds) {
    const issue = issues.get(id);
    if (!issue) problems.push(`${id} is not an issue on record`);
    else if (issue.source !== SECURITY_AGENT) problems.push(`${id} was reported by ${issue.source}; security-agent verifies only its own security issues`);
    else if (issue.status !== "fixed") problems.push(`${id} is ${issue.status}; only fixed issues are verified`);
  }
  return problems;
}

// master-agent starts security-agent (PreToolUse of Agent). Denies a dispatch the records
// don't support, and one made while another is pending; records the rest as pending, for
// the run that starts next.
export function checkSecurityDispatch(ctx, state) {
  const { input, agent: caller } = ctx;
  const args = input.tool_input || {};
  if (caller !== "master-agent") deny("security-agent reviews for master-agent; only master-agent may start it.");
  const dispatch = securityDispatch(args.prompt);
  if (dispatch.problem) deny(`security-agent can't start: ${dispatch.problem}. ${MODES_HELP}`);

  const plan = state.verifiedPlan;
  const architecture = plan && state.architecture?.planId === plan.id ? state.architecture : null;
  let architectureId = null;
  if (dispatch.mode === "threat") {
    if (!plan) deny("a threat review needs a verified plan, and this session has none. Run plan-agent and get the human to confirm the plan first.");
    if (!architecture) deny("a threat review needs an architecture for the current plan, and this session has none. Run architect-agent first; the threat review comes before the human approves its architecture.");
    architectureId = architecture.id;
  }
  if (dispatch.mode === "code") {
    const approved = approvedArchitecture(state);
    if (!approved) deny("a code review needs the approved architecture, built by developer-agent; the human hasn't approved this session's architecture yet.");
    const notPassed = buildGatePassed(input, state, approved);
    if (notPassed) deny(`a code review comes after the build gate passed, and ${notPassed}. Start it once developer-agent's COMPLETED report passed its end-of-task checks.`);
    architectureId = approved.id;
  }
  if (dispatch.mode === "verify") {
    const problems = verifyProblems(input, dispatch.issueIds);
    if (problems.length > 0) {
      deny(`security-agent can't verify these issues:${listLines(problems)}\nRead the records file's ## Issues section for the current statuses.`);
    }
    architectureId = approvedArchitecture(state)?.id ?? null;
  }
  // Recorded last, so a dispatch another check refuses is never pending.
  const waiting = recordSecurityDispatch(input.session_id, {
    toolUseId: input.tool_use_id || shortId(JSON.stringify(args)),
    mode: dispatch.mode,
    architectureId,
    issueIds: dispatch.issueIds,
  });
  if (waiting) {
    const expires = new Date(Date.parse(waiting.at) + PENDING_TTL_MS).toISOString();
    deny(
      `another security-agent dispatch (\`Mode: ${waiting.mode}\`, made at ${waiting.at}) is waiting for its run to start, and a new run ` +
        "can't tell two dispatches apart, so two runs started together could swap modes. Start security-agent in the foreground, one run at a time: " +
        "start this one again after the first one's Agent call has returned. " +
        `If that Agent call never started security-agent (it was refused or cancelled), its dispatch expires at ${expires}; start this one again after that.`,
    );
  }
}

// developer-agent's dispatch for `architecture` (dispatch.mjs). While the verified plan
// needs a threat review, the architecture must have an accepted one of its own.
export function checkThreatReviewDone(state, architecture) {
  const requirement = threatReviewRequirement(state.verifiedPlan);
  if (!requirement?.required || threatReviewFor(state, architecture.id)) return;
  const others = Object.keys(state.security?.threatReviews ?? {}).filter((id) => id !== architecture.id);
  deny(
    `the verified plan touches ${describeRequirement(requirement)}, so architecture ${architecture.id} needs a threat review before it is built, ` +
      "and none is on record for it. Start security-agent with the first line `Mode: threat`, then show its threats to the human " +
      "together with the architecture, and get the human's approval with both in view." +
      (others.length ? ` The threat reviews of ${others.join(", ")} don't count: each architecture needs its own.` : ""),
  );
}
