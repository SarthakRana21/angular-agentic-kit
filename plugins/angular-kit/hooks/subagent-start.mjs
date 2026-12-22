// SubagentStart hook: gives every subagent the integrity rules (rules/integrity.md),
// so they apply to all agents, not only the main session.
//
// angular-agentic-kit's build team is pointed at the approved documents the guardrail wrote
// from its own records, so nothing depends on an agent copying them correctly:
//   architect-agent        the verified plan and the rules
//   developer-agent        the plan, the approved architecture, the rules and the ticket board;
//                          in a fix round also issues.md and the batch's owners
//   typescript-developer   the plan, the approved architecture, the rules, its skill
//   ui-developer           (skills/<role>/SKILL.md) and its layer's tickets; in a fix round
//                          also issues.md
//   security-agent         the plan, the architecture (proposed or approved), the rules and its
//                          skill; in verify mode also the issues it re-checks
//                          (lib/security-review.mjs). A new run takes the dispatch master-agent
//                          made (its mode, architecture and issues), recorded by the guardrail,
//                          which lets one through only while no other is pending.
//
// plan-agent: a new run first takes a pending new-request dispatch, which drops the old plan
// work the human allowed to drop (lib/plan-runs.mjs applyPlanReset); then each start records
// whether the run is a re-plan (a plan-agent report is on record), and tells it which
// (lib/plan-runs.mjs startPlanRun). architect-agent: a new run started on a candidate plan
// the human was asked about at the dispatch makes that plan the verified plan, and every new
// run is stamped with the verified plan it starts on (lib/plan-runs.mjs startArchitectRun);
// the guardrail asked the human, so the start means they allowed it.
//
// developer-agent can only start after the guardrail let master-agent's dispatch
// through, which for a new architecture, and for every fix round, means the human
// approved it. So its start is where that approval is recorded, where the previous
// run's developer reports are cleared, and where a confirmed fix round begins: the
// batch's issues become fixing and issues.md is written, unless an issue file can't be
// read: then the batch stays pending and developer-agent is told why. Before that, the
// previous round ends and any issue still fixing outside a batch goes back to open
// (lib/workflow-state.mjs returnStrandedIssues). (Issues the human accepts
// unfixed are recorded by the guardrail from their answer, not here.) A new
// run that isn't a fix round ends any current batch. A developer's start is recorded
// too, so developer-agent isn't checked while it waits for developers that are still running.
//
// Claude Code fires SubagentStart again each time a background agent resumes (after a
// task notification, or a SendMessage), with the same agent_id. A resume gets the same
// context but changes no records: only a new agent_id is a new run.
//
// The documents themselves are too long for a start context (Claude Code would save
// it to a file and show a preview). So the build team gets a short index of hand-off
// files to read (lib/handoff.mjs), and the guardrail refuses their real work until
// they have read each one. Other agents get the integrity rules inline, as before.
//
// The testing team (testing-agent, logic-tester, e2e-tester, visual-tester): at each start
// the project's .angular-kit/.gitignore is created when missing, and the evidence folder
// (lib/evidence.mjs ensureIgnore), so no evidence is ever committed; each is told where its
// evidence goes. test-plan.md is written from the records for the current architecture.
//   testing-agent   a new run takes the dispatch master-agent made (its mode, architecture and
//                   issues; lib/testing.mjs); in verify mode the issues it re-tests are written to
//                   testing-issues-<run>.md. It reads the plan, the architecture, in run and
//                   verify mode the test plan (and the issues), its skill once it exists, the rules.
//                   In run and verify mode it is pointed to the records file, whose ## Testing
//                   section lists the issues this run's testers recorded (lib/records.mjs).
//   testers         a new logic-tester run takes a logic slot (lib/logic-slots.mjs), a browser
//                   tester its browser server's slot (lib/browser-slots.mjs), each reserved when
//                   the guardrail let the dispatch through. visual-tester gets copies of the page
//                   collector (lib/visual-audit-page.js) and the state probe
//                   (lib/visual-audit-states.js) in its run folder: Chrome DevTools reads an
//                   evaluate_script sourcePath only inside its workspace, the evidence folder.
//                   Each reads the plan, the architecture, the test plan, the issues the current
//                   testing-agent run re-tests, its skill once it exists, and the rules.

