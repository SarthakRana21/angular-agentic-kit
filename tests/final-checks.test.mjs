// Tests for developer-agent's no-report send-backs and the evidence of the hooks' checks:
// the separate allowance for replies without a Development Report, the reason naming the
// finished runs, the recorded final checks (build gate) and let-throughs, and their
// sections in the records file. Run: node --test tests/
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const SCRIPT = path.resolve("plugins/angular-kit/hooks/guardrails.mjs");
const START = path.resolve("plugins/angular-kit/hooks/subagent-start.mjs");
const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-final-"));

// The plan's evidence quotes package.json line 4, so the build script comes after it.
const PROJECT = mkdtempSync(path.join(tmpdir(), "angular-kit-final-project-"));
const writePackage = (build) =>
  writeFileSync(
    path.join(PROJECT, "package.json"),
    '{\n  "name": "fixture",\n  "dependencies": {\n    "@angular/core": "^19.2.0"\n  }' +
      (build === undefined ? "" : `,\n  "scripts": {\n    "build": ${JSON.stringify(build)}\n  }`) +
      "\n}\n",
  );
const PASSING = 'node -e "process.exit(0)"';
const FAILING = "node -e \"console.error('NG0001 broken'); process.exit(1)\"";
mkdirSync(path.join(PROJECT, "src", "app"), { recursive: true });
writePackage(PASSING);
writeFileSync(path.join(PROJECT, "package-lock.json"), "{}\n");
writeFileSync(path.join(PROJECT, "src", "app", "app.ts"), "export class App {}\n");
writeFileSync(path.join(PROJECT, "src", "app", "user.ts"), "export interface User { id: string }\n");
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
const taskStop = (session, taskId) =>
  run({ session_id: session, hook_event_name: "PostToolUse", agent_type: MASTER, tool_name: "TaskStop", tool_input: { task_id: taskId }, tool_response: { task_id: taskId } });
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? out?.decision ?? "none";
const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? out?.reason ?? "";

