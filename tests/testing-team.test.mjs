// Tests for the testing team, through the hook scripts: master-agent's dispatch of
// testing-agent per mode (`Mode: plan | run | verify`, one pending at a time), testing-agent's
// dispatch of the testers (scenarios of their kind, issues of their own, the parallel limit of
// logic-tester and one run per browser), the team's tool limits, browser calls and the
// visual audit command allowed without a prompt, the page collector copied for visual-tester,
// the test plan report and test-plan.md, the tester reports per role and what a valid one
// records, visual-tester's audits re-analysed by the hook (coverage, dismissals, severity),
// testing-agent's run and verify reports, the human's test-files decision and logic-tester's
// write rules, and the records file's ## Testing section.
// Run: node --test tests/testing-team.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const SCRIPT = path.resolve("plugins/angular-kit/hooks/guardrails.mjs");
const START = path.resolve("plugins/angular-kit/hooks/subagent-start.mjs");
const PLUGIN = path.resolve("plugins/angular-kit");
const AUDIT_SCRIPT = path.join(PLUGIN, "lib", "visual-audit.mjs");
const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-testing-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;
const lib = (file) => import(pathToFileURL(path.resolve("plugins/angular-kit/lib", file)).href);
const { loadIssues, recordFindings, setIssueStatus } = await lib("issues.mjs");
const { agentName, loadState, recordFinalCheck } = await lib("workflow-state.mjs");
const { evidenceRunDir } = await lib("evidence.mjs");
const { PENDING_TTL_MS, pendingTestingDispatches, qaSpecs, testerDispatch, testerResults, testingDispatch } = await lib("testing.mjs");
const { visualAuditCommand } = await lib("check-commands.mjs");
const { COLLECTION_KIND, COLLECTION_VERSION, COLLECTOR_PATH, HOVER_KIND, STATES_KIND, STATES_PATH } = await lib("visual-audit.mjs");
const { canvas } = await import(pathToFileURL(path.resolve("tests/png-fixtures.mjs")).href);

const PROJECT = mkdtempSync(path.join(tmpdir(), "angular-kit-testing-project-"));
for (const [file, content] of Object.entries({
  "package.json":
    '{\n  "name": "fixture",\n  "dependencies": {\n    "@angular/core": "^19.2.0"\n  },\n' +
    '  "scripts": {\n    "build": "node -e \\"process.exit(0)\\""\n  }\n}\n',
  "src/app/app.ts": "export class App {}\n",
  "src/app/foo.ts": "export class Foo {\n  items = [];\n}\n",
  "src/app/foo.spec.ts": "describe('Foo', () => {\n  it('exists', () => {\n    expect(true).toBe(true);\n  });\n});\n",
  "node_modules/.bin/ng": "",
  "node_modules/.bin/ng.cmd": "",
})) {
  mkdirSync(path.dirname(path.join(PROJECT, file)), { recursive: true });
  writeFileSync(path.join(PROJECT, file), content);
}
writeFileSync(path.join(PROJECT, ".gitignore"), "node_modules/\n");
const git = (...args) => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "core.autocrlf=false", ...args], { cwd: PROJECT });
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");

const MASTER = "angular-agentic-kit:master-agent";
const PLAN = "angular-agentic-kit:plan-agent";
const ARCHITECT = "angular-agentic-kit:architect-agent";
const DEV_AGENT = "angular-agentic-kit:developer-agent:developer-agent";
const TESTING = "angular-agentic-kit:testing-agent:testing-agent";
const LOGIC = "angular-agentic-kit:testing-agent:logic-tester";
const E2E = "angular-agentic-kit:testing-agent:e2e-tester";
const VISUAL = "angular-agentic-kit:testing-agent:visual-tester";
const PW = (tool) => `mcp__plugin_angular-agentic-kit_playwright__${tool}`;
const CD = (tool) => `mcp__plugin_angular-agentic-kit_chrome-devtools__${tool}`;
const LEAD = "lead-run";