import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { BROWSER_TESTERS } from "../lib/browser-slots.mjs";
import { EVIDENCE_DIR, ensureIgnore, evidenceRoot, evidenceRunDir, isInsideEvidence, safeSegment } from "../lib/evidence.mjs";
import { handoffFiles, writeIssuesHandoff, writeRulesCopy } from "../lib/handoff.mjs";
import { integrityRules } from "../lib/integrity.mjs";
import { issueBatchText, ownerRole, readIssues, setIssueStatus, unreadableReason } from "../lib/issues.mjs";
import { recordsFile } from "../lib/records.mjs";
import { applyPlanReset, CONFIRM_FORMAT, NEW_REQUEST_LINE, openPlanQuestions, startArchitectRun, startPlanRun } from "../lib/plan-runs.mjs";
import { parallelLimit } from "../lib/settings.mjs";
import { claimLogicSlot } from "../lib/logic-slots.mjs";
import { claimSecurityDispatch, SECURITY_AGENT, writeSecurityIssues } from "../lib/security-review.mjs";
import {
  claimTestingDispatch,
  currentTestingRun,
  KIND_ROLE,
  testFilesDecision,
  testingIssuesFile,
  testPlanFile,
  testPlanFor,
  writeTestingIssues,
  writeTestPlanHandoff,
} from "../lib/testing.mjs";
import { COLLECTOR_PATH, STATES_PATH, STATES_WIDTHS } from "../lib/visual-audit.mjs";
import { skillFile } from "../lib/skills.mjs";
import { waves } from "../lib/tickets.mjs";
import {
  agentName,
  approvedArchitecture,
  claimDeveloperSlot,
  clearReports,
  completedFixRounds,
  currentFixBatch,
  DEVELOPERS,
  endFixBatch,
  fixRoundLabel,
  knownDeveloperRun,
  loadState,
  saveState,
  resetRunChecks,
  returnStrandedIssues,
  TESTERS,
  TESTING_AGENT,
  ticketStatuses,
} from "../lib/workflow-state.mjs";
import { onBrowserTesterStart } from "./checks/browser.mjs";
import { VISUAL_AUDIT_SCRIPT } from "./checks/testing.mjs";

const TESTING_TEAM = [TESTING_AGENT, ...TESTERS];
const TEAM = ["architect-agent", "developer-agent", ...DEVELOPERS, SECURITY_AGENT, ...TESTING_TEAM];
const COLLECTOR_NAME = "visual-audit-page.js";
const STATES_NAME = "visual-audit-states.js";

function readFirst(files) {
  const lines = files.filter(([, file]) => file).map(([what, file]) => `- ${what}: ${file}`);
  return (
    "# Read these files first\n\nRead each file below in full with the Read tool before anything else. " +
    "The guardrail refuses your work until you have.\n" +
    lines.join("\n")
  );
}

