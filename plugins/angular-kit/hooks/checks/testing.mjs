// The testing team (PreToolUse): testing-agent and its testers' tools, their dispatches, and
// the calls the guardrail lets through without a permission prompt so background testers
// never stall on one.
//
// Tools. testing-agent changes no file; its shell commands are the plain check commands and
// its test server (checks/test-server.mjs). logic-tester runs the plain check commands, and
// writes only inside its evidence run folder and, when the human chose Keep for the
// architecture, new src/**/*.qa.spec.ts files (and those it created before). e2e-tester and
// visual-tester change no file and run no shell command, except visual-tester's
// `node <plugin>/lib/visual-audit.mjs <file.json>... [--json]` on files in the evidence folder.
// Their browser tools are checked in checks/browser.mjs.
//
// Dispatch. master-agent starts testing-agent with a `Mode:` line (plan, run, verify) whose
// preconditions the records must show, one pending dispatch at a time (lib/testing.mjs,
// lib/pending-dispatch.mjs). testing-agent, in run or verify mode, starts the testers with
// `Scenarios: S-1, S-4` (scenarios of the test plan of the tester's kind) or `Mode: verify`
// and `Issues: ISS-3` (its own issues, reported by that tester role, now fixed); logic-tester
// up to parallelLimit() runs at once (lib/logic-slots.mjs), e2e-tester and visual-tester one
// each (lib/browser-slots.mjs). Each tester dispatch is recorded; the tester's report must
// name exactly the scenarios or issues of one of them (reports/tester.mjs).

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isCheckCommand, mentionsServe, serveCommand, visualAuditCommand } from "../../lib/check-commands.mjs";
import { evidenceRoot, evidenceRunDir, isInsideEvidence } from "../../lib/evidence.mjs";
import { heldBrowserSlots, releaseBrowserSlot } from "../../lib/browser-slots.mjs";
import { heldLogicSlots, LOGIC_TESTER, releaseLogicSlot, reserveLogicSlot } from "../../lib/logic-slots.mjs";
import { canonicalPath, comparablePath, isInsidePath } from "../../lib/paths.mjs";
import { parallelLimit } from "../../lib/settings.mjs";
import {
  KIND_ROLE,
  PENDING_TTL_MS,
  QA_SPEC,
  qaSpecRecord,
  recordQaSpec,
  recordTesterDispatch,
  recordTestingDispatch,
  testerDispatch,
  testFilesDecision,
  testingDispatch,
  testingRun,
  testPlanFor,
} from "../../lib/testing.mjs";
import { approvedArchitecture, loadState } from "../../lib/workflow-state.mjs";
import { BROWSER_SERVERS, browserTool, checkBrowserTesterDispatch } from "./browser.mjs";
import { BROWSER_TESTERS, FILE_WRITE_TOOLS, SHELL_TOOLS, TEST_FILES_FORMAT, TEST_FILES_HEADER, TESTER_SET, TESTING_AGENT } from "./constants.mjs";
import { issueRecords } from "./fix-rounds.mjs";
import { deny } from "./output.mjs";
import { buildGatePassed } from "./security.mjs";
import { listLines, projectRoot, shortId } from "./util.mjs";

export const VISUAL_AUDIT_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "lib", "visual-audit.mjs");
const TESTER_SOURCES = new Set(Object.values(KIND_ROLE));

const MODES_HELP =
  "Start testing-agent with its mode on the first line of the prompt: `Mode: plan` (the test plan from the acceptance criteria, once the " +
  "architecture is proposed), `Mode: run` (run the test plan, after the build gate passed and the human answered the `Test files` question) or " +
  "`Mode: verify` followed by a line `Issues: ISS-3, ISS-5` (re-test fixed issues the testers reported).";
const TESTER_HELP =
  "Start a tester with `Scenarios: S-1, S-4` on the first line of its prompt (scenarios of the test plan of its kind: logic for logic-tester, " +
  "e2e for e2e-tester, visual for visual-tester), or in verify mode with `Mode: verify` and then `Issues: ISS-3` (issues of your run that this tester role reported).";

