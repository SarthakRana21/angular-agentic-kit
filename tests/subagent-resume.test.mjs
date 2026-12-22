// Tests that a resumed agent's SubagentStart changes no workflow records.
// Claude Code fires SubagentStart again, with the same agent_id, each time a background
// agent resumes (after a task notification, or a SendMessage). Run: node --test tests/
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const SCRIPT = path.resolve("plugins/angular-kit/hooks/guardrails.mjs");
const START = path.resolve("plugins/angular-kit/hooks/subagent-start.mjs");
const PROJECT = mkdtempSync(path.join(tmpdir(), "angular-kit-resume-project-"));
mkdirSync(path.join(PROJECT, "src", "app"), { recursive: true });
writeFileSync(path.join(PROJECT, "package.json"), '{\n  "name": "fixture",\n  "dependencies": {\n    "@angular/core": "^19.2.0"\n  }\n}\n');
writeFileSync(path.join(PROJECT, "src", "app", "app.ts"), "export class App {}\n");
execFileSync("git", ["init", "-q"], { cwd: PROJECT });
const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-resume-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;
const { hasDeveloperRecords, knownDeveloperRun, loadState } = await import(
  pathToFileURL(path.resolve("plugins/angular-kit/lib/workflow-state.mjs")).href
);

let sessionCounter = 0;
const newSession = () => `resume-${process.pid}-${++sessionCounter}`;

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
const start = (session, agent, agentId) =>
  runScript(START, { session_id: session, hook_event_name: "SubagentStart", agent_type: agent, agent_id: agentId }).hookSpecificOutput
    .additionalContext;
// developer-agent asks for a developer run; the guardrail reserves a slot for it.
const send = (session, role, toolUseId) => {
  assert.equal(pre(session, DEV_AGENT, LEAD, "Agent", { subagent_type: role, description: toolUseId }, toolUseId), null, `dispatch ${toolUseId}`);
};

const files = (kind, session) => {
  try {
    return readdirSync(path.join(DATA, kind, session)).sort();
  } catch {
    return [];
  }
};

const PLAN_REPORT =
  "Plan...\n```yaml\nstatus: VERIFIED_PLAN\nintent_confirmed_by_human: true\n" +
  'angular_context:\n  version: "19.2.0"\n' +
  "evidence:\n  - claim: \"Angular 19.2\"\n    source: \"package.json:4\"\n    quote: '\"@angular/core\": \"^19.2.0\"'\n" +
  'acceptance_criteria:\n  - id: AC-1\n    description: "the store holds the items"\n    verify: "unit test"\n' +
  '  - id: AC-2\n    description: "the app shows the items"\n    verify: "browser"\n' +
  "constraints: []\n```";

const T1 = { id: "T-1", layer: "logic", covers: "AC-1", modify: "[]", create: '["src/app/foo.ts"]', files: ["src/app/foo.ts"] };
const T2 = { id: "T-2", layer: "ui", covers: "AC-2", modify: '["src/app/app.ts"]', create: "[]", files: ["src/app/app.ts"] };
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

const devYaml = (role) => {
  const t = role === "ui-developer" ? T2 : T1;
  return (
    `status: DONE\nrole: ${role}\ntickets:\n  - id: ${t.id}\n    status: done\n` +
    `    files_changed: ["${t.files[0]}"]\n    acceptance_evidence: []\n    blocked_reason: ""\n` +
    "notes_for_other_layer: []\nreuse_opportunities: []\n"
  );
};
const devReport = (role) => "Done.\n```yaml\n" + devYaml(role) + "```";
const indent = (text) => text.trimEnd().split("\n").map((l) => `    ${l}`).join("\n");
const leadReport = (roles) =>
  "Report.\n```yaml\nstatus: BLOCKED\nsummary_for_master: \"stopping here\"\ndeveloper_reports:\n" +
  roles.map((role) => `  - |\n${indent(devYaml(role))}\n`).join("") +
  "```";

const handoff = (s, name) => path.join(DATA, "handoff", s, name);
const SKILL = (role) => path.resolve("plugins/angular-kit/skills", role, "SKILL.md");
const readAll = (s, agent, agentId, extra = []) => {
  for (const file of [handoff(s, "plan.md"), ...extra, handoff(s, "integrity-rules.md")]) {
    const decision = pre(s, agent, agentId, "Read", { file_path: file })?.hookSpecificOutput?.permissionDecision;
    assert.equal(decision, "allow", `${agentId} reads ${file}`);
  }
};

// A session whose architecture the human approved: developer-agent (LEAD) has started
// and read its hand-off files.
function approvedSession() {
  const s = newSession();
  stopPlan(s, "plan-run", PLAN_REPORT);
  start(s, ARCHITECT, "architect-run");
  readAll(s, ARCHITECT, "architect-run");
  assert.equal(stop(s, ARCHITECT, "architect-run", ARCHITECTURE_REPORT), null, "the architecture checks out");
  start(s, DEV_AGENT, LEAD);
  readAll(s, DEV_AGENT, LEAD, [handoff(s, "architecture.md")]);
  return s;
}

