// Tests for plugins/angular-kit/hooks/guardrails.mjs and the workflow part of
// hooks/subagent-start.mjs. Run: node --test tests/
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const SCRIPT = path.resolve("plugins/angular-kit/hooks/guardrails.mjs");
const START = path.resolve("plugins/angular-kit/hooks/subagent-start.mjs");
const PROJECT = mkdtempSync(path.join(tmpdir(), "angular-kit-project-"));
mkdirSync(path.join(PROJECT, "src", "app"), { recursive: true });
writeFileSync(path.join(PROJECT, "package.json"), '{\n  "name": "fixture",\n  "dependencies": {\n    "@angular/core": "^19.2.0"\n  }\n}\n');
writeFileSync(path.join(PROJECT, "src", "app", "app.ts"), "export class App {}\n");
writeFileSync(path.join(PROJECT, "src", "app", "app.routes.ts"), "export const routes = [];\n");
execFileSync("git", ["init", "-q"], { cwd: PROJECT });
const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-guard-"));
let sessionCounter = 0;

const MASTER = "angular-agentic-kit:master-agent";
const PLAN = "angular-agentic-kit:plan-agent";
const ARCHITECT = "angular-agentic-kit:architect-agent";
const DEV_AGENT = "angular-agentic-kit:developer-agent:developer-agent";
const TS_DEV = "angular-agentic-kit:developer-agent:typescript-developer";
const UI_DEV = "angular-agentic-kit:developer-agent:ui-developer";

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
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? "none";
const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? out?.reason ?? "";
// Tool calls inside a subagent carry agent_id; the main session's don't (unless run with --agent).
const toolCall = (hook_event_name) => (session, agent, tool_name, tool_input, tool_use_id) =>
  run({
    session_id: session,
    hook_event_name,
    agent_type: agent,
    ...(agent && agent !== MASTER && { agent_id: `id-${agent}` }),
    tool_name,
    tool_input,
    ...(tool_use_id && { tool_use_id }),
  });
const pre = toolCall("PreToolUse");
const post = toolCall("PostToolUse");
const dispatch = (session, caller, subagent_type, description = "task") => pre(session, caller, "Agent", { subagent_type, description });
// agentId identifies one agent run; a run is sent back at most MAX_BLOCKS (3) times.
const stop = (session, agent, message, agentId = `id-${agent}`) =>
  run({ session_id: session, hook_event_name: "SubagentStop", agent_type: agent, agent_id: agentId, last_assistant_message: message, stop_hook_active: true });
const start = (session, agent, agentId = `id-${agent}`) =>
  runScript(START, { session_id: session, hook_event_name: "SubagentStart", agent_type: agent, agent_id: agentId }).hookSpecificOutput
    .additionalContext;
const newSession = () => `s${++sessionCounter}`;
// plan-agent ends with the `Confirm plan` AskUserQuestion listing the plan's criterion ids
// (AC-1 and AC-2 in these fixtures) and the human answers; its run may then report
// intent_confirmed_by_human: true.
const PLAN_QUESTION = {
  question: "Is this the plan?\nAcceptance criteria: AC-1, AC-2",
  header: "Confirm plan",
  multiSelect: false,
  options: [{ label: "Confirm Plan" }, { label: "Request Adjustments" }],
};
const confirmPlan = (session, agentId = `id-${PLAN}`, answer = "Confirm Plan") =>
  run({
    session_id: session,
    hook_event_name: "PostToolUse",
    agent_type: PLAN,
    agent_id: agentId,
    tool_name: "AskUserQuestion",
    tool_input: { questions: [PLAN_QUESTION] },
    tool_response: { questions: [PLAN_QUESTION], answers: { [PLAN_QUESTION.question]: answer } },
  });
const stopVerified = (session, message = VERIFIED, agentId = `id-${PLAN}`) => {
  confirmPlan(session, agentId);
  return stop(session, PLAN, message, agentId);
};

const EVIDENCE = `evidence:\n  - claim: "Angular 19.2"\n    source: "package.json:4"\n    quote: '"@angular/core": "^19.2.0"'\n`;

const ACS = `acceptance_criteria:\n  - id: AC-1\n    description: "the store holds the items"\n    verify: "unit test"\n  - id: AC-2\n    description: "the app shows the items"\n    verify: "browser"\n`;

const contract = (status, confirmed, { version = "19.2.0", source = "package.json:4", quote = `'"@angular/core": "^19.2.0"'`, acs = ACS, brief = "", changes = "" } = {}) =>
  "Plan...\n```yaml\n" +
  `status: ${status}\nintent_confirmed_by_human: ${confirmed}\n` +
  `angular_context:\n  version: "${version}"\n` +
  brief +
  changes +
  `evidence:\n  - claim: "Angular 19.2"\n    source: "${source}"\n    quote: ${quote}\n` +
  acs +
  "constraints: []\n" +
  "```";
const VERIFIED = contract("VERIFIED_PLAN", true);
const DRAFT = contract("DRAFT_PLAN", false);
const QUESTIONS = (...ids) =>
  `verification_brief:\n  pending_questions:\n${ids.map((id) => `    - id: ${id}\n      question: "question ${id}?"\n`).join("")}`;
const CHANGES = (...entries) =>
  `changes_from_previous:\n${entries
    .map(({ part = "AC-2", change = "the list paginates", causedBy = "Q-1", knockOn = false }) => `  - part: "${part}"\n    change: "${change}"\n    caused_by: "${causedBy}"\n    knock_on: ${knockOn}\n`)
    .join("")}`;
const DRAFT_ASKING = contract("DRAFT_PLAN", false, { brief: QUESTIONS("Q-1", "Q-2") });

// T-1 (logic) creates the store; T-2 (ui) changes the app component.
const T1 = { id: "T-1", layer: "logic", depends_on: [], covers: ["AC-1"], modify: [], create: ["src/app/foo.ts"] };
const T2 = { id: "T-2", layer: "ui", depends_on: [], covers: ["AC-2"], modify: ["src/app/app.ts"], create: [] };
const yamlList = (items) => `[${items.map((i) => `"${i}"`).join(", ")}]`;
const ticketYaml = (t) =>
  `  - id: ${t.id}\n    title: "ticket ${t.id}"\n    layer: ${t.layer}\n    depends_on: ${yamlList(t.depends_on)}\n` +
  `    covers: ${yamlList(t.covers)}\n    implements: []\n    uses: []\n` +
  `    modify_files: ${yamlList(t.modify)}\n    create_files: ${yamlList(t.create)}\n    acceptance:\n      - "it works"\n`;
const architecture = ({ status = "ARCHITECTURE_PROPOSED", tickets = [T1, T2], note = "", evidence = EVIDENCE, contract: shared = true } = {}) =>
  `Architecture${note}...\n\`\`\`yaml\n` +
  `status: ${status}\nsummary_for_master: "foo store and app view"\n` +
  `angular_context:\n  version: "19.2.0"\n` +
  evidence +
  `design: |\n  A store and a view.\n` +
  (shared ? `shared_contract:\n  state:\n    - name: "Foo"\n      file: "src/app/foo.ts"\n      members:\n        - signature: "readonly items: Signal<readonly string[]>"\n` : "") +
  `tickets:\n${tickets.map(ticketYaml).join("")}` +
  `open_questions: []\n` +
  "```";
const ARCHITECTURE = architecture();

// A session with a verified plan, a proposed architecture and (optionally) the human's approval.
// The files each build-team agent must read before its real work.
const SKILL = (role) => path.resolve("plugins/angular-kit/skills", role, "SKILL.md");
const handoff = (s, name) => path.join(DATA, "handoff", s, name);
const required = (s, agent) =>
  ({
    architect: [handoff(s, "plan.md"), handoff(s, "integrity-rules.md")],
    lead: [handoff(s, "plan.md"), handoff(s, "architecture.md"), handoff(s, "integrity-rules.md")],
    "typescript-developer": [handoff(s, "plan.md"), handoff(s, "architecture.md"), SKILL("typescript-developer"), handoff(s, "integrity-rules.md")],
    "ui-developer": [handoff(s, "plan.md"), handoff(s, "architecture.md"), SKILL("ui-developer"), handoff(s, "integrity-rules.md")],
  })[agent.endsWith("architect-agent") ? "architect" : agent.endsWith("developer-agent") ? "lead" : agent.replace(/^.*:/, "")];
const readAll = (s, agent) => {
  for (const file of required(s, agent)) {
    assert.equal(decision(pre(s, agent, "Read", { file_path: file })), "allow", `${agent} reads ${file}`);
  }
};

function sessionAt(stage) {
  const s = newSession();
  stopVerified(s);
  start(s, ARCHITECT); // the run is stamped with the plan it starts on
  readAll(s, ARCHITECT);
  if (stage === "plan") return s;
  stop(s, ARCHITECT, ARCHITECTURE);
  if (stage === "architecture") return s;
  start(s, DEV_AGENT); // the human approved the dispatch, so developer-agent started
  for (const agent of [DEV_AGENT, TS_DEV, UI_DEV]) readAll(s, agent);
  return s;
}

const devReport = (role, status = "DONE", { ticket = role === "ui-developer" ? T2 : T1, files } = {}) =>
  "Done.\n```yaml\n" +
  `status: ${status}\nrole: ${role}\ntickets:\n  - id: ${ticket.id}\n    status: ${status === "DONE" ? "done" : "blocked"}\n` +
  `    files_changed: ${yamlList(files ?? [...ticket.create, ...ticket.modify])}\n    acceptance_evidence: []\n    blocked_reason: ""\n` +
  "notes_for_other_layer: []\nreuse_opportunities: []\n```";

test("other agents and normal sessions pass through", () => {
  const s = newSession();
  assert.equal(pre(s, undefined, "Bash", { command: "npx ng build" }), null);
  assert.equal(pre(s, "Explore", "Write", { file_path: "src/a.ts", content: "export const a = 1;" }), null);
  assert.equal(pre(s, "Explore", "Read", { file_path: ".env" }), null);
  assert.equal(dispatch(s, undefined, "general-purpose"), null);
});

