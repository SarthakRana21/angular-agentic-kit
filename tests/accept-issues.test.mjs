// Tests for accepting issues unfixed, through the hook scripts: master-agent's (or the
// main session's) AskUserQuestion headed "Accept ISS" is checked at PreToolUse, and the
// human's answer is recorded at PostToolUse from the tool result
// ({ questions, answers: { "<question text>": "<label>" }, annotations? }). Issues are
// seeded with lib/issues.mjs recordFindings, as in tests/fix-round.test.mjs.
// Run: node --test tests/accept-issues.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const SCRIPT = path.resolve("plugins/angular-kit/hooks/guardrails.mjs");
const START = path.resolve("plugins/angular-kit/hooks/subagent-start.mjs");
const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-accept-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;
const lib = (file) => import(pathToFileURL(path.resolve("plugins/angular-kit/lib", file)).href);
const { EVIDENCE_DIR, loadIssues, recordFindings, setIssueStatus, validateFinding } = await lib("issues.mjs");
const { loadState } = await lib("workflow-state.mjs");

// The plan's evidence quotes package.json line 4.
const PROJECT = mkdtempSync(path.join(tmpdir(), "angular-kit-accept-project-"));
const EVIDENCE = `${EVIDENCE_DIR}/run-1/test-output.txt`;
for (const [file, content] of Object.entries({
  "package.json":
    '{\n  "name": "fixture",\n  "dependencies": {\n    "@angular/core": "^19.2.0"\n  },\n' +
    '  "scripts": {\n    "build": "node -e \\"process.exit(0)\\""\n  }\n}\n',
  "src/app/app.ts": "export class App {}\n",
  "src/app/foo.ts": "export class Foo {}\n",
  [EVIDENCE]: "1 failing\n",
})) {
  mkdirSync(path.dirname(path.join(PROJECT, file)), { recursive: true });
  writeFileSync(path.join(PROJECT, file), content);
}
const git = (...args) => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "core.autocrlf=false", ...args], { cwd: PROJECT });
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");

const MASTER = "angular-agentic-kit:master-agent";
const PLAN = "angular-agentic-kit:plan-agent";
const ARCHITECT = "angular-agentic-kit:architect-agent";
const DEV_AGENT = "angular-agentic-kit:developer-agent:developer-agent";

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
const pre = (session, agent, agentId, toolName, toolInput, toolUseId = "call") =>
  run({ session_id: session, hook_event_name: "PreToolUse", agent_type: agent, agent_id: agentId, tool_name: toolName, tool_input: toolInput, tool_use_id: toolUseId });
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
const start = (session, agent, agentId) => runScript(START, { session_id: session, hook_event_name: "SubagentStart", agent_type: agent, agent_id: agentId });
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? out?.decision ?? "none";
const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? out?.reason ?? "";
const context = (out) => out?.hookSpecificOutput?.additionalContext;

let sessionCounter = 0;
const newSession = () => `accept-${process.pid}-${++sessionCounter}`;

const PLAN_REPORT =
  "Plan...\n```yaml\nstatus: VERIFIED_PLAN\nintent_confirmed_by_human: true\n" +
  'angular_context:\n  version: "19.2.0"\n' +
  "evidence:\n  - claim: \"Angular 19.2\"\n    source: \"package.json:4\"\n    quote: '\"@angular/core\": \"^19.2.0\"'\n" +
  'acceptance_criteria:\n  - id: AC-1\n    description: "the store holds the items"\n    verify: "unit test"\n' +
  '  - id: AC-2\n    description: "the app shows the items"\n    verify: "browser"\n' +
  "constraints: []\n```";
const ticketYaml = (id, layer, covers, modify, create) =>
  `  - id: ${id}\n    title: "ticket ${id}"\n    layer: ${layer}\n    depends_on: []\n` +
  `    covers: ["${covers}"]\n    implements: []\n    uses: []\n` +
  `    modify_files: ${modify}\n    create_files: ${create}\n    acceptance:\n      - "it works"\n`;