function workflowContext(input) {
  const agent = agentName(input.agent_type);
  const state = loadState(input.session_id);
  const sections = [];
  if (agent === "plan-agent" && input.agent_id) {
    const reset = state.planRun?.agentId === String(input.agent_id) ? null : applyPlanReset(input.session_id, state, input.agent_id, input.transcript_path);
    sections.push(planRunSection(startPlanRun(input.session_id, state, input.agent_id), reset));
    saveState(input.session_id, state);
  }
  if (agent === "architect-agent") {
    startArchitectRun(input.session_id, state, input.agent_id ?? null, input.transcript_path);
    saveState(input.session_id, state);
    if (!state.verifiedPlan) sections.push(NO_PLAN_SECTION);
  }
  const plan = state.verifiedPlan;
  const architecture = plan && state.architecture?.planId === plan.id ? state.architecture : null;

  // A resumed developer-agent keeps its agent_id; only a new one is a new run.
  const newLeadRun = !input.agent_id || state.developerAgentRun?.agentId !== input.agent_id;
  let notStarted = null;
  if (agent === "developer-agent" && architecture && newLeadRun) {
    state.approvedArchitectureId = architecture.id;
    state.developerAgentRun = { agentId: input.agent_id ?? null, at: new Date().toISOString(), architectureId: architecture.id };
    notStarted = startFixRound(input.session_id, state, architecture, input.agent_id ?? null);
    saveState(input.session_id, state);
    clearReports(input.session_id);
  }
  if (DEVELOPERS.includes(agent) && input.agent_id && !knownDeveloperRun(input.session_id, input.agent_id)) {
    claimDeveloperSlot(input.session_id, agent, input.agent_id);
  }
  const securityRun = agent === SECURITY_AGENT && input.agent_id ? startSecurityRun(input.session_id, state, input.agent_id) : null;
  resetRunChecks(input.session_id, input.agent_id, { keepBlocks: DEVELOPERS.includes(agent) });
  if (TESTING_TEAM.includes(agent)) return testingContext(input, agent, state);
  if (!TEAM.includes(agent)) return sections;

  const approved = architecture && state.approvedArchitectureId === architecture.id;
  const batch = currentFixBatch(state);
  const files = handoffFiles(input.session_id);
  const reads = [["approved plan", plan ? files.plan : null]];
  if (agent === SECURITY_AGENT) reads.push([approved ? "approved architecture" : "proposed architecture", architecture ? files.architecture : null]);
  else if (agent !== "architect-agent") reads.push(["approved architecture", approved ? files.architecture : null]);
  if (!["architect-agent", SECURITY_AGENT].includes(agent) && batch) reads.push([`issues to fix (${fixRoundLabel(batch.round)})`, files.issues]);
  if (securityRun?.issuesFile) reads.push(["issues to verify", securityRun.issuesFile]);
  if ([...DEVELOPERS, SECURITY_AGENT].includes(agent)) reads.push([`your skill (${agent})`, skillFile(agent)]);
  reads.push(["integrity rules", writeRulesCopy(input.session_id, integrityRules())]);
  sections.push(readFirst(reads));

  if (agent === SECURITY_AGENT) sections.push(securitySection(securityRun?.run ?? null));
  if (agent === "developer-agent" && approved) sections.push(ticketBoard(input.session_id, architecture));
  if (notStarted) sections.push(notStarted);
  if (agent === "developer-agent" && batch) sections.push(fixRoundSection(input.session_id, batch, architecture));
  if (DEVELOPERS.includes(agent) && approved) {
    const layer = agent === "typescript-developer" ? "logic" : "ui";
    const mine = (architecture.tickets || []).filter((t) => t.role === agent);
    const work = batch ? `the issues developer-agent gave you in its prompt (${fixRoundLabel(batch.round)})` : "the tickets developer-agent gave you in its prompt";
    sections.push(
      `# Your layer: ${layer}\n\nYou are ${agent}. Work only on ${work}. ` +
        `The guardrail lets your file tools write only files of ${layer} tickets:\n` +
        (mine.length ? mine.map((t) => `- ${t.id}: ${t.files.join(", ")}`).join("\n") : "- (none)"),
    );
  }
  return sections;
}

// architect-agent started with no verified plan: no approval was pending for the candidate
// plan, or none is on record.
const NO_PLAN_SECTION =
  "# No verified plan\n\nThis session has no verified plan, so there is nothing to design from: the human's approval of the draft plan " +
  "wasn't on record when you started (it expired, or the plan changed after it was asked). Design nothing; report NEEDS_PLAN_REVISION, " +
  "saying master-agent must start architect-agent again so the human is asked about the plan.";

// Whether this plan-agent run is the session's first plan or a re-plan, and what that means
// for its report (hooks/checks/reports/plan.mjs). reset: what became of a new-request
// dispatch (lib/plan-runs.mjs applyPlanReset), or null.
function planRunSection(run, reset) {
  const notReset =
    reset && !reset.applied
      ? `master-agent started you on a new request (\`${NEW_REQUEST_LINE}\`), but the session's plan work changed after the human allowed dropping it, ` +
        "so it was kept, and this run is a re-plan of it. Say so first in summary_for_master. "
      : "";
  if (!run.previous) {
    return (
      "# Plan run\n\n" +
      (reset?.applied ? "master-agent started you on a new request: the session's old plan work was dropped, as the human allowed. " : "") +
      "This is the session's first plan. Return VERIFIED_PLAN only after the human confirmed it through your own AskUserQuestion, asked last: " +
      `${CONFIRM_FORMAT}. The guardrail accepts intent_confirmed_by_human: true only when the run's last answered question is that one, answered ` +
      "`Confirm Plan`, and its ids are exactly your plan's criterion ids. Otherwise return DRAFT_PLAN. Leave changes_from_previous out."
    );
  }
  const questions = openPlanQuestions({ lastPlanReport: run.previous });
  const compared = run.previousParts
    ? `The guardrail compares your plan with the fact-checked plan ${run.previousParts.id}: changes_from_previous must name every acceptance criterion, ` +
      "constraint, angular_context key and security_relevance that differs from it, and none that doesn't; leave it empty if nothing differs. "
    : "";
  return (
    `# Plan run\n\n${notReset}This run is a re-plan: plan-agent's ${run.previous.status} ${run.previous.id} (${run.previous.at}) is on record. ` +
    "Return DRAFT_PLAN with intent_confirmed_by_human: false; the guardrail refuses a VERIFIED_PLAN from a re-plan. " +
    "List every part that changed in changes_from_previous, with caused_by and knock_on. " +
    compared +
    "A question you ask the human yourself in this run gets a new Q-id as its AskUserQuestion header, so a change can name it in caused_by. " +
    (questions.length
      ? `Its questions were ${questions.join(", ")}; master-agent's prompt has the human's answers under "Human answers".`
      : "Its prompt from master-agent says why it is re-planned (Human notes).")
  );
}