const cwd = (input) => input.cwd || projectRoot(input);
const cwdInProject = (input) => isInsidePath(projectRoot(input), path.resolve(cwd(input)));
const shellKind = (tool) => (tool === "PowerShell" ? "powershell" : "bash");
// A path inside the project as project-relative with forward slashes, compared in canonical form.
const projectRel = (root, abs) => path.relative(canonicalPath(root), canonicalPath(abs)).split(path.sep).join("/");

// Why visual-tester's audit command can't run, or null when it can: the script must be the
// plugin's lib/visual-audit.mjs and every file a .json file inside the evidence folder, all
// given as absolute paths.
function visualAuditProblem(input) {
  const parsed = visualAuditCommand(input.tool_input?.command, shellKind(input.tool_name));
  if (!parsed) return "it isn't the audit command in its plain form";
  const root = projectRoot(input);
  if (!path.isAbsolute(parsed.script) || comparablePath(parsed.script) !== comparablePath(VISUAL_AUDIT_SCRIPT)) {
    return `the script must be ${VISUAL_AUDIT_SCRIPT}, given as an absolute path`;
  }
  const bad = parsed.files.filter((file) => !path.isAbsolute(file) || !file.toLowerCase().endsWith(".json") || !isInsideEvidence(root, file));
  if (bad.length) return `each file must be an absolute path to a .json file inside ${evidenceRoot(root)}; not ${bad.join(", ")}`;
  if (!cwdInProject(input)) return `it runs in ${input.cwd}, outside the project`;
  return null;
}

const auditForm = (shell) =>
  `\`node "${VISUAL_AUDIT_SCRIPT}" "<absolute path of an audit .json in your run folder>"... --json\`` +
  (shell === "Bash" ? " (in Bash with forward slashes, or each path in single quotes)" : "");

// logic-tester's file tools: its evidence run folder; with the human's Keep, new qa specs
// and the qa specs a logic-tester created for this architecture. Developers' files and
// specs stay read-only.
function checkLogicWrite(input) {
  const state = loadState(input.session_id);
  const architecture = approvedArchitecture(state);
  if (!architecture) deny("logic-tester writes only under an approved architecture, and this session has none.");
  const root = projectRoot(input);
  const target = input.tool_input?.file_path || input.tool_input?.notebook_path || "";
  const abs = path.resolve(cwd(input), String(target));
  const runDir = evidenceRunDir(root, architecture.id, input.agent_id || "main");
  if (isInsidePath(runDir, abs) && comparablePath(abs) !== comparablePath(runDir)) return;
  const decision = testFilesDecision(state, architecture.id);
  const rel = isInsidePath(root, abs) ? projectRel(root, abs) : null;
  if (decision?.keep && rel && QA_SPEC.test(rel)) {
    if (!existsSync(abs)) return;
    if (qaSpecRecord(input.session_id, rel)?.architectureId === architecture.id) return;
    deny(`${rel} already exists and no logic-tester created it, so it is read-only for the testers. Put your tests in a new *.qa.spec.ts file.`);
  }
  const why = decision ? "the human chose Evidence only" : `the human hasn't answered the \`${TEST_FILES_HEADER}\` question`;
  const where = decision?.keep
    ? `new src/**/*.qa.spec.ts files (the human chose Keep), the qa specs a logic-tester created, and files inside your evidence run folder ${runDir}`
    : `files inside your evidence run folder ${runDir} (${why}, so no test file stays in the repo)`;
  deny(`logic-tester may write only ${where}; blocked ${rel ?? abs}. The project's code and the developers' specs are read-only for the testers: report a problem as a finding.`);
}