const ARCHITECTURE_REPORT =
  "Architecture...\n```yaml\nstatus: ARCHITECTURE_PROPOSED\nsummary_for_master: \"foo store and app view\"\n" +
  'angular_context:\n  version: "19.2.0"\n' +
  "evidence:\n  - claim: \"Angular 19.2\"\n    source: \"package.json:4\"\n    quote: '\"@angular/core\": \"^19.2.0\"'\n" +
  "design: |\n  A store and a view.\n" +
  'shared_contract:\n  state:\n    - name: "Foo"\n      file: "src/app/foo.ts"\n      members:\n        - signature: "readonly items: Signal<readonly string[]>"\n' +
  `tickets:\n${ticketYaml("T-1", "logic", "AC-1", "[]", '["src/app/foo.ts"]')}${ticketYaml("T-2", "ui", "AC-2", '["src/app/app.ts"]', "[]")}open_questions: []\n` +
  "```";

const handoff = (s, name) => path.join(DATA, "handoff", s, name);

// A session whose architecture the human approved; developer-agent built it.
function approvedSession() {
  const s = newSession();
  assert.equal(stopPlan(s, "plan-run", PLAN_REPORT), null, "the plan checks out");
  start(s, ARCHITECT, "architect-run");
  for (const file of [handoff(s, "plan.md"), handoff(s, "integrity-rules.md")]) {
    assert.equal(decision(pre(s, ARCHITECT, "architect-run", "Read", { file_path: file })), "allow");
  }
  assert.equal(stop(s, ARCHITECT, "architect-run", ARCHITECTURE_REPORT), null, "the architecture checks out");
  start(s, DEV_AGENT, "lead-run");
  return s;
}