// The testing team's start: the evidence folder and its .gitignore, the run's dispatch or
// slot, the hand-off files to read, what the run is for, and where its evidence goes.
// Returns start-context sections. Saves the state.
function testingContext(input, agent, state) {
  const sessionId = input.session_id;
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  let evidenceReady = true;
  try {
    ensureIgnore(root);
  } catch (error) {
    evidenceReady = false;
    console.error(`angular-agentic-kit subagent-start: ${error.message}`);
  }
  const run = agent === TESTING_AGENT && input.agent_id ? startTestingRun(sessionId, state, input.agent_id) : null;
  writeTestPlanHandoff(sessionId, state);
  const sections = [];
  if (Object.hasOwn(BROWSER_TESTERS, agent)) {
    const busy = onBrowserTesterStart(input, agent);
    if (busy) sections.push(busy);
  }
  if (agent === "logic-tester" && input.agent_id) claimLogicSlot(sessionId, input.agent_id);
  const architecture = approvedArchitecture(state);
  const runDir = architecture && input.agent_id ? evidenceRunDir(root, architecture.id, input.agent_id) : null;
  const scripts = agent === "visual-tester" && runDir && evidenceReady ? copyScripts(root, runDir) : null;

  const lead = agent === TESTING_AGENT ? run : currentTestingRun(state);
  const plan = state.verifiedPlan;
  const current = plan && state.architecture?.planId === plan.id ? state.architecture : null;
  const files = handoffFiles(sessionId);
  const reads = [
    ["approved plan", plan ? files.plan : null],
    [architecture ? "approved architecture" : "proposed architecture", current ? files.architecture : null],
  ];
  if (agent !== TESTING_AGENT || (lead && lead.mode !== "plan")) reads.push(["test plan", testPlanFile(sessionId)]);
  if (lead?.mode === "verify") reads.push(["issues to re-test", testingIssuesFile(sessionId, lead.agentId)]);
  if (existsSync(skillFile(agent))) reads.push([`your skill (${agent})`, skillFile(agent)]);
  reads.push(["integrity rules", writeRulesCopy(sessionId, integrityRules())]);
  sections.unshift(readFirst(reads));
  sections.push(agent === TESTING_AGENT ? testingSection(sessionId, run, state) : testerSection(agent, lead, state, root, runDir, scripts));

  const folder =
    agent === TESTING_AGENT
      ? `Each tester saves its files in its own folder below it, ${path.join(evidenceRoot(root), "<feature>", "<run>")}.`
      : runDir
        ? `Save this run's files in ${runDir} (feature: approved architecture ${architecture.id}; run: your agent id).`
        : "No architecture is approved yet, so this run has no evidence folder of its own; save nothing until one is.";
  sections.push(
    `# Evidence\n\nScreenshots and audit files go in the evidence folder ${evidenceRoot(root)}, which git ignores. ${folder} ` +
      "Name each screenshot AC-<n>_<step>.png, for example AC-2_after-submit.png, and each visual audit file " +
      "<S-n or ISS-n>_visual-<width>.json, for example S-3_visual-375.json (S-3_<state>_visual-375.json for a second state of the scenario); " +
      "visual-tester's states files <S-n or ISS-n>_states-<width>.json, its hover files <S-n or ISS-n>_hover-<width>.json with a screenshot per element " +
      "<S-n or ISS-n>_hover-<width>.e<order>.png, and its interaction screenshots " +
      "<S-n>_<group>-hover-<width>.png, -focus- and -active-. " +
      "Give the browser tools absolute paths: the guardrail refuses any file they would write outside the evidence folder." +
      (runDir && agent !== TESTING_AGENT
        ? ` In your report, give each evidence file relative to the project root: ${EVIDENCE_DIR}/${safeSegment(architecture.id)}/${safeSegment(input.agent_id)}/<file>.`
        : ""),
  );
  return sections;
}