test("plan-agent and architect-agent are read-only; master-agent may run commands but not edit files", () => {
  const s = newSession();
  for (const agent of [PLAN, ARCHITECT, "plan-agent", "architect-agent"]) {
    for (const tool of ["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "PowerShell"]) {
      assert.equal(decision(pre(s, agent, tool, {})), "deny", `${agent} ${tool}`);
    }
  }
  for (const agent of [MASTER, "master-agent"]) {
    for (const tool of ["Write", "Edit", "MultiEdit", "NotebookEdit"]) {
      assert.equal(decision(pre(s, agent, tool, { file_path: "src/app/app.ts" })), "deny", `${agent} ${tool}`);
    }
    assert.equal(decision(pre(s, agent, "Bash", { command: "npm run build" }, `m1-${agent}`)), "allow", `${agent} Bash`);
    assert.equal(decision(pre(s, agent, "PowerShell", { command: "git status" }, `m2-${agent}`)), "allow", `${agent} PowerShell`);
    assert.equal(pre(s, agent, "Bash", { command: "npx ng serve" }, `m3-${agent}`), null, `${agent} other command`);
  }
});

test("developer-agent can't edit files; everyone in the team may run shell commands", () => {
  const s = sessionAt("approved");
  for (const tool of ["Write", "Edit", "MultiEdit", "NotebookEdit"]) {
    assert.equal(decision(pre(s, DEV_AGENT, tool, { file_path: "src/app/foo.ts" })), "deny", tool);
  }
  assert.equal(decision(pre(s, DEV_AGENT, "Bash", { command: "ng build" }, "t-build")), "allow", "developer-agent may run checks");
  for (const dev of [TS_DEV, UI_DEV, "typescript-developer", "angular-agentic-kit:ui-developer"]) {
    readAll(s, dev);
    assert.equal(decision(pre(s, dev, "Bash", { command: "npm test -- --watch=false" }, `t-${dev}-1`)), "allow", `${dev} Bash`);
    assert.equal(pre(s, dev, "PowerShell", { command: "Get-ChildItem src" }, `t-${dev}-2`), null, `${dev} PowerShell`);
  }
});

// Runs fn while the fixture project has these node_modules/.bin files, so npx won't download.
function withLocalBins(files, fn) {
  const bin = path.join(PROJECT, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  for (const file of files) writeFileSync(path.join(bin, file), "");
  try {
    fn();
  } finally {
    rmSync(path.join(PROJECT, "node_modules"), { recursive: true, force: true });
  }
}

test("the build team's plain check commands run without a permission prompt, after every other check", () =>
  withLocalBins(["tsc.cmd", "ng.ps1"], () => {
    const s = sessionAt("architecture");
    start(s, DEV_AGENT);
    const check = { command: "npx tsc --noEmit -p tsconfig.app.json" };
    const early = pre(s, TS_DEV, "PowerShell", check, "cc-early");
    assert.equal(decision(early), "deny", "a developer still reads its files first");
    assert.match(reason(early), /read these files in full/);
    assert.equal(decision(pre(s, DEV_AGENT, "Bash", { command: "git status" }, "cc-lead-early")), "deny", "developer-agent too");

    readAll(s, DEV_AGENT);
    const lead = pre(s, DEV_AGENT, "PowerShell", { command: "npx ng test --watch=false" }, "cc-lead");
    assert.equal(decision(lead), "allow");
    assert.match(reason(lead), /allowed check command/);
    for (const dev of [TS_DEV, UI_DEV]) {
      readAll(s, dev);
      assert.equal(decision(pre(s, dev, "PowerShell", check, `cc-${dev}`)), "allow", `${dev} PowerShell`);
      assert.equal(decision(pre(s, dev, "Bash", { command: "git diff --stat" }, `cc-${dev}-2`)), "allow", `${dev} Bash`);
      assert.equal(pre(s, dev, "Bash", { command: "npx ng test --watch=false; echo done" }, `cc-${dev}-3`), null, `${dev} chained command`);
      assert.equal(pre(s, dev, "Bash", { command: "npm install" }, `cc-${dev}-4`), null, `${dev} other command`);
    }
    const deletion = pre(s, TS_DEV, "Bash", { command: "git status && rm -rf src/app/old" }, "cc-rm");
    assert.equal(decision(deletion), "ask", "a deletion still asks");
    assert.match(reason(deletion), /deletes files/);

    for (const agent of [undefined, "Explore", "general-purpose"]) {
      assert.equal(pre(s, agent, "Bash", check, `cc-${agent}`), null, `${agent}: no allow outside the build team`);
    }
    assert.equal(decision(pre(s, PLAN, "Bash", check, "cc-plan")), "deny", "read-only agents stay read-only");
    assert.equal(decision(pre(s, ARCHITECT, "PowerShell", { command: "git status" }, "cc-arch")), "deny");
  }));

test("an npx check command is allowed only when the project has the binary, so npx downloads nothing", () => {
  const s = sessionAt("approved");
  const tsc = { command: "npx tsc --noEmit -p tsconfig.app.json" };
  const ngTest = { command: "npx ng test --watch=false" };
  const at = (cwd, command, id) =>
    run({ session_id: s, hook_event_name: "PreToolUse", agent_type: TS_DEV, agent_id: `id-${TS_DEV}`, tool_name: "PowerShell", tool_input: command, tool_use_id: id, cwd });

  assert.equal(pre(s, TS_DEV, "PowerShell", tsc, "nb-1"), null, "no local tsc: normal permission rules");
  assert.equal(pre(s, DEV_AGENT, "Bash", ngTest, "nb-2"), null, "no local ng");
  assert.equal(decision(pre(s, DEV_AGENT, "Bash", { command: "ng test --watch=false" }, "nb-3")), "allow", "ng without npx never downloads");

  withLocalBins(["tsc"], () => {
    assert.equal(decision(pre(s, TS_DEV, "PowerShell", tsc, "nb-4")), "allow", "tsc with no extension");
    assert.equal(pre(s, TS_DEV, "PowerShell", ngTest, "nb-5"), null, "tsc is there, ng isn't");
  });
  withLocalBins(["ng.cmd"], () => assert.equal(decision(pre(s, MASTER, "Bash", ngTest, "nb-6")), "allow", "ng.cmd"));
  withLocalBins(["ng.ps1"], () => assert.equal(decision(pre(s, MASTER, "PowerShell", ngTest, "nb-7")), "allow", "ng.ps1"));
  withLocalBins(["ng.exe", "tsc.sh"], () => {
    assert.equal(pre(s, MASTER, "Bash", ngTest, "nb-8"), null, "only the npm bin shims count");
    assert.equal(pre(s, TS_DEV, "Bash", tsc, "nb-9"), null);
  });

  // npx looks in the nearest folder with a package.json or node_modules.
  const nested = path.join(PROJECT, "projects", "lib");
  mkdirSync(nested, { recursive: true });
  try {
    withLocalBins(["tsc.cmd"], () => {
      assert.equal(decision(at(nested, tsc, "nb-10")), "allow", "a subfolder runs npx from the project root");
      writeFileSync(path.join(nested, "package.json"), "{}\n");
      assert.equal(at(nested, tsc, "nb-11"), null, "a subfolder with its own package.json has its own npx prefix");
    });
  } finally {
    rmSync(path.join(PROJECT, "projects"), { recursive: true, force: true });
  }
});

test("only master-agent and developer-agent may start agents, and only their own", () => {
  const s = sessionAt("approved");
  for (const agent of [PLAN, ARCHITECT, TS_DEV, UI_DEV]) {
    assert.equal(decision(dispatch(s, agent, "Explore")), "deny", agent);
  }
  for (const target of ["general-purpose", "Explore", TS_DEV, UI_DEV, "angular-agentic-kit:not-an-agent"]) {
    assert.equal(decision(dispatch(s, MASTER, target)), "deny", `master -> ${target}`);
  }
  assert.equal(decision(pre(s, MASTER, "Agent", {})), "deny", "no subagent_type means general-purpose");
  for (const target of [PLAN, "plan-agent", ARCHITECT, DEV_AGENT]) {
    assert.equal(dispatch(s, MASTER, target), null, `master -> ${target}`);
  }
  for (const target of [PLAN, ARCHITECT, DEV_AGENT, "general-purpose"]) {
    assert.equal(decision(dispatch(s, DEV_AGENT, target)), "deny", `developer-agent -> ${target}`);
  }
  assert.equal(dispatch(s, DEV_AGENT, TS_DEV), null);
  assert.equal(dispatch(s, DEV_AGENT, UI_DEV), null);
  assert.equal(decision(dispatch(s, undefined, TS_DEV)), "deny", "a normal session can't skip developer-agent");
});

test("the plan, then the human-approved architecture, unlock each stage in order", () => {
  const s = newSession();

  assert.equal(decision(dispatch(s, MASTER, ARCHITECT)), "deny", "no plan yet");
  assert.equal(decision(dispatch(s, MASTER, DEV_AGENT)), "deny", "no plan yet");

  stop(s, PLAN, DRAFT_ASKING);
  assert.equal(decision(dispatch(s, MASTER, ARCHITECT)), "deny", "a draft with open questions unlocks nothing");

  stopVerified(s);
  assert.equal(dispatch(s, MASTER, ARCHITECT), null, "verified plan unlocks the architect");
  assert.equal(decision(dispatch(s, MASTER, DEV_AGENT)), "deny", "no architecture yet");

  start(s, ARCHITECT);
  readAll(s, ARCHITECT);
  stop(s, ARCHITECT, ARCHITECTURE);
  const askOut = dispatch(s, MASTER, DEV_AGENT);
  assert.equal(decision(askOut), "ask", "the human approves the architecture");
  assert.match(reason(askOut), /T-1 \(logic\): src\/app\/foo\.ts[\s\S]*T-2 \(ui\): src\/app\/app\.ts/);
  assert.equal(decision(dispatch(s, MASTER, DEV_AGENT)), "ask", "still asks until developer-agent actually started");
  assert.equal(decision(dispatch(s, DEV_AGENT, TS_DEV)), "deny", "developers locked before approval");
  assert.equal(decision(dispatch(s, undefined, DEV_AGENT)), "ask", "a normal session gets the same gate");

  start(s, DEV_AGENT); // the human approved and developer-agent started
  readAll(s, DEV_AGENT);
  assert.equal(dispatch(s, MASTER, DEV_AGENT), null, "approved architecture: no more prompts");
  assert.equal(dispatch(s, DEV_AGENT, TS_DEV), null);

  stop(s, ARCHITECT, architecture({ note: " (revised)" }));
  assert.equal(decision(dispatch(s, MASTER, DEV_AGENT)), "ask", "a new architecture needs approval again");
  assert.equal(decision(dispatch(s, DEV_AGENT, UI_DEV)), "deny", "and locks the developers until then");

  start(s, DEV_AGENT, "lead-2"); // a new run for the revised architecture
  assert.equal(dispatch(s, MASTER, DEV_AGENT), null, "the revised architecture is approved once its run starts");
  assert.equal(stop(s, PLAN, contract("DRAFT_PLAN", false, { changes: CHANGES({ part: "key_decisions", causedBy: "Human note 1" }) }), "plan-2"), null);
  assert.equal(decision(dispatch(s, MASTER, DEV_AGENT)), "deny", "a new plan drops the old architecture");
  assert.equal(decision(dispatch(s, DEV_AGENT, TS_DEV)), "deny");
});

test("secrets and files outside the project are blocked; normal reads pass", () => {
  const s = newSession();
  for (const agent of [PLAN, ARCHITECT, TS_DEV]) {
    assert.equal(decision(pre(s, agent, "Read", { file_path: ".env" })), "deny");
    assert.equal(decision(pre(s, agent, "Read", { file_path: "config/.env.production" })), "deny");
    assert.equal(decision(pre(s, agent, "Read", { file_path: "certs/server.key" })), "deny");
    assert.equal(decision(pre(s, agent, "Read", { file_path: ".npmrc" })), "deny");
    assert.equal(decision(pre(s, agent, "Read", { file_path: "../other/file.ts" })), "deny");
    assert.equal(decision(pre(s, agent, "Glob", { pattern: "**/*", path: path.resolve(tmpdir()) })), "deny");
    assert.equal(decision(pre(s, agent, "Grep", { pattern: "KEY", glob: ".env*" })), "deny");
    assert.equal(decision(pre(s, agent, "Grep", { pattern: "BEGIN", glob: "**/*.{pem,key}" })), "deny");
    assert.equal(pre(s, agent, "Grep", { pattern: "inject", glob: "**/*.ts" }), null);
    assert.equal(pre(s, agent, "Grep", { pattern: "x", glob: "**/*.keyframes.scss" }), null);
    assert.equal(pre(s, agent, "Read", { file_path: ".env.example" }), null);
    assert.equal(pre(s, agent, "Read", { file_path: "angular.json" }), null);
    assert.equal(pre(s, agent, "Read", { file_path: path.join(PROJECT, "src/app/app.ts") }), null);
    assert.equal(pre(s, agent, "Grep", { pattern: "signal", path: "src" }), null);
  }
});

test("a Glob pattern may not reach outside the project or name secret files", () => {
  const s = newSession();
  const outside = path.dirname(PROJECT).replaceAll("\\", "/");
  const denied = [
    { pattern: "../../**" },
    { pattern: "../other-project/**/*.ts" },
    { pattern: "src/../../**/*.ts" },
    { pattern: "../../../**", path: "src/app" },
    { pattern: `${outside}/**/*.json` },
    ...(process.platform === "win32" ? [{ pattern: "C:/Users/**/*.json" }] : []),
    { pattern: "/etc/**" },
    { pattern: "src/**/../../.." },
    { pattern: "src/*/../../../x/*.ts" },
    { pattern: "{..,src}/**" },
    { pattern: "src/@(app|..)/**" },
    { pattern: "src\\..\\..\\**" },
    { pattern: "**/.env*" },
    { pattern: "**/*.pem" },
    { pattern: "**/*.{pem,key}" },
    { pattern: "**/id_rsa*" },
    { pattern: ".npmrc" },
    { pattern: "**/credentials.json" },
  ];
  for (const agent of [PLAN, ARCHITECT, TS_DEV]) {
    for (const args of denied) {
      assert.equal(decision(pre(s, agent, "Glob", args)), "deny", `${agent} Glob ${JSON.stringify(args)}`);
    }
    const allowed = [
      { pattern: "src/**/*.ts" },
      { pattern: "**/*.spec.ts" },
      { pattern: "**/*.keyframes.scss" },
      { pattern: "**/.env.example" },
      { pattern: "*.ts", path: "src/app" },
      { pattern: "../**/*.ts", path: "src/app" },
      { pattern: "../../**/*.ts", path: "src/app" },
      { pattern: "src/app/../**/*.ts" },
      { pattern: `${PROJECT.replaceAll("\\", "/")}/src/**/*.ts` },
      { pattern: path.join(PROJECT, "src", "**", "*.ts") },
    ];
    for (const args of allowed) {
      assert.equal(pre(s, agent, "Glob", args), null, `${agent} Glob ${JSON.stringify(args)}`);
    }
  }
  // Grep's pattern is a content regex, not a path; its glob is still checked for secrets.
  assert.equal(pre(s, PLAN, "Grep", { pattern: "\\.\\./\\.\\./" }), null);
  assert.equal(decision(pre(s, PLAN, "Grep", { pattern: "KEY", glob: "**/*.pem" })), "deny");
});

test("an absolute Glob pattern into the skills folder is a skill read; normal sessions' Globs are left to Claude Code", () => {
  const s = newSession();
  const skills = path.resolve("plugins/angular-kit/skills").replaceAll("\\", "/");
  assert.equal(decision(pre(s, PLAN, "Glob", { pattern: `${skills}/**/SKILL.md` })), "allow");
  assert.equal(decision(pre(s, PLAN, "Glob", { pattern: `${skills}/../hooks/*.mjs` })), "deny");
  assert.equal(decision(pre(s, PLAN, "Glob", { pattern: `${skills}/**/../../hooks/*.mjs` })), "deny");
  for (const pattern of ["../../**", "/etc/**", "**/.env*", "**/*.pem", `${skills}/**/SKILL.md`]) {
    assert.equal(pre(s, undefined, "Glob", { pattern }), null, `a normal session's Glob ${pattern}`);
  }
});

test("angular-agentic-kit agents may only use read-only Angular CLI MCP tools; master-agent and developer-agent may also run targets", () => {
  const s = newSession();
  const mcp = (tool) => `mcp__plugin_angular-agentic-kit_angular-cli__${tool}`;
  for (const agent of [MASTER, PLAN, ARCHITECT, DEV_AGENT, TS_DEV, UI_DEV]) {
    for (const tool of ["list_projects", "get_best_practices", "search_documentation", "find_examples"]) {
      assert.equal(pre(s, agent, mcp(tool), {}), null, `${agent} ${tool}`);
    }
    for (const tool of ["devserver_start", "devserver_stop", "devserver_wait_for_build", "onpush_zoneless_migration", "ai_tutor"]) {
      assert.equal(decision(pre(s, agent, mcp(tool), {})), "deny", `${agent} ${tool}`);
    }
    const runTarget = pre(s, agent, mcp("run_target"), { target: "build" });
    assert.equal(decision(runTarget), agent === DEV_AGENT || agent === MASTER ? "none" : "deny", `${agent} run_target`);
  }
  // Also when the user registered the server themselves.
  assert.equal(decision(pre(s, PLAN, "mcp__angular-cli__run_target", {})), "deny");
});

test("run_target asks before deploying, for everyone allowed to run it", () => {
  const s = newSession();
  const runTarget = "mcp__plugin_angular-agentic-kit_angular-cli__run_target";
  for (const agent of [undefined, DEV_AGENT, "general-purpose"]) {
    assert.equal(decision(pre(s, agent, runTarget, { target: "deploy" })), "ask", `${agent} deploy`);
    assert.equal(decision(pre(s, agent, runTarget, { target: "app:deploy:production" })), "ask");
    assert.equal(pre(s, agent, runTarget, { target: "test" }), null, `${agent} test`);
    assert.equal(pre(s, agent, runTarget, { target: "build", project: "deployment-ui" }), null);
  }
});

test("plan-agent must end with the output contract", () => {
  const s = newSession();
  assert.equal(stop(s, PLAN, "Here is my plan, no yaml.")?.decision, "block");
  assert.equal(stop(s, PLAN, "Here is my plan, no yaml.")?.decision, "block", "the flag Claude Code sets after a block doesn't switch checks off");
  assert.equal(stop(s, PLAN, "Here is my plan, no yaml.")?.decision, "block");
  assert.equal(stop(s, PLAN, "Here is my plan, no yaml."), null, "after three blocks the run isn't sent back again");
  assert.equal(stop(s, PLAN, "Here is my plan, no yaml.", "id-plan-2")?.decision, "block", "a new run gets its own tries");
  assert.equal(stop(s, PLAN, "status: VERIFIED_PLAN\nintent_confirmed_by_human: false", "id-plan-3")?.decision, "block");
  assert.equal(stopVerified(newSession()), null);
  assert.equal(stop(newSession(), PLAN, DRAFT), null);
});

test("plan facts are checked against the project, and a failing plan unlocks nothing", () => {
  const cases = [
    [contract("VERIFIED_PLAN", true, { quote: "'\"@angular/core\": \"^20.0.0\"'" }), /quote .* is not at that line/],
    [contract("VERIFIED_PLAN", true, { source: "src/app/missing.ts:1" }), /file not found/],
    [contract("VERIFIED_PLAN", true, { source: "package.json:99" }), /only \d+ lines/],
    [contract("VERIFIED_PLAN", true, { version: "18.0.0" }), /version is 18\.0\.0, but the project's @angular\/core is 19\.2\.0/],
    [contract("VERIFIED_PLAN", true, { acs: "acceptance_criteria: []\n" }), /accept|AC/i],
    [contract("VERIFIED_PLAN", true, { acs: `acceptance_criteria:\n  - id: AC1\n    description: "x"\n    verify: "unit test"\n` }), /AC1/],
    [contract("VERIFIED_PLAN", true, { source: "../outside.json:1" }), /file not found/],
    ["status: VERIFIED_PLAN\nintent_confirmed_by_human: true", /no `evidence` entries/],
  ];
  for (const [plan, why] of cases) {
    const s = newSession();
    const out = stop(s, PLAN, plan);
    assert.equal(out?.decision, "block", String(why));
    assert.match(out.reason, why);
    assert.equal(decision(dispatch(s, MASTER, ARCHITECT)), "deny", `architect stays locked: ${why}`);
  }
  assert.equal(stopVerified(newSession(), contract("VERIFIED_PLAN", true, { version: "19" })), null, "a partial version that matches is fine");
});

test("architect-agent must end with a contract that checks out, and a failing one unlocks nothing", () => {
  const s = sessionAt("plan");
  assert.equal(stop(s, ARCHITECT, "Here is the design, no yaml.")?.decision, "block");
  stop(s, ARCHITECT, "Here is the design, no yaml.");
  stop(s, ARCHITECT, "Here is the design, no yaml.");
  assert.equal(stop(s, ARCHITECT, "Here is the design, no yaml."), null, "no loop: three blocks per run at most");

  const cases = [
    [architecture({ tickets: [T1, { ...T2, create: ["src/app/foo.ts"] }] }), /src\/app\/foo\.ts[\s\S]*T-1[\s\S]*T-2|src\/app\/foo\.ts[\s\S]*both/],
    [architecture({ tickets: [T1, { ...T2, modify: ["src/app/ghost.ts"] }] }), /src\/app\/ghost\.ts/],
    [architecture({ tickets: [T1, { ...T2, covers: ["AC-1"] }] }), /AC-2/],
    [architecture({ tickets: [{ ...T1, depends_on: ["T-2"] }, { ...T2, depends_on: ["T-1"] }] }), /T-1 -> T-2 -> T-1|T-2 -> T-1 -> T-2/],
    [architecture({ tickets: [{ ...T1, depends_on: ["T-9"] }, T2] }), /T-9/],
    [architecture({ tickets: [T1, { ...T2, layer: "backend" }] }), /layer/],
    [architecture({ evidence: "" }), /no `evidence` entries/],
    [architecture({ contract: false }), /shared_contract/],
    [architecture({ tickets: [] }), /ticket/i],
  ];
  for (const [arch, why] of cases) {
    const t = sessionAt("plan");
    const out = stop(t, ARCHITECT, arch);
    assert.equal(out?.decision, "block", String(why));
    assert.match(out.reason, why);
    assert.equal(decision(dispatch(t, MASTER, DEV_AGENT)), "deny", `developer-agent stays locked: ${why}`);
  }

  const ordered = [T1, { ...T2, layer: "logic", depends_on: ["T-1"], modify: [], create: ["src/app/foo.ts"] }];
  assert.equal(stop(sessionAt("plan"), ARCHITECT, architecture({ tickets: ordered })), null, "same-layer tickets may share a file when ordered");
  const unordered = [T1, { ...T2, layer: "logic", modify: [], create: ["src/app/foo.ts"] }];
  assert.equal(stop(sessionAt("plan"), ARCHITECT, architecture({ tickets: unordered }))?.decision, "block", "but not when unordered");

  const t = sessionAt("architecture");
  assert.equal(stop(t, ARCHITECT, "Plan is wrong.\n```yaml\nstatus: NEEDS_PLAN_REVISION\n```"), null, "sending the plan back isn't an error");
  assert.equal(decision(dispatch(t, MASTER, DEV_AGENT)), "deny", "and it withdraws the old architecture");
});

test("edits that add shortcuts are denied in subagents and asked in the main session", () => {
  const s = newSession();
  const edit = (old_string, new_string, file_path = "src/app/app.ts") => ({ file_path, old_string, new_string });
  const ignore = edit("const a = b;", "// @ts-ignore\nconst a = b;");
  assert.equal(decision(pre(s, "Explore", "Edit", ignore)), "deny");
  assert.equal(decision(pre(s, undefined, "Edit", ignore)), "ask");
  assert.match(reason(pre(s, undefined, "Edit", ignore)), /TypeScript error suppression: @ts-ignore/);
  assert.match(reason(pre(s, undefined, "Edit", ignore)), /this edit to src\/app\/app\.ts breaks the integrity rules:/, "no security problem, so the heading is unchanged");

  for (const added of [
    "const x = y as any;",
    "// eslint-disable-next-line no-console",
    "it.skip('works', () => {});",
    "xit('works', () => {});",
    "try { run(); } catch {}",
    "// workaround until the API is fixed",
    "/* TODO: handle errors */",
    "<!-- temporary: hide until styled -->",
  ]) {
    assert.equal(decision(pre(s, "Explore", "Edit", edit("", added))), "deny", added);
  }
  assert.equal(
    decision(pre(s, "Explore", "MultiEdit", { file_path: "src/app/a.ts", edits: [{ old_string: "a", new_string: "a as any" }] })),
    "deny",
  );
  assert.equal(decision(pre(s, "Explore", "Write", { file_path: "src/app/a.spec.ts", content: "fdescribe('A', () => {});" })), "deny");

  for (const fine of [
    edit("// @ts-ignore\nconst a = b;", "const a: B = b;"), // removes a marker
    edit("// @ts-ignore\nconst a = b;", "// @ts-ignore\nconst a = c;"), // marker already there
    edit("", 'const url = "https://angular.dev/for now";'), // not a comment
    edit("", "map.fit(bounds);"), // a method named fit, not a focused test
    edit("", "// Returns the user's display name."),
    edit("", "TODO: write docs", "notes.md"), // only code files are checked
  ]) {
    assert.equal(pre(s, "Explore", "Edit", fine), null, JSON.stringify(fine));
  }

  // Developers are checked too, after the file-ownership check passes.
  const t = sessionAt("approved");
  assert.equal(decision(pre(t, TS_DEV, "Write", { file_path: "src/app/foo.ts", content: "export const a = b as any;\n" })), "deny");
});

test("each developer may only write its own files from the approved architecture", () => {
  const write = (file_path) => ({ file_path, content: "export const ok = 1;\n" });

  const early = sessionAt("architecture");
  assert.equal(decision(pre(early, TS_DEV, "Write", write("src/app/foo.ts"))), "deny", "not approved yet");

  const s = sessionAt("approved");
  assert.equal(pre(s, TS_DEV, "Write", write("src/app/foo.ts")), null, "own create_files");
  assert.equal(pre(s, TS_DEV, "Write", write(path.join(PROJECT, "src", "app", "foo.ts"))), null, "own file, absolute path");
  assert.equal(pre(s, UI_DEV, "Edit", { file_path: "src/app/app.ts", old_string: "App", new_string: "AppRoot" }), null, "own modify_files");

  const crossed = pre(s, TS_DEV, "Edit", { file_path: "src/app/app.ts", old_string: "App", new_string: "X" });
  assert.equal(decision(crossed), "deny");
  assert.match(reason(crossed), /belongs to ui-developer/);
  assert.equal(decision(pre(s, UI_DEV, "Write", write("src/app/foo.ts"))), "deny", "ui-developer can't write the store");
  const unplanned = pre(s, UI_DEV, "Write", write("src/app/other.ts"));
  assert.equal(decision(unplanned), "deny");
  assert.match(reason(unplanned), /not one of ui-developer's files/);
});

test("shell commands that add shortcuts, or developer-agent file changes, are caught after they run", () => {
  const s = sessionAt("approved");
  const file = (name) => path.join(PROJECT, ...name.split("/"));
  const APP = "export class App {}\n";
  let calls = 0;
  // Runs the hook around a "command" whose effect is simulated by changeFiles.
  const shell = (agent, changeFiles) => {
    const id = `toolu_${++calls}`;
    const command = { command: "sed -i ... (simulated)" };
    assert.equal(pre(s, agent, "Bash", command, id), null);
    changeFiles();
    return post(s, agent, "Bash", command, id);
  };

  let out = shell("Explore", () => appendFileSync(file("src/app/app.ts"), "// @ts-ignore\nexport const b = c;\n"));
  assert.equal(out?.decision, "block");
  assert.match(out.reason, /src\/app\/app\.ts: TypeScript error suppression: @ts-ignore/);
  assert.match(out.reason, /changed files in ways the integrity rules don't allow:/, "no security problem, so the heading is unchanged");
  assert.match(out.reason, /stop and report it with evidence/);
  writeFileSync(file("src/app/app.ts"), APP);

  out = shell(undefined, () => writeFileSync(file("src/app/new.spec.ts"), "it.skip('works', () => {});\n"));
  assert.match(out?.reason ?? "", /src\/app\/new\.spec\.ts: skipped or focused test/);
  assert.match(out.reason, /unless the user explicitly asked/);
  rmSync(file("src/app/new.spec.ts"));

  assert.equal(shell("Explore", () => appendFileSync(file("src/app/app.ts"), "export const b = 2;\n")), null, "clean change");
  writeFileSync(file("src/app/app.ts"), APP);
  assert.equal(shell("Explore", () => writeFileSync(file("notes.md"), "TODO: docs\n")), null, "not a code file");
  rmSync(file("notes.md"));
  writeFileSync(file("src/app/app.ts"), `${APP}// @ts-ignore\nexport const old = x;\n`);
  assert.equal(shell("Explore", () => appendFileSync(file("src/app/app.ts"), "export const d = 4;\n")), null, "marker already there");
  writeFileSync(file("src/app/app.ts"), APP);

  assert.equal(shell(DEV_AGENT, () => {}), null, "a check that changes nothing");
  out = shell(DEV_AGENT, () => appendFileSync(file("src/app/app.ts"), "export const e = 5;\n"));
  assert.match(out?.reason ?? "", /src\/app\/app\.ts: developer-agent may not change files/);
  writeFileSync(file("src/app/app.ts"), APP);
  const manifest = readFileSync(file("package.json"), "utf8");
  out = shell(DEV_AGENT, () => rmSync(file("package.json")));
  assert.match(out?.reason ?? "", /package\.json: developer-agent may not change files/, "deleting a file");
  writeFileSync(file("package.json"), manifest);

  // A developer's command may coincide with the other developer's edits, so only files
  // outside both assignments are reported.
  assert.equal(shell(TS_DEV, () => appendFileSync(file("src/app/app.ts"), "export const f = 6;\n")), null, "ui-developer's file: can't attribute");
  writeFileSync(file("src/app/app.ts"), APP);
  out = shell(UI_DEV, () => writeFileSync(file("src/app/stray.ts"), "export const s = 1;\n"));
  assert.match(out?.reason ?? "", /src\/app\/stray\.ts: not assigned to either developer/);
  rmSync(file("src/app/stray.ts"));

  out = shell(undefined, () => writeFileSync(file("tsconfig.json"), "{}\n"));
  assert.match(out?.reason ?? "", /tsconfig\.json: workspace configuration/, "a shell change to a protected config");
  rmSync(file("tsconfig.json"));

  assert.deepEqual(readdirSync(path.join(DATA, "snapshots", s)), ["base.index"], "per-command snapshots are cleaned up");
});

test("developers must end with their report, and developer-agent must pass both on verbatim", () => {
  const s = sessionAt("approved");
  assert.equal(stop(s, TS_DEV, "I wrote the store.")?.decision, "block");
  assert.equal(stop(s, TS_DEV, "I wrote the store.")?.decision, "block", "still checked after the first block");
  assert.equal(stop(s, TS_DEV, devReport("typescript-developer")), null);
  assert.equal(stop(s, UI_DEV, devReport("ui-developer", "BLOCKED")), null, "BLOCKED is a valid report");

  const tsYaml = devReport("typescript-developer").split("```yaml\n")[1].replace("```", "");
  const uiYaml = devReport("ui-developer", "BLOCKED").split("```yaml\n")[1].replace("```", "");
  const indent = (text) => text.trimEnd().split("\n").map((l) => `    ${l}`).join("\n");
  const final = (ts, ui, top = "status: BLOCKED\n") =>
    "Report.\n```yaml\n" + top + `summary_for_master: "ui blocked"\ndeveloper_reports:\n  typescript_developer: |\n${indent(ts)}\n  ui_developer: |\n${indent(ui)}\n` + "```";

  assert.equal(stop(s, DEV_AGENT, "All good, both done.")?.decision, "block", "no contract");
  assert.equal(stop(s, DEV_AGENT, final(tsYaml, uiYaml, ""))?.decision, "block", "an embedded developer status isn't developer-agent's own");
  const edited = stop(s, DEV_AGENT, final(tsYaml, uiYaml.replace("BLOCKED", "DONE")));
  assert.equal(edited?.decision, "block");
  assert.match(edited.reason, /Missing or changed: ui-developer/);
  assert.equal(stop(s, DEV_AGENT, final(tsYaml, uiYaml)), null, "both reports verbatim, re-indented");

  start(s, DEV_AGENT, "lead-2"); // a new run starts with no reports
  assert.equal(stop(s, DEV_AGENT, "Report.\n```yaml\nstatus: BLOCKED\nblockers: [\"architecture has no ui task\"]\n```", "lead-2"), null);
});

test("SubagentStart points the build team at the hand-off files, its tickets and the board", () => {
  const s = newSession();
  assert.match(start(s, PLAN), /# angular-agentic-kit integrity rules/, "agents outside the team get the rules inline");
  assert.doesNotMatch(start(s, ARCHITECT, "arch-early"), /approved plan:/, "nothing approved yet");

  stopVerified(s);
  const forArchitect = start(s, ARCHITECT);
  assert.match(forArchitect, /# Read these files first[\s\S]*approved plan: .*plan\.md[\s\S]*integrity rules: .*integrity-rules\.md/);
  assert.doesNotMatch(forArchitect, /# angular-agentic-kit integrity rules/, "the rules are a file to read, not inline");
  assert.match(readFileSync(handoff(s, "plan.md"), "utf8"), /```yaml\nstatus: VERIFIED_PLAN/);
  assert.ok(forArchitect.length < 2000, `short enough to show inline (${forArchitect.length})`);

  readAll(s, ARCHITECT);
  stop(s, ARCHITECT, ARCHITECTURE);
  assert.doesNotMatch(start(s, TS_DEV, "ts-early"), /approved architecture:/, "not approved yet, so not handed out");

  const forLead = start(s, DEV_AGENT);
  assert.match(forLead, /approved architecture: .*architecture\.md/);
  assert.match(forLead, /# Ticket board[\s\S]*- T-1 \(logic\): todo[\s\S]*- T-2 \(ui\): todo[\s\S]*wave 1: T-1, T-2/);
  assert.match(readFileSync(handoff(s, "architecture.md"), "utf8"), /tickets:/);

  const forTs = start(s, TS_DEV, "ts-a");
  assert.match(forTs, /your skill \(typescript-developer\): .*SKILL\.md/);
  assert.match(forTs, /You are typescript-developer[\s\S]*- T-1: src\/app\/foo\.ts/);
  const forUi = start(s, UI_DEV, "ui-a");
  assert.match(forUi, /You are ui-developer[\s\S]*- T-2: src\/app\/app\.ts/);
});

test("the SubagentStop matcher in hooks.json matches every agent with an output contract", () => {
  const hooks = JSON.parse(readFileSync(path.resolve("plugins/angular-kit/hooks/hooks.json"), "utf8"));
  const matcher = new RegExp(hooks.hooks.SubagentStop[0].matcher);
  for (const agent of [PLAN, ARCHITECT, DEV_AGENT, TS_DEV, UI_DEV, "plan-agent", "angular-agentic-kit:ui-developer"]) {
    assert.match(agent, matcher);
  }
  for (const agent of ["Explore", "general-purpose", "angular-agentic-kit:master-agent", "other:plan-agent"]) {
    assert.doesNotMatch(agent, matcher);
  }
});

test("shell commands in projects outside git are not snapshotted", () => {
  const s = newSession();
  const outside = mkdtempSync(path.join(tmpdir(), "angular-kit-nogit-"));
  const result = spawnSync(process.execPath, [SCRIPT], {
    input: JSON.stringify({ session_id: s, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "t1", cwd: outside }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PROJECT_DIR: outside },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "");
  assert.equal(readdirSync(DATA).includes("snapshots") && readdirSync(path.join(DATA, "snapshots")).includes(s), false);
});

test("Angular rule breaks are denied in subagents, asked in the main session, and only when added", () => {
  const s = sessionAt("approved");
  const edit = (old_string, new_string, file_path = "src/app/foo.ts") => ({ file_path, old_string, new_string });

  const anyType = pre(s, TS_DEV, "Edit", edit("", "export const load = (x: any) => x;"));
  assert.equal(decision(anyType), "deny");
  assert.match(reason(anyType), /any/);
  assert.equal(decision(pre(s, undefined, "Edit", edit("", "export const load = (x: any) => x;"))), "ask");
  assert.equal(pre(s, TS_DEV, "Edit", edit("const a: any = 1;", "const a: any = 2;")), null, "existing `any` is left alone");

  const ngIf = pre(s, UI_DEV, "Edit", edit("", `template: '<p *ngIf="ok">hi</p>',`, "src/app/app.ts"));
  assert.equal(decision(ngIf), "deny", "the fixture is Angular 19, so the 17+ rule applies");
  assert.match(reason(ngIf), /Use @if, @for, and @switch control flow instead\./);
  assert.equal(pre(s, UI_DEV, "Edit", edit("", "@Input() name = '';", "src/app/app.ts")), null, "@Input is an Angular 20+ rule");

  const inComponent = pre(s, UI_DEV, "Write", {
    file_path: "src/app/app.ts",
    content: "import { Component } from '@angular/core';\nexport interface Row { id: string }\n@Component({ selector: 'app-root', template: '' })\nexport class App {}\n",
  });
  assert.equal(decision(inComponent), "deny");
  assert.match(reason(inComponent), /src\/app\/models/);
});

test("Angular 20 rules apply when the project is on Angular 20+", () => {
  const project = mkdtempSync(path.join(tmpdir(), "angular-kit-ng20-"));
  writeFileSync(path.join(project, "package.json"), '{ "dependencies": { "@angular/core": "^20.1.0" } }\n');
  const at = (tool_input) =>
    spawnSync(process.execPath, [SCRIPT], {
      input: JSON.stringify({ session_id: newSession(), hook_event_name: "PreToolUse", agent_type: "Explore", agent_id: "x", tool_name: "Edit", tool_input, cwd: project }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PROJECT_DIR: project },
    }).stdout;
  for (const added of ["@Input() name = '';", "@Output() picked = new EventEmitter<string>();", "TestBed.flushEffects();", '<div [ngClass]="{ on: x }"></div>']) {
    assert.match(at({ file_path: "src/app/a.ts", old_string: "", new_string: added }), /"permissionDecision":"deny"/, added);
  }
  assert.equal(at({ file_path: "src/app/a.ts", old_string: "", new_string: "readonly name = input<string>();" }), "");
});

// Secret-shaped values are joined at run time, so this file holds no secret format.
const AWS_KEY = ["AKIA", "Z3MSJV4WWNAYKXQK"].join("");
const SECURITY_CASES = [
  ["const safe = this.sanitizer.bypassSecurityTrustHtml(html);", /`bypassSecurityTrustHtml\(\)`: turns off Angular's sanitization[^\n]*never bypassSecurityTrust\*/],
  ["const result = eval(expression);", /`eval\(\)`: runs a string as code[^\n]*JSON\.parse/],
  ["const f = new Function('a', 'return a');", /`new Function\(\)`: compiles a string into code/],
  ["setTimeout('refresh()', 100);", /`setTimeout\(\)` with a string[^\n]*Pass a function instead/],
  ["document.write(banner);", /`document\.write\(\)`: writes raw, unsanitized HTML/],
  ["el.innerHTML = html;", /`\.innerHTML =` with a value that isn't a plain string literal[^\n]*set textContent/],
  ["el.insertAdjacentHTML('beforeend', row);", /`insertAdjacentHTML\(\)` with HTML that isn't a plain string literal/],
  [`const key = '${AWS_KEY}';`, /AWS access key id \(`AKIA…`\)[^\n]*Load secrets from the environment at build\/deploy time/],
  ["const dbPassword = 'S3cr3t!Passw0rd#2024';", /`dbPassword` set to a hard-coded string \(20 characters\)[^\n]*never commit them/],
];

test("security rule breaks are denied for developers, asked in the main session, and only when added", () => {
  const s = sessionAt("approved");
  const edit = (old_string, new_string, file_path = "src/app/foo.ts") => ({ file_path, old_string, new_string });

  for (const [added, message] of SECURITY_CASES) {
    const denied = pre(s, TS_DEV, "Edit", edit("", added));
    assert.equal(decision(denied), "deny", added);
    assert.match(reason(denied), /this edit to src\/app\/foo\.ts breaks the security rules:/, added);
    assert.match(reason(denied), message, added);
    assert.doesNotMatch(reason(denied), /Z3MSJV4WWNAYKXQK|S3cr3t!Passw0rd/, "the reason never shows the secret");

    const asked = pre(s, undefined, "Edit", edit("", added));
    assert.equal(decision(asked), "ask", added);
    assert.match(reason(asked), message, added);
    assert.match(reason(asked), /Approve only if you want this in the code\./);
  }

  const written = pre(s, TS_DEV, "Write", { file_path: "src/app/foo.ts", content: "export const run = (code: string) => eval(code);\n" });
  assert.equal(decision(written), "deny", "Write is checked too");
  const multi = pre(s, TS_DEV, "MultiEdit", { file_path: "src/app/foo.ts", edits: [{ old_string: "a", new_string: "el.outerHTML = a;" }] });
  assert.equal(decision(multi), "deny", "MultiEdit is checked too");

  for (const fine of [
    edit("const result = eval(a);", "const result = eval(b);"), // eval already there
    edit("el.innerHTML = html;", "el.textContent = html;"), // removes one
    edit("", "el.innerHTML = '';"), // a plain literal
    edit("", "// never call eval(x) or document.write(y)"),
    edit("", "const evaluated = evaluate(expression);"),
    edit("", "const pattern = /eval\\(/;"),
  ]) {
    assert.equal(pre(s, TS_DEV, "Edit", fine), null, JSON.stringify(fine));
  }
  assert.equal(
    pre(s, UI_DEV, "Edit", edit("", `template: '<p [innerHTML]="html"></p>',`, "src/app/app.ts")),
    null,
    "Angular's sanitized [innerHTML] binding, here in an inline template string",
  );
  assert.equal(
    pre(s, undefined, "Write", { file_path: "src/app/foo.spec.ts", content: "fixture.nativeElement.innerHTML = template;\nconst password = 'S3cr3t!Passw0rd#2024';\n" }),
    null,
    "spec files may build DOM and use made-up credentials",
  );
});

test("shell commands that add security problems are reported after they run", () => {
  const s = sessionAt("approved");
  const app = path.join(PROJECT, "src", "app", "app.ts");
  const original = readFileSync(app, "utf8");
  let calls = 0;
  const shell = (agent, changeFiles) => {
    const id = `toolu_security_${++calls}`;
    const command = { command: "node scripts/generate.mjs (simulated)" };
    assert.equal(pre(s, agent, "Bash", command, id), null);
    changeFiles();
    return post(s, agent, "Bash", command, id);
  };

  let out = shell(UI_DEV, () => appendFileSync(app, "export const show = (el: HTMLElement, html: string) => { el.innerHTML = html; };\n"));
  assert.equal(out?.decision, "block");
  assert.match(out.reason, /src\/app\/app\.ts: `\.innerHTML =` with a value that isn't a plain string literal/);
  assert.match(out.reason, /changed files in ways the security rules don't allow:/);
  assert.match(out.reason, /stop and report it with evidence/);
  writeFileSync(app, original);

  out = shell(undefined, () => appendFileSync(app, `export const key = '${AWS_KEY}';\n`));
  assert.match(out?.reason ?? "", /src\/app\/app\.ts: AWS access key id \(`AKIA…`\)/);
  assert.doesNotMatch(out.reason, /Z3MSJV4WWNAYKXQK/);
  assert.match(out.reason, /unless the user explicitly asked/);
  writeFileSync(app, original);

  writeFileSync(app, `${original}export const run = (code: string) => eval(code);\n`);
  assert.equal(shell(UI_DEV, () => appendFileSync(app, "export const later = 1;\n")), null, "eval was already there");
  writeFileSync(app, original);
});

const HEX_KEY = "a8f5f167f44f4964e6c998dee827110c";

test("an edit with both integrity and security problems names both rule sets", () => {
  const s = newSession();
  const both = pre(s, "Explore", "Edit", { file_path: "src/app/a.ts", old_string: "", new_string: "// @ts-ignore\nconst r = eval(code);" });
  assert.equal(decision(both), "deny");
  assert.match(reason(both), /this edit to src\/app\/a\.ts breaks the integrity and security rules:/);
  assert.match(reason(both), /TypeScript error suppression: @ts-ignore[\s\S]*`eval\(\)`: runs a string as code/);
  const asked = pre(s, undefined, "Edit", { file_path: "src/app/a.ts", old_string: "", new_string: "// @ts-ignore\nconst r = eval(code);" });
  assert.equal(decision(asked), "ask");
  assert.match(reason(asked), /breaks the integrity and security rules:/);
});

test("secrets added to config files are denied for subagents and asked in the main session", () => {
  const s = newSession();
  for (const [file_path, content, message] of [
    [".env", `NODE_ENV=production\nAPI_KEY=${HEX_KEY}\n`, /`API_KEY` set to a hard-coded value \(32 characters\)[^\n]*keep the file git-ignored/],
    [".env.production", `export DB_PASSWORD="${HEX_KEY}"\n`, /`DB_PASSWORD` set to a hard-coded value/],
    ["src/assets/config.json", `{\n  "api": { "apiKey": "${HEX_KEY}" }\n}\n`, /`apiKey` set to a hard-coded value[^\n]*`\$\{VAR\}` from the environment/],
    ["deploy/app.yml", `db:\n  password: ${HEX_KEY}\n`, /`password` set to a hard-coded value/],
    ["src/main/resources/application.properties", `spring.datasource.password=${HEX_KEY}\n`, /`spring\.datasource\.password` set to a hard-coded value/],
    ["setup.ini", `[db]\npassword = ${HEX_KEY}\n`, /`password` set to a hard-coded value/],
    ["netlify.toml", `api_key = "${HEX_KEY}"\n`, /`api_key` set to a hard-coded value/],
    [".npmrc", `//registry.npmjs.org/:_authToken=${HEX_KEY}\n`, /`\/\/registry\.npmjs\.org\/:_authToken` set to a hard-coded value/],
    ["deploy/app.yml", `# rotated: ${AWS_KEY}\n`, /AWS access key id \(`AKIA…`\)/],
  ]) {
    const denied = pre(s, "Explore", "Write", { file_path, content });
    assert.equal(decision(denied), "deny", file_path);
    assert.ok(reason(denied).includes(`this edit to ${file_path} breaks the security rules:`), reason(denied));
    assert.match(reason(denied), message, file_path);
    assert.doesNotMatch(reason(denied), /a8f5f167f44f|Z3MSJV4WWNAYKXQK/, "the reason never shows the secret");
    const asked = pre(s, undefined, "Write", { file_path, content });
    assert.equal(decision(asked), "ask", file_path);
    assert.match(reason(asked), message, file_path);
  }
  assert.equal(decision(pre(s, "Explore", "Edit", { file_path: ".env", old_string: "", new_string: `SECRET=${HEX_KEY}` })), "deny", "Edit");
  const multi = { file_path: "src/assets/config.json", edits: [{ old_string: '"a": 1', new_string: `"clientSecret": "${HEX_KEY}"` }] };
  assert.equal(decision(pre(s, "Explore", "MultiEdit", multi)), "deny", "MultiEdit");

  for (const [file_path, content] of [
    ["package.json", '{\n  "description": "TODO: workaround for now",\n  "scripts": { "x": "node -e \\"eval(1)\\"" }\n}\n'],
    ["deploy/app.yml", "# TODO: workaround\npassword: ${DB_PASSWORD}\n"],
    [".env.example", `API_KEY=${HEX_KEY}\n`],
    ["cypress/fixtures/user.json", `{ "password": "${HEX_KEY}" }\n`],
    [path.join(PROJECT, "cypress", "fixtures", "user.json"), `{ "password": "${HEX_KEY}" }\n`],
    ["src/assets/i18n/de.json", '{ "CONFIRM_PASSWORD": "Passwortbestaetigung" }\n'],
    ["package-lock.json", `{ "password": "${HEX_KEY}", "key": "${AWS_KEY}" }\n`],
    ["yarn.lock", `password "${HEX_KEY}"\n`],
  ]) {
    assert.equal(pre(s, "Explore", "Write", { file_path, content }), null, file_path);
  }
  assert.equal(pre(s, "Explore", "Edit", { file_path: ".env", old_string: `API_KEY=${HEX_KEY}`, new_string: `API_KEY=${HEX_KEY}\nDEBUG=1` }), null, "kept, not added");
});

test("config test data is recognised from the project-relative path", () => {
  const project = path.join(mkdtempSync(path.join(tmpdir(), "angular-kit-tests-")), "test", "app");
  mkdirSync(project, { recursive: true });
  const at = (file_path, content) =>
    spawnSync(process.execPath, [SCRIPT], {
      input: JSON.stringify({ session_id: newSession(), hook_event_name: "PreToolUse", agent_type: "Explore", agent_id: "x", tool_name: "Write", tool_input: { file_path, content }, cwd: project }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PROJECT_DIR: project },
    }).stdout;
  const secret = `{ "password": "${HEX_KEY}" }\n`;
  assert.match(at(path.join(project, "src", "assets", "config.json"), secret), /"permissionDecision":"deny"/, "the project's own folder is named test");
  assert.equal(at(path.join(project, "test", "config.json"), secret), "", "a test folder inside the project");
});

test("shell commands that add secrets to config files are reported; lock files aren't scanned", () => {
  const s = newSession();
  const file = (name) => path.join(PROJECT, ...name.split("/"));
  let calls = 0;
  const shell = (changeFiles) => {
    const id = `toolu_config_${++calls}`;
    const command = { command: "node scripts/configure.mjs (simulated)" };
    assert.equal(pre(s, undefined, "Bash", command, id), null);
    changeFiles();
    return post(s, undefined, "Bash", command, id);
  };

  let out = shell(() => writeFileSync(file("app.yml"), `db:\n  password: ${HEX_KEY}\n`));
  assert.equal(out?.decision, "block");
  assert.match(out.reason, /changed files in ways the security rules don't allow:/);
  assert.match(out.reason, /app\.yml: `password` set to a hard-coded value \(32 characters\)/);
  assert.doesNotMatch(out.reason, /a8f5f167f44f/);
  rmSync(file("app.yml"));

  out = shell(() => writeFileSync(file(".env"), `API_KEY=${HEX_KEY}\n`));
  assert.match(out?.reason ?? "", /\.env: `API_KEY` set to a hard-coded value/);
  rmSync(file(".env"));

  out = shell(() => writeFileSync(file("tsconfig.json"), `{ "apiKey": "${HEX_KEY}" }\n`));
  assert.match(out?.reason ?? "", /changed files in ways the integrity and security rules don't allow:/, "a protected config change and a secret");
  assert.match(out.reason, /tsconfig\.json: workspace configuration[\s\S]*tsconfig\.json: `apiKey` set to a hard-coded value/);
  rmSync(file("tsconfig.json"));

  assert.equal(shell(() => writeFileSync(file("package-lock.json"), `{ "password": "${HEX_KEY}", "key": "${AWS_KEY}" }\n`)), null, "lock file");
  rmSync(file("package-lock.json"));
  assert.equal(shell(() => writeFileSync(file("app.yml"), "db:\n  password: ${DB_PASSWORD}\n")), null, "an environment lookup");
  rmSync(file("app.yml"));
});

test("protected config edits and file deletions ask the human, for everyone", () => {
  const s = sessionAt("approved");
  for (const agent of [undefined, "Explore"]) {
    for (const file of ["angular.json", "tsconfig.json", "tsconfig.app.json", "src/environments/environment.prod.ts"]) {
      const out = pre(s, agent, "Write", { file_path: file, content: "{}\n" });
      assert.equal(decision(out), "ask", `${agent} ${file}`);
      assert.match(reason(out), /workspace configuration/);
    }
    assert.equal(pre(s, agent, "Write", { file_path: "src/environments/environment.ts", content: "export const e = {};\n" }), null);

    const rm = pre(s, agent, "Bash", { command: "npx ng build && rm -rf src/app/old" }, `del-${agent}`);
    assert.equal(decision(rm), "ask", `${agent} rm`);
    assert.match(reason(rm), /deletes files/);
    assert.equal(decision(pre(s, agent, "PowerShell", { command: "Remove-Item -Recurse src/app/old" }, `del2-${agent}`)), "ask");
    assert.equal(pre(s, agent, "Bash", { command: "npm rm lodash" }, `del3-${agent}`), null, "a package removal isn't a file deletion");
  }
  const owned = pre(s, TS_DEV, "Write", { file_path: "angular.json", content: "{}\n" });
  assert.equal(decision(owned), "deny", "a developer still can't touch files it doesn't own");
  assert.equal(decision(pre(s, TS_DEV, "Bash", { command: "git rm src/app/foo.ts" }, "del-ts")), "ask", "developers' deletions ask too");
});

test("the build gate runs when developer-agent reports COMPLETED", () => {
  const project = mkdtempSync(path.join(tmpdir(), "angular-kit-build-"));
  mkdirSync(path.join(project, "src", "app"), { recursive: true });
  const pkg = (build) =>
    writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "b", scripts: { build }, dependencies: { "@angular/core": "^19.2.0" } }, null, 2));
  pkg("node -e \"console.error('NG0001 broken'); process.exit(1)\"");
  writeFileSync(path.join(project, "package-lock.json"), "{}\n");
  writeFileSync(path.join(project, "src", "app", "a.ts"), "export interface User { id: string }\n");
  execFileSync("git", ["init", "-q"], { cwd: project });
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "add", "-A"], { cwd: project });
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "init"], { cwd: project });

  const session = newSession();
  const finish = (message, agent_id = "run-1") =>
    JSON.parse(
      spawnSync(process.execPath, [SCRIPT], {
        input: JSON.stringify({ session_id: session, hook_event_name: "SubagentStop", agent_type: DEV_AGENT, agent_id, last_assistant_message: message, stop_hook_active: true, cwd: project }),
        encoding: "utf8",
        env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PROJECT_DIR: project },
      }).stdout || "null",
    );
  const completed = "Done.\n```yaml\nstatus: COMPLETED\n```";

  let out = finish(completed);
  assert.equal(out?.decision, "block");
  assert.match(out.reason, /npm run build` failed \(exit code 1\)[\s\S]*NG0001 broken/);
  assert.equal(finish("Blocked.\n```yaml\nstatus: BLOCKED\n```"), null, "a BLOCKED report isn't built");
  assert.equal(finish(completed)?.decision, "block", "the gate still runs after a block");

  pkg("node -e \"process.exit(0)\"");
  assert.equal(finish(completed, "run-2"), null, "build passes, no duplicates");

  writeFileSync(path.join(project, "src", "app", "b.ts"), "export interface User { name: string }\n");
  out = finish(completed, "run-2");
  assert.match(out?.reason ?? "", /User/, "a duplicate interface added by the change");
});

test("master-agent's shell commands may not change files", () => {
  const s = newSession();
  const file = path.join(PROJECT, "src", "app", "app.ts");
  const APP = readFileSync(file, "utf8");
  const command = { command: "sed -i ... (simulated)" };
  assert.equal(pre(s, MASTER, "Bash", command, "mx-1"), null);
  appendFileSync(file, "export const m = 1;\n");
  const out = post(s, MASTER, "Bash", command, "mx-1");
  assert.match(out?.reason ?? "", /src\/app\/app\.ts: master-agent may not change files/);
  writeFileSync(file, APP);
  assert.equal(decision(pre(s, MASTER, "Bash", { command: "ng build" }, "mx-2")), "allow");
  assert.equal(post(s, MASTER, "Bash", { command: "ng build" }, "mx-2"), null, "a command that changes nothing is fine");
});

test("agents may read the file Claude Code saved their own long start context to, and nothing else outside the project", () => {
  const s = newSession();
  const saved = (session, name = "hook-0b9d-SubagentStart-44741c-additionalContext.txt") =>
    path.join(tmpdir(), ".claude", "projects", "C--proj", session, "tool-results", name);
  for (const agent of [ARCHITECT, DEV_AGENT, TS_DEV]) {
    assert.equal(decision(pre(s, agent, "Read", { file_path: saved(s) })), "allow", `${agent} own session`);
    assert.equal(decision(pre(s, agent, "Read", { file_path: saved("other-session") })), "deny", `${agent} another session`);
    assert.equal(decision(pre(s, agent, "Read", { file_path: saved(s, "toolu_123.txt") })), "deny", `${agent} other tool output`);
    assert.equal(decision(pre(s, agent, "Grep", { pattern: "x", path: path.dirname(saved(s)) })), "deny", `${agent} Grep stays inside the project`);
  }
});

test("agents may read the plugin's skills folder without a prompt, and nothing else in the plugin", () => {
  const s = newSession();
  const skills = path.resolve("plugins/angular-kit/skills");
  const skillFile = path.join(skills, "typescript-developer", "SKILL.md");
  assert.equal(pre(s, undefined, "Read", { file_path: skillFile }), null, "a normal session's skill read is left to Claude Code");
  for (const agent of [MASTER, PLAN, ARCHITECT, DEV_AGENT, TS_DEV, UI_DEV]) {
    assert.equal(decision(pre(s, agent, "Read", { file_path: skillFile })), "allow", `${agent} reads a skill`);
    assert.equal(decision(pre(s, agent, "Glob", { pattern: "**/SKILL.md", path: skills })), "allow", `${agent} lists the skills`);
    assert.equal(decision(pre(s, agent, "Grep", { pattern: "signal", path: skills, glob: "**/*.md" })), "allow", `${agent} searches the skills`);

    const escapes = [
      ["Read", { file_path: path.join(skills, "..", "hooks", "guardrails.mjs") }],
      ["Read", { file_path: path.join(skills, "..", "rules", "integrity.md") }],
      ["Read", { file_path: path.join(skills, "missing", "SKILL.md") }],
      ["Glob", { pattern: "**/*", path: path.resolve("plugins/angular-kit") }],
      ["Glob", { pattern: "../hooks/*.mjs", path: skills }],
      ["Grep", { pattern: "deny", path: skills, glob: "../**/*.mjs" }],
      ["Grep", { pattern: "KEY", path: skills, glob: ".env*" }],
    ];
    for (const [tool, args] of escapes) {
      assert.equal(decision(pre(s, agent, tool, args)), "deny", `${agent} ${tool} ${JSON.stringify(args)}`);
    }
  }
});

test("evidence written as YAML flow mappings is read too", () => {
  const flow = VERIFIED.replace(
    /evidence:\n[\s\S]*?(?=acceptance_criteria:)/,
    `evidence:\n  - {claim: "Angular 19.2", source: "package.json:4", quote: '"@angular/core": "^19.2.0"'}\n`,
  );
  assert.notEqual(flow, VERIFIED);
  const s = newSession();
  assert.equal(stopVerified(s, flow), null);
  assert.equal(dispatch(s, MASTER, ARCHITECT), null, "the flow-style plan unlocks the architect");
});

test("developer-agent isn't checked while its developers are still running", () => {
  const s = sessionAt("approved");
  start(s, TS_DEV, "ts-run");
  start(s, UI_DEV, "ui-run");
  assert.equal(stop(s, DEV_AGENT, "Waiting for both developers.", "lead-run"), null, "both running");
  assert.equal(stop(s, TS_DEV, devReport("typescript-developer"), "ts-run"), null);
  assert.equal(stop(s, DEV_AGENT, "Waiting for ui-developer.", "lead-run"), null, "one still running");
  assert.equal(stop(s, UI_DEV, devReport("ui-developer"), "ui-run"), null);
  const out = stop(s, DEV_AGENT, "Both are done, nothing else to say.", "lead-run");
  assert.equal(out?.decision, "block", "both reported, so the final answer is checked");
});

// A stopped run never reaches SubagentStop (Claude Code 2.1.337), so its records are
// cleared at TaskStop and at the main session's Stop.
const LEAD = `id-${DEV_AGENT}`; // sessionAt starts developer-agent with this agent id
const taskStop = (session, taskId) =>
  run({
    session_id: session,
    hook_event_name: "PostToolUse",
    agent_type: MASTER,
    tool_name: "TaskStop",
    tool_input: { task_id: taskId },
    tool_response: { message: `Successfully stopped task: ${taskId} (run)`, task_id: taskId, task_type: "local_agent" },
  });
const mainStop = (session, backgroundTasks) =>
  run({
    session_id: session,
    hook_event_name: "Stop",
    agent_type: MASTER,
    stop_hook_active: false,
    last_assistant_message: "Waiting.",
    ...(backgroundTasks && { background_tasks: backgroundTasks }),
  });
const bgTask = (id, agentType, status = "running") => ({ id, type: "subagent", status, description: "run", agent_type: agentType });
// null while developer runs are on record (developer-agent is only waiting), a block once
// none are. Each check uses its own agent id, so the per-run block limit isn't reached.
const waiting = (s, n) => stop(s, DEV_AGENT, "Waiting for my developers.", `lead-check-${n}`);
const stoppedRuns = (s) => {
  const dir = path.join(DATA, "stopped", s);
  let names = [];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  return names.map((name) => JSON.parse(readFileSync(path.join(dir, name), "utf8"))).sort((a, b) => a.agentId.localeCompare(b.agentId));
};

test("a developer run stopped with TaskStop no longer holds up developer-agent or its slot", () => {
  const settings = path.join(PROJECT, ".angular-kit", "settings.json");
  mkdirSync(path.dirname(settings), { recursive: true });
  writeFileSync(settings, JSON.stringify({ maxParallelDevelopers: 1 }));
  try {
    const s = sessionAt("approved");
    const send = (role, id) => pre(s, DEV_AGENT, "Agent", { subagent_type: role, description: id }, id);
    assert.equal(send(TS_DEV, "t1"), null);
    start(s, TS_DEV, "ts-run");
    assert.equal(decision(send(TS_DEV, "t2")), "deny", "one active run, and the limit is 1");
    assert.equal(waiting(s, 1), null, "developer-agent is waiting for its developer");

    assert.equal(taskStop(s, "unrelated-task"), null);
    assert.equal(waiting(s, 2), null, "stopping something else changes nothing");

    assert.equal(taskStop(s, "ts-run"), null);
    assert.equal(waiting(s, 3)?.decision, "block", "the stopped run no longer holds developer-agent back");
    assert.equal(send(TS_DEV, "t3"), null, "and its slot is free again");
    assert.deepEqual(
      stoppedRuns(s).map((r) => [r.agentId, r.role, r.by]),
      [["ts-run", "typescript-developer", "TaskStop"]],
    );
  } finally {
    rmSync(path.dirname(settings), { recursive: true, force: true });
  }
});

test("stopping developer-agent with TaskStop clears every developer run and reservation", () => {
  const s = sessionAt("approved");
  const send = (role, id) => pre(s, DEV_AGENT, "Agent", { subagent_type: role, description: id }, id);
  assert.equal(send(TS_DEV, "t1"), null);
  start(s, TS_DEV, "ts-run");
  assert.equal(send(UI_DEV, "u1"), null);
  assert.equal(send(UI_DEV, "u2"), null);
  start(s, UI_DEV, "ui-run"); // claims u1; u2 stays reserved
  assert.equal(waiting(s, 1), null);

  assert.equal(taskStop(s, LEAD), null);
  assert.equal(waiting(s, 2)?.decision, "block", "no developer run or reservation is left");
  assert.deepEqual(
    stoppedRuns(s).map((r) => [r.agentId, r.role, r.by]),
    [
      [LEAD, "developer-agent", "TaskStop"],
      ["ts-run", "typescript-developer", "TaskStop of developer-agent"],
      ["ui-run", "ui-developer", "TaskStop of developer-agent"],
    ],
  );

  start(s, DEV_AGENT, "lead-2");
  assert.deepEqual(stoppedRuns(s), [], "a new developer-agent run starts without the old stop notes");
});

test("runs the human stopped from /tasks are cleared when the main session stops", () => {
  const s = sessionAt("approved");
  start(s, TS_DEV, "ts-fg");
  start(s, UI_DEV, "ui-bg");
  const by = "not running when the main session stopped";

  assert.equal(mainStop(s), null);
  assert.equal(waiting(s, 1), null, "without background_tasks nothing is cleared");

  assert.equal(mainStop(s, [bgTask(LEAD, DEV_AGENT)]), null);
  assert.equal(waiting(s, 2), null, "developer-agent still runs, and its foreground developers aren't listed");

  assert.equal(mainStop(s, [bgTask("ui-bg", UI_DEV), bgTask(LEAD, DEV_AGENT, "killed")]), null);
  assert.equal(waiting(s, 3), null, "ui-bg still runs in the background");
  assert.deepEqual(stoppedRuns(s).map((r) => [r.agentId, r.by]), [["ts-fg", by]]);

  assert.equal(mainStop(s, []), null);
  assert.equal(waiting(s, 4)?.decision, "block", "nothing is left running");
  assert.deepEqual(stoppedRuns(s).map((r) => [r.agentId, r.by]), [["ts-fg", by], ["ui-bg", by]]);
});

test("only master-agent may stop runs, and stopping the build asks the human once", () => {
  const s = sessionAt("approved");
  start(s, TS_DEV, "ts-run");
  const stopCall = (agent, taskId) => pre(s, agent, "TaskStop", { task_id: taskId });

  for (const agent of [PLAN, ARCHITECT, DEV_AGENT, TS_DEV, UI_DEV]) {
    assert.equal(decision(stopCall(agent, "ts-run")), "deny", `${agent} may not stop runs`);
  }
  assert.equal(stopCall(undefined, "ts-run"), null, "sessions outside angular-agentic-kit are left alone");
  assert.equal(stopCall(MASTER, "a-plan-run"), null, "a run that isn't on record, such as plan-agent's, needs no extra ask");

  const one = stopCall(MASTER, "ts-run");
  assert.equal(decision(one), "ask", "stopping one developer while developer-agent continues asks");
  assert.match(reason(one), /typescript-developer run ts-run/);

  const lead = stopCall(MASTER, LEAD);
  assert.equal(decision(lead), "ask", "stopping developer-agent asks");
  assert.match(reason(lead), /stop developer-agent \(run /);

  assert.equal(taskStop(s, LEAD), null); // the human allowed it, and the stop went through
  assert.equal(stopCall(MASTER, "ts-run"), null, "stopping what is left afterwards is cleanup, not asked again");
  assert.equal(stopCall(MASTER, LEAD), null, "nor is a second stop of developer-agent");
});

test("developer-agent reports STOPPED when a developer run was stopped, and the report is checked", () => {
  const s = sessionAt("approved");
  start(s, TS_DEV, "ts-run");
  assert.equal(stop(s, TS_DEV, devReport("typescript-developer"), "ts-run"), null);
  start(s, UI_DEV, "ui-run"); // stopped from /tasks: no report, and still on record as running

  const tsYaml = devReport("typescript-developer").split("```yaml\n")[1].replace("```", "");
  const indent = (text) => text.trimEnd().split("\n").map((l) => `    ${l}`).join("\n");
  const report = (stoppedRuns, reports = [tsYaml]) =>
    "Report.\n```yaml\nstatus: STOPPED\nsummary_for_master: \"the ui run was stopped\"\n" +
    stoppedRuns +
    "developer_reports:\n" +
    reports.map((r) => `  - |\n${indent(r)}`).join("\n") +
    "\n```";
  const SEEN = 'seen: "[Request interrupted by user for tool use]"';
  let n = 0;
  const finish = (message) => stop(s, DEV_AGENT, message, `lead-stopped-${++n}`);

  assert.equal(finish("Waiting for ui-developer."), null, "a waiting message still isn't checked while a run is on record");

  let out = finish(report("stopped_runs: []\n"));
  assert.equal(out?.decision, "block", "a STOPPED report is checked although ui-run is still on record");
  assert.match(out.reason, /stopped_runs names no stopped run/);

  out = finish(report(`stopped_runs:\n  - {tickets: [T-9], ${SEEN}}\n`));
  assert.match(out?.reason ?? "", /T-9 is not a ticket in the approved architecture/);

  out = finish(report("stopped_runs:\n  - {tickets: [T-2]}\n"));
  assert.match(out?.reason ?? "", /doesn't say what you saw/);

  out = finish(report(`stopped_runs:\n  - {tickets: [T-2], ${SEEN}}\n`, []));
  assert.match(out?.reason ?? "", /these runs' reports aren't in it: typescript-developer \(run ts-run\)/, "reports it did receive must still be there");

  assert.equal(finish(report(`stopped_runs:\n  - {tickets: [T-2], ${SEEN}}\n`)), null, "a complete STOPPED report passes");
  assert.equal(decision(dispatch(s, MASTER, DEV_AGENT)), "none", "resuming the same approved architecture doesn't ask again");
});

test("every Read of the records file returns the hooks' current records", () => {
  const s = sessionAt("approved");
  const records = path.join(DATA, "handoff", s, "records.md");
  const readRecords = () => {
    assert.equal(decision(pre(s, MASTER, "Read", { file_path: records })), "allow", "master-agent may read its session's records");
    return readFileSync(records, "utf8");
  };
  const send = (role, id) => pre(s, DEV_AGENT, "Agent", { subagent_type: role, description: id }, id);
  assert.equal(send(TS_DEV, "t1"), null);
  start(s, TS_DEV, "ts-run");
  assert.equal(send(UI_DEV, "u1"), null);
  start(s, UI_DEV, "ui-run");
  assert.equal(taskStop(s, "ui-run"), null);
  assert.equal(send(UI_DEV, "u2"), null); // requested, not started

  const first = readRecords();
  assert.match(first, /^# angular-agentic-kit workflow records/);
  assert.match(first, /- Verified plan: \w+, recorded /);
  assert.match(first, /- Architecture: \w+, recorded .*: approved by the human/);
  assert.match(first, new RegExp(`- developer-agent: latest run ${LEAD.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, started `));
  assert.match(first, /\| Ticket \| Title \| Layer \| Status \|/);
  assert.match(first, /\| T-1 \| ticket T-1 \| logic \| todo \| - \| - \|/);
  assert.match(first, /\| T-2 \| ticket T-2 \| ui \| todo \| - \| - \|/);
  assert.match(first, /Running:\n- ts-run \(typescript-developer\), started /);
  assert.match(first, /not started yet:\n- ui-developer, requested /);
  assert.match(first, /## Stopped runs\n\n- ui-run \(ui-developer\), TaskStop, at /);

  assert.equal(stop(s, TS_DEV, devReport("typescript-developer"), "ts-run"), null);
  const second = readRecords();
  assert.match(second, /\| T-1 \| ticket T-1 \| logic \| done \| ts-run \| \d{4}-/, "the next Read shows the ticket the developer finished");
  assert.doesNotMatch(second, /- ts-run \(typescript-developer\), started/, "and no longer lists its run as running");

  const other = path.join(DATA, "handoff", "another-session", "records.md");
  assert.equal(decision(pre(s, MASTER, "Read", { file_path: other })), "deny", "another session's records stay unreadable");
});

test("the records file is written only when it is read", () => {
  const s = sessionAt("approved");
  const records = path.join(DATA, "handoff", s, "records.md");
  assert.equal(pre(s, MASTER, "Read", { file_path: path.join(PROJECT, "package.json") }), null);
  assert.throws(() => readFileSync(records), { code: "ENOENT" });
  const fresh = newSession();
  assert.equal(decision(pre(fresh, MASTER, "Read", { file_path: path.join(DATA, "handoff", fresh, "records.md") })), "allow");
  assert.match(readFileSync(path.join(DATA, "handoff", fresh, "records.md"), "utf8"), /- Verified plan: none\n- Architecture: none\n- developer-agent: not started/);
});

test("the main session's Stop leaves sessions without developer runs alone", () => {
  const s = newSession();
  assert.equal(mainStop(s, []), null);
  for (const kind of ["running", "pending", "stopped"]) {
    assert.throws(() => readdirSync(path.join(DATA, kind, s)), { code: "ENOENT" }, `no ${kind} folder`);
  }
});

test("the build team must read its hand-off files before its real work", () => {
  const s = newSession();
  stopVerified(s);
  start(s, ARCHITECT);
  const early = stop(s, ARCHITECT, ARCHITECTURE);
  assert.equal(early?.decision, "block", "the architect hasn't read the plan");
  assert.match(early.reason, /plan\.md[\s\S]*integrity-rules\.md/);
  readAll(s, ARCHITECT);
  assert.equal(stop(s, ARCHITECT, ARCHITECTURE), null);
  start(s, DEV_AGENT);

  const write = { file_path: "src/app/foo.ts", content: "export const a = 1;\n" };
  const refused = pre(s, TS_DEV, "Write", write);
  assert.equal(decision(refused), "deny");
  assert.match(reason(refused), /SKILL\.md/);
  assert.equal(decision(pre(s, TS_DEV, "Bash", { command: "npx tsc --noEmit" }, "b-1")), "deny");
  assert.equal(decision(dispatch(s, DEV_AGENT, TS_DEV, "t1")), "deny", "developer-agent reads before it dispatches");

  readAll(s, TS_DEV);
  assert.equal(pre(s, TS_DEV, "Write", write), null, "after reading, the work goes through");
  readAll(s, DEV_AGENT);
  assert.equal(dispatch(s, DEV_AGENT, TS_DEV, "t1"), null);
  const otherSession = path.join(DATA, "handoff", "someone-else", "plan.md");
  assert.equal(decision(pre(s, TS_DEV, "Read", { file_path: otherSession })), "deny", "another session's hand-off isn't readable");
});

test("a report delivered with SubagentHandback is checked before it reaches the caller", () => {
  const s = sessionAt("approved");
  const handback = (agent, message, agentId) =>
    run({ session_id: s, hook_event_name: "PreToolUse", agent_type: agent, agent_id: agentId, tool_name: "SubagentHandback", tool_input: { message } });

  const bad = handback(TS_DEV, "All done, the store works.", "ts-h");
  assert.equal(decision(bad), "deny");
  assert.match(reason(bad), /Developer Report YAML block[\s\S]*deliver your report again/);
  assert.equal(handback(TS_DEV, devReport("typescript-developer"), "ts-h"), null, "a valid report goes through");
  assert.equal(stop(s, TS_DEV, "", "ts-h"), null, "SubagentStop doesn't check it again");
  assert.match(start(s, DEV_AGENT, "lead-x"), /- T-1 \(logic\): done/, "and its ticket status was saved");

  const lead = handback(DEV_AGENT, "Report.\n```yaml\nstatus: COMPLETED\nac_evidence: []\n```", "lead-h");
  assert.equal(decision(lead), "deny", "COMPLETED with open tickets is refused at handback");
  assert.match(reason(lead), /T-2 is todo/);

  assert.equal(handback("Explore", "anything", "x"), null, "other agents' handbacks pass");
});

test("at SubagentStop, a report given only through SubagentHandback is read from the transcript", () => {
  const s = sessionAt("approved");
  const transcript = path.join(DATA, `transcript-${s}.jsonl`);
  const line = (content) => JSON.stringify({ type: "assistant", message: { content } });
  writeFileSync(
    transcript,
    [line([{ type: "text", text: "Working on it." }]), "not json", line([{ type: "tool_use", name: "SubagentHandback", input: { message: devReport("ui-developer") } }])].join("\n"),
  );
  const out = run({ session_id: s, hook_event_name: "SubagentStop", agent_type: UI_DEV, agent_id: "ui-t", last_assistant_message: "", agent_transcript_path: transcript, stop_hook_active: true });
  assert.equal(out, null, JSON.stringify(out));
  assert.match(start(s, DEV_AGENT, "lead-y"), /- T-2 \(ui\): done/);
  const missing = run({ session_id: s, hook_event_name: "SubagentStop", agent_type: UI_DEV, agent_id: "ui-u", last_assistant_message: "Done." });
  assert.equal(missing?.decision, "block", "no report anywhere");
});

test("agents may read this session's background task output", () => {
  const s = newSession();
  const output = (session) => path.join(tmpdir(), "claude", "e5cc526385ba0f83", session, "tasks", "b3y148p6t.output");
  assert.equal(decision(pre(s, MASTER, "Read", { file_path: output(s) })), "allow");
  assert.equal(pre(s, undefined, "Read", { file_path: output(s) }), null, "a normal session's read is left to Claude Code");
  assert.equal(decision(pre(s, MASTER, "Read", { file_path: output("another-session") })), "deny");
});

test("developer-agent may run several developers per layer, up to the editable limit", () => {
  const settings = path.join(PROJECT, ".angular-kit", "settings.json");
  mkdirSync(path.dirname(settings), { recursive: true });
  writeFileSync(settings, JSON.stringify({ maxParallelDevelopers: 2 }));
  try {
    const s = sessionAt("approved");
    const send = (role, id) => pre(s, DEV_AGENT, "Agent", { subagent_type: role, description: id }, id);
    assert.equal(send(UI_DEV, "u1"), null);
    assert.equal(send(UI_DEV, "u2"), null);
    const third = send(UI_DEV, "u3");
    assert.equal(decision(third), "deny", "a third ui run is over the limit of 2");
    assert.match(reason(third), /limit is 2 per layer/);
    assert.equal(send(TS_DEV, "t1"), null, "the limit is per layer");

    start(s, UI_DEV, "ui-run-1"); // claims one reservation
    assert.equal(decision(send(UI_DEV, "u4")), "deny", "still two active");
    assert.equal(stop(s, UI_DEV, devReport("ui-developer"), "ui-run-1"), null);
    assert.equal(send(UI_DEV, "u5"), null, "a finished run frees its slot");
  } finally {
    rmSync(path.dirname(settings), { recursive: true, force: true });
  }
});

test("a developer's report may only list its own layer's tickets and their files", () => {
  const s = sessionAt("approved");
  const wrongLayer = stop(s, TS_DEV, devReport("typescript-developer", "DONE", { ticket: T2 }), "ts-a");
  assert.equal(wrongLayer?.decision, "block");
  assert.match(wrongLayer.reason, /T-2 is a ui ticket/);
  const wrongFile = stop(s, TS_DEV, devReport("typescript-developer", "DONE", { files: ["src/app/app.ts"] }), "ts-b");
  assert.equal(wrongFile?.decision, "block");
  assert.match(wrongFile.reason, /T-1: src\/app\/app\.ts is not one of this ticket's files/);
  const unknown = stop(s, UI_DEV, devReport("ui-developer", "DONE", { ticket: { ...T2, id: "T-7" } }), "ui-a");
  assert.match(unknown?.reason ?? "", /T-7 is not a ticket/);

  assert.equal(stop(s, TS_DEV, devReport("typescript-developer"), "ts-c"), null, "a correct report is recorded");
  assert.match(start(s, DEV_AGENT, "lead-2"), /- T-1 \(logic\): done[\s\S]*- T-2 \(ui\): todo[\s\S]*wave 1: T-2/, "a re-run resumes from the board");
});

test("COMPLETED needs every ticket done and every acceptance criterion mapped to a test", () => {
  const s = sessionAt("approved");
  const report = (extra) => "Report.\n```yaml\nstatus: COMPLETED\n" + extra + "```";
  let out = stop(s, DEV_AGENT, report("ac_evidence: []\n"), "lead-a");
  assert.equal(out?.decision, "block");
  assert.match(out.reason, /T-1 is todo[\s\S]*T-2 is todo[\s\S]*AC-1 has no ac_evidence[\s\S]*AC-2 has no ac_evidence/);

  assert.equal(stop(s, TS_DEV, devReport("typescript-developer"), "ts-run"), null);
  assert.equal(stop(s, UI_DEV, devReport("ui-developer"), "ui-run"), null);
  const yaml = (text) => text.split("```yaml\n")[1].replace("```", "");
  const reports = [devReport("typescript-developer"), devReport("ui-developer")].map(yaml);
  const evidence =
    "ac_evidence:\n  - {ac: AC-1, tickets: [T-1], test: \"src/app/foo.spec.ts: holds items\"}\n" +
    "  - {ac: AC-2, tickets: [T-2], test: \"src/app/app.spec.ts: shows items\"}\n";
  const embedded = "developer_reports:\n" + reports.map((r) => "  - |\n" + r.trimEnd().split("\n").map((l) => `    ${l}`).join("\n") + "\n").join("");
  out = stop(s, DEV_AGENT, report(evidence + embedded), "lead-b");
  assert.equal(out, null, JSON.stringify(out));
});