// PreToolUse of testing-agent's and the testers' tools (browser tools: checks/browser.mjs).
export function checkTestingTools(ctx) {
  const { input, agent } = ctx;
  const tool = input.tool_name;
  const command = String(input.tool_input?.command ?? "");
  if (agent === TESTING_AGENT) {
    if (FILE_WRITE_TOOLS.has(tool)) deny(`testing-agent changes no file; ${tool} is not allowed. The testers test; findings become issues that developer-agent fixes.`);
    if (SHELL_TOOLS.has(tool) && !isCheckCommand(command) && !serveCommand(command) && !mentionsServe(command)) {
      deny(
        `testing-agent may not run "${command}". Its shell commands are the plain check commands (ng test, ng build, ng lint, npx tsc --noEmit, ` +
          "the project's build, test and lint scripts, git status and diff) and its test server (`npx ng serve --port <n>` in the background).",
      );
    }
    return;
  }
  if (!TESTER_SET.has(agent)) return;
  if (agent === LOGIC_TESTER) {
    if (FILE_WRITE_TOOLS.has(tool)) checkLogicWrite(input);
    if (SHELL_TOOLS.has(tool) && !isCheckCommand(command)) {
      deny(
        `logic-tester may not run "${command}". Its shell commands are the plain check commands, for example ` +
          "`npx ng test --watch=false --include src/app/cart.qa.spec.ts`; nothing chained.",
      );
    }
    return;
  }
  if (FILE_WRITE_TOOLS.has(tool)) deny(`${agent} changes no file; ${tool} is not allowed. Save screenshots and audits with the browser tools, inside your evidence run folder.`);
  if (!SHELL_TOOLS.has(tool)) return;
  if (agent === "visual-tester") {
    const problem = visualAuditProblem(input);
    if (problem) deny(`visual-tester may not run "${command}": ${problem}. Its only shell command is the audit, ${auditForm(tool)}.`);
    return;
  }
  deny(`${agent} runs no shell command; use your browser tools.`);
}

// Called last, after every other check passed: a tester's browser call that passed every
// browser rule (owner, allow list, the run holds the browser, URLs and files) and the read gate.
export function isAllowedBrowserCall(ctx) {
  const { input, agent } = ctx;
  const found = browserTool(input.tool_name);
  if (!found || !Object.hasOwn(BROWSER_TESTERS, agent)) return false;
  const server = BROWSER_SERVERS[found.server];
  return server.owner === agent && Object.hasOwn(server.tools, found.tool);
}

export function isAllowedVisualAudit(ctx) {
  const { input, agent } = ctx;
  return agent === "visual-tester" && SHELL_TOOLS.has(input.tool_name) && visualAuditProblem(input) === null;
}

// Called after every deny and ask check: logic-tester's Write of a qa spec that doesn't exist
// yet is recorded, so its later edits of that file are allowed.
export function recordQaSpecWrite(ctx) {
  const { input, agent } = ctx;
  if (agent !== LOGIC_TESTER || !FILE_WRITE_TOOLS.has(input.tool_name)) return;
  const state = loadState(input.session_id);
  const architecture = approvedArchitecture(state);
  if (!architecture || !testFilesDecision(state, architecture.id)?.keep) return;
  const root = projectRoot(input);
  const abs = path.resolve(cwd(input), String(input.tool_input?.file_path || input.tool_input?.notebook_path || ""));
  if (!isInsidePath(root, abs) || existsSync(abs)) return;
  const rel = projectRel(root, abs);
  if (QA_SPEC.test(rel)) recordQaSpec(input.session_id, { file: rel, run: String(input.agent_id || "main"), architectureId: architecture.id });
}

// ---------- dispatch ----------

// Problems with a verify dispatch's issues: each a fixed issue a tester reported.
function verifyProblems(input, issueIds, allowed = null) {
  const { issues, unreadable } = issueRecords(input.session_id);
  if (unreadable) return [unreadable];
  const problems = issueIds.length === 0 ? ["the Issues: line lists no issue"] : [];
  for (const id of issueIds) {
    const issue = issues.get(id);
    if (!issue) problems.push(`${id} is not an issue on record`);
    else if (!TESTER_SOURCES.has(issue.source)) problems.push(`${id} was reported by ${issue.source}; testing-agent re-tests only the testers' issues`);
    else if (issue.status !== "fixed") problems.push(`${id} is ${issue.status}; only fixed issues are re-tested`);
    else if (allowed && !allowed(issue)) problems.push(allowed.why(issue));
  }
  return problems;
}