// Copies of the page collector and the state probe in visual-tester's run folder, for
// evaluate_script's sourcePath. Returns { collector, states }, or null when either couldn't be
// written.
function copyScripts(root, runDir) {
  const copies = {};
  for (const [key, source, name] of [["collector", COLLECTOR_PATH, COLLECTOR_NAME], ["states", STATES_PATH, STATES_NAME]]) {
    const target = path.join(runDir, name);
    if (!isInsideEvidence(root, target)) return null;
    try {
      mkdirSync(runDir, { recursive: true });
      copyFileSync(source, target);
      copies[key] = target;
    } catch (error) {
      console.error(`angular-agentic-kit subagent-start: ${name} couldn't be copied to ${target}: ${error.message}`);
      return null;
    }
  }
  return copies;
}

// Called at every start of testing-agent. A new run takes the pending dispatch
// (lib/testing.mjs claimTestingDispatch); a resume keeps its own. For a verify run the issues
// it re-tests are written to its hand-off file from the records, each time. Saves the state.
function startTestingRun(sessionId, state, agentId) {
  const run = claimTestingDispatch(sessionId, state, agentId);
  saveState(sessionId, state);
  if (run?.mode === "verify") {
    const { issues } = readIssues(sessionId);
    const listed = issues.filter((i) => (run.issueIds || []).includes(i.id));
    const architecture = state.architecture?.id === run.architectureId ? state.architecture : null;
    writeTestingIssues(sessionId, agentId, issueBatchText(listed, architecture).replace(/^# Issues to fix/, "# Issues to re-test"));
  }
  return run;
}

const describeDecision = (decision) =>
  !decision
    ? "not decided yet"
    : decision.keep
      ? "Keep: logic-tester's new src/**/*.qa.spec.ts files stay in the repo"
      : "Evidence only: logic-tester's tests and output stay in its evidence folder";

// What master-agent started this testing-agent run for, from the guardrail's records.
function testingSection(sessionId, run, state) {
  if (!run) {
    return (
      "# Testing\n\nNo testing-agent dispatch is on record for this run, so the guardrail can't check or record its work. " +
      "Do no testing; report BLOCKED, saying master-agent must start testing-agent with its `Mode:` line."
    );
  }
  const acIds = state.verifiedPlan?.acIds || [];
  const rules =
    "You change no file. Your shell commands are the plain check commands and the test server " +
    "(`npx ng serve --port <n>`, run in the background; stop it with TaskStop when the testers are done).";
  if (run.mode === "plan") {
    return (
      `# Testing\n\nmaster-agent started you with \`Mode: plan\`: write the test plan of architecture ${run.architectureId} from the plan's ` +
      `acceptance criteria (${acIds.join(", ") || "none on record"}). Start no tester. Each scenario has an id S-<n>, the criteria it covers, ` +
      "a kind (logic: unit and component specs, run by logic-tester; e2e: the app driven like a user in Playwright, by e2e-tester; " +
      "visual: the rendered page measured in Chrome DevTools, by visual-tester), a title, steps and the expected result; every criterion needs at least one. " +
      `Your report's mode must be plan. ${rules}`
    );
  }
  const decision = testFilesDecision(state, run.architectureId);
  const limit = parallelLimit();
  const how =
    run.mode === "run"
      ? `run the test plan of architecture ${run.architectureId} (test-plan.md). Start each tester with \`Scenarios: S-1, S-4\` on the first line of its prompt, ` +
        `only scenarios of its kind (${Object.entries(KIND_ROLE).map(([kind, role]) => `${kind}: ${role}`).join(", ")}). ` +
        "Your report gives each acceptance criterion's result with its scenarios and the issues behind a failure, and carries every tester report verbatim."
      : `re-test the fixed issues ${(run.issueIds || []).join(", ")}. Start each issue's tester (the role that reported it) with \`Mode: verify\` ` +
        "on the first line of its prompt and `Issues: ISS-3` on the second. Your report lists each issue as verified or reopened, as its tester recorded it, " +
        "and carries every tester report verbatim.";
  const records =
    `The records file ${recordsFile(sessionId)} lists, under ## Testing, "This run's issues": each issue your testers' findings became ` +
    "(id, scenario, check, severity, blocking, AC). Read it with the Read tool after your testers report; it is rewritten on every Read.";
  return (
    `# Testing\n\nmaster-agent started you with \`Mode: ${run.mode}\`: ${how} At most ${limit} logic-tester runs at once, ` +
    `one e2e-tester and one visual-tester. Test files (the human's decision): ${describeDecision(decision)}. Your report's mode must be ${run.mode}. ${rules}\n\n${records}`
  );
}

// What this tester run is for, and what it may do.
function testerSection(agent, lead, state, root, runDir, scripts) {
  if (!lead || lead.mode === "plan") {
    return (
      `# Your run\n\nNo testing-agent run in run or verify mode is on record, so this ${agent} run can't be matched to a dispatch. ` +
      "Do no testing; report BLOCKED with this reason."
    );
  }
  const work =
    lead.mode === "run"
      ? "Your scenarios are on the first line of your prompt (`Scenarios: S-1, S-4`); test-plan.md describes them. " +
        "Your report's scenarios must be exactly those, each pass, fail or blocked, and every failure needs a finding that names its scenario."
      : "You re-test the issues on the second line of your prompt (`Issues: ISS-3`); the issues file describes them. " +
        "Your report's verified entries must be exactly those, each verified or reopened, with evidence.";
  const lines = [`# Your run\n\nYou are ${agent}, started by testing-agent run ${lead.agentId} (\`Mode: ${lead.mode}\`). ${work}`];
  if (agent === "logic-tester") {
    const decision = testFilesDecision(state, lead.architectureId);
    lines.push(
      `Test files (the human's decision): ${describeDecision(decision)}. ` +
        (decision?.keep
          ? "You may write new src/**/*.qa.spec.ts files (and edit those a logic-tester created) and files in your run folder; "
          : "You may write only files in your run folder; ") +
        "the project's code and the developers' specs are read-only for you. Run your specs with a plain check command, " +
        "for example `npx ng test --watch=false --include src/app/cart.qa.spec.ts`. Mutation checks work on copies in your run folder, never on src.",
    );
  }
  if (agent === "e2e-tester") {
    lines.push("You use the Playwright browser tools on the app testing-agent serves on localhost; you change no file and run no shell command.");
  }
  if (agent === "visual-tester") {
    lines.push(
      "You use the Chrome DevTools browser tools on the app testing-agent serves on localhost; you change no file. " +
        (scripts
          ? `The page collector is copied to ${scripts.collector}: run evaluate_script with sourcePath ${scripts.collector} and filePath ` +
            `${path.join(runDir, "<S-n or ISS-n>_visual-<width>.json")} at each viewport, 375, 768 and 1280 wide (for example S-3_visual-375.json; ` +
            "in verify mode the issue id, ISS-3_visual-375.json). " +
            `The state probe is copied to ${scripts.states}: at ${STATES_WIDTHS.join(", ")} px, press_key Tab once, then run evaluate_script with sourcePath ` +
            `${scripts.states}, no args, and filePath ${path.join(runDir, "<S-n or ISS-n>_states-<width>.json")} (again, without reloading, while its batch.next isn't null). ` +
            "Then at each of those widths, for every element the states files of that width list, three calls: MCP hover with the element's uid (a hidden control's stand-in, " +
            `or the revealer first, then the element), evaluate_script with sourcePath ${scripts.states}, that uid in args and filePath ` +
            `${path.join(runDir, "<S-n or ISS-n>_hover-<width>.json")}, then take_screenshot of the same uid with filePath ${path.join(runDir, "<S-n or ISS-n>_hover-<width>.e<order>.png")}. ` +
            "evaluate_script runs only these two copies; the guardrail keeps the hover, record, screenshot order and accepts only files these calls wrote. "
          : "The page collector and the state probe couldn't be copied into a run folder of yours, so you can't run the audit; report BLOCKED with this reason. ") +
        `Your only shell command is the analysis: node "${VISUAL_AUDIT_SCRIPT}" "<audit .json>"... --json, with absolute paths. ` +
        "Your report's audits name each page state's audit, states and hover files; the hook analyses them itself, and every failing check (and every warning of suggested " +
        "severity high) needs a finding with its check id or a dismissal with the reason. Text below 1.5:1 while hovered or focused is critical and can't be dismissed, " +
        "and so is a hover screenshot with no visible text or icon. " +
        "In a run, every interactive group of the states files needs an interactions entry: one member hovered, Tab-focused and clicked, with a screenshot of each.",
    );
  }
  return lines.join("\n\n");
}

// Called at the start of a new developer-agent run. A fix round the human confirmed
// (pendingFixBatch, recorded when the guardrail asked) begins: its issues become fixing,
// and issues.md is written from the records. Any batch still current ends first, and a
// run that isn't a fix round leaves none. Changes `state`. While an issue file can't be
// read the round doesn't begin: the confirmed batch stays pending, and the returned
// start-context section tells developer-agent why. Returns null otherwise.
function startFixRound(sessionId, state, architecture, leadRunId) {
  const by = String(leadRunId ?? "developer-agent");
  const pending = state.pendingFixBatch;
  endFixBatch(sessionId, state, { by, why: "a new developer-agent run started" });
  // With the last round ended no batch is active, so an issue still fixing has no round
  // to finish it (its file couldn't be read when its round ended): it goes back to open
  // before the batch's statuses are checked below. returnStrandedIssues reads the saved
  // state, so the ended batch is saved first.
  saveState(sessionId, state);
  for (const { id, error } of returnStrandedIssues(sessionId, { by }).failed) {
    console.error(`angular-agentic-kit subagent-start: ${id} is fixing with no fix round and couldn't be returned to open: ${error}`);
  }
  state.pendingFixBatch = null;
  if (!pending || pending.architectureId !== architecture.id) {
    writeIssuesHandoff(sessionId, null);
    return null;
  }
  const round = completedFixRounds(state, architecture.id) + 1;
  const { issues, unreadable } = readIssues(sessionId);
  const cantRead = unreadableReason(unreadable);
  if (cantRead) {
    state.pendingFixBatch = pending;
    writeIssuesHandoff(sessionId, null);
    console.error(`angular-agentic-kit subagent-start: fix round ${round} not started: ${cantRead}`);
    return (
      `# Fix round ${round} not started\n\nThe human confirmed ${fixRoundLabel(round)} (${(pending.issueIds || []).join(", ")}), ` +
      `but it wasn't started: ${cantRead}. No issue is being fixed in this run. ` +
      "Start no developer; report BLOCKED with this reason under blockers, so master-agent can have the files fixed or removed and start the round again."
    );
  }
  // The statuses were checked when the guardrail asked; an issue another run moved
  // since then (the human may have accepted it meanwhile) is left out rather than forced through.
  const statuses = new Map(issues.map((i) => [i.id, i.status]));
  const movable = (id) => ["open", "reopened"].includes(statuses.get(id));
  const issueIds = (pending.issueIds || []).filter(movable);
  const dropped = (pending.issueIds || []).filter((id) => !movable(id));
  if (dropped.length) console.error(`angular-agentic-kit subagent-start: left out of fix round ${round}, no longer open or reopened: ${dropped.join(", ")}`);
  // The batch is saved before its issues become fixing, so another hook's
  // returnStrandedIssues never sees one of them fixing without its batch.
  state.fixBatch = {
    round,
    issueIds,
    leadRunId,
    architectureId: architecture.id,
    toolUseId: pending.toolUseId ?? null,
    at: new Date().toISOString(),
  };
  saveState(sessionId, state);
  // issues.md is written from the records as each issue's move to fixing left it. An
  // issue whose move fails stays as it was and leaves the batch, like the dropped ones.
  const batchIssues = [];
  for (const id of issueIds) {
    try {
      batchIssues.push(setIssueStatus(sessionId, id, "fixing", { by, note: `fix round ${round}` }));
    } catch (error) {
      console.error(`angular-agentic-kit subagent-start: ${id} left out of fix round ${round}: ${error.message}`);
    }
  }
  state.fixBatch.issueIds = batchIssues.map((i) => i.id);
  writeIssuesHandoff(sessionId, issueBatchText(batchIssues, architecture));
  return null;
}

// Called at every start of security-agent. A new run takes the pending dispatch
// (lib/security-review.mjs claimSecurityDispatch); a resume keeps its own. For a verify run
// the issues it re-checks are written to its hand-off file from the records, each time, so
// a resume reads them as they are now. Returns { run, issuesFile }; run is null when no
// dispatch was pending. Saves the state.
function startSecurityRun(sessionId, state, agentId) {
  const run = claimSecurityDispatch(sessionId, state, agentId);
  saveState(sessionId, state);
  if (run?.mode !== "verify") return { run, issuesFile: null };
  const { issues } = readIssues(sessionId);
  const listed = issues.filter((i) => (run.issueIds || []).includes(i.id));
  const architecture = state.architecture?.id === run.architectureId ? state.architecture : null;
  const text = issueBatchText(listed, architecture).replace(/^# Issues to fix/, "# Security issues to verify");
  return { run, issuesFile: writeSecurityIssues(sessionId, agentId, text) };
}

const MODE_WORK = {
  threat: (run) => `threat review of architecture ${run.architectureId}, before the human approves it`,
  code: (run) => `review of the built change of architecture ${run.architectureId}, with a dependency audit`,
  verify: (run) => `re-check of the fixed security issues ${(run.issueIds || []).join(", ")}`,
};

// What master-agent started this security-agent run for, from the guardrail's records.
function securitySection(run) {
  if (!run) {
    return (
      "# Security review\n\nNo security-agent dispatch is on record for this run, so the guardrail can't check or record its review. " +
      "Do no review; report BLOCKED, saying master-agent must start security-agent with its `Mode:` line."
    );
  }
  return (
    `# Security review\n\nmaster-agent started you with \`Mode: ${run.mode}\`: a ${MODE_WORK[run.mode](run)}. Your report's mode must be ${run.mode}. ` +
    "Your only shell command is a dependency audit; you change no file."
  );
}

// The batch developer-agent fixes in this round, with each issue's owner by the
// architecture's file ownership. While an issue file can't be read no owner is given,
// and the guardrail refuses developers' Issues: dispatches.
function fixRoundSection(sessionId, batch, architecture) {
  const { issues: records, unreadable } = readIssues(sessionId);
  const cantRead = unreadableReason(unreadable);
  if (cantRead) {
    return (
      `# Fix round ${batch.round}\n\nThis is ${fixRoundLabel(batch.round)}, for these issues: ${batch.issueIds.join(", ")}. ` +
      `Their owners can't be given: ${cantRead}. ` +
      "Until every issue file can be read the guardrail refuses to give developers issues, so start no developer; report BLOCKED with this reason under blockers."
    );
  }
  const issues = new Map(records.map((i) => [i.id, i]));
  const lines = batch.issueIds.map((id) => {
    const owner = issues.has(id) ? ownerRole(issues.get(id), architecture) : null;
    return `- ${id}: ${owner || "unassigned (decide from the architecture's file ownership, or report BLOCKED)"}`;
  });
  return (
    `# Fix round ${batch.round}\n\nThis is ${fixRoundLabel(batch.round)}. The tickets are done; fix only this batch of issues, ` +
    "as issues.md describes them. Give each developer its issue ids on the first line of its prompt (`Issues: ISS-2, ISS-5`). " +
    `Owners, by the architecture's file ownership:\n${lines.join("\n")}`
  );
}

// Where the build stands, so a re-run of developer-agent resumes instead of starting over.
function ticketBoard(sessionId, architecture) {
  const statuses = ticketStatuses(sessionId, architecture.id);
  const tickets = architecture.tickets || [];
  const done = tickets.filter((t) => statuses[t.id]?.status === "done").map((t) => t.id);
  const lines = tickets.map((t) => `- ${t.id} (${t.layer}): ${statuses[t.id]?.status || "todo"}`);
  const plan = waves(tickets, done).map((ids, i) => `- wave ${i + 1}: ${ids.join(", ")}`);
  return (
    `# Ticket board (from the hook's records)\n\n${lines.join("\n")}\n\n` +
    `Remaining waves, by dependencies:\n${plan.length ? plan.join("\n") : "- none: every ticket is done"}\n\n` +
    `At most ${parallelLimit()} developer runs per layer may be active at once.`
  );
}

// Input that isn't Claude Code's (not JSON, or JSON that isn't an object with a string
// agent_type when set) counts as no input: the integrity rules are still added.
let input = {};
try {
  const parsed = JSON.parse(readFileSync(0, "utf8"));
  const isObject = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  if (isObject && (parsed.agent_type == null || typeof parsed.agent_type === "string")) input = parsed;
} catch {
  // Not JSON: no input.
}

let sections = [];
try {
  sections = workflowContext(input);
} catch (error) {
  console.error(`angular-agentic-kit subagent-start error: ${error.message}`);
}

const agent = agentName(input.agent_type);
process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "SubagentStart",
      additionalContext: [...(TEAM.includes(agent) ? [] : [integrityRules()]), ...sections].join("\n\n"),
    },
  }),
);