// ISS-1 high (blocking), ISS-2 low, ISS-3 medium accessibility (not blocking), ISS-4 high (blocking).
const FINDINGS = {
  storeTotal: {
    title: "Store total ignores quantity", severity: "high", category: "logic", ac: "AC-1", ticket: "T-1",
    files: ["src/app/foo.ts"], expected: "The total counts both", actual: "The total counts one", evidence: [EVIDENCE],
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
const ALL = ["storeTotal", "titleAlign", "listLabel", "viewCrash"];
function seed(s, names = ALL) {
  const findings = names.map((name) => FINDINGS[name]);
  for (const finding of findings) {
    assert.deepEqual(validateFinding(finding, { root: PROJECT, source: "e2e-tester", acIds: ["AC-1", "AC-2"], ticketIds: ["T-1", "T-2"] }), []);
  }
  const architectureId = loadState(s).architecture?.id ?? null;
  return recordFindings(s, { source: "e2e-tester", runId: "tester-run", architectureId, findings }).created.map((i) => i.id);
}
const statusOf = (s) => Object.fromEntries(loadIssues(s).map((i) => [i.id, i.status]));
const issue = (s, id) => loadIssues(s).find((i) => i.id === id);
const OPEN4 = { "ISS-1": "open", "ISS-2": "open", "ISS-3": "open", "ISS-4": "open" };

// One AskUserQuestion question; by default a valid "Accept ISS" question for ISS-2 and ISS-3.
function question({ ids = "ISS-2, ISS-3", text, header = "Accept ISS", labels = ["Accept", "Keep open"], multiSelect = false } = {}) {
  return {
    question: text ?? `Leave these issues unfixed?\nISS-2 (low): Title is misaligned\nISS-3 (medium): Item list has no label\nAccept unfixed: ${ids}`,
    header,
    options: labels.map((label) => ({ label, description: `${label}: what it means` })),
    multiSelect,
  };
}
const asking = (...questions) => ({ questions });
// The tool result as Claude Code records it: the questions, and each answer by question text.
const answered = (toolInput, answers) => ({ ...toolInput, answers, annotations: {} });
const answerFor = (toolInput, label, index = 0) => answered(toolInput, { [toolInput.questions[index].question]: label });

const ask = (s, toolInput, agent = MASTER, agentId = undefined) => pre(s, agent, agentId, "AskUserQuestion", toolInput);
const post = (s, toolInput, toolResponse, agent = MASTER, agentId = undefined) =>
  run({ session_id: s, hook_event_name: "PostToolUse", agent_type: agent, agent_id: agentId, tool_name: "AskUserQuestion", tool_input: toolInput, tool_response: toolResponse });

const FORMAT =
  "Ask one question headed exactly `Accept ISS`, whose text has a line `Accept unfixed: ISS-3, ISS-7` " +
  "(each issue's title and severity go in the rest of the text), an option labelled exactly `Accept` and at least one other " +
  "(for example `Keep open`), and multiSelect false.";
const NOT_ASKED = "angular-agentic-kit guardrail: this 'Accept ISS' question can't be recorded, so it isn't asked:";

test("hooks.json runs the guardrail before and after AskUserQuestion, keeping the other tools", () => {
  const hooks = JSON.parse(readFileSync(path.resolve("plugins/angular-kit/hooks/hooks.json"), "utf8")).hooks;
  const matches = (entry, tool) => new RegExp(`^(?:${entry.matcher})$`).test(tool);
  for (const tool of ["AskUserQuestion", "Agent", "Read", "Bash", "TaskStop", "SubagentHandback", "mcp__angular-cli__run_target"]) {
    assert.ok(matches(hooks.PreToolUse[0], tool), `PreToolUse matches ${tool}`);
  }
  for (const tool of ["AskUserQuestion", "Bash", "PowerShell", "TaskStop"]) assert.ok(matches(hooks.PostToolUse[0], tool), `PostToolUse matches ${tool}`);
  assert.equal(hooks.PreToolUse[0].hooks[0].timeout, 600);
});

test("a valid Accept ISS question is asked, and the answer Accept records the issues as accepted by the human", () => {
  const s = approvedSession();
  seed(s);
  const toolInput = asking(question());
  assert.ok(toolInput.questions[0].header.length <= 12, "the header fits AskUserQuestion's 12-character limit");
  assert.equal(ask(s, toolInput), null, "the question goes to the human unchanged");
  assert.deepEqual(statusOf(s), OPEN4, "asking records nothing");

  const out = post(s, toolInput, answerFor(toolInput, "Accept"));
  assert.deepEqual(out, {
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "angular-agentic-kit guardrail: Recorded as accepted: ISS-2, ISS-3." },
  });
  assert.deepEqual(statusOf(s), { ...OPEN4, "ISS-2": "accepted", "ISS-3": "accepted" });
  for (const id of ["ISS-2", "ISS-3"]) {
    const entry = issue(s, id).history.at(-1);
    assert.deepEqual({ ...entry, at: undefined }, { status: "accepted", by: "human", note: "accepted by the human: Accept ISS", at: undefined });
  }
  const again = ask(s, toolInput);
  assert.equal(decision(again), "deny", "accepted issues can't be accepted again");
  assert.equal(
    reason(again),
    `${NOT_ASKED}\n  - ISS-2 is accepted; only open or reopened issues can be accepted\n  - ISS-3 is accepted; only open or reopened issues can be accepted\n${FORMAT}`,
  );
});

test("an Accept ISS question that can't be recorded is denied before the human sees it", () => {
  const s = approvedSession();
  seed(s);
  setIssueStatus(s, "ISS-4", "fixing", { by: "test" });
  setIssueStatus(s, "ISS-4", "fixed", { by: "test" });
  const denied = (q, expected, message) => {
    const out = ask(s, asking(q));
    assert.equal(decision(out), "deny", message);
    assert.ok(reason(out).startsWith(NOT_ASKED), reason(out));
    assert.ok(reason(out).endsWith(FORMAT), reason(out));
    assert.match(reason(out), expected, message);
  };
  denied(question({ text: "Leave ISS-2 unfixed? ISS-2, ISS-3" }), /\n {2}- the question text has no `Accept unfixed: ISS-3, ISS-7` line\n/, "no Accept unfixed: line");
  denied(question({ text: "Leave them unfixed?\n  accept unfixed:   \n" }), /\n {2}- the Accept unfixed: line lists no issue\n/, "a line with no ids");
  denied(question({ ids: "ISS-2, ISS-99" }), /\n {2}- ISS-99 is not an issue on record\n/, "an unknown id");
  denied(question({ ids: "ISS-2, ISS-4" }), /\n {2}- ISS-4 is fixed; only open or reopened issues can be accepted\n/, "an id that isn't open or reopened");
  denied(question({ ids: "ISS-1" }), /\n {2}- ISS-1 is blocking, so the human can accept it unfixed only after 3 completed fix rounds of the approved architecture, and 0 have completed\n/, "a blocking issue before 3 rounds");
  denied(question({ labels: ["Accept all", "Keep open"] }), /\n {2}- no option is labelled exactly `Accept`\n/, "no exact Accept label");
  denied(question({ labels: ["accept", "Keep open"] }), /no option is labelled exactly `Accept`/, "the label is case-sensitive");
  denied(question({ labels: ["Accept"] }), /\n {2}- there is no option besides `Accept`; add one that leaves the issues as they are, for example `Keep open`\n/, "Accept only");
  denied(question({ labels: ["Accept", "Accept"] }), /there is no option besides `Accept`/, "Accept twice");
  denied(question({ multiSelect: true }), /\n {2}- multiSelect is true; the human gives one answer, so set it to false\n/, "multiSelect");

  const several = ask(s, asking(question({ ids: "ISS-1, ISS-99", labels: ["Accept"], multiSelect: true })));
  assert.equal(
    reason(several),
    `${NOT_ASKED}\n` +
      "  - there is no option besides `Accept`; add one that leaves the issues as they are, for example `Keep open`\n" +
      "  - multiSelect is true; the human gives one answer, so set it to false\n" +
      "  - ISS-1 is blocking, so the human can accept it unfixed only after 3 completed fix rounds of the approved architecture, and 0 have completed\n" +
      "  - ISS-99 is not an issue on record\n" +
      FORMAT,
    "every problem is listed at once",
  );

  const two = ask(s, asking(question({ ids: "ISS-2" }), question({ ids: "ISS-3", text: "Also this one?\nAccept unfixed: ISS-3" })));
  assert.equal(decision(two), "deny");
  assert.equal(reason(two), "angular-agentic-kit guardrail: ask one 'Accept ISS' question per AskUserQuestion call, with every issue on its Accept unfixed: line; this call has 2.");
  assert.deepEqual(statusOf(s), { ...OPEN4, "ISS-4": "fixed" }, "nothing is recorded");
});

test("issues in the fix round in progress can't be accepted", () => {
  const s = approvedSession();
  seed(s);
  assert.equal(decision(pre(s, MASTER, undefined, "Agent", { subagent_type: DEV_AGENT, description: "fix", prompt: "Issues: ISS-1, ISS-3, ISS-4\nFix them." }, "fix-call")), "ask");
  start(s, DEV_AGENT, "fix-lead");
  const out = ask(s, asking(question()));
  assert.equal(decision(out), "deny");
  assert.match(reason(out), /\n {2}- ISS-3 is in the batch of fix round 1 of 3, which is in progress\n/);
  assert.doesNotMatch(reason(out), /ISS-2/, "ISS-2 isn't in the batch, so it could be accepted");
  assert.equal(ask(s, asking(question({ ids: "ISS-2" }))), null);
});

test("only master-agent or the main session may ask the Accept ISS question", () => {
  const s = approvedSession();
  seed(s);
  const toolInput = asking(question({ ids: "ISS-2" }));
  for (const [agent, agentId] of [[DEV_AGENT, "lead-run"], [PLAN, "plan-run"], ["general-purpose", "helper-run"]]) {
    const out = ask(s, toolInput, agent, agentId);
    assert.equal(decision(out), "deny", agent);
    assert.match(reason(out), /only master-agent or the main session asks the human to accept issues, so [\w-]+ may not ask an? 'Accept ISS' question/);
    assert.equal(
      context(post(s, toolInput, answerFor(toolInput, "Accept"), agent, agentId)),
      `angular-agentic-kit guardrail: Not recorded: only master-agent or the main session records accepted issues, not ${agent.split(":").at(-1)}.\nNo issue was marked accepted.`,
      `${agent}'s answer isn't recorded either`,
    );
  }
  assert.equal(statusOf(s)["ISS-2"], "open");
  assert.equal(ask(s, toolInput, MASTER, "master-sub"), null, "master-agent started as a subagent may ask");
});

test("any answer other than Accept, or no answer found, records nothing", () => {
  const s = approvedSession();
  seed(s);
  const toolInput = asking(question());
  const key = toolInput.questions[0].question;
  const notRecorded = (why) => `angular-agentic-kit guardrail: Not recorded: ${why}\nNo issue was marked accepted.`;
  const missing = notRecorded("the human's answer to the 'Accept ISS' question wasn't found in the tool result.");
  const cases = [
    [answerFor(toolInput, "Keep open"), notRecorded('the human answered "Keep open", not "Accept".')],
    [answerFor(toolInput, "Accept ISS-2 only"), notRecorded('the human answered "Accept ISS-2 only", not "Accept".')], // free text typed under Other
    [answerFor(toolInput, "accept"), notRecorded('the human answered "accept", not "Accept".')],
    [answered(toolInput, {}), missing],
    [answered(toolInput, { "Some other question?": "Accept" }), missing],
    [answered(toolInput, { [key]: ["Accept"] }), missing],
    [{ questions: toolInput.questions }, missing],
    ["Error: the human dismissed the question", missing],
    [undefined, missing],
  ];
  for (const [response, expected] of cases) {
    const out = post(s, toolInput, response);
    assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUse");
    assert.equal(context(out), expected, JSON.stringify(response));
    assert.equal(out.decision, undefined, "the tool is never blocked");
  }
  assert.deepEqual(statusOf(s), OPEN4);
});

test("a blocking issue can be accepted only after 3 completed fix rounds", () => {
  const s = approvedSession();
  seed(s, ["storeTotal", "titleAlign"]);
  const toolInput = asking(question({ ids: "ISS-1, ISS-2", text: "Leave these unfixed?\nAccept unfixed: ISS-1, ISS-2" }));
  for (const round of [1, 2, 3]) {
    const early = ask(s, toolInput);
    assert.equal(decision(early), "deny", `after ${round - 1} rounds`);
    const completed = `${round - 1} ${round === 2 ? "has" : "have"} completed`;
    assert.match(reason(early), new RegExp(`ISS-1 is blocking, so the human can accept it unfixed only after 3 completed fix rounds of the approved architecture, and ${completed}\\n`));
    assert.equal(decision(pre(s, MASTER, undefined, "Agent", { subagent_type: DEV_AGENT, description: "fix", prompt: "Issues: ISS-1\nFix it." }, `fix-${round}`)), "ask");
    start(s, DEV_AGENT, `round-${round}`);
    const report = "Report.\n```yaml\nstatus: BLOCKED\nsummary_for_master: \"fix round\"\nwaves: []\ndeveloper_reports: []\n```";
    assert.equal(pre(s, DEV_AGENT, `round-${round}`, "SubagentHandback", { message: report }), null);
  }
  assert.equal(loadState(s).fixRounds[loadState(s).architecture.id], 3);
  assert.deepEqual(statusOf(s), { "ISS-1": "open", "ISS-2": "open" });

  assert.equal(ask(s, toolInput), null, "after 3 rounds the question is asked");
  assert.equal(context(post(s, toolInput, answerFor(toolInput, "Accept"))), "angular-agentic-kit guardrail: Recorded as accepted: ISS-1, ISS-2.");
  assert.deepEqual(statusOf(s), { "ISS-1": "accepted", "ISS-2": "accepted" });

  const noArchitecture = newSession();
  seed(noArchitecture, ["storeTotal"]);
  const out = ask(noArchitecture, asking(question({ ids: "ISS-1" })));
  assert.match(reason(out), /ISS-1 is blocking, so the human can accept it unfixed only after 3 completed fix rounds of the approved architecture, and this session has no approved architecture\n/);
});

test("the answer is checked again against the records as they are when it arrives", () => {
  const s = approvedSession();
  seed(s);
  const toolInput = asking(question());
  assert.equal(ask(s, toolInput), null);
  // While the human was deciding, ISS-2 was fixed.
  setIssueStatus(s, "ISS-2", "fixing", { by: "test" });
  setIssueStatus(s, "ISS-2", "fixed", { by: "test" });
  assert.equal(
    context(post(s, toolInput, answerFor(toolInput, "Accept"))),
    "angular-agentic-kit guardrail: Not recorded: the human answered Accept, but the question no longer checks out against the records:\n" +
      "  - ISS-2 is fixed; only open or reopened issues can be accepted\n" +
      "Ask again with the issues that are still open or reopened.\n" +
      "No issue was marked accepted.",
  );
  assert.deepEqual(statusOf(s), { ...OPEN4, "ISS-2": "fixed" }, "ISS-3 isn't accepted on its own either");

  // A fix round that took ISS-3 started while the human was deciding.
  const t = approvedSession();
  seed(t);
  assert.equal(ask(t, toolInput), null);
  assert.equal(decision(pre(t, MASTER, undefined, "Agent", { subagent_type: DEV_AGENT, description: "fix", prompt: "Issues: ISS-1, ISS-3, ISS-4" }, "fix-call")), "ask");
  start(t, DEV_AGENT, "fix-lead");
  assert.match(context(post(t, toolInput, answerFor(toolInput, "Accept"))), /^angular-agentic-kit guardrail: Not recorded: [^\n]*\n {2}- ISS-3 is in the batch of fix round 1 of 3, which is in progress\n/);
  assert.equal(issue(t, "ISS-2").status, "open");
});

test("while an issue file can't be read, an Accept ISS question is denied and the answer Accept records nothing", () => {
  const s = approvedSession();
  seed(s);
  const toolInput = asking(question());
  const notRecorded = (file) =>
    new RegExp(
      `^angular-agentic-kit guardrail: Not recorded: the human answered Accept, but issue records can't be read: ${file}; ` +
        "fix or remove them before continuing, then ask again\\.\\nNo issue was marked accepted\\.$",
    );
  // master-agent, and a plain session, whose other tool calls the guardrail lets through on an error.
  const callers = [MASTER, undefined];
  const checkDenied = (file) => {
    for (const agent of callers) {
      const out = pre(s, agent, undefined, "AskUserQuestion", toolInput);
      assert.equal(decision(out), "deny", `${agent ?? "plain session"} asks while ${file} can't be read`);
      assert.match(reason(out), new RegExp(`^${NOT_ASKED}\\n {2}- issue records can't be read: ${file}; fix or remove them before continuing\\n${FORMAT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
      assert.match(context(post(s, toolInput, answerFor(toolInput, "Accept"), agent)), notRecorded(file));
    }
  };

  // ISS-4, a blocking issue, cut short: the question's own issues can still be read.
  const cut = path.join(DATA, "issues", s, "ISS-4.json");
  const whole = readFileSync(cut, "utf8");
  writeFileSync(cut, whole.slice(0, 40));
  checkDenied("ISS-4\\.json \\(.*JSON.*\\)");
  assert.deepEqual(statusOf(s), { "ISS-1": "open", "ISS-2": "open", "ISS-3": "open" }, "nothing is accepted");
  writeFileSync(cut, whole);

  // A folder in an issue file's place can't be read at all.
  const folder = path.join(DATA, "issues", s, "ISS-5.json");
  mkdirSync(folder);
  checkDenied("ISS-5\\.json \\(EISDIR.*\\)");
  assert.deepEqual(statusOf(s), OPEN4, "nothing is accepted");
  rmSync(folder, { recursive: true });

  assert.equal(ask(s, toolInput), null, "once every issue file can be read the question is asked");
  assert.equal(context(post(s, toolInput, answerFor(toolInput, "Accept"))), "angular-agentic-kit guardrail: Recorded as accepted: ISS-2, ISS-3.");
});

test("questions with other headers are untouched, also next to an Accept ISS question", () => {
  const s = approvedSession();
  seed(s);
  // Look alike, but aren't the header: another case, and the earlier, longer header.
  for (const header of ["Accept iss", "Accept issues"]) {
    const plain = asking(question({ header, labels: ["Accept", "Keep open"] }));
    assert.equal(ask(s, plain), null, header);
    assert.equal(post(s, plain, answerFor(plain, "Accept")), null, `no output for ${header}`);
    assert.deepEqual(statusOf(s), OPEN4);
  }

  const scope = { question: "How far should the restyle go?", header: "Scope", options: [{ label: "Styling only" }], multiSelect: true };
  const mixed = asking(scope, question({ ids: "ISS-2" }));
  assert.equal(ask(s, mixed), null, "the other question's form isn't checked");
  const out = post(s, mixed, answered(mixed, { [scope.question]: "Styling only", [mixed.questions[1].question]: "Accept" }));
  assert.equal(context(out), "angular-agentic-kit guardrail: Recorded as accepted: ISS-2.");
  assert.deepEqual(statusOf(s), { ...OPEN4, "ISS-2": "accepted" });
});

test("normal sessions record acceptance too: the main session run with --agent, and a plain session", () => {
  for (const agent of [MASTER, undefined]) {
    const s = approvedSession();
    seed(s);
    const toolInput = asking(question({ ids: "ISS-3", text: "Leave it?\nAccept unfixed: ISS-3." }));
    assert.equal(ask(s, toolInput, agent), null, `${agent ?? "plain session"} may ask`);
    assert.equal(context(post(s, toolInput, answerFor(toolInput, "Accept"), agent)), "angular-agentic-kit guardrail: Recorded as accepted: ISS-3.");
    assert.equal(issue(s, "ISS-3").history.at(-1).by, "human");
  }

  const plain = newSession(); // no workflow, no issues
  const out = ask(plain, asking(question({ ids: "ISS-1" })), undefined);
  assert.equal(decision(out), "deny");
  assert.match(reason(out), /\n {2}- ISS-1 is not an issue on record\n/);
  assert.equal(ask(plain, asking(question({ header: "Library" })), undefined), null, "other questions in a plain session go through");
});