function runScript(script, input) {
  const result = spawnSync(process.execPath, [script], {
    input: JSON.stringify({ cwd: PROJECT, ...input }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PROJECT_DIR: PROJECT, CLAUDE_PLUGIN_OPTION_MAXPARALLELDEVELOPERS: "" },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim() ? JSON.parse(result.stdout) : null;
}
const run = (input) => runScript(SCRIPT, input);
let toolCounter = 0;
const pre = (session, agent, agentId, tool_name, tool_input, tool_use_id = `tu-${++toolCounter}`) =>
  run({ session_id: session, hook_event_name: "PreToolUse", agent_type: agent, agent_id: agentId, tool_name, tool_input, tool_use_id });
const post = (session, agent, agentId, tool_name, tool_input, tool_response, tool_use_id) =>
  run({ session_id: session, hook_event_name: "PostToolUse", agent_type: agent, agent_id: agentId, tool_name, tool_input, tool_response, tool_use_id });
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
const context = (out) => out?.hookSpecificOutput?.additionalContext ?? "";
const denied = (out, pattern) => {
  assert.equal(decision(out), "deny", reason(out));
  if (pattern) assert.match(reason(out), pattern);
};
const refused = (out, pattern) => denied(out, pattern);

let sessionCounter = 0;
const newSession = () => `testing-${process.pid}-${++sessionCounter}`;

// ---------- a session: plan, architecture, build, test plan ----------

const EVIDENCE_YAML = "evidence:\n  - claim: \"Angular 19.2\"\n    source: \"package.json:4\"\n    quote: '\"@angular/core\": \"^19.2.0\"'\n";
const planReport =
  "Plan...\n```yaml\nstatus: VERIFIED_PLAN\nintent_confirmed_by_human: true\n" +
  'summary_for_master: "a store and a view"\nangular_context:\n  version: "19.2.0"\n' +
  EVIDENCE_YAML +
  'acceptance_criteria:\n  - id: AC-1\n    description: "the store holds the items"\n    verify: "unit test"\n' +
  '  - id: AC-2\n    description: "the app shows the items"\n    verify: "browser"\n' +
  "constraints: []\n```";
const ticketYaml = (id, layer, covers, modify) =>
  `  - id: ${id}\n    title: "ticket ${id}"\n    layer: ${layer}\n    depends_on: []\n` +
  `    covers: ["${covers}"]\n    implements: []\n    uses: []\n` +
  `    modify_files: ${modify}\n    create_files: []\n    acceptance:\n      - "it works"\n`;
const architectureReport =
  'Architecture...\n```yaml\nstatus: ARCHITECTURE_PROPOSED\nsummary_for_master: "foo store and app view"\n' +
  'angular_context:\n  version: "19.2.0"\n' +
  EVIDENCE_YAML +
  "design: |\n  A store and a view.\n" +
  'shared_contract:\n  state:\n    - name: "Foo"\n      file: "src/app/foo.ts"\n      members:\n        - signature: "readonly items: Signal<readonly string[]>"\n' +
  `tickets:\n${ticketYaml("T-1", "logic", "AC-1", '["src/app/foo.ts"]')}${ticketYaml("T-2", "ui", "AC-2", '["src/app/app.ts"]')}open_questions: []\n` +
  "```";

const handoff = (s, name) => path.join(DATA, "handoff", s, name);
const readFiles = (s, agent, agentId, files) => {
  for (const file of files) assert.equal(decision(pre(s, agent, agentId, "Read", { file_path: file })), "allow", `${agentId} reads ${file}`);
};
const SKILL = (role) => path.resolve("plugins/angular-kit/skills", role, "SKILL.md");
// The hand-off files of the testing team that exist now, the agent's own skill, and the extra
// ones given.
const teamReads = (s, agent, extra = []) =>
  ["plan.md", "architecture.md", "test-plan.md", "integrity-rules.md"].map((name) => handoff(s, name)).filter((f) => existsSync(f)).concat(SKILL(agentName(agent)), extra);
const archId = (s) => loadState(s).architecture.id;

function proposedSession() {
  const s = newSession();
  assert.equal(stopPlan(s, "plan-run", planReport), null, "the plan checks out");
  start(s, ARCHITECT, "architect-run");
  readFiles(s, ARCHITECT, "architect-run", [handoff(s, "plan.md"), handoff(s, "integrity-rules.md")]);
  assert.equal(stop(s, ARCHITECT, "architect-run", architectureReport), null, "the architecture checks out");
  return s;
}
const build = (s, outcome = "passed") => {
  start(s, DEV_AGENT, LEAD);
  recordFinalCheck(s, LEAD, { event: "SubagentHandback", build: { command: "npm run build", result: outcome === "passed" ? "passed" : "failed", exitCode: outcome === "passed" ? 0 : 1 }, duplicates: [], outcome });
};

const yamlReport = (yaml) => "Done.\n```yaml\n" + yaml + "```";
const SCENARIOS =
  '  - id: S-1\n    ac: [AC-1]\n    kind: logic\n    title: "the store holds the items"\n    steps: ["add two items", "read items()"]\n    expected: "two items"\n' +
  '  - id: S-2\n    ac: [AC-2]\n    kind: e2e\n    title: "the list shows the items"\n    steps: ["open /", "read the list"]\n    expected: "the items are listed"\n' +
  '  - id: S-3\n    ac: [AC-2]\n    kind: visual\n    title: "the list renders well"\n    steps: ["open / at 375, 768 and 1280 wide"]\n    expected: "no failing audit check"\n';
const planYaml = (scenarios = SCENARIOS, head = "status: COMPLETED\nmode: plan\n") => `${head}summary_for_master: "three scenarios"\nscenarios:\n${scenarios}`;

const testingCall = (s, prompt, toolUseId = `tc-${++toolCounter}`, caller = MASTER, callerId = undefined) =>
  pre(s, caller, callerId, "Agent", { subagent_type: TESTING, description: "testing", prompt }, toolUseId);
function startTesting(s, prompt, agentId) {
  assert.equal(testingCall(s, prompt, `call-${agentId}`), null, `master-agent starts testing-agent with ${prompt.split("\n")[0]}`);
  const text = start(s, TESTING, agentId);
  const issues = handoff(s, `testing-issues-${agentId}.md`);
  readFiles(s, TESTING, agentId, teamReads(s, TESTING, existsSync(issues) ? [issues] : []));
  return text;
}

const TF_QUESTION = {
  question: "Should logic-tester's new spec files stay in the repo?\nKeep test files: yes|no?",
  header: "Test files",
  options: [
    { label: "Keep", description: "new *.qa.spec.ts files stay in the repo" },
    { label: "Evidence only", description: "tests stay in the evidence folder" },
  ],
  multiSelect: false,
};
function decide(s, answer, caller = MASTER) {
  assert.equal(pre(s, caller, undefined, "AskUserQuestion", { questions: [TF_QUESTION] }), null);
  return context(post(s, caller, undefined, "AskUserQuestion", { questions: [TF_QUESTION] }, { questions: [TF_QUESTION], answers: { [TF_QUESTION.question]: answer } }));
}

// A session whose test plan is recorded and whose architecture is built and approved.
function plannedSession() {
  const s = proposedSession();
  startTesting(s, "Mode: plan", "plan-1");
  assert.equal(handback(s, TESTING, "plan-1", yamlReport(planYaml())), null, "the test plan checks out");
  build(s);
  return s;
}
// ...the human decided on test files, and testing-agent run-1 runs the plan.
function runSession(answer = "Keep") {
  const s = plannedSession();
  decide(s, answer);
  startTesting(s, "Mode: run", "run-1");
  return s;
}

const testerCall = (s, target, prompt, toolUseId = `td-${++toolCounter}`, callerId = "run-1") =>
  pre(s, TESTING, callerId, "Agent", { subagent_type: target, description: "test", prompt }, toolUseId);
function startTester(s, target, prompt, agentId, callerId = "run-1") {
  assert.equal(testerCall(s, target, prompt, `call-${agentId}`, callerId), null, `testing-agent starts ${target} with ${prompt.split("\n")[0]}`);
  const text = start(s, target, agentId);
  const verifyRun = loadState(s).testing?.current;
  const issues = handoff(s, `testing-issues-${verifyRun}.md`);
  readFiles(s, target, agentId, teamReads(s, target, existsSync(issues) ? [issues] : []));
  return text;
}
// A file in the tester run's evidence folder; returns its project-relative path.
function evidence(s, runId, name, content = "evidence") {
  const dir = evidenceRunDir(PROJECT, archId(s), runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), content);
  return path.relative(PROJECT, path.join(dir, name)).split(path.sep).join("/");
}

const finding = ({ title = "items() drops the second item", severity = "high", category = "logic", scenario = "S-1", ev, extra = "" } = {}) =>
  `  - title: "${title}"\n    severity: ${severity}\n    category: ${category}\n` +
  (scenario ? `    scenario: ${scenario}\n` : "") +
  `    ac: [AC-1]\n    files: ["src/app/foo.ts"]\n    expected: "two items"\n    actual: "one item"\n    evidence: ["${ev}"]\n${extra}`;
const scenarioEntry = (id, result, ev, note = "") =>
  `  - id: ${id}\n    result: ${result}\n    evidence: [${ev ? `"${ev}"` : ""}]\n${note ? `    note: "${note}"\n` : ""}`;
const testerYaml = (role, { scenarios = "", findings = "", verified = "", extra = "", status = "DONE" } = {}) =>
  `status: ${status}\nrole: ${role}\n` +
  (scenarios ? `scenarios:\n${scenarios}` : "") +
  (verified ? `verified:\n${verified}` : "") +
  (findings ? `findings:\n${findings}` : "findings: []\n") +
  extra;
// testing-agent's report embedding the tester reports (their YAML, as saved) verbatim.
const embed = (reports) =>
  `tester_reports:\n${reports.map((r) => `  - |\n${r.trimEnd().split("\n").map((l) => `    ${l}`).join("\n")}\n`).join("")}`;
const savedReports = (s, testingRun) => testerResults(s, testingRun).map((r) => r.report);

// ---------- synthetic visual audits ----------

// Every visual fixture is of one page: a Save button, white text on black, with a black focus
// outline on a white page; at 375, 768 and 1280 px. Every check passes.
const SAVE = "app-root > button.save";
const WIDTHS = [375, 768, 1280];
const collection = (doc = {}, width = 1280, over = {}) => ({
  kind: COLLECTION_KIND,
  version: COLLECTION_VERSION,
  url: "http://localhost:4200/",
  viewport: { width, height: 800, dpr: 1 },
  scroll: { x: 0, y: 0 },
  scope: null,
  document: { lang: "en", title: "App", dir: "ltr", colorScheme: "normal", canvasDark: false, rootFontSize: 16, scrollWidth: width, clientWidth: width, scrollHeight: 800, overflowX: "visible", ...doc },
  tokens: {},
  fonts: {},
  headings: [],
  boxes: [],
  texts: [],
  interactive: [{ selector: SAVE, tag: "button", role: "", name: "Save", nameSource: "content", focusable: true, tabindex: null, rect: [0, 0, 80, 32], parent: -1, box: -1 }],
  images: [],
  controls: [],
  counts: {},
  truncated: {},
  ...over,
});

// States collections and hover stores (lib/visual-audit-states.js) of that page.
const BLACK = { layers: ["rgb(0, 0, 0)"], unknown: null };
const WHITE = { layers: ["rgb(255, 255, 255)"], unknown: null };
const ink = (over = {}) => ({ selector: SAVE, kind: "text", color: "rgb(255, 255, 255)", size: 16, weight: 400, length: 4, background: BLACK, opacity: 1, rect: [12, 10, 56, 12], ...over });
const stateElement = (over = {}) => ({
  order: 0,
  selector: SAVE,
  group: "button.save",
  tag: "button",
  role: "",
  rect: [0, 0, 80, 32],
  drawn: true,
  hidden: null,
  cursor: "pointer",
  transition: { property: "all", duration: 0 },
  animation: { name: "none", duration: 0 },
  ripple: false,
  rules: { hover: { self: 1, descendants: 0, properties: ["color"], layout: [] }, active: { self: 1, descendants: 0, properties: ["color"] }, focusVisible: { self: 0, descendants: 0, properties: [] } },
  reducedMotion: null,
  focus: {
    focused: true,
    focusVisible: true,
    changes: [{ part: "self", property: "outline", before: "none", after: { style: "solid", width: 2, color: "rgb(0, 0, 0)", offset: 2 } }],
    parts: {},
    layout: [],
    behind: WHITE,
    own: BLACK,
    inks: [ink()],
  },
  predicted: { hover: null, active: null },
  ...over,
});
const statesDoc = (width, elements = [stateElement()], over = {}) => ({
  kind: STATES_KIND,
  version: 2,
  url: "http://localhost:4200/",
  viewport: { width, height: 800, dpr: 1 },
  canvasDark: false,
  primed: { selector: "app-root > a.home", focusVisible: true },
  prefersReducedMotion: false,
  sheets: { read: 1, rules: 10, unreadable: [] },
  batch: { index: 0, from: 0, to: elements.length, total: elements.length, size: 300, next: null },
  groups: [...new Set(elements.map((e) => e.group))].map((key) => ({ key, tag: key.split(".")[0], classes: key.split(".").slice(1), count: elements.filter((e) => e.group === key).length, members: elements.filter((e) => e.group === key).map((e) => e.selector) })),
  elements,
  counts: {},
  truncated: {},
  ...over,
});
const SHOT = { rect: [0, 0, 80, 32], dpr: 1, border: [0, 0, 0, 0], padding: [8, 12, 8, 12], radius: 4 };
const hoverEntry = (e, inks = [ink()], over = {}) => ({
  order: e.order,
  selector: e.selector,
  group: e.group,
  tag: e.tag,
  via: "element",
  hovered: true,
  hoveredSelector: e.selector,
  disabled: false,
  drawn: true,
  visible: true,
  shot: SHOT,
  inks,
  content: { text: true },
  ...over,
});
const hoverDoc = (entries, width = 1280) => ({ kind: HOVER_KIND, version: 2, url: "http://localhost:4200/", viewport: { width, height: 800, dpr: 1 }, canvasDark: false, entries, limits: {}, truncated: {} });
// The screenshot of the Save button hovered: white glyphs on black (or `background` / `text`).
const savePng = (background = "#000000", text = "#ffffff") => canvas(80, 32, background).glyphs(12, 10, 68, 22, text).png();

// A measurement written the way the plugin writes it: the file in the tester run's folder, and
// the call that wrote it in the run's ledger (PostToolUse of evaluate_script with the script
// copy, or of take_screenshot), so the report check accepts it. Returns the project-relative path.
function measured(s, runId, name, content) {
  const rel = evidence(s, runId, name, typeof content === "string" || Buffer.isBuffer(content) ? content : JSON.stringify(content));
  const abs = path.join(PROJECT, rel);
  const dir = path.dirname(abs);
  if (name.endsWith(".png")) post(s, VISUAL, runId, CD("take_screenshot"), { pageId: 1, uid: "1_1", filePath: abs }, {});
  else post(s, VISUAL, runId, CD("evaluate_script"), { pageId: 1, sourcePath: path.join(dir, /_visual-\d+\.json$/.test(name) ? "visual-audit-page.js" : "visual-audit-states.js"), filePath: abs }, {});
  return rel;
}

// The audit, states, hover and interaction files of one page state in a tester run's folder,
// at 375, 768 and 1280 px, and the YAML that names them: { entry(files, scenario) for an audits
// entry (the files given, plus this set's own audit at each width they miss), interactions }.
// `states` and `hovers` replace or (null) leave out a width's file; `png(width, entry)` gives
// a screenshot, or null for none.
function visualSet(s, runId, { prefix = "S-3", hoverEntries, states = {}, hovers = {}, png = () => savePng(), shotsRun = runId, audit = (w) => collection({}, w) } = {}) {
  const element = stateElement();
  const statesFiles = [];
  const hoverFiles = [];
  const audits = {};
  for (const w of WIDTHS) {
    audits[w] = measured(s, runId, `${prefix}_base_visual-${w}.json`, audit(w));
    const stateDoc = Object.hasOwn(states, w) ? states[w] : statesDoc(w);
    if (stateDoc) statesFiles.push(measured(s, runId, `${prefix}_states-${w}.json`, stateDoc));
    const entries = hoverEntries ?? [hoverEntry(element)];
    const hoverDocW = Object.hasOwn(hovers, w) ? hovers[w] : hoverDoc(entries, w);
    if (!hoverDocW) continue;
    hoverFiles.push(measured(s, runId, `${prefix}_hover-${w}.json`, hoverDocW));
    for (const e of hoverDocW.entries) {
      const shot = png(w, e);
      if (shot) measured(s, runId, `${prefix}_hover-${w}.e${e.order}.png`, shot);
    }
  }
  const shot = (kind) => evidence(s, shotsRun, `${prefix}_button.save-${kind}-1280.png`);
  const list = (paths) => `[${paths.map((p) => `"${p}"`).join(", ")}]`;
  const widthOf = (file) => Number(/_visual-(\d+)\.json$/.exec(file)?.[1]);
  return {
    states: statesFiles,
    hover: hoverFiles,
    audits,
    files: (given) => [...given, ...WIDTHS.filter((w) => !given.some((f) => widthOf(f) === w)).map((w) => audits[w])],
    entry: (files, scenario = "S-3") =>
      `  - ${scenario ? `scenario: ${scenario}\n    ` : ""}files: ${list([...files, ...WIDTHS.filter((w) => !files.some((f) => widthOf(f) === w)).map((w) => audits[w])])}\n    states: ${list(statesFiles)}\n    hover: ${list(hoverFiles)}\n`,
    interactions: `interactions:\n  - group: button.save\n    selector: "${SAVE}"\n    hover: ["${shot("hover")}"]\n    focus: ["${shot("focus")}"]\n    click: ["${shot("active")}"]\n`,
  };
}

// ---------- hooks.json and contracts ----------

test("hooks.json checks every contract agent's report at one SubagentStop entry, the testing team included", () => {
  const { hooks } = JSON.parse(readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8"));
  assert.equal(hooks.SubagentStop.length, 1, "one entry, so no report is checked twice");
  const matcher = new RegExp(hooks.SubagentStop[0].matcher);
  for (const agent of [TESTING, LOGIC, E2E, VISUAL, "angular-agentic-kit:testing-agent", "testing-agent", "logic-tester", DEV_AGENT]) assert.match(agent, matcher);
  for (const agent of [MASTER, "other:e2e-tester", "general-purpose", "angular-agentic-kit:developer-agent:e2e-tester:x"]) assert.doesNotMatch(agent, matcher);
  assert.equal(hooks.SubagentStop[0].hooks[0].timeout, 600);
});

test("the dispatch prompts parse into modes, scenarios and issues", () => {
  assert.deepEqual(testingDispatch("Mode: plan\nWrite the plan."), { mode: "plan", issueIds: null });
  assert.deepEqual(testingDispatch("\n  mode: RUN  \n"), { mode: "run", issueIds: null });
  assert.deepEqual(testingDispatch("Mode: verify\nIssues: ISS-2, ISS-4."), { mode: "verify", issueIds: ["ISS-2", "ISS-4"] });
  assert.match(testingDispatch("Please test").problem, /first line must be its mode line/);
  assert.match(testingDispatch("Mode: smoke").problem, /unknown mode; the modes are plan, run, verify/);
  assert.match(testingDispatch("Mode: verify\nFix them").problem, /second line must be `Issues:/);
  assert.deepEqual(testerDispatch("Scenarios: S-1, S-4\nRun them."), { mode: "run", scenarioIds: ["S-1", "S-4"], issueIds: null });
  assert.deepEqual(testerDispatch("Mode: verify\nIssues: ISS-3"), { mode: "verify", scenarioIds: null, issueIds: ["ISS-3"] });
  assert.match(testerDispatch("Test AC-1").problem, /first line must be `Scenarios: S-1, S-4` or `Mode: verify`/);
});

// ---------- master-agent's dispatch of testing-agent ----------

test("testing-agent needs a mode line, and only master-agent starts it", () => {
  const s = proposedSession();
  denied(testingCall(s, "Test the feature."), /testing-agent can't start: the prompt's first line must be its mode line/);
  denied(testingCall(s, "Mode: smoke"), /names an unknown mode/);
  denied(pre(s, undefined, undefined, "Agent", { subagent_type: TESTING, prompt: "Mode: plan" }), /testing-agent tests for master-agent; only master-agent may start it/);
  denied(testingCall(s, "Mode: plan", "y", "angular-agentic-kit:developer-agent:typescript-developer", "ts"), /typescript-developer may not start other agents/);
  denied(testingCall(s, "Mode: plan", "z", "angular-agentic-kit:security-agent", "sec"), /security-agent may not start other agents/);
  assert.equal(pendingTestingDispatches(s).length, 0, "nothing refused is pending");
});

test("Mode: plan needs a verified plan and an architecture, proposed or approved; one dispatch pending at a time", () => {
  const empty = newSession();
  denied(testingCall(empty, "Mode: plan"), /a test plan needs a verified plan/);
  const planned = newSession();
  assert.equal(stopPlan(planned, "plan-run", planReport), null);
  denied(testingCall(planned, "Mode: plan"), /needs an architecture for the current plan/);

  const s = proposedSession();
  assert.equal(testingCall(s, "Mode: plan", "p-1"), null, "the proposed architecture is enough");
  const out = testingCall(s, "Mode: plan", "p-2");
  denied(out, /another testing-agent dispatch \(`Mode: plan`, made at \S+\) is waiting for its run to start/);
  assert.equal(testingCall(s, "Mode: plan", "p-1"), null, "the same Agent call keeps its dispatch");
  const file = path.join(DATA, "testing-pending", s, "p-1.json");
  const entry = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...entry, at: new Date(Date.now() - PENDING_TTL_MS - 1000).toISOString() }));
  assert.equal(testingCall(s, "Mode: plan", "p-3"), null, "an expired dispatch blocks nothing");
  const text = start(s, TESTING, "plan-run-1");
  assert.match(text, /master-agent started you with `Mode: plan`: write the test plan of architecture \w+ from the plan's acceptance criteria \(AC-1, AC-2\)\. Start no tester\./);
  assert.match(text, /- approved plan: .*plan\.md\n- proposed architecture: .*architecture\.md\n- your skill \(testing-agent\): .*SKILL\.md\n- integrity rules: /);
  assert.doesNotMatch(text, /test plan:/, "plan mode doesn't read a test plan");
  assert.doesNotMatch(text, /This run's issues/, "plan mode starts no tester, so it has no issues to look up");
  assert.equal(loadState(s).testing.runs["plan-run-1"].mode, "plan");
  assert.equal(loadState(s).testing.current, null, "a plan run is not the current testing run");
});

test("Mode: run needs the approved architecture, a passed build gate, a test plan and the human's test-files decision", () => {
  const s = proposedSession();
  denied(testingCall(s, "Mode: run"), /needs the approved architecture/);
  start(s, DEV_AGENT, LEAD);
  denied(testingCall(s, "Mode: run"), /after the build gate passed, and developer-agent run lead-run .* has no end-of-task check on record yet/);
  recordFinalCheck(s, LEAD, { event: "SubagentStop", build: { command: "npm run build", result: "failed", exitCode: 1 }, duplicates: [], outcome: "sent back" });
  denied(testingCall(s, "Mode: run"), /didn't pass: sent back/);
  recordFinalCheck(s, LEAD, { event: "SubagentHandback", build: { command: "npm run build", result: "passed", exitCode: 0 }, duplicates: [], outcome: "passed" });
  denied(testingCall(s, "Mode: run"), /no test plan is recorded for architecture \w+\. Start testing-agent with `Mode: plan` first/);
  startTesting(s, "Mode: plan", "plan-1");
  assert.equal(handback(s, TESTING, "plan-1", yamlReport(planYaml())), null);
  denied(testingCall(s, "Mode: run"), /the human hasn't decided yet whether logic-tester's new test files stay in the repo .* Ask with AskUserQuestion: one question headed exactly `Test files`, whose text has the line `Keep test files: yes\|no\?`/);
  assert.match(decide(s, "Keep"), /Recorded for architecture \w+: Keep\./);
  const text = startTesting(s, "Mode: run", "run-1");
  assert.match(text, /- test plan: .*test-plan\.md/);
  assert.match(text, /`Mode: run`: run the test plan of architecture \w+ \(test-plan\.md\)\. Start each tester with `Scenarios: S-1, S-4`/);
  assert.match(text, /At most 3 logic-tester runs at once, one e2e-tester and one visual-tester\. Test files \(the human's decision\): Keep:/);
  assert.ok(text.includes(`The records file ${handoff(s, "records.md")} lists, under ## Testing, "This run's issues": each issue your testers' findings became (id, scenario, check, severity, blocking, AC). Read it with the Read tool after your testers report; it is rewritten on every Read.`), text);
  assert.equal(loadState(s).testing.current, "run-1");
});

test("Mode: verify needs fixed issues the testers reported", () => {
  const s = plannedSession();
  const tester = recordFindings(s, { source: "e2e-tester", runId: "e-0", architectureId: archId(s), findings: [{ title: "list empty", severity: "high", category: "functional", files: ["src/app/app.ts"], expected: "items", actual: "none" }] }).created[0];
  const sec = recordFindings(s, { source: "security-agent", runId: "sec", architectureId: archId(s), findings: [{ title: "token logged", severity: "high", category: "security", files: ["src/app/foo.ts"], location: ["src/app/foo.ts:1"], expected: "x", actual: "y" }] }).created[0];
  denied(testingCall(s, "Mode: verify"), /second line must be `Issues: ISS-3, ISS-5`/);
  denied(testingCall(s, `Mode: verify\nIssues: ${tester.id}, ISS-99`), new RegExp(`${tester.id} is open; only fixed issues are re-tested[\\s\\S]*ISS-99 is not an issue on record`));
  for (const status of ["fixing", "fixed"]) {
    setIssueStatus(s, tester.id, status, { by: "dev" });
    setIssueStatus(s, sec.id, status, { by: "dev" });
  }
  denied(testingCall(s, `Mode: verify\nIssues: ${sec.id}`), /was reported by security-agent; testing-agent re-tests only the testers' issues/);
  const text = startTesting(s, `Mode: verify\nIssues: ${tester.id}`, "verify-1");
  assert.match(text, /- issues to re-test: .*testing-issues-verify-1\.md/);
  assert.ok(text.includes(`The records file ${handoff(s, "records.md")} lists, under ## Testing, "This run's issues"`), "verify mode is pointed to the records too");
  assert.match(readFileSync(handoff(s, "testing-issues-verify-1.md"), "utf8"), new RegExp(`^# Issues to re-test\\n\\n## ${tester.id}: list empty`));
});

// ---------- testing-agent's dispatch of the testers ----------

test("only testing-agent starts testers, in run or verify mode, after its reads, with scenarios of their kind", () => {
  const s = runSession();
  denied(pre(s, MASTER, undefined, "Agent", { subagent_type: E2E, prompt: "Scenarios: S-2" }), /master-agent may only start plan-agent, architect-agent, developer-agent, security-agent, testing-agent; blocked/);
  denied(pre(s, undefined, undefined, "Agent", { subagent_type: LOGIC, prompt: "Scenarios: S-1" }), /logic-tester works under testing-agent; only testing-agent may start it/);
  denied(pre(s, LOGIC, "l", "Agent", { subagent_type: LOGIC, prompt: "Scenarios: S-1" }), /logic-tester may not start other agents/);

  // A run that hasn't read its files yet.
  assert.equal(testingCall(s, "Mode: run", "call-run-2"), null);
  start(s, TESTING, "run-2");
  denied(testerCall(s, LOGIC, "Scenarios: S-1", "x1", "run-2"), /read these files in full \(Read tool\) before starting testers:[\s\S]*test-plan\.md/);

  denied(testerCall(s, LOGIC, "Test AC-1."), /logic-tester can't start: the prompt's first line must be `Scenarios: S-1, S-4` or `Mode: verify`/);
  denied(testerCall(s, LOGIC, "Scenarios: S-2, S-9"), /S-2 is a e2e scenario, so it is e2e-tester's, not logic-tester's[\s\S]*S-9 is not a scenario of the test plan/);
  denied(testerCall(s, E2E, "Mode: verify\nIssues: ISS-1"), /this testing-agent run runs the test plan, so a tester's prompt starts with `Scenarios: S-1, S-4`/);
  assert.equal(testerCall(s, E2E, "Scenarios: S-2"), null);
  assert.equal(testerCall(s, VISUAL, "Scenarios: S-3"), null);

  // A plan run starts none.
  const p = proposedSession();
  startTesting(p, "Mode: plan", "plan-x");
  denied(testerCall(p, LOGIC, "Scenarios: S-1", "x2", "plan-x"), /writes the test plan \(`Mode: plan`\) and starts no tester/);
  readFiles(p, TESTING, "unknown-run", teamReads(p, TESTING));
  denied(testerCall(p, LOGIC, "Scenarios: S-1", "x3", "unknown-run"), /no testing-agent dispatch is on record for this run/);
});

test("logic-tester runs in parallel up to the limit; e2e-tester and visual-tester one at a time", () => {
  const s = runSession();
  for (const id of ["l-1", "l-2", "l-3"]) assert.equal(testerCall(s, LOGIC, "Scenarios: S-1", `d-${id}`), null, id);
  assert.equal(testerCall(s, LOGIC, "Scenarios: S-1", "d-l-1"), null, "the same Agent call keeps its slot");
  denied(testerCall(s, LOGIC, "Scenarios: S-1", "d-l-4"), /3 logic-tester runs are already active or starting, and the limit is 3/);
  start(s, LOGIC, "logic-a");
  denied(testerCall(s, LOGIC, "Scenarios: S-1", "d-l-5"), /3 logic-tester runs/);
  post(s, MASTER, undefined, "TaskStop", { task_id: "logic-a" }, { task_id: "logic-a" });
  assert.equal(testerCall(s, LOGIC, "Scenarios: S-1", "d-l-6"), null, "a stopped run frees its slot");

  assert.equal(testerCall(s, E2E, "Scenarios: S-2", "d-e-1"), null);
  denied(testerCall(s, E2E, "Scenarios: S-2", "d-e-2"), /another e2e-tester run was requested at .* two runs on one Playwright browser interfere/);
});

// ---------- tool limits ----------

test("testing-agent changes no file; its shell is the check commands and its test server", () => {
  const s = runSession();
  denied(pre(s, TESTING, "run-1", "Write", { file_path: path.join(PROJECT, "src/app/x.ts"), content: "x" }), /testing-agent changes no file; Write is not allowed/);
  denied(pre(s, TESTING, "run-1", "Bash", { command: "curl http://localhost:4200" }), /testing-agent may not run "curl http:\/\/localhost:4200"\. Its shell commands are the plain check commands/);
  denied(pre(s, TESTING, "run-1", "Bash", { command: "npm install" }), /may not run "npm install"/);
  assert.equal(decision(pre(s, TESTING, "run-1", "Bash", { command: "git status" })), "allow", "a check command runs without a prompt");
  assert.equal(decision(pre(s, TESTING, "run-1", "Bash", { command: "npx ng test --watch=false" })), "allow");
  assert.equal(decision(pre(s, TESTING, "run-1", "Bash", { command: "npx ng serve --port 4400", run_in_background: true })), "allow");
  denied(pre(s, TESTING, "run-1", "Bash", { command: "npx ng serve --port 4400" }), /a test server runs in the background/);
  denied(pre(s, TESTING, "run-1", "TaskStop", { task_id: "some-tester" }), /testing-agent may stop only a test server its own run started/);
  denied(pre(s, TESTING, "run-1", PW("browser_navigate"), { url: "http://localhost:4200/" }), /the Playwright browser belongs to e2e-tester; testing-agent may not use it/);
});

test("the testers' tools: logic-tester the check commands, e2e-tester no shell, visual-tester only its audit command", () => {
  const s = runSession();
  startTester(s, LOGIC, "Scenarios: S-1", "logic-1");
  startTester(s, E2E, "Scenarios: S-2", "e2e-1");
  startTester(s, VISUAL, "Scenarios: S-3", "visual-1");
  assert.equal(decision(pre(s, LOGIC, "logic-1", "Bash", { command: "npx ng test --watch=false --include src/app/foo.qa.spec.ts" })), "allow");
  denied(pre(s, LOGIC, "logic-1", "Bash", { command: "node -e 1" }), /logic-tester may not run "node -e 1"\. Its shell commands are the plain check commands/);
  denied(pre(s, E2E, "e2e-1", "Bash", { command: "git status" }), /e2e-tester runs no shell command/);
  denied(pre(s, E2E, "e2e-1", "Write", { file_path: path.join(PROJECT, "src/app/x.ts"), content: "x" }), /e2e-tester changes no file/);
  denied(pre(s, VISUAL, "visual-1", "Edit", { file_path: path.join(PROJECT, "src/app/app.ts"), old_string: "App", new_string: "B" }), /visual-tester changes no file/);

  const audit = path.join(evidenceRunDir(PROJECT, archId(s), "visual-1"), "S-3_visual-1280.json");
  const slash = (p) => p.split(path.sep).join("/");
  const allowed = [
    ["Bash", `node "${slash(AUDIT_SCRIPT)}" "${slash(audit)}" --json`],
    ["Bash", `node '${AUDIT_SCRIPT}' '${audit}'`],
    ["PowerShell", `node "${AUDIT_SCRIPT}" "${audit}" --json`],
    ["Bash", `node ${slash(AUDIT_SCRIPT)} ${slash(audit)} ${slash(audit.replace("1280", "375"))}`],
  ];
  for (const [tool, command] of allowed) {
    const out = pre(s, VISUAL, "visual-1", tool, { command });
    assert.equal(decision(out), "allow", `${tool}: ${command}: ${reason(out)}`);
    assert.match(reason(out), /visual-tester's audit of its evidence files/);
  }
  const deniedCommands = [
    ["Bash", `node "${slash(AUDIT_SCRIPT)}" "${slash(path.join(PROJECT, "package.json"))}"`, /a \.json file inside/],
    ["Bash", `node "${slash(path.join(PLUGIN, "lib", "evidence.mjs"))}" "${slash(audit)}"`, /the script must be .*visual-audit\.mjs/],
    ["Bash", `node "${slash(AUDIT_SCRIPT)}" "${slash(audit)}"; rm -rf src`, /isn't the audit command in its plain form/],
    ["Bash", `node "${AUDIT_SCRIPT}" "${audit}"`, process.platform === "win32" ? /isn't the audit command in its plain form/ : /./],
    ["Bash", `node "${slash(AUDIT_SCRIPT)}" .angular-kit/evidence/x.json`, /a \.json file inside/],
    ["Bash", `node --require x "${slash(AUDIT_SCRIPT)}" "${slash(audit)}"`, /the script must be/],
    ["Bash", `node "${slash(AUDIT_SCRIPT)}" "$(cat x).json"`, /isn't the audit command in its plain form/],
    ["Bash", `git status`, /isn't the audit command/],
    ["PowerShell", `node "${AUDIT_SCRIPT}" "${audit}" --json --json`, /isn't the audit command/],
  ];
  for (const [tool, command, pattern] of deniedCommands) denied(pre(s, VISUAL, "visual-1", tool, { command }), pattern);
  assert.deepEqual(visualAuditCommand("'node' x.mjs a.json", "powershell"), null, "a quoted program is a string in PowerShell");
  assert.deepEqual(visualAuditCommand('node "a b.mjs" c.json --json', "bash"), { script: "a b.mjs", files: ["c.json"], json: true });
  assert.deepEqual(visualAuditCommand("node C:/Users/SARTHA~1/x.mjs a.json", "bash"), { script: "C:/Users/SARTHA~1/x.mjs", files: ["a.json"], json: false });
  assert.equal(visualAuditCommand("node ~/x.mjs a.json", "bash"), null, "a ~ starting a word is the home folder");
  assert.equal(visualAuditCommand('node x.mjs "a"b.json', "bash"), null, "nothing glued to a quoted word");
});

test("a tester's vetted browser calls run without a prompt, only after its reads and within the browser rules", () => {
  const s = runSession();
  assert.equal(testerCall(s, E2E, "Scenarios: S-2", "call-e2e-a"), null);
  start(s, E2E, "e2e-a");
  denied(pre(s, E2E, "e2e-a", PW("browser_navigate"), { url: "http://localhost:4200/" }), /read these files in full \(Read tool\) before testing/);
  readFiles(s, E2E, "e2e-a", teamReads(s, E2E));
  const out = pre(s, E2E, "e2e-a", PW("browser_navigate"), { url: "http://localhost:4200/" });
  assert.equal(decision(out), "allow");
  assert.match(reason(out), /tester's browser call within its browser rules/);
  const shot = path.join(evidenceRunDir(PROJECT, archId(s), "e2e-a"), "AC-2_list.png");
  assert.equal(decision(pre(s, E2E, "e2e-a", PW("browser_take_screenshot"), { filename: shot })), "allow");
  denied(pre(s, E2E, "e2e-a", PW("browser_navigate"), { url: "https://example.com/" }), /may not call browser_navigate this way/);
  denied(pre(s, E2E, "e2e-a", PW("browser_run_code_unsafe"), { code: "1" }), /may only use these Playwright tools/);
  assert.equal(pre(s, undefined, undefined, PW("browser_navigate"), { url: "http://localhost:4200/" }), null, "the main session gets no allow");
});

test("visual-tester gets the page collector in its run folder and may run it from there", () => {
  const s = runSession();
  const text = startTester(s, VISUAL, "Scenarios: S-3", "visual-c");
  const copy = path.join(evidenceRunDir(PROJECT, archId(s), "visual-c"), "visual-audit-page.js");
  assert.equal(readFileSync(copy, "utf8"), readFileSync(COLLECTOR_PATH, "utf8"), "an exact copy");
  assert.ok(text.includes(`The page collector is copied to ${copy}: run evaluate_script with sourcePath ${copy}`), text);
  assert.ok(text.includes(`node "${AUDIT_SCRIPT}" "<audit .json>"... --json`), "the audit command is named");
  const probe = path.join(evidenceRunDir(PROJECT, archId(s), "visual-c"), "visual-audit-states.js");
  assert.equal(readFileSync(probe, "utf8"), readFileSync(STATES_PATH, "utf8"), "an exact copy of the state probe");
  assert.ok(text.includes(`The state probe is copied to ${probe}: at 375, 768, 1280 px, press_key Tab once, then run evaluate_script with sourcePath ${probe}`), text);
  assert.ok(text.includes("Text below 1.5:1 while hovered or focused is critical and can't be dismissed, and so is a hover screenshot with no visible text or icon."), text);
  assert.ok(text.includes("three calls: MCP hover with the element's uid"), text);
  post(s, VISUAL, "visual-c", CD("hover"), { pageId: 1, uid: "1_5" }, {});
  const hovered = pre(s, VISUAL, "visual-c", CD("evaluate_script"), { pageId: 1, sourcePath: probe, args: ["1_5"], filePath: probe.replace("visual-audit-states.js", "S-3_hover-1280.json") });
  assert.equal(decision(hovered), "allow", reason(hovered));
  assert.ok(text.includes(`.angular-kit/evidence/${archId(s)}/visual-c/<file>`), "report paths are project-relative");
  const out = pre(s, VISUAL, "visual-c", CD("evaluate_script"), { pageId: 1, sourcePath: copy, filePath: copy.replace("visual-audit-page.js", "S-3_visual-1280.json") });
  assert.equal(decision(out), "allow", reason(out));
});

// ---------- the test plan ----------

test("the plan report covers every acceptance criterion with valid, unique scenarios; a valid one is recorded with test-plan.md", () => {
  const s = proposedSession();
  startTesting(s, "Mode: plan", "plan-1");
  const bad =
    '  - id: S-1\n    ac: [AC-1, AC-9]\n    kind: unit\n    title: "x"\n    steps: []\n    expected: ""\n' +
    '  - id: S-1\n    ac: []\n    kind: logic\n    title: "y"\n    steps: ["a"]\n    expected: "b"\n    owner: me\n' +
    '  - id: T-3\n    ac: [AC-1]\n    kind: e2e\n    title: "z"\n    steps: ["a"]\n    expected: "b"\n';
  let out = handback(s, TESTING, "plan-1", yamlReport(planYaml(bad)));
  refused(out, /"AC-9" is not an acceptance criterion of the approved plan/);
  for (const pattern of [
    /kind must be one of logic, e2e, visual \(got "unit"\)/,
    /steps must be a non-empty list of text/,
    /expected is missing/,
    /S-1 is used by another scenario; ids are unique/,
    /ac must list the acceptance criteria it covers/,
    /has an unknown key "owner"/,
    /id must look like S-1 \(got "T-3"\)/,
    /no scenario covers AC-2; every acceptance criterion needs at least one/,
  ]) {
    assert.match(reason(out), pattern);
  }
  out = handback(s, TESTING, "plan-1", yamlReport(planYaml(SCENARIOS, "status: COMPLETED\nmode: run\n")));
  refused(out, /mode is run, but master-agent started this run with `Mode: plan`/);
  out = handback(s, TESTING, "plan-1", yamlReport(`${planYaml()}ac_results: []\n`));
  refused(out, /ac_results belongs to run mode, and this run's mode is plan/);
  start(s, TESTING, "plan-1"); // a resume: a fresh send-back allowance

  assert.equal(handback(s, TESTING, "plan-1", yamlReport(planYaml())), null);
  const plan = loadState(s).testing.plans[archId(s)];
  assert.deepEqual(plan.scenarios.map((x) => [x.id, x.kind, x.ac]), [["S-1", "logic", ["AC-1"]], ["S-2", "e2e", ["AC-2"]], ["S-3", "visual", ["AC-2"]]]);
  const md = readFileSync(handoff(s, "test-plan.md"), "utf8");
  assert.match(md, new RegExp(`^# Test plan \\(architecture ${archId(s)}\\)\\n\\nRecorded \\S+ from testing-agent run plan-1: 3 scenarios \\(logic 1, e2e 1, visual 1\\)`));
  assert.match(md, /\| AC-1 \| S-1 \(logic\) \|\n\| AC-2 \| S-2 \(e2e\), S-3 \(visual\) \|/);
  assert.match(md, /## S-2: the list shows the items\n\n- Kind: e2e \(e2e-tester\)\n- Covers: AC-2\n- Steps:\n  1\. open \/\n  2\. read the list\n- Expected: the items are listed/);
  // A BLOCKED report records nothing.
  const other = proposedSession();
  startTesting(other, "Mode: plan", "plan-2");
  assert.equal(handback(other, TESTING, "plan-2", yamlReport('status: BLOCKED\nmode: plan\nsummary_for_master: "no"\nblockers: ["the ACs are unclear"]\n')), null);
  assert.equal(loadState(other).testing.plans[archId(other)], undefined);
  assert.equal(existsSync(handoff(other, "test-plan.md")), false);
});

// ---------- tester reports ----------

test("logic-tester's report: its own scenarios, evidence in its run folder, a finding for each failure; a valid one records the issues", () => {
  const s = runSession();
  startTester(s, LOGIC, "Scenarios: S-1", "logic-1");
  const log = evidence(s, "logic-1", "S-1_test-output.log", "1 failing");
  const otherRun = evidence(s, "someone-else", "S-1_x.log");

  let out = handback(s, LOGIC, "logic-1", yamlReport(testerYaml("logic-tester", { scenarios: scenarioEntry("S-2", "pass", log) })));
  refused(out, /your scenarios \(S-2\) must be exactly those on the first line of your prompt, and no dispatch of this testing-agent run has exactly those: testing-agent's open dispatches of your role: \[S-1\]/);
  out = handback(s, LOGIC, "logic-1", yamlReport(testerYaml("logic-tester", { scenarios: scenarioEntry("S-1", "fail", otherRun) })));
  refused(out, /is not inside this run's evidence folder \.angular-kit\/evidence\/\w+\/logic-1\//);
  assert.match(reason(out), /S-1 failed, so at least one finding must name it \(scenario: S-1\)/);
  out = handback(
    s,
    LOGIC,
    "logic-1",
    yamlReport(testerYaml("logic-tester", { scenarios: scenarioEntry("S-1", "fail", log), findings: finding({ ev: log, category: "visual", scenario: null }) })),
  );
  refused(out, /logic-tester reports category logic or functional \(got "visual"\)/);
  assert.match(reason(out), /scenario is missing; name the scenario you found it in \(S-1\)/);
  start(s, LOGIC, "logic-1");
  out = handback(s, LOGIC, "logic-1", yamlReport(testerYaml("logic-tester", { scenarios: scenarioEntry("S-1", "blocked", "") })));
  refused(out, /result is blocked, so note must say what stopped it/);
  out = handback(s, LOGIC, "logic-1", yamlReport(testerYaml("logic-tester", { scenarios: scenarioEntry("S-1", "pass", "") })));
  refused(out, /evidence is missing; list the files in your run folder that show it/);
  out = handback(s, LOGIC, "logic-1", yamlReport(`${testerYaml("e2e-tester", { scenarios: scenarioEntry("S-1", "pass", log) })}audits: []\n`));
  refused(out, /role must be logic-tester[\s\S]*audits is visual-tester's; leave it out/);
  start(s, LOGIC, "logic-1");

  const good = testerYaml("logic-tester", { scenarios: scenarioEntry("S-1", "fail", log), findings: finding({ ev: log }) });
  assert.equal(handback(s, LOGIC, "logic-1", yamlReport(good)), null);
  const [issue] = loadIssues(s);
  assert.deepEqual(
    [issue.id, issue.source, issue.runId, issue.category, issue.severity, issue.blocking, issue.scenario, issue.ac, issue.evidence, issue.status],
    ["ISS-1", "logic-tester", "logic-1", "logic", "high", true, "S-1", ["AC-1"], [log], "open"],
  );
  const [result] = testerResults(s, "run-1");
  assert.deepEqual([result.run, result.valid, result.status, result.scenarios[0].result, result.issues.map((i) => i.id)], ["logic-1", true, "DONE", "fail", ["ISS-1"]]);
  assert.equal(handback(s, LOGIC, "logic-1", yamlReport(good)), null, "the same report again records nothing new");
  assert.equal(loadIssues(s).length, 1);
  start(s, LOGIC, "logic-1");
  refused(handback(s, LOGIC, "logic-1", yamlReport(testerYaml("logic-tester", { scenarios: scenarioEntry("S-1", "pass", log) }))), /this run's report was recorded at \S+, with its findings/);
});

test("a BLOCKED tester report is kept for testing-agent's report and records nothing; a tester's slot is freed only when its report passes", () => {
  const s = runSession();
  startTester(s, E2E, "Scenarios: S-2", "e2e-1");
  const blocked = 'status: BLOCKED\nrole: e2e-tester\nfindings: []\nblockers: ["the app didn\'t start"]\n';
  // An invalid report at SubagentStop sends the run back, and it keeps the browser.
  assert.equal(decision(stop(s, E2E, "e2e-1", "I'm done.")), "block");
  denied(testerCall(s, E2E, "Scenarios: S-2", "d-again"), /e2e-tester run e2e-1 .* is still using the Playwright browser/);
  assert.equal(stop(s, E2E, "e2e-1", yamlReport(blocked)), null);
  assert.equal(testerCall(s, E2E, "Scenarios: S-2", "d-after"), null, "its run ended, so the browser is free");
  const [result] = testerResults(s, "run-1");
  assert.deepEqual([result.status, result.valid, result.blockers], ["BLOCKED", true, ["the app didn't start"]]);
  assert.equal(loadIssues(s).length, 0);
});

test("e2e-tester's findings are functional or accessibility, with evidence from its run", () => {
  const s = runSession();
  startTester(s, E2E, "Scenarios: S-2", "e2e-1");
  const shot = evidence(s, "e2e-1", "AC-2_list.png");
  const ok = finding({ title: "the list is empty", severity: "high", category: "functional", scenario: "S-2", ev: shot }).replace("ac: [AC-1]", "ac: [AC-2]");
  refused(
    handback(s, E2E, "e2e-1", yamlReport(testerYaml("e2e-tester", { scenarios: scenarioEntry("S-2", "fail", shot), findings: ok.replace("category: functional", "category: logic") }))),
    /e2e-tester reports category functional or accessibility \(got "logic"\)/,
  );
  refused(
    handback(s, E2E, "e2e-1", yamlReport(testerYaml("e2e-tester", { scenarios: scenarioEntry("S-2", "fail", shot), findings: ok.replace(`evidence: ["${shot}"]`, "evidence: []") }))),
    /evidence is missing; e2e-tester findings need at least one file under \.angular-kit\/evidence\//,
  );
  refused(
    handback(s, E2E, "e2e-1", yamlReport(testerYaml("e2e-tester", { scenarios: scenarioEntry("S-2", "fail", shot), findings: `${ok}    check: layout.page-scroll\n` }))),
    /check is visual-tester's \(an audit check id\); leave it out/,
  );
  start(s, E2E, "e2e-1");
  assert.equal(handback(s, E2E, "e2e-1", yamlReport(testerYaml("e2e-tester", { scenarios: scenarioEntry("S-2", "fail", shot), findings: ok }))), null);
  assert.deepEqual(loadIssues(s).map((i) => [i.source, i.category, i.ac, i.blocking]), [["e2e-tester", "functional", ["AC-2"], true]]);
});

test("visual-tester: the hook re-analyses its audits; failures need a finding or a dismissal, and severity may not drop below the suggested one", () => {
  const s = runSession();
  startTester(s, VISUAL, "Scenarios: S-3", "visual-1");
  const json = (name, doc, width) => measured(s, "visual-1", name, collection(doc, width));
  const wide = json("S-3_visual-1280.json", { scrollWidth: 1400 }, 1280);
  const narrow = json("S-3_visual-375.json", {}, 375);
  const set = visualSet(s, "visual-1");
  const audits = (files) => `audits:\n${set.entry(files)}${set.interactions}`;
  const shot = evidence(s, "visual-1", "AC-2_list.png");
  const scroll = (severity, extra = "") =>
    finding({ title: "the page scrolls sideways", severity, category: "visual", scenario: "S-3", ev: shot, extra: `    check: layout.page-scroll\n${extra}` }).replace("ac: [AC-1]", "ac: [AC-2]");
  const yaml = (findings, extra, result = "fail") => yamlReport(testerYaml("visual-tester", { scenarios: scenarioEntry("S-3", result, wide), findings, extra }));

  let out = handback(s, VISUAL, "visual-1", yaml("", audits([narrow, wide]), "pass"));
  refused(out, /audits entry 1 \(S-3\): layout\.page-scroll \(Horizontal page scroll\) is fail with suggested severity high: 375px: page 375px wide .*No finding covers it: report it as a finding with check: layout\.page-scroll and severity high or higher, or list it under dismissed with the reason/);
  out = handback(s, VISUAL, "visual-1", yaml(scroll("medium"), audits([narrow, wide])));
  refused(out, /severity medium is below the severity the audit suggests for layout\.page-scroll \(high\); raise it, or list layout\.page-scroll under dismissed/);
  out = handback(s, VISUAL, "visual-1", yaml("", "", "pass"));
  refused(out, /audits is empty: name the audit files you saved in your run folder/);
  start(s, VISUAL, "visual-1");
  const notAudit = evidence(s, "visual-1", "notes.json", '{"x":1}');
  out = handback(s, VISUAL, "visual-1", yaml("", `${audits([notAudit])}dismissed:\n  - check: a11y.document\n    reason: ""\n`, "pass"));
  refused(out, /audits entry 1: the files aren't audit collections the analyser reads/);
  out = handback(s, VISUAL, "visual-1", yaml(scroll("high").replace("category: visual", "category: accessibility"), audits([wide])));
  refused(out, /category must be visual, the category of the audit check layout\.page-scroll \(got "accessibility"\)/);
  const clean = json("S-3_visual-768.json", {}, 768);
  out = handback(s, VISUAL, "visual-1", yaml("", `${audits([clean])}dismissed:\n  - check: a11y.document\n    reason: "fine"\n`, "pass"));
  refused(out, /dismissed entry 1: a11y\.document passed in every audit you named, so there is nothing to dismiss/);
  start(s, VISUAL, "visual-1");

  // Raised severity, or the check id in the title, covers it; the hook records the check.
  assert.equal(handback(s, VISUAL, "visual-1", yaml(scroll("critical"), audits([narrow, wide]))), null);
  const [issue] = loadIssues(s);
  assert.deepEqual([issue.source, issue.check, issue.severity, issue.category, issue.scenario], ["visual-tester", "layout.page-scroll", "critical", "visual", "S-3"]);
  const [result] = testerResults(s, "run-1");
  assert.deepEqual(result.audits, [{ scenario: "S-3", files: [narrow, wide], states: set.states, hover: set.hover, fail: 1, warn: 1 }].map((a) => ({ ...a, files: set.files(a.files) })));
  assert.deepEqual(result.interactions, [{ group: "button.save", selector: "app-root > button.save" }]);
});

test("visual-tester may lower a severity or leave a failure unreported only with a dismissal and its reason", () => {
  const s = runSession();
  startTester(s, VISUAL, "Scenarios: S-3", "visual-2");
  const wide = measured(s, "visual-2", "S-3_visual-1280.json", collection({ scrollWidth: 1400, lang: "" }));
  const set = visualSet(s, "visual-2");
  const audits = `audits:\n${set.entry([wide], null)}${set.interactions}`;
  const titled = finding({ title: "a11y.document: no lang attribute", severity: "medium", category: "accessibility", scenario: "S-3", ev: wide }).replace("ac: [AC-1]", "ac: [AC-2]");
  const dismissed = 'dismissed:\n  - check: layout.page-scroll\n    reason: "a deliberate horizontal carousel; the page itself does not scroll at real widths"\n';
  const yaml = (findings, extra) => yamlReport(testerYaml("visual-tester", { scenarios: scenarioEntry("S-3", "fail", wide), findings, extra }));
  refused(handback(s, VISUAL, "visual-2", yaml(titled, audits)), /layout\.page-scroll .* No finding covers it/);
  assert.equal(handback(s, VISUAL, "visual-2", yaml(titled, audits + dismissed)), null, "a dismissal with its reason; the title names the other check");
  assert.deepEqual(loadIssues(s).map((i) => [i.title, i.check ?? null]), [["a11y.document: no lang attribute", null]]);
});

test("visual-tester: white text on a white background while hovered is critical in the hover file and the screenshot; it can't be left out or dismissed, and the button must be hovered, recorded and screenshotted at every width", () => {
  const s = runSession();
  startTester(s, VISUAL, "Scenarios: S-3", "visual-h");
  const audit = measured(s, "visual-h", "S-3_visual-1280.json", collection());
  const button = stateElement();
  const invisible = visualSet(s, "visual-h", { hoverEntries: [hoverEntry(button, [ink({ background: WHITE })])], png: () => savePng("#ffffff", "#ffffff") });
  const yaml = (set, findings = "", extra = "") =>
    yamlReport(testerYaml("visual-tester", { scenarios: scenarioEntry("S-3", "fail", audit), findings, extra: `audits:\n${set.entry([audit])}${set.interactions}${extra}` }));
  const hoverFinding = (severity, check = "states.hover-contrast", actual = `${SAVE} while hovered: white text on white, 1.00:1`) =>
    finding({ title: `Save text vanishes on hover (${check === "states.hover-contrast" ? "states.hover-pixels" : "states.hover-contrast"})`, severity, category: "accessibility", scenario: "S-3", ev: invisible.hover[0], extra: `    check: ${check}\n` })
      .replace("ac: [AC-1]", "ac: [AC-2]")
      .replace('actual: "one item"', `actual: "${actual}"`);

  // Left out: the hook's own analysis of the hover files and the screenshots finds it, twice.
  let out = handback(s, VISUAL, "visual-h", yaml(invisible));
  refused(out, /audits entry 1 \(S-3\): states\.hover-contrast \(Text contrast while hovered \(1\.4\.3, 1\.4\.11\)\) is fail with suggested severity critical, and 1 failing element is in no finding: app-root > button\.save \(1\.00:1 at 375, 768, 1280 px\)/);
  refused(out, /states\.hover-pixels \(Contrast in the hover screenshot \(1\.4\.3, 1\.4\.11\)\) is fail with suggested severity critical, and 1 failing element is in no finding: app-root > button\.save \(no visible text or icon at 375, 768, 1280 px\)/);
  // Dismissed: refused, whatever the reason.
  out = handback(s, VISUAL, "visual-h", yaml(invisible, "", 'dismissed:\n  - check: states.hover-pixels\n    reason: "the designer wants it"\n    scenario: S-3\n'));
  refused(out, /dismissed entry 1: states\.hover-pixels can't be dismissed: .*Text or an icon below 1\.5:1 is invisible in that state; report it as a finding with check: states\.hover-pixels and severity critical/);
  // Reported below critical: refused.
  out = handback(s, VISUAL, "visual-h", yaml(invisible, hoverFinding("high")));
  refused(out, /severity high is below the severity the audit suggests for states\.hover-contrast \(critical\)/);
  // A finding that doesn't name the element covers nothing.
  start(s, VISUAL, "visual-h");
  out = handback(s, VISUAL, "visual-h", yaml(invisible, hoverFinding("critical", "states.hover-contrast", "the main button is unreadable")));
  refused(out, /1 failing element is in no finding: app-root > button\.save/);
  // Missing from the hover files: refused, naming the element by order and selector, width by width.
  start(s, VISUAL, "visual-h");
  const unhovered = visualSet(s, "visual-h", { prefix: "S-3b", hoverEntries: [] });
  out = handback(s, VISUAL, "visual-h", yaml(unhovered));
  for (const w of [375, 768, 1280]) refused(out, new RegExp(`1 interactive element of the states files at ${w} px has no complete hover measurement: order 0 app-root > button\\.save \\(not recorded\\)`));
  // Recorded without the pointer on it, or without its screenshot: refused too.
  const notOn = visualSet(s, "visual-h", { prefix: "S-3c", hoverEntries: [hoverEntry(button, [], { hovered: false })] });
  refused(handback(s, VISUAL, "visual-h", yaml(notOn)), /order 0 app-root > button\.save \(recorded without the pointer on it\)/);
  start(s, VISUAL, "visual-h");
  const noShot = visualSet(s, "visual-h", { prefix: "S-3s", png: (w) => (w === 768 ? null : savePng()) });
  refused(handback(s, VISUAL, "visual-h", yaml(noShot)), /states files at 768 px has no complete hover measurement: order 0 app-root > button\.save \(no screenshot S-3s_hover-768\.e0\.png\)/);
  // The same, but the audit at that width reports the button covered: excused from the pointer (visibility.occluded fails instead).
  start(s, VISUAL, "visual-h");
  const coveredAudit = (w) => collection({}, w, { occluded: [{ selector: SAVE, kind: "interactive", by: "div.overlay", rect: [0, 0, 80, 32] }] });
  const covered = visualSet(s, "visual-h", { prefix: "S-3k", hoverEntries: [hoverEntry(button, [], { hovered: false })], audit: coveredAudit });
  out = handback(s, VISUAL, "visual-h", yamlReport(testerYaml("visual-tester", { scenarios: scenarioEntry("S-3", "fail", audit), extra: `audits:\n${covered.entry([])}${covered.interactions}` })));
  refused(out, /visibility\.occluded \(Covered text and controls\) is fail with suggested severity high/);
  assert.doesNotMatch(reason(out), /no complete hover measurement/);

  // Reported as critical, naming the element, for both checks: accepted, recorded as blocking accessibility issues.
  start(s, VISUAL, "visual-h");
  assert.equal(handback(s, VISUAL, "visual-h", yaml(invisible, hoverFinding("critical"))), null);
  const [issue] = loadIssues(s);
  assert.deepEqual([issue.check, issue.severity, issue.category, issue.blocking], ["states.hover-contrast", "critical", "accessibility", true]);
});

test("visual-tester: a measurement file the plugin didn't write, or changed since, is refused; a screenshot that isn't of its element measures nothing", () => {
  const s = runSession();
  startTester(s, VISUAL, "Scenarios: S-3", "visual-f");
  const audit = measured(s, "visual-f", "S-3_visual-1280.json", collection());
  const set = visualSet(s, "visual-f");
  const yaml = (entry) => yamlReport(testerYaml("visual-tester", { scenarios: scenarioEntry("S-3", "pass", audit), extra: `audits:\n${entry}${set.interactions}` }));
  // A hover file written without the probe (by an inline script, a shell or a file tool): not in the ledger.
  const forged = evidence(s, "visual-f", "S-3_hover-1280-2.json", JSON.stringify(hoverDoc([hoverEntry(stateElement())])));
  let out = handback(s, VISUAL, "visual-f", yaml(set.entry([audit]).replace(/hover: \[(.*)\]/, (m, list) => `hover: [${list}, "${forged}"]`)));
  refused(out, /audits entry 1: hover ".*S-3_hover-1280-2\.json" wasn't written by this run's Chrome DevTools calls \(the plugin's scripts through evaluate_script, or take_screenshot\); collect it again/);
  // A states file edited after the probe wrote it.
  writeFileSync(path.join(PROJECT, set.states[2]), JSON.stringify(statesDoc(1280, [stateElement({ focus: null })])));
  out = handback(s, VISUAL, "visual-f", yaml(set.entry([audit])));
  refused(out, /states ".*S-3_states-1280\.json" changed after the call that wrote it/);
  // A file whose name gives another width than it was collected at.
  start(s, VISUAL, "visual-f");
  const misnamed = visualSet(s, "visual-f", { prefix: "S-3m", states: { 768: statesDoc(375) } });
  refused(handback(s, VISUAL, "visual-f", yaml(misnamed.entry([audit]))), /states ".*S-3m_states-768\.json" says 768 px in its name but was collected at 375 px/);
  // A screenshot of something else (the wrong size for the element recorded).
  const wrongShot = visualSet(s, "visual-f", { prefix: "S-3w", png: (w) => (w === 375 ? canvas(120, 40, "#000000").png() : savePng()) });
  out = handback(s, VISUAL, "visual-f", yaml(wrongShot.entry([audit])));
  refused(out, /1 hover screenshot can't be measured: S-3w_hover-375\.e0\.png \(order 0, at 375 px\): the screenshot is 120x40 px, and the element recorded is 80x32 device px/);
});

test("visual-tester: states files at 375, 768 and 1280 after a Tab, of the audit's page state, every batch, no selector twice; every group sampled with screenshots in the run folder; states failures covered", () => {
  const s = runSession();
  startTester(s, VISUAL, "Scenarios: S-3", "visual-s");
  const audit = measured(s, "visual-s", "S-3_visual-1280.json", collection());
  const yaml = (set, { findings = "", interactions = set.interactions, extra = "" } = {}) =>
    yamlReport(testerYaml("visual-tester", { scenarios: scenarioEntry("S-3", "pass", audit), findings, extra: `audits:\n${set.entry([audit])}${interactions}${extra}` }));

  // No states files in a run.
  let out = handback(s, VISUAL, "visual-s", yamlReport(testerYaml("visual-tester", { scenarios: scenarioEntry("S-3", "pass", audit), extra: `audits:\n  - files: ["${audit}"]\n` })));
  refused(out, /audits entry 1: states lists no states file; after one real Tab, run the state probe/);
  // States without 375 px, and one collected without a Tab.
  const noPhone = visualSet(s, "visual-s", { prefix: "S-3a", states: { 375: null, 1280: statesDoc(1280, [stateElement()], { primed: { selector: null, focusVisible: false } }) } });
  out = handback(s, VISUAL, "visual-s", yaml(noPhone));
  refused(out, /states has no collection at 375 px/);
  refused(out, /states ".*S-3a_states-1280\.json" was collected without a real Tab first/);
  refused(out, /hover files at 375 px have no states files of that width/);
  // An empty states file while the audit lists a control: not the same page state.
  const empty = visualSet(s, "visual-s", { prefix: "S-3x", states: { 768: statesDoc(768, []) } });
  out = handback(s, VISUAL, "visual-s", yaml(empty));
  refused(out, /the states files at 768 px aren't of the page state the audit file ".*S-3x_base_visual-768\.json" measured: the audit's app-root > button\.save is not in them/);
  // The states name an element the audit doesn't (another page state), and a selector twice.
  start(s, VISUAL, "visual-s");
  const other = stateElement({ order: 1, selector: "app-root > a.more", group: "a.more" });
  const twice = visualSet(s, "visual-s", { prefix: "S-3t", states: { 1280: statesDoc(1280, [stateElement(), other, stateElement({ order: 2 })]) } });
  out = handback(s, VISUAL, "visual-s", yaml(twice));
  refused(out, /the states files at 1280 px name app-root > button\.save more than once; one selector must name one element/);
  refused(out, /their app-root > a\.more is not in the audit/);
  // A page with more elements than a batch: every batch is needed.
  const partial = visualSet(s, "visual-s", { prefix: "S-3p", states: { 375: statesDoc(375, [stateElement()], { batch: { index: 0, from: 0, to: 1, total: 2, size: 1, next: 1 } }) } });
  out = handback(s, VISUAL, "visual-s", yaml(partial));
  refused(out, /the page has 2 interactive elements to hover at 375 px and the states files hold 1: run the state probe again at this width \(no reload\) for the next batch, <id>_states-375-b2\.json/);
  // A group without an interactions entry, and screenshots outside the run folder.
  start(s, VISUAL, "visual-s");
  const set = visualSet(s, "visual-s");
  out = handback(s, VISUAL, "visual-s", yaml(set, { interactions: "" }));
  refused(out, /interactive group button\.save \(1 element, for example app-root > button\.save\) has no interactions entry/);
  start(s, VISUAL, "visual-s");
  const elsewhere = visualSet(s, "visual-s", { prefix: "S-3d", shotsRun: "visual-other" });
  out = handback(s, VISUAL, "visual-s", yaml(elsewhere, { interactions: elsewhere.interactions.replace(SAVE, "app-root > button.other") }));
  refused(out, /interactions entry 1 \(button\.save\): hover ".*visual-other\/S-3d_button\.save-hover-1280\.png" is not inside this run's evidence folder/);
  refused(out, /interactions entry 1: selector "app-root > button\.other" is not a member of button\.save/);
  // A failing states check (no visible focus change) must be covered.
  const noRing = stateElement({ focus: { ...stateElement().focus, changes: [] } });
  const bare = visualSet(s, "visual-s", { prefix: "S-3e", states: { 375: statesDoc(375, [noRing]), 768: statesDoc(768, [noRing]), 1280: statesDoc(1280, [noRing]) } });
  out = handback(s, VISUAL, "visual-s", yaml(bare));
  refused(out, /states\.focus-visible \(Visible focus indicator \(2\.4\.7, 1\.4\.11\)\) is fail with suggested severity high/);
  const focusFinding = finding({ title: "No focus ring on Save", severity: "high", category: "accessibility", scenario: "S-3", ev: bare.states[1], extra: "    check: states.focus-visible\n" }).replace("ac: [AC-1]", "ac: [AC-2]");
  start(s, VISUAL, "visual-s");
  // Covered by a finding, and the group dismissed with a reason instead of sampled: accepted.
  assert.equal(handback(s, VISUAL, "visual-s", yaml(bare, { findings: focusFinding, interactions: "", extra: 'dismissed:\n  - group: button.save\n    reason: "a sample of the same button is in the S-3 report of run visual-1"\n' })), null);
  assert.deepEqual(loadIssues(s).map((i) => [i.check, i.severity, i.category]), [["states.focus-visible", "high", "accessibility"]]);
});

// ---------- testing-agent's run report ----------

function testedSession() {
  const s = runSession();
  startTester(s, LOGIC, "Scenarios: S-1", "logic-1");
  const log = evidence(s, "logic-1", "S-1.log");
  assert.equal(handback(s, LOGIC, "logic-1", yamlReport(testerYaml("logic-tester", { scenarios: scenarioEntry("S-1", "fail", log), findings: finding({ ev: log }) }))), null);
  startTester(s, E2E, "Scenarios: S-2", "e2e-1");
  const shot = evidence(s, "e2e-1", "AC-2_list.png");
  assert.equal(handback(s, E2E, "e2e-1", yamlReport(testerYaml("e2e-tester", { scenarios: scenarioEntry("S-2", "pass", shot) }))), null);
  stop(s, E2E, "e2e-1", "");
  startTester(s, VISUAL, "Scenarios: S-3", "visual-1");
  const audit = measured(s, "visual-1", "S-3_visual-1280.json", collection());
  const set = visualSet(s, "visual-1");
  assert.equal(
    handback(s, VISUAL, "visual-1", yamlReport(testerYaml("visual-tester", { scenarios: scenarioEntry("S-3", "pass", audit), extra: `audits:\n${set.entry([audit], null)}${set.interactions}` }))),
    null,
  );
  return s;
}
const acResult = (ac, result, scenarios, issues = []) => `  - ac: ${ac}\n    result: ${result}\n    scenarios: [${scenarios.join(", ")}]\n    issues: [${issues.join(", ")}]\n`;
const runYaml = (s, results, reports = savedReports(s, "run-1"), head = "status: COMPLETED\nmode: run\n") =>
  yamlReport(`${head}summary_for_master: "AC-1 fails"\nac_results:\n${results}${embed(reports)}`);

test("testing-agent's run report: every AC's result from its scenarios, failures with this round's issues, tester reports verbatim; a valid one records the round", () => {
  const s = testedSession();
  const good = acResult("AC-1", "fail", ["S-1"], ["ISS-1"]) + acResult("AC-2", "pass", ["S-2", "S-3"]);

  let out = handback(s, TESTING, "run-1", runYaml(s, good, []));
  refused(out, /your report must include each tester run's report verbatim under tester_reports/);
  for (const name of ["logic-tester \\(run logic-1\\)", "e2e-tester \\(run e2e-1\\)", "visual-tester \\(run visual-1\\)"]) assert.match(reason(out), new RegExp(name));
  assert.match(reason(out), /Not in your report at all: e2e-tester \(run e2e-1\), visual-tester \(run visual-1\)\. By the hook's records these tester runs have reported/);
  const changed = savedReports(s, "run-1").map((r) => r.replace("result: pass", "result: fail"));
  out = handback(s, TESTING, "run-1", runYaml(s, good, changed));
  refused(out, /Missing or changed: e2e-tester \(run e2e-1\), visual-tester \(run visual-1\)/);
  out = handback(s, TESTING, "run-1", runYaml(s, acResult("AC-1", "pass", ["S-1"]) + acResult("AC-2", "pass", ["S-2"], ["ISS-7"])));
  refused(out, /ac_results entry 1 \(AC-1\): result is pass, but S-1 failed and the blocking issues ISS-1 name AC-1/);
  assert.match(reason(out), /ac_results entry 2 \(AC-2\): scenarios leaves out S-3, which cover AC-2 in the test plan/);
  assert.match(reason(out), /"ISS-7" is not an issue the testers of this run recorded \(ISS-1\)/);
  start(s, TESTING, "run-1");
  out = handback(s, TESTING, "run-1", runYaml(s, acResult("AC-1", "fail", ["S-1"])));
  refused(out, /result is fail, so issues must name the issues of this run behind it/);
  assert.match(reason(out), /ac_results has no entry for AC-2/);
  out = handback(s, TESTING, "run-1", runYaml(s, `${acResult("AC-1", "fail", ["S-1", "S-2"], ["ISS-1"])}${acResult("AC-2", "fail", ["S-2", "S-3"])}`));
  refused(out, /S-2 doesn't cover AC-1 in the test plan/);
  assert.match(reason(out), /\(AC-2\): result is fail, but every scenario covering AC-2 passed/);
  start(s, TESTING, "run-1");

  assert.equal(handback(s, TESTING, "run-1", runYaml(s, good)), null);
  const [round] = loadState(s).testing.rounds;
  assert.deepEqual(
    [round.round, round.architectureId, round.run, round.issueIds, round.testers.sort(), round.evidenceRoot],
    [1, archId(s), "run-1", ["ISS-1"], ["e2e-1", "logic-1", "visual-1"], `.angular-kit/evidence/${archId(s)}`],
  );
  assert.deepEqual(round.acResults, [
    { ac: "AC-1", result: "fail", scenarios: ["S-1"], issues: ["ISS-1"] },
    { ac: "AC-2", result: "pass", scenarios: ["S-2", "S-3"], issues: [] },
  ]);
});

test("COMPLETED needs a pass or fail result for every scenario; BLOCKED records no round; testing-agent waits for running testers", () => {
  const s = runSession();
  startTester(s, LOGIC, "Scenarios: S-1", "logic-1");
  const log = evidence(s, "logic-1", "S-1.log");
  assert.equal(handback(s, LOGIC, "logic-1", yamlReport(testerYaml("logic-tester", { scenarios: scenarioEntry("S-1", "pass", log) }))), null);
  stop(s, LOGIC, "logic-1", "");
  const results = acResult("AC-1", "pass", ["S-1"]) + acResult("AC-2", "pass", ["S-2", "S-3"]);
  const out = handback(s, TESTING, "run-1", runYaml(s, results));
  refused(out, /S-2 \(e2e\) has no result from a tester of this run; start e2e-tester for it, or report BLOCKED with the reason/);
  assert.match(reason(out), /S-3 \(visual\) has no result/);
  // While a tester runs, testing-agent may stop to wait for it; a reply with its report is checked all the same.
  assert.equal(testerCall(s, E2E, "Scenarios: S-2", "d-wait"), null);
  assert.equal(stop(s, TESTING, "run-1", "Waiting for e2e-tester."), null, "no report while a tester runs: not checked");
  assert.equal(decision(stop(s, TESTING, "run-1", runYaml(s, results))), "block");
  const blocked = yamlReport(`status: BLOCKED\nmode: run\nsummary_for_master: "no browser"\nblockers: ["Playwright isn't installed"]\n${embed(savedReports(s, "run-1"))}`);
  start(s, TESTING, "run-1");
  assert.equal(handback(s, TESTING, "run-1", blocked), null);
  assert.deepEqual(loadState(s).testing.rounds, []);
});

// ---------- verify ----------

test("verify: the issue's own tester re-tests it, records verified or reopened, and testing-agent's report records the verification", () => {
  const s = testedSession();
  assert.equal(handback(s, TESTING, "run-1", runYaml(s, acResult("AC-1", "fail", ["S-1"], ["ISS-1"]) + acResult("AC-2", "pass", ["S-2", "S-3"]))), null);
  const shot = evidence(s, "e2e-0", "x.png");
  const e2eIssue = recordFindings(s, { source: "e2e-tester", runId: "e2e-0", architectureId: archId(s), findings: [{ title: "focus lost", severity: "medium", category: "accessibility", files: ["src/app/app.ts"], expected: "focus kept", actual: "focus lost", evidence: [shot] }] }).created[0];
  for (const id of ["ISS-1", e2eIssue.id]) {
    setIssueStatus(s, id, "fixing", { by: "dev" });
    setIssueStatus(s, id, "fixed", { by: "dev" });
  }
  startTesting(s, `Mode: verify\nIssues: ISS-1, ${e2eIssue.id}`, "verify-1");
  denied(testerCall(s, LOGIC, "Scenarios: S-1", "v-x", "verify-1"), /re-tests issues \(ISS-1, ISS-2\), so a tester's prompt starts with `Mode: verify`/);
  denied(testerCall(s, E2E, "Mode: verify\nIssues: ISS-1", "v-y", "verify-1"), /ISS-1 was reported by logic-tester, so logic-tester re-tests it, not e2e-tester/);
  const text = startTester(s, LOGIC, "Mode: verify\nIssues: ISS-1", "logic-v", "verify-1");
  assert.match(text, /- issues to re-test: .*testing-issues-verify-1\.md/);
  assert.match(text, /You re-test the issues on the second line of your prompt/);
  const log = evidence(s, "logic-v", "ISS-1.log");
  refused(
    handback(s, LOGIC, "logic-v", yamlReport(testerYaml("logic-tester", { verified: `  - id: ISS-1\n    result: verified\n    evidence: ["${log}"]\n`, extra: "" }).replace("findings: []\n", "findings: []\nscenarios: []\n"))),
    /scenarios belongs to a run of scenarios, and this run re-tests issues; leave it out/,
  );
  assert.equal(handback(s, LOGIC, "logic-v", yamlReport(testerYaml("logic-tester", { verified: `  - id: ISS-1\n    result: verified\n    evidence: ["${log}"]\n    note: "the spec passes"\n` }))), null);
  assert.equal(loadIssues(s).find((i) => i.id === "ISS-1").status, "verified");
  stop(s, LOGIC, "logic-v", "");

  const verifyYaml = (entries) => yamlReport(`status: COMPLETED\nmode: verify\nsummary_for_master: "re-tested"\nverified:\n${entries}${embed(savedReports(s, "verify-1"))}`);
  refused(handback(s, TESTING, "verify-1", verifyYaml("  - id: ISS-1\n    result: verified\n")), /verified has no entry for ISS-2/);
  refused(
    handback(s, TESTING, "verify-1", verifyYaml("  - id: ISS-1\n    result: verified\n  - id: ISS-2\n    result: verified\n")),
    /ISS-2 is fixed, and no tester of this run recorded it verified or reopened; start its tester with `Mode: verify`/,
  );
  startTester(s, E2E, `Mode: verify\nIssues: ${e2eIssue.id}`, "e2e-v", "verify-1");
  const after = evidence(s, "e2e-v", "focus.png");
  assert.equal(handback(s, E2E, "e2e-v", yamlReport(testerYaml("e2e-tester", { verified: `  - id: ${e2eIssue.id}\n    result: reopened\n    evidence: ["${after}"]\n` }))), null);
  assert.equal(loadIssues(s).find((i) => i.id === e2eIssue.id).status, "reopened");
  refused(handback(s, TESTING, "verify-1", verifyYaml(`  - id: ISS-1\n    result: verified\n  - id: ${e2eIssue.id}\n    result: verified\n`)), /ISS-2 is reopened by tester run e2e-v's report, not "verified"/);
  assert.equal(handback(s, TESTING, "verify-1", verifyYaml(`  - id: ISS-1\n    result: verified\n  - id: ${e2eIssue.id}\n    result: reopened\n`)), null);
  const [verification] = loadState(s).testing.verifications;
  assert.deepEqual([verification.run, verification.results, verification.testers.sort()], ["verify-1", [{ id: "ISS-1", result: "verified" }, { id: "ISS-2", result: "reopened" }], ["e2e-v", "logic-v"]]);
});

test("verify: a reopened visual issue's check needs no new finding or dismissal; a verified one's, and every other failing check, still do", () => {
  const s = testedSession();
  assert.equal(handback(s, TESTING, "run-1", runYaml(s, acResult("AC-1", "fail", ["S-1"], ["ISS-1"]) + acResult("AC-2", "pass", ["S-2", "S-3"]))), null);
  const shot = evidence(s, "visual-0", "S-3_visual-1280.json", JSON.stringify(collection({ scrollWidth: 1400 })));
  const visualIssue = recordFindings(s, {
    source: "visual-tester",
    runId: "visual-0",
    architectureId: archId(s),
    findings: [{ title: "the page scrolls sideways", severity: "high", category: "visual", check: "layout.page-scroll", files: ["src/app/app.ts"], expected: "no sideways scroll", actual: "1400px wide", evidence: [shot] }],
  }).created[0];
  assert.equal(visualIssue.check, "layout.page-scroll");
  setIssueStatus(s, visualIssue.id, "fixing", { by: "dev" });
  setIssueStatus(s, visualIssue.id, "fixed", { by: "dev" });
  stop(s, VISUAL, "visual-1", ""); // run-1's visual-tester ended, so the browser is free
  startTesting(s, `Mode: verify\nIssues: ${visualIssue.id}`, "verify-v");
  startTester(s, VISUAL, `Mode: verify\nIssues: ${visualIssue.id}`, "visual-v", "verify-v");
  const json = (name, doc) => measured(s, "visual-v", name, collection(doc));
  const scrolls = json(`${visualIssue.id}_visual-1280.json`, { scrollWidth: 1400 });
  const scrollsNoLang = json(`${visualIssue.id}_lang_visual-1280.json`, { scrollWidth: 1400, lang: "" });
  const entry = (result) => `  - id: ${visualIssue.id}\n    result: ${result}\n    evidence: ["${scrolls}"]\n`;
  const yaml = (result, files, findings = "", dismissed = "") =>
    yamlReport(testerYaml("visual-tester", { verified: entry(result), findings, extra: `audits:\n  - files: [${files.map((f) => `"${f}"`).join(", ")}]\n${dismissed}` }));

  // Entered as verified while its check still fails: refused, pointing at the issue.
  let out = handback(s, VISUAL, "visual-v", yaml("verified", [scrolls]));
  refused(out, new RegExp(`layout\\.page-scroll \\(Horizontal page scroll\\) is fail .*${visualIssue.id} reports layout\\.page-scroll and your report enters it as verified: report it reopened if this is the same problem`));
  // Reopened, but another check fails too: that one still needs a finding or a dismissal.
  out = handback(s, VISUAL, "visual-v", yaml("reopened", [scrollsNoLang]));
  refused(out, /a11y\.document \(.*\) is fail .*No finding covers it: report it as a finding with check: a11y\.document/);
  assert.doesNotMatch(reason(out), /layout\.page-scroll/, "the reopened issue's own check is covered by its entry");
  start(s, VISUAL, "visual-v");
  const lang = `  - title: "no lang attribute"\n    severity: medium\n    category: accessibility\n    check: a11y.document\n    files: ["src/app/app.ts"]\n    expected: "lang on html"\n    actual: "none"\n    evidence: ["${scrollsNoLang}"]\n`;
  assert.equal(handback(s, VISUAL, "visual-v", yaml("reopened", [scrollsNoLang], lang)), null, "reopened, with a finding for the other failing check");
  const issues = loadIssues(s);
  assert.equal(issues.find((i) => i.id === visualIssue.id).status, "reopened");
  assert.deepEqual(issues.filter((i) => i.runId === "visual-v").map((i) => i.check), ["a11y.document"], "no duplicate of the reopened issue");
});

// ---------- the test-files decision ----------

test("the Test files question: its form, who asks it, and the human's answer recorded per architecture", () => {
  const none = newSession();
  denied(pre(none, MASTER, undefined, "AskUserQuestion", { questions: [TF_QUESTION] }), /no architecture for the current plan, so there is nothing to decide for yet/);
  const s = proposedSession();
  const ask = (questions, agent = MASTER, id = undefined) => pre(s, agent, id, "AskUserQuestion", { questions });
  denied(ask([{ ...TF_QUESTION, question: "Keep them?" }]), /the question text has no line `Keep test files: yes\|no\?`/);
  denied(ask([{ ...TF_QUESTION, options: [{ label: "Keep" }, { label: "Discard" }] }]), /the options must be exactly `Keep` and `Evidence only` \(got "Keep", "Discard"\)/);
  denied(ask([{ ...TF_QUESTION, options: [...TF_QUESTION.options, { label: "Later" }] }]), /the options must be exactly/);
  denied(ask([{ ...TF_QUESTION, multiSelect: true }]), /multiSelect is true/);
  denied(ask([TF_QUESTION, TF_QUESTION]), /ask one 'Test files' question per AskUserQuestion call; this call has 2/);
  denied(ask([TF_QUESTION], TESTING, "t"), /only master-agent or the main session asks the human about test files/);
  assert.equal(ask([{ ...TF_QUESTION, header: "Other" }]), null, "other questions are untouched");

  assert.match(decide(s, "Something else"), /Test files not recorded: the human answered "Something else", neither "Keep" nor "Evidence only"; ask again/);
  assert.equal(loadState(s).testing?.testFiles?.[archId(s)], undefined);
  assert.match(decide(s, "Evidence only"), /Recorded for architecture \w+: Evidence only\. logic-tester writes only inside its evidence run folder/);
  assert.match(decide(s, "Keep", undefined), /Recorded for architecture \w+: Keep\./, "the main session may ask too");
  const recorded = loadState(s).testing.testFiles[archId(s)];
  assert.deepEqual([recorded.keep, recorded.by, recorded.history.map((h) => h.keep)], [true, "human", [false, true]]);
});

test("logic-tester's writes: its run folder always; with Keep new src/**/*.qa.spec.ts files; never the code or the developers' specs", () => {
  const s = runSession("Keep");
  startTester(s, LOGIC, "Scenarios: S-1", "logic-w");
  const write = (file, content = "describe('x', () => {\n  it('works', () => {\n    expect(1).toBe(1);\n  });\n});\n") =>
    pre(s, LOGIC, "logic-w", "Write", { file_path: path.join(PROJECT, file), content });
  assert.equal(write("src/app/foo.qa.spec.ts"), null, "a new qa spec");
  assert.deepEqual(qaSpecs(s).map((q) => [q.file, q.run]), [["src/app/foo.qa.spec.ts", "logic-w"]]);
  writeFileSync(path.join(PROJECT, "src/app/foo.qa.spec.ts"), "describe('x', () => {});\n");
  assert.equal(pre(s, LOGIC, "logic-w", "Edit", { file_path: path.join(PROJECT, "src/app/foo.qa.spec.ts"), old_string: "x", new_string: "y" }), null, "and edits of it");
  writeFileSync(path.join(PROJECT, "src/app/dev.qa.spec.ts"), "describe('dev', () => {});\n");
  denied(write("src/app/dev.qa.spec.ts"), /src\/app\/dev\.qa\.spec\.ts already exists and no logic-tester created it, so it is read-only for the testers/);
  denied(write("src/app/foo.spec.ts"), /logic-tester may write only new src\/\*\*\/\*\.qa\.spec\.ts files \(the human chose Keep\)[\s\S]*blocked src\/app\/foo\.spec\.ts/);
  denied(write("src/app/foo.ts", "export class Foo {}\n"), /blocked src\/app\/foo\.ts/);
  denied(write("e2e/list.qa.spec.ts"), /blocked e2e\/list\.qa\.spec\.ts/);
  denied(write("src/app/skip.qa.spec.ts", "describe('x', () => {\n  xit('later', () => {});\n});\n"), /breaks the integrity rules/);
  const own = path.relative(PROJECT, path.join(evidenceRunDir(PROJECT, archId(s), "logic-w"), "notes.md"));
  assert.equal(write(own, "notes\n"), null, "its run folder");
  denied(write(path.relative(PROJECT, path.join(evidenceRunDir(PROJECT, archId(s), "other-run"), "notes.md")), "x\n"), /blocked \.angular-kit\/evidence\//);

  // A shell command that changes the project's code is reported; the qa spec on record isn't.
  const command = "git status";
  assert.equal(decision(pre(s, LOGIC, "logic-w", "Bash", { command }, "sh-1")), "allow");
  writeFileSync(path.join(PROJECT, "src/app/foo.ts"), "export class Foo {\n  items = [1];\n}\n");
  writeFileSync(path.join(PROJECT, "src/app/foo.qa.spec.ts"), "describe('z', () => {});\n");
  const after = post(s, LOGIC, "logic-w", "Bash", { command }, { stdout: "" }, "sh-1");
  assert.equal(decision(after), "block");
  assert.match(reason(after), /src\/app\/foo\.ts: logic-tester may change only the qa specs it created/);
  assert.doesNotMatch(reason(after), /foo\.qa\.spec\.ts/);
  git("checkout", "--", "src/app/foo.ts");
  rmSync(path.join(PROJECT, "src/app/foo.qa.spec.ts"));
  rmSync(path.join(PROJECT, "src/app/dev.qa.spec.ts"));

  const e = runSession("Evidence only");
  startTester(e, LOGIC, "Scenarios: S-1", "logic-e");
  denied(pre(e, LOGIC, "logic-e", "Write", { file_path: path.join(PROJECT, "src/app/new.qa.spec.ts"), content: "describe('x', () => {});\n" }), /logic-tester may write only files inside your evidence run folder .* \(the human chose Evidence only, so no test file stays in the repo\)/);
  assert.equal(pre(e, LOGIC, "logic-e", "Write", { file_path: path.join(evidenceRunDir(PROJECT, archId(e), "logic-e"), "S-1.qa.spec.ts"), content: "describe('x', () => {});\n" }), null);
});

// ---------- records ----------

test("the records file's ## Testing section: plan coverage, decision, rounds, verifications, testers and slots", () => {
  const s = testedSession();
  assert.equal(handback(s, TESTING, "run-1", runYaml(s, acResult("AC-1", "fail", ["S-1"], ["ISS-1"]) + acResult("AC-2", "pass", ["S-2", "S-3"]))), null);
  assert.equal(testerCall(s, LOGIC, "Scenarios: S-1", "d-rec"), null);
  const file = handoff(s, "records.md");
  assert.equal(decision(pre(s, MASTER, undefined, "Read", { file_path: file })), "allow");
  const text = readFileSync(file, "utf8");
  const section = text.split("## Testing\n\n")[1].split("\n\n## ")[0];
  const id = archId(s);
  assert.match(section, new RegExp(`^- Test plan of architecture ${id}: 3 scenarios \\(logic 1, e2e 1, visual 1\\), recorded \\S+ from run plan-1\\. Coverage:\\n  - AC-1: S-1\\n  - AC-2: S-2, S-3\\n`));
  assert.match(section, new RegExp(`- Test files for architecture ${id}: Keep, answered by the human \\S+\\.\\n- qa specs logic-tester created: none\\.`));
  assert.match(section, new RegExp(`Rounds:\\n- Round 1 of architecture ${id}, \\S+, run run-1: pass AC-2; fail AC-1 \\(ISS-1\\); issues recorded ISS-1; testers .*; evidence \`\\.angular-kit/evidence/${id}/\``));
  assert.match(section, /Verifications:\n- none/);
  assert.match(section, /- Current testing-agent run: run-1, `Mode: run`, started \S+\. Its testers:\n  - logic-1 \(logic-tester\), \S+: DONE; S-1 fail; issues ISS-1\n  - e2e-1 \(e2e-tester\), \S+: DONE; S-2 pass\n  - visual-1 \(visual-tester\), \S+: DONE; S-3 pass\n/);
  assert.match(section, /\n- This run's issues \(recorded by its testers; the ids ac_results\[\]\.issues may name\):\n  - ISS-1: scenario S-1, check -, severity high, blocking yes, AC AC-1 \(logic-tester run logic-1\)\n\nTester slots in use:/);
  const issuesTable = text.split("## Issues\n\n")[1].split("\n\n## ")[0].split("\n");
  assert.equal(issuesTable[0], "| Issue | Severity | Blocking | Category | Title | AC / Ticket | Scenario | Status | Source | Notes |");
  assert.equal(issuesTable[2], "| ISS-1 | high | yes | logic | items() drops the second item | AC-1 / - | S-1 | open | logic-tester | - |");
  assert.match(section, /Tester slots in use:\n- visual-tester: run visual-1, started \S+\n- logic-tester: 2 of 3: run logic-1, started \S+; requested \S+$/);
});