// master-agent starts testing-agent (PreToolUse of Agent).
export function checkTestingDispatch(ctx, state) {
  const { input, agent: caller } = ctx;
  const args = input.tool_input || {};
  if (caller !== "master-agent") deny("testing-agent tests for master-agent; only master-agent may start it.");
  const dispatch = testingDispatch(args.prompt);
  if (dispatch.problem) deny(`testing-agent can't start: ${dispatch.problem}. ${MODES_HELP}`);

  const plan = state.verifiedPlan;
  const architecture = plan && state.architecture?.planId === plan.id ? state.architecture : null;
  let architectureId = null;
  if (dispatch.mode === "plan") {
    if (!plan) deny("a test plan needs a verified plan, and this session has none. Run plan-agent and get the human to confirm the plan first.");
    if (!architecture) deny("a test plan needs an architecture for the current plan (proposed or approved), and this session has none. Run architect-agent first.");
    architectureId = architecture.id;
  } else {
    const approved = approvedArchitecture(state);
    if (!approved) deny(`testing-agent's ${dispatch.mode} mode needs the approved architecture, built by developer-agent; the human hasn't approved this session's architecture yet.`);
    const notPassed = buildGatePassed(input, state, approved);
    if (notPassed) {
      deny(
        `testing-agent tests the built app, after the build gate passed, and ${notPassed}. ` +
          "Start it once developer-agent's COMPLETED report (of the build, or of the fix round) passed its end-of-task checks.",
      );
    }
    architectureId = approved.id;
    if (dispatch.mode === "run") {
      if (!testPlanFor(state, approved.id)) {
        deny(`no test plan is recorded for architecture ${approved.id}. Start testing-agent with \`Mode: plan\` first; it writes the plan from the acceptance criteria.`);
      }
      if (!testFilesDecision(state, approved.id)) {
        deny(
          `the human hasn't decided yet whether logic-tester's new test files stay in the repo for architecture ${approved.id}. ` +
            `Ask with AskUserQuestion: ${TEST_FILES_FORMAT}`,
        );
      }
    }
    if (dispatch.mode === "verify") {
      const problems = verifyProblems(input, dispatch.issueIds);
      if (problems.length > 0) deny(`testing-agent can't re-test these issues:${listLines(problems)}\nRead the records file's ## Issues section for the current statuses.`);
    }
  }
  // Recorded last, so a dispatch another check refuses is never pending.
  const waiting = recordTestingDispatch(input.session_id, {
    toolUseId: input.tool_use_id || shortId(JSON.stringify(args)),
    mode: dispatch.mode,
    architectureId,
    issueIds: dispatch.issueIds,
  });
  if (waiting) {
    const expires = new Date(Date.parse(waiting.at) + PENDING_TTL_MS).toISOString();
    deny(
      `another testing-agent dispatch (\`Mode: ${waiting.mode}\`, made at ${waiting.at}) is waiting for its run to start, and a new run ` +
        "can't tell two dispatches apart. Start testing-agent runs one at a time: start this one again after the first one's Agent call has returned. " +
        `If that Agent call never started testing-agent (it was refused or cancelled), its dispatch expires at ${expires}; start this one again after that.`,
    );
  }
}