let sessionCounter = 0;
const newSession = () => `final-${process.pid}-${++sessionCounter}`;
const readJson = (...parts) => JSON.parse(readFileSync(path.join(DATA, ...parts), "utf8"));
const blocks = (s, name) => {
  try {
    return readFileSync(path.join(DATA, "blocks", s, name), "utf8");
  } catch {
    return null;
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
// developer-agent's COMPLETED report, carrying both developer reports verbatim.
const COMPLETED =
  "Report.\n```yaml\nstatus: COMPLETED\nsummary_for_master: \"built\"\n" +
  "ac_evidence:\n  - {ac: AC-1, tickets: [T-1], test: \"src/app/foo.spec.ts: holds items\"}\n" +
  "  - {ac: AC-2, tickets: [T-2], test: \"src/app/app.spec.ts: shows items\"}\n" +
  "developer_reports:\n" +
  ["typescript-developer", "ui-developer"].map((role) => `  - |\n${indent(devYaml(role))}\n`).join("") +
  "```";

const handoff = (s, name) => path.join(DATA, "handoff", s, name);
const readAll = (s, agent, agentId, extra = []) => {
  for (const file of [handoff(s, "plan.md"), ...extra, handoff(s, "integrity-rules.md")]) pre(s, agent, agentId, "Read", { file_path: file });
};

// A session whose architecture the human approved; developer-agent (LEAD) has started
// and read its hand-off files.
function approvedSession() {
  const s = newSession();
  assert.equal(stopPlan(s, "plan-run", PLAN_REPORT), null, "the plan checks out");
  start(s, ARCHITECT, "architect-run");
  readAll(s, ARCHITECT, "architect-run");
  assert.equal(stop(s, ARCHITECT, "architect-run", ARCHITECTURE_REPORT), null, "the architecture checks out");
  start(s, DEV_AGENT, LEAD);
  readAll(s, DEV_AGENT, LEAD, [handoff(s, "architecture.md")]);
  return s;
}

const readRecords = (s) => {
  const file = path.join(DATA, "handoff", s, "records.md");
  assert.notEqual(decision(pre(s, MASTER, undefined, "Read", { file_path: file })), "deny", "master-agent may read its session's records");
  return readFileSync(file, "utf8");
};

test("replies without a Development Report have their own allowance, so a bad report is still refused", () => {
  const s = approvedSession();
  for (let i = 1; i <= 3; i++) assert.equal(decision(stop(s, DEV_AGENT, LEAD, "T-1 is still active, waiting.")), "block", `no report ${i}`);
  assert.equal(stop(s, DEV_AGENT, LEAD, "T-1 is still active, waiting."), null, "the no-report allowance is used up");
  assert.equal(blocks(s, `${LEAD}.noreport`), "4");
  assert.equal(blocks(s, LEAD), null, "no refusal of a real report was counted");

  const bad = stop(s, DEV_AGENT, LEAD, "Report.\n```yaml\nstatus: COMPLETED\nac_evidence: []\n```");
  assert.equal(decision(bad), "block", "the real report is still checked");
  assert.match(reason(bad), /T-1 is todo/);

  // The same at handback, for another run.
  for (let i = 1; i <= 3; i++) assert.equal(decision(handback(s, DEV_AGENT, "lead-h", "Still waiting.")), "deny", `handback without a report ${i}`);
  assert.equal(handback(s, DEV_AGENT, "lead-h", "Still waiting."), null);
  const refused = handback(s, DEV_AGENT, "lead-h", "Report.\n```yaml\nstatus: COMPLETED\nac_evidence: []\n```");
  assert.equal(decision(refused), "deny", "a bad handed-back report is still refused");
  assert.match(reason(refused), /T-1 is todo[\s\S]*deliver your report again/);
});

test("a reply without a report, with nothing running, names the finished runs and their tickets", () => {
  const generic = approvedSession();
  const none = stop(generic, DEV_AGENT, LEAD, "Waiting for my developers.");
  assert.match(reason(none), /end your response with the Development Report YAML block \(status: COMPLETED, BLOCKED or STOPPED/);
  assert.doesNotMatch(reason(none), /finished|notifications/, "no developer runs on record: the generic reason");

  const s = approvedSession();
  start(s, TS_DEV, "ts-run");
  start(s, UI_DEV, "ui-run");
  assert.equal(stop(s, TS_DEV, "ts-run", devReport("typescript-developer")), null);
  assert.equal(stop(s, DEV_AGENT, LEAD, "Waiting for T-2."), null, "ui-run still runs, so developer-agent is only waiting");
  assert.equal(stop(s, UI_DEV, "ui-run", devReport("ui-developer")), null);

  // ui-run's SubagentStop came first; its task notification hasn't reached developer-agent.
  const out = stop(s, DEV_AGENT, LEAD, "Waiting for T-2.");
  assert.equal(decision(out), "block");
  assert.equal(
    reason(out),
    "angular-agentic-kit guardrail: you ended your turn without your Development Report, and by the hook's records no developer run is running or waiting to start.\n" +
      "These runs have finished:\n  - ts-run (typescript-developer): T-1 done\n  - ui-run (ui-developer): T-2 done\n" +
      "Their task notifications may still be on the way; they will arrive while you work. " +
      "Don't end your turn to wait for them: run the wave check now (Step 3), then start the next wave if tickets remain, " +
      "or deliver your Development Report (status: COMPLETED, BLOCKED or STOPPED, verification, developer_reports, ...) once you have each run's report.",
  );
  assert.doesNotMatch(reason(out), /status: DONE/, "no report text in the reason");
});

test("a run stopped before it reported is named too, with STOPPED as the way to report", () => {
  const s = approvedSession();
  start(s, TS_DEV, "ts-run");
  start(s, UI_DEV, "ui-run");
  assert.equal(stop(s, TS_DEV, "ts-run", devReport("typescript-developer")), null);
  assert.equal(taskStop(s, "ui-run"), null);
  const text = reason(stop(s, DEV_AGENT, LEAD, "Waiting for ui-run."));
  assert.match(text, /These runs have finished:\n {2}- ts-run \(typescript-developer\): T-1 done\n/);
  assert.match(text, /These runs were stopped before they reported:\n {2}- ui-run \(ui-developer\)\n/);
  assert.match(text, /start nothing new \(rule 8\), and deliver your Development Report with status: STOPPED/);
  assert.doesNotMatch(text, /wave check/, "no checks on a stopped run's half-written files");
});

test("each final check is recorded with its build result, duplicates and outcome, and let-throughs too", () => {
  const s = approvedSession();
  assert.equal(stop(s, TS_DEV, "ts-run", devReport("typescript-developer")), null);
  assert.equal(stop(s, UI_DEV, "ui-run", devReport("ui-developer")), null);
  const empty = readRecords(s);
  assert.match(empty, /## Final checks\n\nNone yet\.\n/);
  assert.match(empty, /## Let through after the send-back limit\n\nNone\.\n/);
  const checks = () => readJson("finalchecks", s, `${LEAD}.json`);

  writePackage(FAILING);
  const failed = stop(s, DEV_AGENT, LEAD, COMPLETED);
  assert.equal(decision(failed), "block");
  assert.match(reason(failed), /npm run build` failed \(exit code 1\)[\s\S]*NG0001 broken/);
  const [first] = checks();
  assert.match(first.at, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(
    { ...first, at: undefined },
    { at: undefined, event: "SubagentStop", build: { command: "npm run build", result: "failed", exitCode: 1 }, duplicates: [], injections: [], outcome: "sent back" },
  );

  assert.equal(decision(stop(s, DEV_AGENT, LEAD, COMPLETED)), "block");
  assert.equal(decision(stop(s, DEV_AGENT, LEAD, COMPLETED)), "block");
  assert.equal(stop(s, DEV_AGENT, LEAD, COMPLETED), null, "let through after three send-backs");
  assert.deepEqual(checks().map((c) => c.outcome), ["sent back", "sent back", "sent back", "let through after the send-back limit"]);
  const [letThrough, ...more] = readJson("letthrough", s, `${LEAD}.json`);
  assert.deepEqual(more, []);
  assert.deepEqual(
    { ...letThrough, at: undefined, reason: undefined },
    { at: undefined, reason: undefined, agentId: LEAD, agent: "developer-agent", event: "SubagentStop", allowance: "report" },
  );
  assert.match(letThrough.reason, /end-of-task checks failed[\s\S]*npm run build` failed \(exit code 1\)/);

  // Resumed (SendMessage): a fresh allowance; the fixed build passes at handback.
  writePackage(PASSING);
  start(s, DEV_AGENT, LEAD);
  assert.equal(handback(s, DEV_AGENT, LEAD, COMPLETED), null, "the build passes");
  assert.deepEqual(checks().at(-1).build, { command: "npm run build", result: "passed", exitCode: 0 });
  assert.deepEqual([checks().at(-1).event, checks().at(-1).outcome], ["SubagentHandback", "passed"]);

  writeFileSync(path.join(PROJECT, "src", "app", "account.ts"), "export interface User { name: string }\n");
  try {
    start(s, DEV_AGENT, LEAD);
    assert.equal(decision(stop(s, DEV_AGENT, LEAD, COMPLETED)), "block");
    const duplicate = checks().at(-1);
    assert.deepEqual(duplicate.duplicates, ["interface `User` is declared in src/app/account.ts and src/app/user.ts"]);
    assert.equal(duplicate.outcome, "sent back");
  } finally {
    git("clean", "-fq", "src/app/account.ts");
  }

  writePackage(undefined);
  start(s, DEV_AGENT, LEAD);
  assert.equal(stop(s, DEV_AGENT, LEAD, COMPLETED), null);
  assert.deepEqual(checks().at(-1).build, { result: "skipped", reason: 'package.json has no "build" script' });
  writePackage(PASSING);

  const records = readRecords(s);
  const section = (text, title) => text.split(`## ${title}\n\n`)[1].split("\n\n## ")[0];
  const at = String.raw`\d{4}-\d\d-\d\dT[\d:.]+Z`;
  const lines = section(records, "Final checks").trimEnd().split("\n");
  assert.equal(lines.length, 7, section(records, "Final checks"));
  const failedLine = String.raw`^- ${at}, at SubagentStop: build ${"`"}npm run build${"`"} failed \(exit code 1\); duplicate interfaces: none; presentational components that inject: none; outcome: `;
  assert.match(lines[0], new RegExp(`${failedLine}sent back$`));
  assert.match(lines[3], new RegExp(`${failedLine}let through after the send-back limit$`));
  assert.match(lines[4], new RegExp(`^- ${at}, at SubagentHandback: build ${"`"}npm run build${"`"} passed; duplicate interfaces: none; presentational components that inject: none; outcome: passed$`));
  assert.match(lines[5], /duplicate interfaces: interface `User` is declared in src\/app\/account\.ts and src\/app\/user\.ts; presentational components that inject: none; outcome: sent back$/);
  assert.match(lines[6], /: build skipped: package\.json has no "build" script; duplicate interfaces: none; presentational components that inject: none; outcome: passed$/);

  const letThroughs = section(records, "Let through after the send-back limit");
  assert.match(
    letThroughs,
    new RegExp(String.raw`^- ${at}: developer-agent run ${LEAD}, at SubagentStop \(report check\)\. Let through: you reported COMPLETED, but the end-of-task checks failed:`),
  );
  assert.match(letThroughs, /\n {4}- `npm run build` failed \(exit code 1\):\n[\s\S]*\n {2}Find the root cause/, "a reason's later lines stay inside its list item");

  // A new developer-agent run lists only its own final checks; the old run's stay on record.
  start(s, DEV_AGENT, "lead-2");
  const next = readRecords(s);
  assert.equal(section(next, "Final checks"), "None yet.");
  assert.equal(section(next, "Let through after the send-back limit"), letThroughs, "let-throughs are kept");
  assert.equal(readJson("finalchecks", s, `${LEAD}.json`).length, 7);
});

test("a let-through of any agent's report is recorded and listed, a missing report too", () => {
  const s = newSession();
  for (let i = 1; i <= 3; i++) assert.equal(decision(stopPlan(s, "plan-late", "Here is the plan, no contract.")), "block");
  assert.equal(stopPlan(s, "plan-late", "Here is the plan, no contract."), null);
  const [entry] = readJson("letthrough", s, "plan-late.json");
  assert.deepEqual([entry.agent, entry.agentId, entry.event, entry.allowance], ["plan-agent", "plan-late", "SubagentStop", "report"]);
  assert.match(entry.reason, /^end your response with the Output Contract YAML block/);

  const lead = approvedSession();
  for (let i = 1; i <= 4; i++) handback(lead, DEV_AGENT, LEAD, "Still waiting.");
  const records = readRecords(lead);
  assert.match(
    records,
    new RegExp(
      String.raw`## Let through after the send-back limit\n\n- [\dT:.Z-]+: developer-agent run ${LEAD}, at SubagentHandback \(no complete report yet\)\. Let through: end your response with the Development Report`,
    ),
  );
});

// developer-agent's BLOCKED report carrying the given developer reports (YAML text).
const leadReport = (reports) =>
  "Report.\n```yaml\nstatus: BLOCKED\nsummary_for_master: \"stopping here\"\ndeveloper_reports:\n" +
  reports.map((yaml) => `  - |\n${indent(yaml)}\n`).join("") +
  "```";
const TS_YAML = devYaml("typescript-developer");
const UI_YAML = devYaml("ui-developer");
const UI_CHANGED = UI_YAML.replace('files_changed: ["src/app/app.ts"]', "files_changed: [src/app/app.ts]");
const NOT_YET =
  "By the hook's records these runs have finished; their task notifications may still be on the way and will arrive while you work. " +
  "Deliver your report once you have each of these runs' reports";
const CHANGED_REASON = (names) =>
  `your report must include each developer run's final report verbatim, so master-agent loses nothing. Missing or changed: ${names}. ` +
  "Copy each developer's YAML report exactly as written, under developer_reports: same characters, no HTML escaping (keep < and >).";

function reportedSession() {
  const s = approvedSession();
  assert.equal(stop(s, TS_DEV, "ts-run", devReport("typescript-developer")), null);
  assert.equal(stop(s, UI_DEV, "ui-run", devReport("ui-developer")), null);
  return s;
}

test("a developer report missing from developer-agent's report entirely counts as not received yet", () => {
  const s = reportedSession();
  const out = stop(s, DEV_AGENT, LEAD, leadReport([UI_YAML]));
  assert.equal(decision(out), "block");
  assert.equal(
    reason(out),
    "angular-agentic-kit guardrail: your report must include each developer run's final report verbatim, and these runs' reports aren't in it: " +
      `typescript-developer (run ts-run). ${NOT_YET}, copied exactly as written under developer_reports.`,
  );
  assert.deepEqual([blocks(s, `${LEAD}.noreport`), blocks(s, LEAD)], ["1", null], "counted under the no-report allowance");

  for (let i = 2; i <= 3; i++) assert.equal(decision(stop(s, DEV_AGENT, LEAD, leadReport([UI_YAML]))), "block");
  assert.equal(stop(s, DEV_AGENT, LEAD, leadReport([UI_YAML])), null, "the no-report allowance is used up");
  const changed = stop(s, DEV_AGENT, LEAD, leadReport([TS_YAML, UI_CHANGED]));
  assert.equal(reason(changed), `angular-agentic-kit guardrail: ${CHANGED_REASON("ui-developer (run ui-run)")}`, "a changed report is still refused");
  assert.equal(blocks(s, LEAD), "1");
});

test("a changed developer report keeps the report allowance, and naming the run counts as having it", () => {
  const s = reportedSession();
  assert.equal(reason(stop(s, DEV_AGENT, LEAD, leadReport([TS_YAML, UI_CHANGED]))), `angular-agentic-kit guardrail: ${CHANGED_REASON("ui-developer (run ui-run)")}`);
  assert.deepEqual([blocks(s, LEAD), blocks(s, `${LEAD}.noreport`)], ["1", null]);

  // No line of ts-run's report is there, but the message names the run.
  const named = stop(s, DEV_AGENT, LEAD, leadReport([UI_YAML]).replace("stopping here", "ts-run's report is lost"));
  assert.equal(reason(named), `angular-agentic-kit guardrail: ${CHANGED_REASON("typescript-developer (run ts-run)")}`);
  assert.equal(blocks(s, LEAD), "2");
});

test("developer-agent's own top-level lines don't count as a copy of a developer report", () => {
  const s = reportedSession();
  // A retry of T-1 that differs from ts-run's report only in its status lines.
  const retry = TS_YAML.replace("status: DONE", "status: BLOCKED").replace("status: done", "status: blocked");
  assert.equal(stop(s, TS_DEV, "ts-retry", "Blocked.\n```yaml\n" + retry + "```"), null);
  // The lead's own `status: BLOCKED` equals the retry's line, but sits at the top level.
  const out = stop(s, DEV_AGENT, LEAD, leadReport([TS_YAML, UI_YAML]));
  assert.match(reason(out), /these runs' reports aren't in it: typescript-developer \(run ts-retry\)\./);
  assert.equal(blocks(s, `${LEAD}.noreport`), "1");
});

test("absent and changed reports together give one reason, under the report allowance", () => {
  const s = reportedSession();
  const out = stop(s, DEV_AGENT, LEAD, leadReport([UI_CHANGED]));
  assert.equal(
    reason(out),
    `angular-agentic-kit guardrail: ${CHANGED_REASON("ui-developer (run ui-run)")}\nNot in your report at all: typescript-developer (run ts-run). ${NOT_YET}.`,
  );
  assert.deepEqual([blocks(s, LEAD), blocks(s, `${LEAD}.noreport`)], ["1", null]);
  assert.equal(stop(s, DEV_AGENT, LEAD, leadReport([TS_YAML, UI_YAML])), null, "both verbatim pass");
});

test("the records file words each build result: timed out, did not finish, failed, skipped, passed", async () => {
  process.env.CLAUDE_PLUGIN_DATA = DATA;
  const lib = (file) => import(pathToFileURL(path.resolve("plugins/angular-kit/lib", file)).href);
  const { recordFinalCheck, saveState } = await lib("workflow-state.mjs");
  const { recordsText } = await lib("records.mjs");
  const s = newSession();
  saveState(s, { developerAgentRun: { agentId: "lead-t", at: new Date().toISOString() } });
  const check = (build, outcome) => recordFinalCheck(s, "lead-t", { event: "SubagentStop", build, duplicates: [], outcome });
  check({ command: "npm run build", result: "timed out", exitCode: null }, "sent back");
  check({ command: "pnpm run build", result: "did not finish", exitCode: null, reason: "angular-agentic-kit: could not start pnpm: spawn pnpm ENOENT" }, "sent back");
  check({ command: "npm run build", result: "failed", exitCode: 2 }, "let through after the send-back limit");
  check({ result: "skipped", reason: 'package.json has no "build" script' }, "passed");
  check({ command: "npm run build", result: "passed", exitCode: 0 }, "passed");
  const section = recordsText(s).split("## Final checks\n\n")[1].split("\n\n## ")[0];
  assert.deepEqual(
    section.split("\n").map((line) => line.replace(/^- \S+, at SubagentStop: /, "")),
    [
      "build `npm run build` timed out and was stopped; duplicate interfaces: none; outcome: sent back",
      "build `pnpm run build` did not finish: angular-agentic-kit: could not start pnpm: spawn pnpm ENOENT; duplicate interfaces: none; outcome: sent back",
      "build `npm run build` failed (exit code 2); duplicate interfaces: none; outcome: let through after the send-back limit",
      'build skipped: package.json has no "build" script; duplicate interfaces: none; outcome: passed',
      "build `npm run build` passed; duplicate interfaces: none; outcome: passed",
    ],
  );
});

// The architecture with a component map: App (existing, smart) feeds ItemList (new,
// presentational, built by T-2) the store's items.
const TREE_ARCHITECTURE_REPORT = ARCHITECTURE_REPORT.replace(
  "tickets:\n",
  '  components:\n    - name: "ItemList"\n      file: "src/app/item-list.ts"\n      selector: "app-item-list"\n' +
    '      inputs: ["items: InputSignal<readonly string[]>"]\n      outputs: []\n      uses: []\n' +
    "component_tree:\n  - name: App\n    kind: smart\n    existing: true\n    file: src/app/app.ts\n    injects: [Foo]\n    children: [{ name: ItemList }]\n" +
    '  - name: ItemList\n    kind: presentational\n    parent: App\n    data_in: [{ input: items, from: "App ← Foo.items" }]\n' +
    "tickets:\n",
).replace(ticketYaml(T2), ticketYaml({ ...T2, create: '["src/app/item-list.ts"]' }).replace("implements: []", "implements: [ItemList]"));
const TREE_MAP = [
  "COMPONENT MAP                          ticket",
  "App  [smart · existing]  injects Foo   src/app/app.ts",
  "└─ ItemList  [dumb]                    T-2",
  "     ↓ items  ← App ← Foo.items",
  "DATA FLOW",
  "  down:  Foo ─signals─▶ App ─inputs─▶ ItemList",
  "  up:    none",
  "CHECKS  1 component in tree · 0 smart, 1 dumb (+1 existing) · every input fed · every output handled · no dumb component injects a service · no cycles",
].join("\n");

test("the component map is recorded with the architecture, and a presentational component that injects fails the final checks", () => {
  const s = newSession();
  assert.equal(stopPlan(s, "plan-run", PLAN_REPORT), null);
  start(s, ARCHITECT, "architect-run");
  readAll(s, ARCHITECT, "architect-run");
  const noTree = TREE_ARCHITECTURE_REPORT.replace(/component_tree:[\s\S]*?(?=tickets:)/, "");
  assert.match(reason(stop(s, ARCHITECT, "architect-run", noTree)), /the architecture has components but no `component_tree`/);
  assert.equal(stop(s, ARCHITECT, "architect-run", TREE_ARCHITECTURE_REPORT), null, "the architecture checks out");

  const section = (text, title) => text.split(`## ${title}\n\n`)[1].split("\n\n## ")[0];
  const proposed = section(readRecords(s), "Component map");
  assert.match(proposed, /^Architecture \S+ \(proposed\), rendered by the hook from its component_tree\. Show it to the human verbatim, in a code block, after the design\.\n\n```text\n/);
  assert.equal(proposed.split("```text\n")[1], `${TREE_MAP}\n\`\`\``);
  assert.ok(readFileSync(handoff(s, "architecture.md"), "utf8").endsWith(`\n## Component map\n\n\`\`\`text\n${TREE_MAP}\n\`\`\`\n`));

  start(s, DEV_AGENT, LEAD);
  readAll(s, DEV_AGENT, LEAD, [handoff(s, "architecture.md")]);
  assert.match(section(readRecords(s), "Component map"), /^Architecture \S+ \(approved\)/);
  assert.equal(stop(s, TS_DEV, "ts-run", devReport("typescript-developer")), null);
  assert.equal(stop(s, UI_DEV, "ui-run", devReport("ui-developer")), null);

  const file = path.join(PROJECT, "src", "app", "item-list.ts");
  const component = (body) =>
    "import { Component, inject, input } from '@angular/core';\nimport { Foo } from './foo';\n\n" +
    `@Component({ selector: 'app-item-list', template: '' })\nexport class ItemList {\n${body}}\n`;
  try {
    writeFileSync(file, component("  private readonly foo = inject(Foo);\n  readonly items = input.required<readonly string[]>();\n"));
    const refused = stop(s, DEV_AGENT, LEAD, COMPLETED);
    assert.equal(decision(refused), "block");
    const finding =
      "src/app/item-list.ts:6: ItemList is presentational in the approved component tree, but it injects Foo (`inject(Foo)`); " +
      "take the data through input() and report events through output(), and let its smart parent inject the state";
    assert.ok(reason(refused).includes(`end-of-task checks failed:\n  - ${finding}\n`), reason(refused));
    const checks = () => readJson("finalchecks", s, `${LEAD}.json`);
    assert.deepEqual([checks().at(-1).injections, checks().at(-1).outcome], [[finding], "sent back"]);

    writeFileSync(file, component("  readonly items = input.required<readonly string[]>();\n"));
    assert.equal(stop(s, DEV_AGENT, LEAD, COMPLETED), null, "inputs only: the final checks pass");
    assert.deepEqual([checks().at(-1).injections, checks().at(-1).outcome], [[], "passed"]);
    const lines = section(readRecords(s), "Final checks").split("\n");
    assert.match(lines[0], new RegExp(`presentational components that inject: ${finding.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}; outcome: sent back$`));
    assert.match(lines[1], /; presentational components that inject: none; outcome: passed$/);
  } finally {
    git("clean", "-fq", "src/app/item-list.ts");
  }
});
