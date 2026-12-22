// Tests for fix rounds, through the hook scripts: master-agent's `Issues:` dispatch of
// developer-agent and the human's confirmation, the batch becoming current when
// developer-agent starts, issues.md and the read gate, developers' `Issues:` dispatches
// and reports, developer-agent's COMPLETED in a fix round, the end of a round and the
// records file's sections. A dispatch's `Accepted:` line is denied; issues the human
// accepts are recorded from an "Accept ISS" question (tests/accept-issues.test.mjs).
// Issues are seeded with lib/issues.mjs recordFindings, as the testers' reports will be.
// Run: node --test tests/fix-round.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const SCRIPT = path.resolve("plugins/angular-kit/hooks/guardrails.mjs");
const START = path.resolve("plugins/angular-kit/hooks/subagent-start.mjs");
const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-fix-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;
const lib = (file) => import(pathToFileURL(path.resolve("plugins/angular-kit/lib", file)).href);
const { EVIDENCE_DIR, issueBatchText, loadIssues, recordFindings, setIssueStatus, validateFinding } = await lib("issues.mjs");
const { loadState } = await lib("workflow-state.mjs");

// The plan's evidence quotes package.json line 4, so the build script comes after it.
const PROJECT = mkdtempSync(path.join(tmpdir(), "angular-kit-fix-project-"));
const writePackage = (build) =>
  writeFileSync(
    path.join(PROJECT, "package.json"),
    '{\n  "name": "fixture",\n  "dependencies": {\n    "@angular/core": "^19.2.0"\n  },\n' +
      `  "scripts": {\n    "build": ${JSON.stringify(build)}\n  }\n}\n`,
  );
const PASSING = 'node -e "process.exit(0)"';
const FAILING = "node -e \"console.error('NG0001 broken'); process.exit(1)\"";
const EVIDENCE = `${EVIDENCE_DIR}/run-1/test-output.txt`;
for (const [file, content] of Object.entries({
  "src/app/app.ts": "export class App {}\n",
  "src/app/foo.ts": "export class Foo {}\n",
  "package-lock.json": "{}\n",
  [EVIDENCE]: "1 failing\n",
})) {
  mkdirSync(path.dirname(path.join(PROJECT, file)), { recursive: true });
  writeFileSync(path.join(PROJECT, file), content);
}
writePackage(PASSING);
const git = (...args) => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "core.autocrlf=false", ...args], { cwd: PROJECT });
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");

const MASTER = "angular-agentic-kit:master-agent";
const PLAN = "angular-agentic-kit:plan-agent";
const ARCHITECT = "angular-agentic-kit:architect-agent";
const DEV_AGENT = "angular-agentic-kit:developer-agent:developer-agent";
const TS_DEV = "angular-agentic-kit:developer-agent:typescript-developer";
const UI_DEV = "angular-agentic-kit:developer-agent:ui-developer";
const LEAD = "lead-run";