// testing-agent starts a tester (PreToolUse of Agent, after the read gate).
export function checkTesterDispatch(ctx, state, target) {
  const { input, agent: caller } = ctx;
  const args = input.tool_input || {};
  if (caller !== TESTING_AGENT) deny(`${target} works under testing-agent; only testing-agent may start it.`);
  const run = testingRun(state, input.agent_id);
  if (!run) deny(`no testing-agent dispatch is on record for this run, so it starts no tester. Report BLOCKED; master-agent starts testing-agent again with its \`Mode:\` line.`);
  if (run.mode === "plan") deny(`this testing-agent run writes the test plan (\`Mode: plan\`) and starts no tester; testers run in \`Mode: run\` and \`Mode: verify\`.`);
  const architecture = approvedArchitecture(state);
  if (!architecture || architecture.id !== run.architectureId) {
    deny(`this run tests architecture ${run.architectureId}, and the approved architecture is now ${architecture?.id ?? "none"}. Report BLOCKED with this reason.`);
  }
  const dispatch = testerDispatch(args.prompt);
  if (dispatch.problem) deny(`${target} can't start: ${dispatch.problem}. ${TESTER_HELP}`);
  if (dispatch.mode !== run.mode) {
    deny(
      run.mode === "run"
        ? `this testing-agent run runs the test plan, so a tester's prompt starts with \`Scenarios: S-1, S-4\`, not \`Mode: verify\`.`
        : `this testing-agent run re-tests issues (${run.issueIds.join(", ")}), so a tester's prompt starts with \`Mode: verify\` and then \`Issues: ...\`.`,
    );
  }
  const problems = [];
  if (dispatch.mode === "run") {
    const plan = testPlanFor(state, architecture.id);
    if (dispatch.scenarioIds.length === 0) problems.push("the Scenarios: line lists no scenario");
    for (const id of dispatch.scenarioIds) {
      const scenario = plan?.scenarios.find((s) => s.id === id);
      if (!scenario) problems.push(`${id} is not a scenario of the test plan of architecture ${architecture.id}`);
      else if (KIND_ROLE[scenario.kind] !== target) problems.push(`${id} is a ${scenario.kind} scenario, so it is ${KIND_ROLE[scenario.kind]}'s, not ${target}'s`);
    }
  } else {
    const own = (issue) => run.issueIds.includes(issue.id) && issue.source === target;
    own.why = (issue) =>
      run.issueIds.includes(issue.id) ? `${issue.id} was reported by ${issue.source}, so ${issue.source} re-tests it, not ${target}` : `${issue.id} is not one of this run's issues (${run.issueIds.join(", ")})`;
    problems.push(...verifyProblems(input, dispatch.issueIds, own));
  }
  if (problems.length > 0) deny(`${target} can't start:${listLines(problems)}\n${TESTER_HELP} The test plan is in test-plan.md.`);

  // Reserved and recorded last, so a dispatch another check refuses holds no slot.
  const toolUseId = input.tool_use_id || shortId(JSON.stringify(args));
  if (target === LOGIC_TESTER) {
    const limit = parallelLimit();
    const slot = reserveLogicSlot(input.session_id, toolUseId, limit);
    if (!slot.ok) {
      deny(
        `${slot.active} logic-tester runs are already active or starting, and the limit is ${limit}. ` +
          "Wait for one to finish, then start the next. The limit is maxParallelDevelopers (see the README).",
      );
    }
  } else {
    checkBrowserTesterDispatch(ctx, target);
  }
  recordTesterDispatch(input.session_id, {
    toolUseId,
    role: target,
    mode: dispatch.mode,
    scenarioIds: dispatch.scenarioIds,
    issueIds: dispatch.issueIds,
    testingRun: String(input.agent_id),
  });
}

// ---------- runs ----------

// Tester runs active or starting: held browser and logic slots. testing-agent isn't checked
// at SubagentStop while any is: it is waiting for them.
export const testersActive = (sessionId) => heldBrowserSlots(sessionId).length + heldLogicSlots(sessionId).length > 0;

// SubagentStop of a tester whose report was let through (or handed back): its slot is free.
export function onTesterStop(ctx) {
  const { input, agent } = ctx;
  if (!input.agent_id) return;
  if (agent === LOGIC_TESTER) releaseLogicSlot(input.session_id, input.agent_id);
  else releaseBrowserSlot(input.session_id, input.agent_id);
}