test("a resumed developer-agent keeps the running markers, saved reports and reservations", () => {
  const s = approvedSession();
  const first = loadState(s);
  send(s, TS_DEV, "t1");
  send(s, UI_DEV, "u1");
  send(s, UI_DEV, "u2");
  start(s, TS_DEV, "ts-run"); // claims t1
  start(s, UI_DEV, "ui-run"); // claims u1; u2 stays reserved
  assert.equal(stop(s, TS_DEV, "ts-run", devReport("typescript-developer")), null);

  const context = start(s, DEV_AGENT, LEAD); // resumed after ts-run's notification
  assert.match(context, /# Read these files first[\s\S]*approved architecture: .*architecture\.md/, "a resume still gets the read-first index");
  assert.match(context, /# Ticket board[\s\S]*- T-1 \(logic\): done[\s\S]*- T-2 \(ui\): todo/, "and the ticket board");

  assert.deepEqual(files("running", s), ["ui-run"], "the running developer is still on record");
  assert.deepEqual(files("reports", s), ["ts-run.md"], "the saved report is kept");
  assert.deepEqual(files("pending", s), ["u2.json"], "the open reservation is kept");
  const after = loadState(s);
  assert.deepEqual(after.developerAgentRun, first.developerAgentRun, "the run keeps its agent id and start time");
  assert.equal(after.approvedArchitectureId, first.approvedArchitectureId);
});

test("a developer-agent start with a new agent_id still clears the records and records the approval", () => {
  const s = approvedSession();
  send(s, TS_DEV, "t1");
  send(s, UI_DEV, "u1");
  send(s, UI_DEV, "u2");
  start(s, TS_DEV, "ts-run");
  start(s, UI_DEV, "ui-run");
  assert.equal(stop(s, TS_DEV, "ts-run", devReport("typescript-developer")), null);

  // Drop the recorded approval, to see the new run record it again.
  const state = loadState(s);
  delete state.approvedArchitectureId;
  writeFileSync(path.join(DATA, "sessions", `${s}.json`), JSON.stringify(state));

  const context = start(s, DEV_AGENT, "lead-run-2");
  for (const kind of ["running", "reports", "pending", "stopped"]) assert.deepEqual(files(kind, s), [], `${kind} cleared`);
  const after = loadState(s);
  assert.equal(after.developerAgentRun.agentId, "lead-run-2");
  assert.equal(after.approvedArchitectureId, after.architecture.id, "the new run records the approval");
  assert.match(context, /# Ticket board[\s\S]*- T-1 \(logic\): done/, "ticket statuses stay");
});

test("a resumed developer neither takes another run's reservation nor comes back as running", () => {
  const s = approvedSession();
  send(s, UI_DEV, "u1");
  send(s, UI_DEV, "u2");
  start(s, UI_DEV, "ui-run"); // claims u1
  assert.deepEqual(files("pending", s), ["u2.json"]);

  const resumed = start(s, UI_DEV, "ui-run"); // resumed while still running
  assert.match(resumed, /You are ui-developer[\s\S]*- T-2: src\/app\/app\.ts/, "a resume still gets its layer");
  assert.deepEqual(files("pending", s), ["u2.json"], "a resume while running takes no reservation");
  assert.deepEqual(files("running", s), ["ui-run"]);

  assert.equal(stop(s, UI_DEV, "ui-run", devReport("ui-developer")), null);
  assert.deepEqual(files("running", s), [], "the report ends the run");
  start(s, UI_DEV, "ui-run"); // resumed with SendMessage after it reported
  assert.deepEqual(files("pending", s), ["u2.json"], "a resume after the report takes no reservation");
  assert.deepEqual(files("running", s), [], "and isn't marked running again");

  start(s, UI_DEV, "ui-run-2"); // the run u2 was reserved for
  assert.deepEqual(files("pending", s), [], "a new run claims the reservation");
  assert.deepEqual(files("running", s), ["ui-run-2"]);
});

test("a stopped developer that resumes isn't marked running again", () => {
  const s = approvedSession();
  send(s, TS_DEV, "t1");
  start(s, TS_DEV, "ts-run");
  assert.equal(
    run({
      session_id: s,
      hook_event_name: "PostToolUse",
      agent_type: "angular-agentic-kit:master-agent",
      tool_name: "TaskStop",
      tool_input: { task_id: "ts-run" },
      tool_response: { task_id: "ts-run" },
    }),
    null,
  );
  assert.deepEqual(files("running", s), []);
  send(s, TS_DEV, "t2");
  start(s, TS_DEV, "ts-run");
  assert.deepEqual(files("running", s), [], "still stopped");
  assert.deepEqual(files("pending", s), ["t2.json"], "t2 stays for the run it was reserved for");
});

test("developer-agent resumed while a developer still runs isn't checked when it stops to wait", () => {
  const s = approvedSession();
  send(s, TS_DEV, "t1");
  send(s, UI_DEV, "u1");
  start(s, TS_DEV, "ts-run");
  start(s, UI_DEV, "ui-run");
  assert.equal(stop(s, DEV_AGENT, LEAD, "Waiting for both developers."), null);

  assert.equal(stop(s, TS_DEV, "ts-run", devReport("typescript-developer")), null);
  start(s, DEV_AGENT, LEAD); // resumed by ts-run's task notification
  for (let i = 1; i <= 4; i++) {
    assert.equal(stop(s, DEV_AGENT, LEAD, "Waiting for ui-developer."), null, `wait ${i}: ui-run still runs`);
  }
  assert.deepEqual(files("blocks", s).filter((name) => name === LEAD), [], "waiting used none of the run's blocks");

  assert.equal(stop(s, UI_DEV, "ui-run", devReport("ui-developer")), null);
  start(s, DEV_AGENT, LEAD); // resumed by ui-run's task notification
  const missing = stop(s, DEV_AGENT, LEAD, leadReport(["ui-developer"]));
  assert.equal(missing?.decision, "block", "ts-run's report is still on record and must be passed on");
  assert.match(missing.reason, /these runs' reports aren't in it: typescript-developer \(run ts-run\)\. By the hook's records these runs have finished/);
  assert.equal(stop(s, DEV_AGENT, LEAD, leadReport(["typescript-developer", "ui-developer"])), null, "both reports verbatim pass");
});

test("knownDeveloperRun reads the records without creating session folders", () => {
  const s = newSession();
  assert.equal(knownDeveloperRun(s, "ts-run"), false);
  for (const kind of ["running", "reports", "stopped", "blocks", "pending"]) {
    assert.equal(existsSync(path.join(DATA, kind, s)), false, `no ${kind} folder`);
  }
  assert.equal(hasDeveloperRecords(s), false);

  for (const [kind, name] of [["running", "a"], ["reports", "b.md"], ["stopped", "c.json"], ["blocks", "d"]]) {
    mkdirSync(path.join(DATA, kind, s), { recursive: true });
    writeFileSync(path.join(DATA, kind, s, name), "x");
  }
  for (const id of ["a", "b", "c", "d"]) assert.equal(knownDeveloperRun(s, id), true, id);
  assert.equal(knownDeveloperRun(s, "e"), false);
});

test("a resumed run is checked again and developer-agent gets a fresh block allowance", () => {
  const s = approvedSession();
  // The handed-back report passed, so this run's SubagentStop isn't checked again...
  assert.equal(pre(s, DEV_AGENT, LEAD, "SubagentHandback", { message: leadReport([]) }), null, "a valid BLOCKED report passes");
  assert.deepEqual(files("checked", s), [LEAD]);
  assert.equal(stop(s, DEV_AGENT, LEAD, "no report here"), null, "already checked at handback");

  // ...until it resumes (SendMessage): the new report it gives is checked.
  start(s, DEV_AGENT, LEAD);
  assert.deepEqual(files("checked", s), [], "the resume drops the mark");
  for (let i = 1; i <= 3; i++) assert.equal(stop(s, DEV_AGENT, LEAD, "no report here")?.decision, "block", `block ${i}`);
  assert.equal(stop(s, DEV_AGENT, LEAD, "no report here"), null, "allowance used up");

  start(s, DEV_AGENT, LEAD); // resumed again: a fresh allowance
  assert.equal(stop(s, DEV_AGENT, LEAD, "no report here")?.decision, "block", "checked again after the resume");
});

test("a resumed developer-agent gets both allowances back: no-report send-backs and report checks", () => {
  const s = approvedSession();
  for (let i = 1; i <= 3; i++) assert.equal(stop(s, DEV_AGENT, LEAD, "Waiting.")?.decision, "block", `no report ${i}`);
  assert.equal(stop(s, DEV_AGENT, LEAD, "Waiting."), null, "no-report allowance used up");
  assert.equal(stop(s, DEV_AGENT, LEAD, leadReport(["typescript-developer"]).replace("BLOCKED", "COMPLETED"))?.decision, "block", "a real report is checked");
  assert.deepEqual(files("blocks", s), [LEAD, `${LEAD}.noreport`]);

  start(s, DEV_AGENT, LEAD); // resumed by a task notification
  assert.deepEqual(files("blocks", s), [], "both counters are reset");
  assert.equal(stop(s, DEV_AGENT, LEAD, "Waiting.")?.decision, "block", "sent back again for no report");
});

test("a developer's block count survives its resume, as a record of the run", () => {
  const s = approvedSession();
  send(s, TS_DEV, "t1");
  start(s, TS_DEV, "ts-run");
  assert.equal(stop(s, TS_DEV, "ts-run", "no report")?.decision, "block");
  start(s, TS_DEV, "ts-run");
  assert.deepEqual(files("blocks", s), ["ts-run"]);
  assert.equal(knownDeveloperRun(s, "ts-run"), true);
});