function runScript(script, input) {
  const result = spawnSync(process.execPath, [script], {
    input: JSON.stringify({ cwd: PROJECT, ...input }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PROJECT_DIR: PROJECT },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim() ? JSON.parse(result.stdout) : null;
}
const run = (input) => runScript(SCRIPT, input);
const pre = (session, agent, agentId, tool_name, tool_input, tool_use_id) =>
  run({ session_id: session, hook_event_name: "PreToolUse", agent_type: agent, agent_id: agentId, tool_name, tool_input, tool_use_id });
const stop = (session, agent, agentId, message) =>
  run({ session_id: session, hook_event_name: "SubagentStop", agent_type: agent, agent_id: agentId, last_assistant_message: message, stop_hook_active: true });
// plan-agent's run ends with the `Confirm plan` AskUserQuestion, listing every criterion id
// of its plan, and the human answers Confirm Plan, so its VERIFIED_PLAN may say
// intent_confirmed_by_human: true; then the report arrives.
const stopPlan = (session, agentId, message) => {
  const acIds = [...message.matchAll(/^\s*-\s*id:\s*["']?(AC-\d+)/gm)].map((m) => m[1]);
  const question = {
    question: `Is this the plan?\nAcceptance criteria: ${acIds.join(", ")}`,
    header: "Confirm plan",
    multiSelect: false,
    options: [{ label: "Confirm Plan" }, { label: "Request Adjustments" }],
  };
  run({
    session_id: session,
    hook_event_name: "PostToolUse",
    agent_type: PLAN,
    agent_id: agentId,
    tool_name: "AskUserQuestion",
    tool_input: { questions: [question] },
    tool_response: { questions: [question], answers: { [question.question]: "Confirm Plan" } },
  });
  return stop(session, PLAN, agentId, message);
};
const handback = (session, agent, agentId, message) => pre(session, agent, agentId, "SubagentHandback", { message });
const start = (session, agent, agentId) =>
  runScript(START, { session_id: session, hook_event_name: "SubagentStart", agent_type: agent, agent_id: agentId }).hookSpecificOutput.additionalContext;
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? out?.decision ?? "none";
const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? out?.reason ?? "";

let sessionCounter = 0;
const newSession = () => `fix-${process.pid}-${++sessionCounter}`;

const PLAN_REPORT =
  "Plan...\n```yaml\nstatus: VERIFIED_PLAN\nintent_confirmed_by_human: true\n" +
  'angular_context:\n  version: "19.2.0"\n' +
  "evidence:\n  - claim: \"Angular 19.2\"\n    source: \"package.json:4\"\n    quote: '\"@angular/core\": \"^19.2.0\"'\n" +
  'acceptance_criteria:\n  - id: AC-1\n    description: "the store holds the items"\n    verify: "unit test"\n' +
  '  - id: AC-2\n    description: "the app shows the items"\n    verify: "browser"\n' +
  "constraints: []\n```";

// T-1 (logic) owns src/app/foo.ts, T-2 (ui) owns src/app/app.ts.
const T1 = { id: "T-1", layer: "logic", covers: "AC-1", modify: "[]", create: '["src/app/foo.ts"]' };
const T2 = { id: "T-2", layer: "ui", covers: "AC-2", modify: '["src/app/app.ts"]', create: "[]" };
const ticketYaml = (t) =>
  `  - id: ${t.id}\n    title: "ticket ${t.id}"\n    layer: ${t.layer}\n    depends_on: []\n` +
  `    covers: ["${t.covers}"]\n    implements: []\n    uses: []\n` +
  `    modify_files: ${t.modify}\n    create_files: ${t.create}\n    acceptance:\n      - "it works"\n`;
const ARCHITECTURE_REPORT =
  "Architecture...\n```yaml\nstatus: ARCHITECTURE_PROPOSED\nsummary_for_master: \"foo store and app view\"\n" +
  'angular_context:\n  version: "19.2.0"\n' +
  "evidence:\n  - claim: \"Angular 19.2\"\n    source: \"package.json:4\"\n    quote: '\"@angular/core\": \"^19.2.0\"'\n" +
  "design: |\n  A store and a view.\n" +
  'shared_contract:\n  state:\n    - name: "Foo"\n      file: "src/app/foo.ts"\n      members:\n        - signature: "readonly items: Signal<readonly string[]>"\n' +
  `tickets:\n${ticketYaml(T1)}${ticketYaml(T2)}open_questions: []\n` +
  "```";

const handoff = (s, name) => path.join(DATA, "handoff", s, name);
const SKILL = (role) => path.resolve("plugins/angular-kit/skills", role, "SKILL.md");
const readFiles = (s, agent, agentId, files) => {
  for (const file of files) assert.equal(decision(pre(s, agent, agentId, "Read", { file_path: file })), "allow", `${agentId} reads ${file}`);
};
const readAll = (s, agent, agentId, extra = []) => readFiles(s, agent, agentId, [handoff(s, "plan.md"), ...extra, handoff(s, "integrity-rules.md")]);
const LEAD_READS = (s) => [handoff(s, "architecture.md"), handoff(s, "issues.md")];
const DEV_READS = (s, role) => [handoff(s, "architecture.md"), handoff(s, "issues.md"), SKILL(role)];

// A session whose architecture the human approved; developer-agent (LEAD) built it.
function approvedSession() {
  const s = newSession();
  assert.equal(stopPlan(s, "plan-run", PLAN_REPORT), null, "the plan checks out");
  start(s, ARCHITECT, "architect-run");
  readAll(s, ARCHITECT, "architect-run");
  assert.equal(stop(s, ARCHITECT, "architect-run", ARCHITECTURE_REPORT), null, "the architecture checks out");
  start(s, DEV_AGENT, LEAD);
  return s;
}

// Findings as the testers report them; each is checked as the guardrail will check it.
const FINDINGS = {
  storeTotal: {
    title: "Store total ignores quantity", severity: "high", category: "logic", ac: "AC-1", ticket: "T-1",
    files: ["src/app/foo.ts"], location: "src/app/foo.ts:1", steps: ["Add two items", "Read the total"],
    expected: "The total counts both", actual: "The total counts one", evidence: [EVIDENCE],
  },
  titleAlign: {
    title: "Title is misaligned", severity: "low", category: "visual", ticket: "T-2",
    files: ["src/app/app.ts"], expected: "Centred", actual: "Left-aligned", evidence: [EVIDENCE],
  },
  listLabel: {
    title: "Item list has no label", severity: "medium", category: "accessibility",
    files: ["src/app/foo.ts", "src/app/app.ts"], expected: "The list is labelled", actual: "No label", evidence: [EVIDENCE],
  },
  viewCrash: {
    title: "View crashes on an empty list", severity: "high", category: "functional", ac: "AC-2", ticket: "T-2",
    files: ["src/app/app.ts"], expected: "An empty state", actual: "An error", evidence: [EVIDENCE],
  },
};
// Records the named findings as ISS-1, ISS-2, ... in order.
function seed(s, names) {
  const findings = names.map((name) => FINDINGS[name]);
  for (const finding of findings) {
    assert.deepEqual(validateFinding(finding, { root: PROJECT, source: "e2e-tester", acIds: ["AC-1", "AC-2"], ticketIds: ["T-1", "T-2"] }), []);
  }
  return recordFindings(s, { source: "e2e-tester", runId: "tester-run", architectureId: loadState(s).architecture.id, findings }).created.map((i) => i.id);
}
const statusOf = (s) => Object.fromEntries(loadIssues(s).map((i) => [i.id, i.status]));
const issue = (s, id) => loadIssues(s).find((i) => i.id === id);

const prompt = (issues, accepted) => `Issues: ${issues}\n${accepted === undefined ? "" : `Accepted: ${accepted}\n`}Fix this batch.\n\nHuman notes: none.`;
const fixDispatch = (s, issues, accepted, toolUseId = "fix-call") =>
  pre(s, MASTER, undefined, "Agent", { subagent_type: DEV_AGENT, description: "fix round", prompt: prompt(issues, accepted) }, toolUseId);
const normalDispatch = (s) => pre(s, MASTER, undefined, "Agent", { subagent_type: DEV_AGENT, description: "build", prompt: "Build the approved architecture." }, "build-call");
const devDispatch = (s, leadId, role, issues, toolUseId) =>
  pre(s, DEV_AGENT, leadId, "Agent", { subagent_type: role, description: "fix", prompt: `Issues: ${issues}\n\n(issues verbatim)` }, toolUseId);

// The human confirmed the batch and developer-agent (leadId) started for it.
function startRound(s, issues, leadId) {
  assert.equal(decision(fixDispatch(s, issues)), "ask", `the round ${issues} is asked about`);
  return start(s, DEV_AGENT, leadId);
}

// master-agent's "Accept ISS" question (tests/accept-issues.test.mjs covers it in full).
const acceptQuestion = (ids) => ({
  questions: [
    {
      question: `Leave these issues unfixed?\nAccept unfixed: ${ids}`,
      header: "Accept ISS",
      options: [{ label: "Accept", description: "Close them unfixed" }, { label: "Keep open", description: "Leave them open" }],
      multiSelect: false,
    },
  ],
});
const askAccept = (s, ids) => pre(s, MASTER, undefined, "AskUserQuestion", acceptQuestion(ids), "accept-call");
// The human accepts the issues: the question is let through and their answer recorded.
function accept(s, ids) {
  assert.equal(askAccept(s, ids), null, `the question accepting ${ids} is asked`);
  const toolInput = acceptQuestion(ids);
  const out = run({
    session_id: s,
    hook_event_name: "PostToolUse",
    agent_type: MASTER,
    tool_name: "AskUserQuestion",
    tool_input: toolInput,
    tool_response: { ...toolInput, answers: { [toolInput.questions[0].question]: "Accept" }, annotations: {} },
  });
  assert.equal(out.hookSpecificOutput.additionalContext, `angular-agentic-kit guardrail: Recorded as accepted: ${ids}.`);
}

const issueYaml = ({ id, status = "fixed", files = [], evidence = "spec passes now", blocked = "" }) =>
  `  - id: ${id}\n    status: ${status}\n    files_changed: [${files.map((f) => `"${f}"`).join(", ")}]\n` +
  `    evidence: ${JSON.stringify(evidence)}\n    blocked_reason: ${JSON.stringify(blocked)}\n`;
const devYaml = (role, entries, status = "DONE") =>
  `status: ${status}\nrole: ${role}\ntickets: []\nissues:\n${entries.map(issueYaml).join("")}notes_for_other_layer: []\nreuse_opportunities: []\n`;
const devReport = (yaml) => "Done.\n```yaml\n" + yaml + "```";
const indent = (text) => text.trimEnd().split("\n").map((l) => `    ${l}`).join("\n");
const leadReport = (status, reports, extra = "") =>
  "Report.\n```yaml\n" +
  `status: ${status}\nsummary_for_master: "fix round"\n${extra}waves:\n  - wave: 1\n    issues: [ISS-1]\ndeveloper_reports:\n` +
  reports.map((yaml) => `  - |\n${indent(yaml)}\n`).join("") +
  "```";

const readRecords = (s) => {
  const file = handoff(s, "records.md");
  assert.equal(decision(pre(s, MASTER, undefined, "Read", { file_path: file })), "allow");
  return readFileSync(file, "utf8");
};
const section = (text, title) => text.split(`## ${title}\n\n`)[1].split("\n\n## ")[0].trimEnd();

test("a fix-round dispatch is denied when its batch doesn't match the issue records", () => {
  const unapproved = newSession();
  stopPlan(unapproved, "plan-run", PLAN_REPORT);
  start(unapproved, ARCHITECT, "architect-run");
  readAll(unapproved, ARCHITECT, "architect-run");
  stop(unapproved, ARCHITECT, "architect-run", ARCHITECTURE_REPORT);
  const early = fixDispatch(unapproved, "ISS-1");
  assert.equal(decision(early), "deny");
  assert.match(reason(early), /a fix round needs an approved architecture/);

  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]); // ISS-1 blocking, ISS-2 and ISS-3 not
  const denied = (issues, accepted, re) => {
    const out = fixDispatch(s, issues, accepted);
    assert.equal(decision(out), "deny", `${issues} / ${accepted}`);
    assert.match(reason(out), /this fix round can't start:/);
    assert.match(reason(out), re);
  };
  denied("ISS-1, ISS-99", undefined, /\n {2}- ISS-99 is not an issue on record/);
  denied("", undefined, /\n {2}- the Issues: line lists no issue/);
  denied("ISS-2", undefined, /\n {2}- ISS-1 is open and blocking, so it must be in the Issues: line\n/);
  denied("ISS-2", undefined, /recorded as accepted beforehand, through an AskUserQuestion headed 'Accept ISS'; blocking ones only after 3 completed fix rounds/);
  setIssueStatus(s, "ISS-3", "accepted", { by: "test", note: "accepted earlier" });
  denied("ISS-1, ISS-3", undefined, /\n {2}- ISS-3 is accepted; only open or reopened issues go into a fix round/);
  assert.equal(loadState(s).pendingFixBatch, null, "a denied batch is not recorded");
});

test("a fix-round dispatch with an Accepted: line is denied and points to the Accept ISS question", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  for (const accepted of ["ISS-2", "", "ISS-1"]) {
    const out = fixDispatch(s, "ISS-1, ISS-3", accepted);
    assert.equal(decision(out), "deny", `Accepted: ${accepted}`);
    assert.equal(
      reason(out),
      "angular-agentic-kit guardrail: a fix-round prompt no longer has an `Accepted:` line, so this one isn't started. " +
        "Record acceptance first with an AskUserQuestion headed 'Accept ISS': one question headed exactly `Accept ISS`, " +
        "whose text has a line `Accept unfixed: ISS-3, ISS-7` (each issue's title and severity go in the rest of the text), " +
        "an option labelled exactly `Accept` and at least one other (for example `Keep open`), and multiSelect false. " +
        "When the human answers Accept, the hook records those issues as accepted. Then start the fix round with the Issues: line only.",
    );
  }
  assert.equal(loadState(s).pendingFixBatch, null, "nothing is recorded");
  assert.deepEqual(statusOf(s), { "ISS-1": "open", "ISS-2": "open", "ISS-3": "open" }, "and no issue is accepted");

  accept(s, "ISS-2");
  assert.equal(decision(fixDispatch(s, "ISS-1, ISS-3")), "ask", "once ISS-2 is accepted, the round starts without the line");
});

test("the human is asked to confirm the batch on each try, and a normal dispatch drops it", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  const architectureId = loadState(s).architecture.id;
  const out = fixDispatch(s, "ISS-1, ISS-3", undefined, "fix-1");
  assert.equal(decision(out), "ask");
  assert.equal(
    reason(out),
    `angular-agentic-kit guardrail: start developer-agent for a fix round of architecture ${architectureId}? Its developers will fix these issues:\n` +
      '  - ISS-1: severity high, blocking yes, logic, "Store total ignores quantity", AC / ticket AC-1 / T-1\n' +
      '  - ISS-3: severity medium, blocking no, accessibility, "Item list has no label", AC / ticket - / -\n' +
      "This is fix round 1 of 3.\n" +
      "Approve only if the human has confirmed this batch.",
  );
  const pending = loadState(s).pendingFixBatch;
  assert.deepEqual({ ...pending, at: undefined }, { toolUseId: "fix-1", architectureId, round: 1, issueIds: ["ISS-1", "ISS-3"], at: undefined });

  const again = fixDispatch(s, "ISS-1", undefined, "fix-2");
  assert.equal(decision(again), "ask", "each try asks until developer-agent starts");
  assert.match(reason(again), /fix these issues:\n {2}- ISS-1: [^\n]*\nThis is fix round 1 of 3\./);
  assert.deepEqual([loadState(s).pendingFixBatch.toolUseId, loadState(s).pendingFixBatch.issueIds], ["fix-2", ["ISS-1"]]);
  assert.deepEqual(statusOf(s), { "ISS-1": "open", "ISS-2": "open", "ISS-3": "open" }, "asking changes no issue");

  assert.equal(normalDispatch(s), null, "a normal dispatch of the approved architecture goes through");
  assert.equal(loadState(s).pendingFixBatch, null, "and drops the pending batch");
  start(s, DEV_AGENT, "lead-normal");
  assert.equal(loadState(s).fixBatch, undefined, "so the next developer-agent run is no fix round");
  assert.deepEqual(statusOf(s), { "ISS-1": "open", "ISS-2": "open", "ISS-3": "open" });
});

test("developer-agent's start begins the confirmed round, a resume changes nothing, and a normal run ends it", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  accept(s, "ISS-2");
  const context = startRound(s, "ISS-1, ISS-3", "fix-lead");
  assert.deepEqual(statusOf(s), { "ISS-1": "fixing", "ISS-2": "accepted", "ISS-3": "fixing" });
  assert.deepEqual(issue(s, "ISS-1").history.at(-1).by, "fix-lead");
  assert.deepEqual(issue(s, "ISS-1").history.at(-1).note, "fix round 1");
  assert.deepEqual(
    [issue(s, "ISS-2").history.at(-1).by, issue(s, "ISS-2").history.at(-1).note],
    ["human", "accepted by the human: Accept ISS"],
    "the round's start leaves the accepted issue as the human's answer recorded it",
  );

  const state = loadState(s);
  assert.equal(state.pendingFixBatch, null);
  assert.deepEqual(
    { ...state.fixBatch, at: undefined },
    { round: 1, issueIds: ["ISS-1", "ISS-3"], leadRunId: "fix-lead", architectureId: state.architecture.id, toolUseId: "fix-call", at: undefined },
  );
  const batchIssues = loadIssues(s).filter((i) => ["ISS-1", "ISS-3"].includes(i.id));
  assert.equal(readFileSync(handoff(s, "issues.md"), "utf8"), issueBatchText(batchIssues, state.architecture), "issues.md holds the batch from the records");
  assert.doesNotMatch(readFileSync(handoff(s, "issues.md"), "utf8"), /ISS-2/, "accepted issues aren't in it");

  assert.match(context, /# Read these files first[\s\S]*approved architecture: .*architecture\.md\n- issues to fix \(fix round 1 of 3\): .*issues\.md\n/);
  assert.match(context, /# Fix round 1\n\nThis is fix round 1 of 3\./);
  assert.match(context, /- ISS-1: typescript-developer\n- ISS-3: unassigned \(decide from the architecture's file ownership, or report BLOCKED\)$/);
  assert.doesNotMatch(context, /- ISS-2:|Accepted/, "accepted issues aren't part of the round");

  const histories = loadIssues(s).map((i) => i.history.length);
  const resumed = start(s, DEV_AGENT, "fix-lead"); // resumed by a task notification
  assert.deepEqual(loadState(s), state, "a resume changes no state");
  assert.deepEqual(loadIssues(s).map((i) => i.history.length), histories, "nor any issue");
  assert.match(resumed, /# Fix round 1/, "and gets the same context");

  const twice = fixDispatch(s, "ISS-1, ISS-3");
  assert.equal(decision(twice), "deny", "the batch is no longer open once its round started");
  assert.match(reason(twice), /ISS-1 is fixing; only open or reopened issues go into a fix round/);

  assert.equal(normalDispatch(s), null);
  start(s, DEV_AGENT, "lead-2"); // a new run that is no fix round
  assert.deepEqual(statusOf(s), { "ISS-1": "open", "ISS-2": "accepted", "ISS-3": "open" });
  assert.deepEqual(
    [issue(s, "ISS-1").history.at(-1).note, issue(s, "ISS-1").history.at(-1).by],
    ["fix round 1 ended without a fix", "lead-2"],
  );
  const ended = loadState(s);
  assert.equal(ended.fixBatch.ended, "a new developer-agent run started");
  assert.match(ended.fixBatch.endedAt, /^\d{4}-/);
  assert.equal(ended.fixRounds, undefined, "a round ended by a new run isn't counted");
  assert.equal(existsSync(handoff(s, "issues.md")), false, "issues.md is removed");
  assert.doesNotMatch(start(s, DEV_AGENT, "lead-2"), /issues to fix|# Fix round/);
});

test("in a fix round the build team reads issues.md before its work", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  startRound(s, "ISS-1, ISS-3", "fix-lead");
  readAll(s, DEV_AGENT, "fix-lead", [handoff(s, "architecture.md")]);
  const refused = devDispatch(s, "fix-lead", TS_DEV, "ISS-1", "d-1");
  assert.equal(decision(refused), "deny");
  assert.match(reason(refused), /read these files in full \(Read tool\) before starting developers:\n {2}- .*issues\.md$/);
  readFiles(s, DEV_AGENT, "fix-lead", [handoff(s, "issues.md")]);
  assert.equal(devDispatch(s, "fix-lead", TS_DEV, "ISS-1", "d-1"), null);

  const context = start(s, TS_DEV, "ts-fix");
  assert.match(context, /- issues to fix \(fix round 1 of 3\): .*issues\.md/);
  assert.match(context, /You are typescript-developer\. Work only on the issues developer-agent gave you in its prompt \(fix round 1 of 3\)\./);
  const write = { file_path: "src/app/foo.ts", content: "export class Foo {}\n" };
  readAll(s, TS_DEV, "ts-fix", [handoff(s, "architecture.md"), SKILL("typescript-developer")]);
  const early = pre(s, TS_DEV, "ts-fix", "Write", write);
  assert.equal(decision(early), "deny");
  assert.match(reason(early), /issues\.md/);
  readFiles(s, TS_DEV, "ts-fix", [handoff(s, "issues.md")]);
  assert.equal(pre(s, TS_DEV, "ts-fix", "Write", write), null, "after reading issues.md the work goes through");
});

test("developers get only their own or unassigned issues of the batch, and only in a fix round", () => {
  const outside = approvedSession();
  seed(outside, ["storeTotal"]);
  readAll(outside, DEV_AGENT, LEAD, [handoff(outside, "architecture.md")]);
  const none = pre(outside, DEV_AGENT, LEAD, "Agent", { subagent_type: TS_DEV, description: "fix", prompt: "Issues: ISS-1\n" }, "o-1");
  assert.equal(decision(none), "deny");
  assert.match(reason(none), /the prompt starts with an Issues: line, but no fix round is in progress\. Give typescript-developer its tickets on the first line instead/);

  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  startRound(s, "ISS-1, ISS-3", "fix-lead");
  readAll(s, DEV_AGENT, "fix-lead", LEAD_READS(s));
  const send = (role, issues, id) => pre(s, DEV_AGENT, "fix-lead", "Agent", { subagent_type: role, description: "fix", prompt: `\n  Issues: ${issues}\n` }, id);
  const wrongOwner = send(UI_DEV, "ISS-1", "u-1");
  assert.equal(decision(wrongOwner), "deny");
  assert.match(reason(wrongOwner), /ui-developer can't take these issues:\n {2}- ISS-1 is typescript-developer's: every file it names is typescript-developer's in the approved architecture/);
  const notInBatch = send(TS_DEV, "ISS-1, ISS-2", "t-0");
  assert.match(reason(notInBatch), /- ISS-2 is not in the batch of fix round 1 of 3 \(ISS-1, ISS-3\)/);
  assert.equal(send(UI_DEV, "ISS-3", "u-2"), null, "an unassigned issue goes to whichever developer developer-agent picks");
  assert.equal(send(TS_DEV, "ISS-1", "t-1"), null);
  assert.deepEqual(
    [existsSync(path.join(DATA, "pending", s, "u-2.json")), existsSync(path.join(DATA, "pending", s, "u-1.json"))],
    [true, false],
    "a slot is reserved only for an allowed dispatch",
  );
});

test("a developer's fix-round report is checked entry by entry, and each fixed issue is recorded", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel", "viewCrash"]);
  startRound(s, "ISS-1, ISS-3, ISS-4", "fix-lead");

  const bad = stop(
    s,
    TS_DEV,
    "ts-bad",
    devReport(
      devYaml("typescript-developer", [
        { id: "ISS-2", files: ["src/app/app.ts"] },
        { id: "ISS-4", files: ["src/app/foo.ts"] },
        { id: "ISS-1", files: ["src/app/app.ts"], evidence: "" },
        { id: "ISS-3", status: "blocked", blocked: "" },
        { id: "ISS-1", status: "done" },
      ]),
    ),
  );
  assert.equal(decision(bad), "block");
  assert.equal(
    reason(bad),
    "angular-agentic-kit guardrail: your report doesn't match your issues:\n" +
      "  - ISS-2 is not in the batch of fix round 1 of 3 (ISS-1, ISS-3, ISS-4)\n" +
      "  - ISS-4 is ui-developer's issue, so it isn't typescript-developer's\n" +
      "  - ISS-1: src/app/app.ts is not one of typescript-developer's files in the approved architecture\n" +
      "  - ISS-1: status is fixed, so evidence must name the test or check that shows it is fixed\n" +
      "  - ISS-3: status is blocked, so blocked_reason must give the root cause and evidence\n" +
      "  - ISS-1: status must be fixed or blocked\n" +
      "Correct the report (or the work) and end with it again.",
  );
  const empty = stop(s, TS_DEV, "ts-empty", devReport("status: DONE\nrole: typescript-developer\ntickets: []\nissues: []\n"));
  assert.match(reason(empty), /- the report lists no issues \(and no tickets\)/);
  assert.deepEqual(statusOf(s), { "ISS-1": "fixing", "ISS-2": "open", "ISS-3": "fixing", "ISS-4": "fixing" }, "nothing recorded from refused reports");

  const tsYaml = devYaml("typescript-developer", [{ id: "ISS-1", files: ["src/app/foo.ts"], evidence: "foo.spec.ts 'counts both': failed before, passes now" }]);
  assert.equal(stop(s, TS_DEV, "ts-fix", devReport(tsYaml)), null, "a valid report passes");
  const fixed = issue(s, "ISS-1").history.at(-1);
  assert.deepEqual([fixed.status, fixed.by, fixed.note], ["fixed", "ts-fix", "foo.spec.ts 'counts both': failed before, passes now"]);
  assert.equal(readFileSync(path.join(DATA, "reports", s, "ts-fix.md"), "utf8"), tsYaml.trimEnd(), "the report is saved verbatim");

  const uiYaml = devYaml("ui-developer", [{ id: "ISS-3", status: "blocked", blocked: "needs a contract change in foo.ts" }], "BLOCKED");
  assert.equal(handback(s, UI_DEV, "ui-fix", devReport(uiYaml)), null, "a blocked issue with its reason passes");
  assert.equal(issue(s, "ISS-3").status, "fixing", "a blocked issue stays fixing");

  // Let through after the send-back limit: only the entries that check out are recorded.
  const mixed = devReport(devYaml("ui-developer", [{ id: "ISS-4", files: ["src/app/app.ts"] }, { id: "ISS-2", files: ["src/app/app.ts"] }]));
  for (let i = 1; i <= 3; i++) assert.equal(decision(stop(s, UI_DEV, "ui-late", mixed)), "block");
  assert.equal(stop(s, UI_DEV, "ui-late", mixed), null);
  assert.deepEqual(statusOf(s), { "ISS-1": "fixed", "ISS-2": "open", "ISS-3": "fixing", "ISS-4": "fixed" });

  const outside = approvedSession();
  const stray = stop(outside, TS_DEV, "ts-out", devReport(tsYaml.replace("tickets: []", 'tickets:\n  - {id: T-1, status: done, files_changed: ["src/app/foo.ts"]}')));
  assert.match(reason(stray), /your report doesn't match your tickets:\n {2}- the report lists issues, but no fix round is in progress/);
});

test("COMPLETED in a fix round needs every batch issue fixed and the build gate, then the round is complete", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  accept(s, "ISS-2");
  startRound(s, "ISS-1, ISS-3", "fix-lead");
  const tsYaml = devYaml("typescript-developer", [{ id: "ISS-1", files: ["src/app/foo.ts"] }]);
  const uiBlocked = devYaml("ui-developer", [{ id: "ISS-3", status: "blocked", blocked: "label text unknown" }], "BLOCKED");
  assert.equal(stop(s, TS_DEV, "ts-fix", devReport(tsYaml)), null);
  assert.equal(stop(s, UI_DEV, "ui-fix", devReport(uiBlocked)), null);

  const waiting = stop(s, DEV_AGENT, "fix-lead", "Waiting for my developers.");
  assert.match(reason(waiting), /These runs have finished:\n {2}- ts-fix \(typescript-developer\): ISS-1 fixed\n {2}- ui-fix \(ui-developer\): no issue recorded as fixed\n/);

  const early = handback(s, DEV_AGENT, "fix-lead", leadReport("COMPLETED", [tsYaml, uiBlocked]));
  assert.equal(decision(early), "deny");
  assert.match(
    reason(early),
    /you reported COMPLETED, but not every issue of fix round 1 of 3 is fixed:\n {2}- ISS-3 is fixing in the hook's records\nSend each one to the developer who owns it, or report BLOCKED/,
  );
  assert.doesNotMatch(reason(early), /T-1|ac_evidence/, "tickets and ac_evidence aren't asked for in a fix round");
  assert.equal(loadState(s).fixBatch.endedAt, undefined, "a refused report doesn't end the round");

  const uiYaml = devYaml("ui-developer", [{ id: "ISS-3", files: ["src/app/app.ts"], evidence: "app.spec.ts 'list is labelled' passes" }]);
  assert.equal(stop(s, UI_DEV, "ui-fix-2", devReport(uiYaml)), null);
  const reports = [tsYaml, uiBlocked, uiYaml];
  writePackage(FAILING);
  try {
    const broken = handback(s, DEV_AGENT, "fix-lead", leadReport("COMPLETED", reports));
    assert.match(reason(broken), /end-of-task checks failed:[\s\S]*npm run build` failed \(exit code 1\)/);
  } finally {
    writePackage(PASSING);
  }
  assert.equal(loadState(s).fixRounds, undefined, "still the same round");

  assert.equal(handback(s, DEV_AGENT, "fix-lead", leadReport("COMPLETED", reports)), null, "every issue fixed and the build passes");
  const state = loadState(s);
  assert.deepEqual(state.fixRounds, { [state.architecture.id]: 1 });
  assert.equal(state.fixBatch.ended, "developer-agent's report reached master-agent");
  assert.deepEqual(statusOf(s), { "ISS-1": "fixed", "ISS-2": "accepted", "ISS-3": "fixed" });
  assert.deepEqual(JSON.parse(readFileSync(path.join(DATA, "finalchecks", s, "fix-lead.json"), "utf8")).map((c) => c.outcome), ["sent back", "passed"]);
});

test("a round that ends without every fix returns those issues to open and counts; after 3 rounds a blocking issue may be accepted", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  startRound(s, "ISS-1, ISS-3", "round-1");
  const tsYaml = devYaml("typescript-developer", [{ id: "ISS-1", files: ["src/app/foo.ts"] }]);
  assert.equal(stop(s, TS_DEV, "ts-fix", devReport(tsYaml)), null);
  assert.equal(stop(s, DEV_AGENT, "round-1", leadReport("BLOCKED", [tsYaml], 'blockers: ["ISS-3 needs a contract change"]\n')), null);
  assert.deepEqual(statusOf(s), { "ISS-1": "fixed", "ISS-2": "open", "ISS-3": "open" });
  assert.deepEqual([issue(s, "ISS-3").history.at(-1).note, issue(s, "ISS-3").history.at(-1).by], ["fix round 1 ended without a fix", "round-1"]);
  assert.equal(loadState(s).fixRounds[loadState(s).architecture.id], 1);

  // ISS-1 was fixed, then failed its re-test.
  setIssueStatus(s, "ISS-1", "reopened", { by: "tester-run", note: "re-test failed" });
  const second = fixDispatch(s, "ISS-1");
  assert.match(reason(second), /This is fix round 2 of 3\./);
  for (const round of [2, 3]) {
    startRound(s, "ISS-1", `round-${round}`);
    assert.equal(handback(s, DEV_AGENT, `round-${round}`, leadReport("BLOCKED", [])), null);
    if (round === 2) {
      const early = askAccept(s, "ISS-1");
      assert.equal(decision(early), "deny");
      assert.match(reason(early), /ISS-1 is blocking, so the human can accept it unfixed only after 3 completed fix rounds of the approved architecture, and 2 have completed/);
    }
  }
  assert.deepEqual(statusOf(s), { "ISS-1": "open", "ISS-2": "open", "ISS-3": "open" });
  assert.equal(loadState(s).fixRounds[loadState(s).architecture.id], 3);

  accept(s, "ISS-1, ISS-2"); // after 3 rounds the human may accept a blocking issue
  const fourth = fixDispatch(s, "ISS-3");
  assert.equal(decision(fourth), "ask", "the accepted blocking issue no longer has to be in the Issues: line");
  assert.match(reason(fourth), /fix these issues:\n {2}- ISS-3: [^\n]*\nThis is fix round 4, past the limit of 3\./);
  start(s, DEV_AGENT, "round-4");
  assert.deepEqual(statusOf(s), { "ISS-1": "accepted", "ISS-2": "accepted", "ISS-3": "fixing" });
});

test("a STOPPED report may name the batch's issues, and a TaskStop of developer-agent ends the round uncounted", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  startRound(s, "ISS-1, ISS-3", "fix-lead");
  const stopped = (runs) => leadReport("STOPPED", [], `stopped_runs:\n${runs}`);
  const bad = handback(s, DEV_AGENT, "fix-lead", stopped('  - {issues: [ISS-2], seen: "killed"}\n  - {seen: "killed"}\n'));
  assert.match(reason(bad), /your STOPPED report doesn't check out:\n {2}- stopped_runs entry 1: ISS-2 is not in the batch of fix round 1 of 3\n {2}- stopped_runs entry 2 lists no tickets or issues/);
  assert.equal(handback(s, DEV_AGENT, "fix-lead", stopped('  - {issues: [ISS-3], seen: "[Request interrupted by user for tool use]"}\n')), null);
  assert.equal(loadState(s).fixRounds[loadState(s).architecture.id], 1, "a STOPPED report completes the round");

  const t = approvedSession();
  seed(t, ["storeTotal"]);
  startRound(t, "ISS-1", "stopped-lead");
  const post = run({
    session_id: t,
    hook_event_name: "PostToolUse",
    agent_type: MASTER,
    tool_name: "TaskStop",
    tool_input: { task_id: "stopped-lead" },
    tool_response: { task_id: "stopped-lead" },
  });
  assert.equal(post, null);
  const state = loadState(t);
  assert.equal(state.fixBatch.ended, "developer-agent was stopped before it reported");
  assert.equal(state.fixRounds, undefined, "a stopped round isn't counted");
  assert.deepEqual([issue(t, "ISS-1").status, issue(t, "ISS-1").history.at(-1).by], ["open", "TaskStop"]);
  assert.match(reason(fixDispatch(t, "ISS-1")), /This is fix round 1 of 3\./, "the next round can take the issue again");
});

// ---------- issue files that can't be read ----------
// An issue file that can't be read could hold any issue, an open blocking one included,
// so each decision made from the issue records is refused while one can't be read.

// Cuts an issue file short, as a damaged write leaves it; returns what puts it back.
function cutShort(s, id) {
  const file = path.join(DATA, "issues", s, `${id}.json`);
  const whole = readFileSync(file, "utf8");
  writeFileSync(file, whole.slice(0, 40));
  return () => writeFileSync(file, whole);
}
// A folder in an issue file's place, which can't be read at all; returns what removes it.
function folderIssue(s, id) {
  const folder = path.join(DATA, "issues", s, `${id}.json`);
  mkdirSync(folder);
  return () => rmSync(folder, { recursive: true });
}
const CUT_SHORT = (id) => `issue records can't be read: ${id}\\.json \\(.*JSON.*\\); fix or remove them before continuing`;
const A_FOLDER = (id) => `issue records can't be read: ${id}\\.json \\(EISDIR.*\\); fix or remove them before continuing`;

test("while an issue file can't be read, a fix-round dispatch is denied", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]); // ISS-1 blocking
  for (const [damage, unreadable] of [[() => cutShort(s, "ISS-1"), CUT_SHORT("ISS-1")], [() => folderIssue(s, "ISS-9"), A_FOLDER("ISS-9")]]) {
    const repair = damage();
    // Without ISS-1's record, a batch leaving the blocking ISS-1 out would check out.
    const out = fixDispatch(s, "ISS-3");
    assert.equal(decision(out), "deny");
    assert.match(reason(out), new RegExp(`^angular-agentic-kit guardrail: this fix round can't start: ${unreadable}\\.$`));
    assert.equal(loadState(s).pendingFixBatch, null, "no batch is recorded");
    repair();
  }
  assert.match(reason(fixDispatch(s, "ISS-3")), /ISS-1 is open and blocking, so it must be in the Issues: line/, "once it can be read the batch is checked");
});

test("while an issue file can't be read, developer-agent's start leaves the confirmed batch pending and says why", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  assert.equal(decision(fixDispatch(s, "ISS-1, ISS-3")), "ask");
  const pending = loadState(s).pendingFixBatch;
  const repair = cutShort(s, "ISS-2");
  const result = spawnSync(process.execPath, [START], {
    input: JSON.stringify({ cwd: PROJECT, session_id: s, hook_event_name: "SubagentStart", agent_type: DEV_AGENT, agent_id: "fix-lead" }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PROJECT_DIR: PROJECT },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, new RegExp(`^angular-agentic-kit subagent-start: fix round 1 not started: ${CUT_SHORT("ISS-2")}\\r?\\n$`));
  const context = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
  assert.match(
    context,
    new RegExp(
      `# Fix round 1 not started\\n\\nThe human confirmed fix round 1 of 3 \\(ISS-1, ISS-3\\), but it wasn't started: ${CUT_SHORT("ISS-2")}\\. ` +
        "No issue is being fixed in this run\\. Start no developer; report BLOCKED with this reason under blockers",
    ),
  );
  assert.doesNotMatch(context, /issues to fix|# Fix round 1\n/, "there is no batch to read or fix");
  const state = loadState(s);
  assert.deepEqual(state.pendingFixBatch, pending, "the confirmed batch stays pending");
  assert.equal(state.fixBatch, undefined, "and no round started");
  assert.equal(state.approvedArchitectureId, state.architecture.id, "the architecture's approval is still recorded");
  assert.deepEqual(statusOf(s), { "ISS-1": "open", "ISS-3": "open" }, "no issue became fixing");
  assert.equal(existsSync(handoff(s, "issues.md")), false, "and no issues.md was written");
  repair();
});

test("while an issue file can't be read, developer-agent gets no owners and can't give developers issues", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  startRound(s, "ISS-1, ISS-3", "fix-lead");
  readAll(s, DEV_AGENT, "fix-lead", LEAD_READS(s));
  const repair = folderIssue(s, "ISS-7");
  const resumed = start(s, DEV_AGENT, "fix-lead");
  assert.match(
    resumed,
    new RegExp(
      `# Fix round 1\\n\\nThis is fix round 1 of 3, for these issues: ISS-1, ISS-3\\. Their owners can't be given: ${A_FOLDER("ISS-7")}\\. ` +
        "Until every issue file can be read the guardrail refuses to give developers issues",
    ),
  );
  assert.doesNotMatch(resumed, /- ISS-1: typescript-developer/);
  const out = devDispatch(s, "fix-lead", TS_DEV, "ISS-1", "d-1");
  assert.equal(decision(out), "deny");
  assert.match(reason(out), new RegExp(`^angular-agentic-kit guardrail: typescript-developer can't take these issues:\\n {2}- ${A_FOLDER("ISS-7")}$`));
  assert.equal(existsSync(path.join(DATA, "pending", s, "d-1.json")), false, "no slot is reserved");
  repair();
  assert.match(start(s, DEV_AGENT, "fix-lead"), /- ISS-1: typescript-developer\n/);
  assert.equal(devDispatch(s, "fix-lead", TS_DEV, "ISS-1", "d-1"), null);
});

test("while an issue file can't be read, a developer's fix-round report is sent back and records no fix", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  startRound(s, "ISS-1, ISS-3", "fix-lead");
  const repair = cutShort(s, "ISS-3");
  const report = devReport(devYaml("typescript-developer", [{ id: "ISS-1", files: ["src/app/foo.ts"] }]));
  const expected = new RegExp(
    `^angular-agentic-kit guardrail: your report can't be checked against your issues: ${CUT_SHORT("ISS-3")}\\. ` +
      "No issue was recorded as fixed\\. End with your report again; if this persists, developer-agent reports BLOCKED with this reason\\.$",
  );
  for (let i = 1; i <= 3; i++) {
    const out = stop(s, TS_DEV, "ts-fix", report);
    assert.equal(decision(out), "block");
    assert.match(reason(out), expected);
  }
  assert.equal(stop(s, TS_DEV, "ts-fix", report), null, "let through after the send-back limit");
  assert.equal(issue(s, "ISS-1").status, "fixing", "but its fix isn't recorded");
  repair();
  assert.equal(stop(s, TS_DEV, "ts-fix-2", report), null);
  assert.equal(issue(s, "ISS-1").status, "fixed", "once every issue file can be read it is");
});

test("while an issue file can't be read, developer-agent's COMPLETED is sent back and its waiting reason says so", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign"]);
  startRound(s, "ISS-1", "fix-lead");
  const tsYaml = devYaml("typescript-developer", [{ id: "ISS-1", files: ["src/app/foo.ts"] }]);
  assert.equal(stop(s, TS_DEV, "ts-fix", devReport(tsYaml)), null);
  assert.equal(issue(s, "ISS-1").status, "fixed");
  const repair = folderIssue(s, "ISS-5");

  const waiting = stop(s, DEV_AGENT, "fix-lead", "Waiting for my developers.");
  assert.match(reason(waiting), /These runs have finished:\n {2}- ts-fix \(typescript-developer\): ISS-1 fixed\n/);
  assert.match(reason(waiting), new RegExp(`\\nThe issues listed as fixed may be incomplete: ${A_FOLDER("ISS-5")}\\.\\n`));

  const early = handback(s, DEV_AGENT, "fix-lead", leadReport("COMPLETED", [tsYaml]));
  assert.equal(decision(early), "deny");
  assert.match(
    reason(early),
    new RegExp(`^angular-agentic-kit guardrail: you reported COMPLETED, but the batch of fix round 1 of 3 can't be checked: ${A_FOLDER("ISS-5")}\\. Report BLOCKED with this reason under blockers\\.\\n`),
  );
  assert.equal(loadState(s).fixBatch.endedAt, undefined, "a refused report doesn't end the round");
  repair();
  assert.equal(handback(s, DEV_AGENT, "fix-lead", leadReport("COMPLETED", [tsYaml])), null, "once every issue file can be read the round completes");
  assert.equal(loadState(s).fixRounds[loadState(s).architecture.id], 1);
});

// ---------- issues left fixing after their round ended ----------
// A round that ends while one of its issue files can't be read can't return that issue
// to open. The round still ends, and the issue goes back to open before the next decision
// that needs it open: a fix-round dispatch, developer-agent's start, an Accept ISS question.

const STRANDED = "returned to open: its fix round had ended";
const stopLead = (s, leadId) =>
  run({ session_id: s, hook_event_name: "PostToolUse", agent_type: MASTER, tool_name: "TaskStop", tool_input: { task_id: leadId }, tool_response: { task_id: leadId } });

test("a round that ends while a batch issue can't be read lists it, and the next fix-round dispatch returns it to open", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  startRound(s, "ISS-1, ISS-3", "fix-lead");
  const repair = cutShort(s, "ISS-3");
  assert.equal(stopLead(s, "fix-lead"), null);
  const ended = loadState(s).fixBatch;
  assert.equal(ended.ended, "developer-agent was stopped before it reported", "the round ends");
  assert.deepEqual(ended.notReturned.map((n) => n.id), ["ISS-3"]);
  assert.match(ended.notReturned[0].error, /JSON/);
  assert.equal(issue(s, "ISS-1").status, "open");
  repair();
  assert.equal(issue(s, "ISS-3").status, "fixing", "readable again, ISS-3 is fixing with no round");

  const out = fixDispatch(s, "ISS-1, ISS-3");
  assert.equal(decision(out), "ask", "the dispatch returns it to open and asks");
  assert.match(reason(out), /fix these issues:\n {2}- ISS-1: [^\n]*\n {2}- ISS-3: [^\n]*\nThis is fix round 1 of 3\./);
  const last = issue(s, "ISS-3").history.at(-1);
  assert.deepEqual([last.status, last.by, last.note], ["open", "guardrail", STRANDED]);
  start(s, DEV_AGENT, "fix-lead-2");
  assert.deepEqual(statusOf(s), { "ISS-1": "fixing", "ISS-2": "open", "ISS-3": "fixing" }, "and the next round takes it");
  assert.deepEqual(loadState(s).fixBatch.issueIds, ["ISS-1", "ISS-3"]);
});

test("the active round's issues are not returned to open by a dispatch", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign"]);
  startRound(s, "ISS-1", "fix-lead");
  const out = fixDispatch(s, "ISS-1");
  assert.equal(decision(out), "deny");
  assert.match(reason(out), /ISS-1 is fixing; only open or reopened issues go into a fix round/);
  assert.equal(issue(s, "ISS-1").history.at(-1).note, "fix round 1", "ISS-1 is still in its round");
});

test("developer-agent's start returns issues left fixing to open before it begins the confirmed round", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  assert.equal(decision(fixDispatch(s, "ISS-1, ISS-3")), "ask");
  // Left fixing by an earlier round that couldn't return them.
  for (const id of ["ISS-2", "ISS-3"]) setIssueStatus(s, id, "fixing", { by: "old-lead", note: "fix round 0" });
  const context = start(s, DEV_AGENT, "fix-lead");
  assert.deepEqual(statusOf(s), { "ISS-1": "fixing", "ISS-2": "open", "ISS-3": "fixing" });
  assert.deepEqual(
    issue(s, "ISS-3").history.slice(-2).map((h) => [h.status, h.by, h.note]),
    [["open", "fix-lead", STRANDED], ["fixing", "fix-lead", "fix round 1"]],
    "ISS-3 went back to open, then into the confirmed round",
  );
  assert.deepEqual(issue(s, "ISS-2").history.at(-1).note, STRANDED);
  assert.deepEqual(loadState(s).fixBatch.issueIds, ["ISS-1", "ISS-3"]);
  assert.match(context, /- ISS-1: typescript-developer\n- ISS-3: unassigned/);
  assert.match(readFileSync(handoff(s, "issues.md"), "utf8"), /## ISS-3: /);

  const t = approvedSession();
  seed(t, ["storeTotal"]);
  setIssueStatus(t, "ISS-1", "fixing", { by: "old-lead", note: "fix round 0" });
  start(t, DEV_AGENT, "lead-normal"); // a new run that is no fix round
  assert.deepEqual([issue(t, "ISS-1").status, issue(t, "ISS-1").history.at(-1).note], ["open", STRANDED]);
});

test("an issue left fixing after its round ended can be accepted: the Accept ISS question returns it to open first", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign"]);
  setIssueStatus(s, "ISS-2", "fixing", { by: "old-lead", note: "fix round 0" });
  accept(s, "ISS-2");
  assert.deepEqual(
    issue(s, "ISS-2").history.slice(-2).map((h) => [h.status, h.by, h.note]),
    [["open", "guardrail", STRANDED], ["accepted", "human", "accepted by the human: Accept ISS"]],
  );
});

test("the records file lists the issues, the accepted ones and the current fix batch", () => {
  const s = approvedSession();
  const empty = readRecords(s);
  assert.equal(section(empty, "Issues"), "None.");
  assert.equal(section(empty, "Accepted by the human"), "None.");
  assert.equal(section(empty, "Current fix batch"), "None.\nCompleted fix rounds for the approved architecture: 0 of 3.");
  assert.match(empty, /## Let through after the send-back limit\n\nNone\.\n\n## Issues\n\nNone\.\n\n## Accepted by the human\n\nNone\.\n\n## Current fix batch\n\n/, "in this order, after every earlier section");

  seed(s, ["storeTotal", "titleAlign", "listLabel"]);
  accept(s, "ISS-2");
  startRound(s, "ISS-1, ISS-3", "fix-lead");
  const during = readRecords(s);
  const table = section(during, "Issues").split("\n");
  assert.equal(table[0], "| Issue | Severity | Blocking | Category | Title | AC / Ticket | Scenario | Status | Source | Notes |");
  assert.equal(table[2], "| ISS-1 | high | yes | logic | Store total ignores quantity | AC-1 / T-1 | - | fixing | e2e-tester | - |");
  assert.equal(table[3], "| ISS-2 | low | no | visual | Title is misaligned | - / T-2 | - | accepted | e2e-tester | - |");
  assert.equal(section(during, "Accepted by the human"), `- ISS-2: Title is misaligned (low, not blocking), accepted ${issue(s, "ISS-2").history.at(-1).at}`);
  assert.match(
    section(during, "Current fix batch"),
    /^Fix round 1 of 3, started \d{4}-[\d-]+T[\d:.]+Z by developer-agent run fix-lead\.\n- ISS-1: fixing\n- ISS-3: fixing\nCompleted fix rounds for the approved architecture: 0 of 3\.$/,
  );

  assert.equal(handback(s, DEV_AGENT, "fix-lead", leadReport("BLOCKED", [])), null);
  assert.match(
    section(readRecords(s), "Current fix batch"),
    /^None\.\nLast batch: round 1, ended \d{4}-[\d-]+T[\d:.]+Z \(developer-agent's report reached master-agent\)\.\nCompleted fix rounds for the approved architecture: 1 of 3\.$/,
  );
  assert.match(section(readRecords(s), "Issues"), /\| ISS-1 \| high \| yes \| logic \| [^\n]* \| - \| open \|/);
});
