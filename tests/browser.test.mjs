// Tests for the testing team's browser infrastructure, through the hook scripts: the bundled
// browser servers (.mcp.json), which agent may use which server and which of its tools, the
// URL and file rules of every browser call, the evidence folder and its .gitignore, one run
// per browser server at a time, testing-agent's `ng serve` test server (allowed forms,
// recording its background task, stopping it without the prompt) and the records file's
// ## Test servers section. The testers' dispatch rules and reports are tested in
// testing-team.test.mjs; here a session's records are set up directly.
// Run: node --test tests/browser.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const SCRIPT = path.resolve("plugins/angular-kit/hooks/guardrails.mjs");
const START = path.resolve("plugins/angular-kit/hooks/subagent-start.mjs");
const PLUGIN = path.resolve("plugins/angular-kit");
const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-browser-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;
const lib = (file) => import(pathToFileURL(path.resolve("plugins/angular-kit/lib", file)).href);
const { EVIDENCE_DIR, IGNORE_TEXT, evidenceFileName, evidencePath, evidenceRoot, isInsideEvidence, rawDir } = await lib("evidence.mjs");
const { EVIDENCE_DIR: ISSUES_EVIDENCE_DIR } = await lib("issues.mjs");
const { agentName } = await lib("workflow-state.mjs");
const { RESERVATION_TTL_MS } = await lib("browser-slots.mjs");
const { serveCommand } = await lib("check-commands.mjs");
const { testServers } = await lib("test-servers.mjs");

// A project with a local Angular CLI, so `npx ng` runs without a download.
function makeProject({ ng = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "angular-kit-browser-project-"));
  writeFileSync(path.join(dir, "package.json"), '{ "name": "fixture" }\n');
  mkdirSync(path.join(dir, "src"), { recursive: true });
  if (ng) {
    mkdirSync(path.join(dir, "node_modules", ".bin"), { recursive: true });
    writeFileSync(path.join(dir, "node_modules", ".bin", "ng"), "");
    writeFileSync(path.join(dir, "node_modules", ".bin", "ng.cmd"), "");
  }
  return dir;
}
const PROJECT = makeProject();
const EVIDENCE = evidenceRoot(PROJECT);

const MASTER = "angular-agentic-kit:master-agent";
const DEV_AGENT = "angular-agentic-kit:developer-agent:developer-agent";
const TESTING = "angular-agentic-kit:testing-agent:testing-agent";
const LOGIC = "angular-agentic-kit:testing-agent:logic-tester";
const E2E = "angular-agentic-kit:testing-agent:e2e-tester";
const VISUAL = "angular-agentic-kit:testing-agent:visual-tester";
const PW = (tool) => `mcp__plugin_angular-agentic-kit_playwright__${tool}`;
const CD = (tool) => `mcp__plugin_angular-agentic-kit_chrome-devtools__${tool}`;

function runScript(script, input, { project = PROJECT, data = DATA } = {}) {
  const result = spawnSync(process.execPath, [script], {
    input: JSON.stringify({ cwd: project, ...input }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_DATA: data, CLAUDE_PROJECT_DIR: project },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim() ? JSON.parse(result.stdout) : null;
}
const run = (input, options) => runScript(SCRIPT, input, options);
const pre = (session, agent, agentId, tool_name, tool_input, tool_use_id = `tu-${Math.random().toString(36).slice(2)}`, extra = {}) =>
  run({ session_id: session, hook_event_name: "PreToolUse", agent_type: agent, agent_id: agentId, tool_name, tool_input, tool_use_id, ...extra.input }, extra.options);
const post = (session, agent, agentId, tool_name, tool_input, tool_response, tool_use_id, options) =>
  run({ session_id: session, hook_event_name: "PostToolUse", agent_type: agent, agent_id: agentId, tool_name, tool_input, tool_response, tool_use_id }, options);
const start = (session, agent, agentId, options) =>
  runScript(START, { session_id: session, hook_event_name: "SubagentStart", agent_type: agent, agent_id: agentId }, options).hookSpecificOutput.additionalContext;
const subagentStop = (session, agent, agentId, message = "done") =>
  run({ session_id: session, hook_event_name: "SubagentStop", agent_type: agent, agent_id: agentId, last_assistant_message: message, stop_hook_active: false });
const mainStop = (session, tasks) => run({ session_id: session, hook_event_name: "Stop", background_tasks: tasks });
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? out?.decision ?? "none";
const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? out?.reason ?? "";

let sessionCounter = 0;
const newSession = () => `browser-${process.pid}-${++sessionCounter}`;

// A session whose records hold an approved architecture arch1, its test plan (S-1 for
// e2e-tester, S-2 for visual-tester) and testing-agent run testing-run in run mode, which has
// read its hand-off files and its skill, as the guardrail requires before it starts testers.
const ARCH = "arch1";
const SKILL = (role) => path.resolve("plugins/angular-kit/skills", role, "SKILL.md");
function readHandoff(session, agent, agentId) {
  for (const name of ["integrity-rules.md", "test-plan.md"]) {
    const file = path.join(DATA, "handoff", session, name);
    if (existsSync(file)) assert.equal(decision(pre(session, agent, agentId, "Read", { file_path: file })), "allow", `${agentId} reads ${name}`);
  }
  const skill = SKILL(agentName(agent));
  assert.ok(existsSync(skill), `${agentName(agent)} has a skill`);
  assert.equal(decision(pre(session, agent, agentId, "Read", { file_path: skill })), "allow", `${agentId} reads its skill`);
}
function testingSession(session = newSession()) {
  const scenario = (id, kind) => ({ id, ac: ["AC-1"], kind, title: `scenario ${id}`, steps: ["open /"], expected: "it works" });
  const state = {
    verifiedPlan: { id: "plan1", acIds: ["AC-1"] },
    architecture: { id: ARCH, planId: "plan1" },
    approvedArchitectureId: ARCH,
    testing: {
      runs: { "testing-run": { agentId: "testing-run", mode: "run", architectureId: ARCH, issueIds: null } },
      current: "testing-run",
      plans: { [ARCH]: { architectureId: ARCH, run: "plan-run", at: new Date().toISOString(), scenarios: [scenario("S-1", "e2e"), scenario("S-2", "visual")] } },
      testFiles: { [ARCH]: { keep: false, at: new Date().toISOString(), by: "human", history: [] } },
    },
  };
  mkdirSync(path.join(DATA, "sessions"), { recursive: true });
  writeFileSync(path.join(DATA, "sessions", `${session}.json`), JSON.stringify(state));
  start(session, TESTING, "testing-run");
  readHandoff(session, TESTING, "testing-run");
  return session;
}
const PROMPTS = { [E2E]: "Scenarios: S-1", [VISUAL]: "Scenarios: S-2" };
const dispatch = (session, target, toolUseId, caller = TESTING, callerId = "testing-run") =>
  pre(session, caller, callerId, "Agent", { subagent_type: target, description: "test", prompt: PROMPTS[target] }, toolUseId);
// A tester run starts and reads its hand-off files, so it may use its browser.
function startTester(session, agent, agentId) {
  const context = start(session, agent, agentId);
  readHandoff(session, agent, agentId);
  return context;
}
// A report that ends a tester run (the report contracts are tested in testing-team.test.mjs).
const endReport = (role) => `\`\`\`yaml\nstatus: BLOCKED\nrole: ${role}\nfindings: []\nblockers: ["the test ended"]\n\`\`\``;
const allowed = (out) => decision(out) === "allow";

// A session where e2e-tester run e2eId and visual-tester run visualId hold their browsers.
function testersRunning(session = testingSession(), e2eId = "e2e-run", visualId = "visual-run") {
  assert.equal(dispatch(session, E2E, `d-${e2eId}`), null, "testing-agent may start e2e-tester");
  startTester(session, E2E, e2eId);
  assert.equal(dispatch(session, VISUAL, `d-${visualId}`), null, "and visual-tester, which uses the other browser");
  startTester(session, VISUAL, visualId);
  return session;
}

// ---------- bundled servers ----------

test(".mcp.json keeps its servers and bundles both browser servers, pinned, headless, isolated and local-only", () => {
  const { mcpServers } = JSON.parse(readFileSync(path.join(PLUGIN, ".mcp.json"), "utf8"));
  assert.deepEqual(Object.keys(mcpServers), ["angular-cli", "tailwindcss-server", "playwright", "chrome-devtools"]);
  assert.deepEqual(mcpServers.playwright, {
    command: "node",
    args: [
      "${CLAUDE_PLUGIN_ROOT}/mcp/playwright.mjs",
      "--headless",
      "--isolated",
      "--allowed-origins",
      "http://localhost:*;http://127.0.0.1:*",
      "--output-dir",
      "${CLAUDE_PROJECT_DIR}/.angular-kit/evidence/_raw/playwright",
    ],
  });
  assert.deepEqual(mcpServers["chrome-devtools"], {
    command: "node",
    args: [
      "${CLAUDE_PLUGIN_ROOT}/mcp/chrome-devtools.mjs",
      "--headless",
      "--isolated",
      "--allowedUrlPattern=http://localhost:*/*",
      "--allowedUrlPattern=http://127.0.0.1:*/*",
      "--workspace",
      "${CLAUDE_PROJECT_DIR}/.angular-kit/evidence",
      "--no-file-navigations",
      "--no-usage-statistics",
      "--no-performance-crux",
    ],
  });
  // The output folders are the evidence layout's.
  assert.equal(path.join(PROJECT, ".angular-kit", "evidence", "_raw", "playwright"), rawDir(PROJECT, "playwright"));
  const playwright = readFileSync(path.join(PLUGIN, "mcp", "playwright.mjs"), "utf8");
  assert.match(playwright, /const NAME = "@playwright\/mcp";\nconst VERSION = "0\.0\.87";/);
  const devtools = readFileSync(path.join(PLUGIN, "mcp", "chrome-devtools.mjs"), "utf8");
  assert.match(devtools, /const NAME = "chrome-devtools-mcp";\nconst VERSION = "1\.16\.0";/);
  assert.match(devtools, /CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: "1"/);
});

test("hooks.json runs the guardrail for the browser tools and at the testers' SubagentStop", () => {
  const { hooks } = JSON.parse(readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8"));
  const pre = new RegExp(`^(?:${hooks.PreToolUse[0].matcher})$`);
  for (const tool of [PW("browser_navigate"), PW("browser_run_code_unsafe"), CD("navigate_page"), CD("lighthouse_audit"), "Agent", "TaskStop", "Bash"]) {
    assert.match(tool, pre);
  }
  assert.doesNotMatch("mcp__playwright__browser_navigate", pre, "a Playwright server the user registers is theirs");
  const testers = new RegExp(hooks.SubagentStop[0].matcher);
  for (const agent of [E2E, VISUAL, "e2e-tester", "angular-agentic-kit:visual-tester", TESTING, LOGIC]) assert.match(agent, testers);
  for (const agent of [MASTER, "other:e2e-tester"]) assert.doesNotMatch(agent, testers);
  assert.equal(hooks.SubagentStop.length, 1, "the report check and the slot release run in one hook call");
});

test("agentName strips the testing team's folder", () => {
  assert.equal(agentName(E2E), "e2e-tester");
  assert.equal(agentName(TESTING), "testing-agent");
  assert.equal(agentName("angular-agentic-kit:testing-agent"), "testing-agent");
  assert.equal(agentName(DEV_AGENT), "developer-agent");
});

// ---------- who uses which browser ----------

test("each browser belongs to its tester: other angular-agentic-kit agents are denied, the main session isn't", () => {
  const s = testersRunning();
  const navigate = { url: "http://localhost:4200/" };
  assert.ok(allowed(pre(s, E2E, "e2e-run", PW("browser_navigate"), navigate)));
  assert.ok(allowed(pre(s, VISUAL, "visual-run", CD("navigate_page"), { type: "url", ...navigate })));

  let out = pre(s, E2E, "e2e-run", CD("navigate_page"), navigate);
  assert.equal(decision(out), "deny");
  assert.match(reason(out), /the Chrome DevTools browser belongs to visual-tester; e2e-tester may not use it/);
  out = pre(s, VISUAL, "visual-run", PW("browser_navigate"), navigate);
  assert.match(reason(out), /the Playwright browser belongs to e2e-tester; visual-tester may not use it/);
  for (const [agent, id] of [[MASTER, "m"], [DEV_AGENT, "d"], [TESTING, "testing-run"], [LOGIC, "l"], ["angular-agentic-kit:security-agent", "sec"]]) {
    assert.equal(decision(pre(s, agent, id, PW("browser_snapshot"), {})), "deny", `${agent} may not use Playwright`);
    assert.equal(decision(pre(s, agent, id, CD("take_snapshot"), {})), "deny", `${agent} may not use Chrome DevTools`);
  }
  // The main session and agents outside the plugin use them as the user allows.
  assert.equal(pre(s, undefined, undefined, PW("browser_navigate"), navigate), null);
  assert.equal(pre(s, "general-purpose", "gp", CD("new_page"), navigate), null);
  assert.equal(pre(s, undefined, undefined, PW("browser_run_code_unsafe"), { code: "async () => 1" }), null, "no tester allow list for the main session");
});

const PLAYWRIGHT_ALLOWED = {
  browser_navigate: { url: "http://localhost:4200" },
  browser_navigate_back: {},
  browser_tabs: { action: "new", url: "http://127.0.0.1:4200/" },
  browser_snapshot: {},
  browser_click: { element: "Save", target: "e12" },
  browser_type: { target: "e3", text: "milk" },
  browser_fill_form: { fields: [] },
  browser_select_option: { target: "e4", values: ["a"] },
  browser_press_key: { key: "Enter" },
  browser_hover: { target: "e5" },
  browser_wait_for: { text: "Saved" },
  browser_handle_dialog: { accept: true },
  browser_resize: { width: 375, height: 812 },
  browser_take_screenshot: { type: "png" },
  browser_console_messages: { level: "error" },
  browser_network_requests: { static: false },
  browser_evaluate: { function: "() => document.title" },
  browser_close: {},
};
const DEVTOOLS_ALLOWED = {
  list_pages: {},
  select_page: { pageId: 1 },
  new_page: { url: "http://localhost:4200/" },
  navigate_page: { pageId: 1, type: "reload" },
  close_page: { pageId: 2 },
  resize_page: { pageId: 1, width: 1280, height: 800 },
  emulate: { pageId: 1, colorScheme: "dark" },
  take_snapshot: { pageId: 1 },
  click: { pageId: 1, uid: "1_2" },
  hover: { pageId: 1, uid: "1_2" },
  fill: { pageId: 1, uid: "1_3", value: "x" },
  fill_form: { pageId: 1, elements: [] },
  type_text: { pageId: 1, text: "x" },
  press_key: { pageId: 1, key: "Tab" },
  wait_for: { pageId: 1, text: ["Saved"] },
  handle_dialog: { pageId: 1, action: "accept" },
  take_screenshot: { pageId: 1, fullPage: true },
  list_console_messages: { pageId: 1 },
  list_network_requests: { pageId: 1 },
  // visual-tester runs only the plugin's scripts, from the copies in its run folder.
  evaluate_script: { pageId: 1, sourcePath: path.join(EVIDENCE, ARCH, "visual-run", "visual-audit-page.js") },
};

test("each tester may use only its allow list", () => {
  const s = testersRunning();
  for (const [tool, input] of Object.entries(PLAYWRIGHT_ALLOWED)) assert.ok(allowed(pre(s, E2E, "e2e-run", PW(tool), input)), `e2e-tester may use ${tool}`);
  for (const [tool, input] of Object.entries(DEVTOOLS_ALLOWED)) assert.ok(allowed(pre(s, VISUAL, "visual-run", CD(tool), input)), `visual-tester may use ${tool}`);

  const deniedPlaywright = ["browser_run_code_unsafe", "browser_file_upload", "browser_drop", "browser_drag", "browser_find", "browser_emulate_media", "browser_network_request", "browser_install", "browser_cookie_set", "browser_route", "browser_pdf_save", "browser_start_tracing", "browser_mouse_click_xy"];
  for (const tool of deniedPlaywright) {
    const out = pre(s, E2E, "e2e-run", PW(tool), {});
    assert.equal(decision(out), "deny", `e2e-tester may not use ${tool}`);
    assert.match(reason(out), new RegExp(`e2e-tester may only use these Playwright tools: browser_navigate, .*browser_close; blocked ${tool}\\.`));
  }
  const deniedDevtools = ["upload_file", "lighthouse_audit", "performance_start_trace", "take_heapsnapshot", "screencast_start", "set_logpoints", "install_extension", "mock_network", "get_network_request", "get_css_styles", "drag", "click_at", "execute_3p_developer_tool"];
  for (const tool of deniedDevtools) {
    const out = pre(s, VISUAL, "visual-run", CD(tool), {});
    assert.equal(decision(out), "deny", `visual-tester may not use ${tool}`);
    assert.match(reason(out), new RegExp(`visual-tester may only use these Chrome DevTools tools: list_pages, .*evaluate_script; blocked ${tool}\\.`));
  }
});

// ---------- URLs ----------

const LOCAL_URLS = [
  "http://localhost:4200",
  "http://localhost:4200/",
  "http://localhost:4200/items/3?sort=asc#top",
  "https://localhost/",
  "HTTP://LOCALHOST:4200/",
  "http://127.0.0.1:8080/",
  "http://[::1]:4200/",
  "http://127.0.0.1:4200/#@evil.com",
];
const OTHER_URLS = [
  "https://example.com/",
  "http://evil.com:4200/",
  "file:///C:/Windows/win.ini",
  "file:///etc/passwd",
  "data:text/html,<script>alert(1)</script>",
  "javascript:alert(document.cookie)",
  "about:blank",
  "ws://localhost:4200/",
  "http://localhost@evil.com/",
  "http://localhost:4200@evil.com/",
  "http://user:pass@localhost:4200/",
  "http://localhost.evil.com/",
  "http://localhost./",
  "http://127.0.0.1.nip.io/",
  "http://[::ffff:127.0.0.1]:4200/",
  "http://[0:0:0:0:0:0:0:1]:4200/",
  "http://[::]:4200/",
  "http://0.0.0.0:4200/",
  "http://0x7f000001/",
  "http://2130706433/",
  "http://127.1/",
  "http://localhost%2eevil.com/",
  "http:\\\\localhost:4200",
  "http:/localhost:4200",
  "//localhost:4200/",
  "localhost:4200",
  " http://localhost:4200/",
  "http://local\nhost:4200/",
  "http://localhost:0/",
  "http://localhost:99999/",
  "",
];

test("every URL a browser loads is http(s) on localhost, 127.0.0.1 or [::1], written plainly", () => {
  const s = testersRunning();
  for (const url of LOCAL_URLS) {
    assert.ok(allowed(pre(s, E2E, "e2e-run", PW("browser_navigate"), { url })), `navigate to ${url}`);
    assert.ok(allowed(pre(s, E2E, "e2e-run", PW("browser_tabs"), { action: "new", url })), `new tab at ${url}`);
    assert.ok(allowed(pre(s, VISUAL, "visual-run", CD("new_page"), { url })), `new page at ${url}`);
    assert.ok(allowed(pre(s, VISUAL, "visual-run", CD("navigate_page"), { pageId: 1, type: "url", url })), `navigate page to ${url}`);
  }
  for (const url of OTHER_URLS) {
    const out = pre(s, E2E, "e2e-run", PW("browser_navigate"), { url });
    assert.equal(decision(out), "deny", `navigate to ${JSON.stringify(url)}`);
    assert.match(reason(out), /may not call browser_navigate this way: url .* The test browsers load only the app under test/);
    assert.equal(decision(pre(s, E2E, "e2e-run", PW("browser_tabs"), { action: "new", url })), "deny", `new tab at ${JSON.stringify(url)}`);
    assert.equal(decision(pre(s, VISUAL, "visual-run", CD("new_page"), { url })), "deny", `new page at ${JSON.stringify(url)}`);
    assert.equal(decision(pre(s, VISUAL, "visual-run", CD("navigate_page"), { pageId: 1, url })), "deny", `navigate page to ${JSON.stringify(url)}`);
  }
  assert.equal(decision(pre(s, E2E, "e2e-run", PW("browser_navigate"), { url: 42 })), "deny", "a URL that isn't text");
  assert.ok(allowed(pre(s, VISUAL, "visual-run", CD("navigate_page"), { pageId: 1, type: "back" })), "going back loads no new URL");
  // The rule holds for the main session too: these browsers are set up to reach the app only.
  assert.equal(decision(pre(s, undefined, undefined, PW("browser_navigate"), { url: "https://example.com/" })), "deny");
  assert.equal(decision(pre(s, "general-purpose", "gp", CD("new_page"), { url: "file:///etc/passwd" })), "deny");
});

// ---------- files the servers write ----------

test("files a browser call writes are absolute paths inside the evidence folder", () => {
  const s = testersRunning();
  const inside = path.join(EVIDENCE, "abc123", "e2e-run", "AC-1_home.png");
  const outside = [
    "shot.png",
    `${EVIDENCE_DIR}/abc123/e2e-run/AC-1_home.png`,
    path.join(PROJECT, "src", "shot.png"),
    path.join(EVIDENCE, "..", "shot.png"),
    path.join(EVIDENCE, "abc123", "..", "..", "settings.json"),
    EVIDENCE,
    path.join(tmpdir(), "shot.png"),
    "",
  ];
  // visual-tester writes only its own run folder, each kind of file by its own tool.
  const own = path.join(EVIDENCE, ARCH, "visual-run");
  const collector = { sourcePath: path.join(own, "visual-audit-page.js") };
  const writes = [
    [E2E, "e2e-run", PW("browser_take_screenshot"), "filename", inside],
    [E2E, "e2e-run", PW("browser_snapshot"), "filename", inside],
    [E2E, "e2e-run", PW("browser_console_messages"), "filename", inside],
    [E2E, "e2e-run", PW("browser_network_requests"), "filename", inside],
    [E2E, "e2e-run", PW("browser_evaluate"), "filename", inside],
    [VISUAL, "visual-run", CD("take_screenshot"), "filePath", path.join(own, "AC-1_home-1280.png")],
    [VISUAL, "visual-run", CD("take_snapshot"), "filePath", path.join(own, "S-2_snapshot.txt")],
    [VISUAL, "visual-run", CD("evaluate_script"), "filePath", path.join(own, "S-2_visual-1280.json"), collector],
  ];
  for (const [agent, id, tool, param, good, extra = {}] of writes) {
    assert.ok(allowed(pre(s, agent, id, tool, { ...extra, [param]: good })), `${tool} may write ${good}`);
    assert.ok(allowed(pre(s, agent, id, tool, { ...extra })), `${tool} without a file`);
    for (const file of outside) {
      const out = pre(s, agent, id, tool, { ...extra, [param]: file });
      assert.equal(decision(out), "deny", `${tool} may not write ${JSON.stringify(file)}`);
      assert.match(reason(out), new RegExp(`${param} .* (is relative|is outside the evidence folder|is not a file path)`));
    }
  }
  assert.match(reason(pre(s, E2E, "e2e-run", PW("browser_take_screenshot"), { filename: "shot.png" })), /is relative; give an absolute path inside /);
  // evaluate_script reads a script file: for visual-tester only the copies in its run folder;
  // for anyone, never a URL or a file outside the evidence folder and the plugin.
  const script = (sourcePath, agent = VISUAL, id = "visual-run") => pre(s, agent, id, CD("evaluate_script"), { pageId: 1, sourcePath });
  assert.ok(allowed(script(path.join(own, "visual-audit-page.js"))));
  assert.ok(allowed(script(path.join(own, "visual-audit-states.js"))));
  for (const source of [path.join(PLUGIN, "lib", "visual-audit-page.js"), path.join(EVIDENCE, "abc123", "visual-run", "visual-audit-page.js"), path.join(own, "probe.js")]) {
    assert.match(reason(script(source)), /visual-tester may not call evaluate_script this way: sourcePath must be /, `sourcePath ${source}`);
  }
  for (const source of ["http://localhost:4200/main.js", "https://evil.com/x.js", "file:///C:/x.js", "probe.js", path.join(PROJECT, "src", "x.js"), path.join(PLUGIN, "..", "x.js")]) {
    assert.equal(decision(script(source)), "deny", `sourcePath ${source}`);
    assert.equal(decision(script(source, "general-purpose", "gp")), "deny", `sourcePath ${source} for the main session's agents too`);
  }
  assert.equal(decision(script(path.join(PLUGIN, "lib", "evidence.mjs"), "general-purpose", "gp")), "none", "outside the plugin's agents, the plugin's own folder may be read");
});

// ---------- visual-tester's measurements ----------

test("visual-tester's measurements come only from the plugin: no inline scripts, each file named for the script that writes it, hover then record then screenshot", () => {
  const s = testersRunning();
  const own = path.join(EVIDENCE, ARCH, "visual-run");
  const page = path.join(own, "visual-audit-page.js");
  const probe = path.join(own, "visual-audit-states.js");
  const call = (tool, input) => pre(s, VISUAL, "visual-run", CD(tool), { pageId: 1, ...input });
  const done = (tool, input) => post(s, VISUAL, "visual-run", CD(tool), { pageId: 1, ...input }, {});
  const denied = (out, pattern) => {
    assert.equal(decision(out), "deny", reason(out));
    assert.match(reason(out), pattern);
  };
  // An inline function could change the page or write a made-up file: refused, with or without a filePath.
  denied(call("evaluate_script", { function: "() => ({ kind: 'angular-kit/visual-hover', entries: [] })", filePath: path.join(own, "S-2_hover-1280.json") }), /an inline function could change the page you measure or write a made-up measurement/);
  denied(call("evaluate_script", { function: "() => document.title" }), /evaluate_script runs only the plugin's two scripts/);
  // Each measurement file by its own script, under its own name, inside the run folder.
  assert.ok(allowed(call("evaluate_script", { sourcePath: page, filePath: path.join(own, "S-2_visual-375.json") })));
  assert.ok(allowed(call("evaluate_script", { sourcePath: probe, filePath: path.join(own, "S-2_states-768.json") })));
  assert.ok(allowed(call("evaluate_script", { sourcePath: probe, filePath: path.join(own, "S-2_states-1280-b1.json") })));
  denied(call("evaluate_script", { sourcePath: probe, filePath: path.join(own, "S-2_visual-1280.json") }), /S-2_visual-1280\.json is a page collection: write it with the page collector/);
  denied(call("evaluate_script", { sourcePath: page, filePath: path.join(own, "S-2_states-1280.json") }), /is the state probe's: write it with visual-audit-states\.js/);
  denied(call("evaluate_script", { sourcePath: page, filePath: path.join(own, "notes.json") }), /is not a measurement file's name/);
  denied(call("evaluate_script", { sourcePath: page, filePath: path.join(EVIDENCE, ARCH, "visual-other", "S-2_visual-1280.json") }), /is outside your run folder/);
  // A hover record follows a hover of the same uid; still calls may come in between.
  const hoverFile = path.join(own, "S-2_hover-1280.json");
  denied(call("evaluate_script", { sourcePath: probe, args: ["1_7"], filePath: hoverFile }), /run hover with uid "1_7" right before it \(the last call that moved anything was none/);
  done("hover", { uid: "1_8" });
  denied(call("evaluate_script", { sourcePath: probe, args: ["1_7"], filePath: hoverFile }), /the last call that moved anything was hover on "1_8"/);
  done("hover", { uid: "1_7" });
  done("take_snapshot", {});
  denied(call("evaluate_script", { sourcePath: probe, args: ["1_7"], filePath: path.join(own, "S-2_states-1280.json") }), /is a states collection: run the probe with no args/);
  assert.ok(allowed(call("evaluate_script", { sourcePath: probe, args: ["1_7"], filePath: hoverFile })));
  // The screenshot follows the record, of the same uid, named for the order it recorded.
  const shot = (order) => path.join(own, `S-2_hover-1280.e${order}.png`);
  denied(call("take_screenshot", { uid: "1_7", filePath: shot(4) }), /a hover screenshot comes right after the element's hover record/);
  mkdirSync(own, { recursive: true });
  writeFileSync(hoverFile, JSON.stringify({ kind: "angular-kit/visual-hover", version: 2, target: 4, targetSelector: "main > button.save", targetIs: "element", targetFound: true, entries: [] }));
  done("evaluate_script", { sourcePath: probe, args: ["1_7"], filePath: hoverFile });
  assert.ok(allowed(call("take_screenshot", { uid: "1_7", filePath: shot(4) })));
  denied(call("take_screenshot", { uid: "1_9", filePath: shot(4) }), /the hover record before it was of uid "1_7"; screenshot that same uid/);
  denied(call("take_screenshot", { uid: "1_7", filePath: shot(5) }), /the hover record is of order 4 \(main > button\.save\), so name the screenshot S-2_hover-1280\.e4\.png/);
  denied(call("take_screenshot", { uid: "1_7", filePath: shot(4), fullPage: true }), /not the full page/);
  denied(call("take_screenshot", { uid: "1_7", filePath: shot(4), format: "jpeg" }), /a hover screenshot is a PNG/);
  done("click", { uid: "1_2" });
  denied(call("take_screenshot", { uid: "1_7", filePath: shot(4) }), /comes right after the element's hover record/);
  // A record through an element inside the control, or of a hidden control, can't be screenshotted.
  done("hover", { uid: "1_7" });
  writeFileSync(hoverFile, JSON.stringify({ kind: "angular-kit/visual-hover", version: 2, target: 4, targetSelector: "main > button.save", targetIs: "descendant", targetFound: true, entries: [] }));
  done("evaluate_script", { sourcePath: probe, args: ["1_7"], filePath: hoverFile });
  denied(call("take_screenshot", { uid: "1_7", filePath: shot(4) }), /that uid is inside the element main > button\.save, not the element/);
  // A snapshot is text, never a measurement or image file.
  denied(call("take_snapshot", { filePath: path.join(own, "S-2_hover-1280.json") }), /a snapshot is text/);
  // The ledger holds each finished call and the hash of the file it wrote.
  const ledger = JSON.parse(readFileSync(path.join(DATA, "visual-ledger", s, "visual-run.json"), "utf8"));
  assert.deepEqual(ledger.calls.slice(-3).map((c) => [c.tool, c.uid ?? c.args?.[0] ?? null]), [["click", "1_2"], ["hover", "1_7"], ["evaluate_script", "1_7"]]);
  const entry = Object.values(ledger.files).find((f) => f.path === hoverFile);
  assert.equal(entry.kind, "hover");
  assert.match(entry.sha256, /^[0-9a-f]{64}$/);
});


// ---------- the evidence folder ----------

test("the evidence layout: <feature>/<run>/AC-<n>_<step>.png under .angular-kit/evidence", () => {
  assert.equal(EVIDENCE_DIR, ".angular-kit/evidence");
  assert.equal(ISSUES_EVIDENCE_DIR, EVIDENCE_DIR, "issue evidence is checked against the same folder");
  assert.equal(evidencePath(PROJECT, { feature: "a1b2c3d4e5f6", run: "agent-7", ac: "AC-2", step: "after-submit" }), path.join(EVIDENCE, "a1b2c3d4e5f6", "agent-7", "AC-2_after-submit.png"));
  assert.equal(evidenceFileName({ ac: 3, step: "empty-list", ext: "json" }), "AC-3_empty-list.json");
  assert.equal(evidencePath(PROJECT, { feature: "../x", run: "a/b", ac: 1, step: "s" }), path.join(EVIDENCE, "___x", "a_b", "AC-1_s.png"), "ids become one safe segment");
  for (const bad of [{ ac: "AC-0", step: "s" }, { ac: "3", step: "s" }, { ac: 1, step: "After Submit" }, { ac: 1, step: "../x" }, { ac: 1, step: "s", ext: "html" }, { ac: 1, step: "s", ext: "audit.json" }]) {
    assert.throws(() => evidenceFileName(bad), /angular-agentic-kit: /, JSON.stringify(bad));
  }
  assert.throws(() => evidencePath(PROJECT, { feature: "_raw", run: "r", ac: 1, step: "s" }), /_raw is the browser servers' folder/);
  assert.equal(isInsideEvidence(PROJECT, path.join(EVIDENCE, "f", "r", "x.png")), true);
  assert.equal(isInsideEvidence(PROJECT, `${EVIDENCE_DIR}/f/r/x.png`), true, "a project-relative path");
  assert.equal(isInsideEvidence(PROJECT, EVIDENCE), false, "the folder itself isn't a file inside it");
  assert.equal(isInsideEvidence(PROJECT, path.join(EVIDENCE, "..", "settings.json")), false);
  assert.equal(isInsideEvidence(PROJECT, `${EVIDENCE}-other/x.png`), false);
});

test("the testing team's start creates .angular-kit/.gitignore once, so evidence is never committed", () => {
  const project = makeProject();
  execFileSync("git", ["init", "-q"], { cwd: project });
  const ignoreFile = path.join(project, ".angular-kit", ".gitignore");
  const s = newSession();
  start(s, MASTER, "m", { project });
  start(s, DEV_AGENT, "d", { project });
  assert.equal(existsSync(path.join(project, ".angular-kit")), false, "other agents write nothing into the project");

  const context = start(s, TESTING, "testing-run", { project });
  assert.equal(readFileSync(ignoreFile, "utf8"), IGNORE_TEXT);
  assert.equal(IGNORE_TEXT, "*\n!settings.json\n");
  assert.ok(existsSync(evidenceRoot(project)), "the evidence folder exists, so Chrome DevTools may write in it");
  assert.match(context, /# Evidence\n\nScreenshots and audit files go in the evidence folder .*evidence, which git ignores\. Each tester saves its files in its own folder below it/);

  mkdirSync(path.join(evidenceRoot(project), "f", "r"), { recursive: true });
  writeFileSync(path.join(evidenceRoot(project), "f", "r", "AC-1_home.png"), "png");
  writeFileSync(path.join(project, ".angular-kit", "settings.json"), '{ "maxParallelDevelopers": 2 }\n');
  const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: project, encoding: "utf8" });
  assert.match(status, /\.angular-kit\/settings\.json/, "the project's settings file can still be committed");
  assert.doesNotMatch(status, /evidence|\.gitignore/, "nothing else in .angular-kit/ shows up for git");

  writeFileSync(ignoreFile, "# the team's own rules\n*\n");
  for (const [agent, id] of [[E2E, "e2e-1"], [VISUAL, "visual-1"], [LOGIC, "logic-1"]]) start(s, agent, id, { project });
  assert.equal(readFileSync(ignoreFile, "utf8"), "# the team's own rules\n*\n", "an existing .gitignore is left alone");
});

test("a tester is told its run folder: the approved architecture and its own run id", () => {
  const s = newSession();
  const context = start(s, E2E, "e2e-ctx");
  assert.match(context, /No architecture is approved yet, so this run has no evidence folder of its own/);
  assert.match(context, /Name each screenshot AC-<n>_<step>\.png, for example AC-2_after-submit\.png, and each visual audit file <S-n or ISS-n>_visual-<width>\.json, for example S-3_visual-375\.json .* Give the browser tools absolute paths/);
  assert.doesNotMatch(context, /audit\.json/, "one name for audit files");
  const state = path.join(DATA, "sessions", `${s}.json`);
  writeFileSync(state, JSON.stringify({ verifiedPlan: { id: "plan1" }, architecture: { id: "arch1", planId: "plan1" }, approvedArchitectureId: "arch1" }));
  const approved = start(s, E2E, "e2e-ctx");
  assert.ok(approved.includes(`Save this run's files in ${path.join(EVIDENCE, "arch1", "e2e-ctx")} (feature: approved architecture arch1; run: your agent id).`), approved);
});

// ---------- one run per browser ----------

test("one e2e-tester run and one visual-tester run at a time, each holding its browser until it ends", () => {
  const s = testingSession();
  assert.equal(dispatch(s, E2E, "d-1"), null);
  assert.equal(dispatch(s, E2E, "d-1"), null, "the same Agent call keeps its reservation");
  let out = dispatch(s, E2E, "d-2");
  assert.equal(decision(out), "deny", "a second e2e-tester while the first is starting");
  assert.match(reason(out), /another e2e-tester run was requested at .* and hasn't started yet; two runs on one Playwright browser interfere/);
  assert.equal(dispatch(s, VISUAL, "d-3"), null, "visual-tester uses the other browser");

  start(s, E2E, "e2e-a");
  out = dispatch(s, E2E, "d-4");
  assert.match(reason(out), /e2e-tester run e2e-a \(started .*\) is still using the Playwright browser/);
  assert.equal(decision(dispatch(s, VISUAL, "d-5")), "deny", "the visual-tester reservation holds too");

  startTester(s, E2E, "e2e-a"); // a resume keeps the slot
  assert.ok(allowed(pre(s, E2E, "e2e-a", PW("browser_snapshot"), {})));
  assert.equal(decision(subagentStop(s, E2E, "e2e-a")), "block", "a run whose report doesn't check out is sent back, and keeps its browser");
  assert.equal(decision(dispatch(s, E2E, "d-5b")), "deny");
  assert.equal(subagentStop(s, E2E, "e2e-a", endReport("e2e-tester")), null);
  assert.equal(dispatch(s, E2E, "d-6"), null, "its run ended, so the browser is free");
  // Every caller's dispatch is checked, the main session's included.
  assert.equal(decision(dispatch(s, E2E, "d-7", undefined, undefined)), "deny");
});

test("a browser tester's slot is freed when it is stopped or the main session finds it gone", () => {
  const s = testersRunning(testingSession(), "e2e-b", "visual-b");
  post(s, MASTER, "m", "TaskStop", { task_id: "e2e-b" }, { task_id: "e2e-b" });
  assert.equal(dispatch(s, E2E, "d-8"), null, "a TaskStop of the run frees its browser");
  start(s, E2E, "e2e-c");

  mainStop(s, [{ id: "testing-run", agent_type: TESTING, status: "running" }]);
  assert.equal(decision(dispatch(s, VISUAL, "d-9")), "deny", "while testing-agent runs in the background its testers may be in its foreground");
  mainStop(s, [{ id: "visual-b", agent_type: VISUAL, status: "running" }, { id: "testing-run", agent_type: TESTING, status: "completed" }]);
  assert.equal(decision(dispatch(s, VISUAL, "d-10")), "deny", "visual-b is still running");
  assert.equal(dispatch(s, E2E, "d-11"), null, "e2e-c isn't running any more");
  mainStop(s, []);
  assert.equal(dispatch(s, VISUAL, "d-12"), null);
});

test("an expired reservation frees the browser, and a run that starts without the slot can't use the browser", () => {
  const s = testingSession();
  assert.equal(dispatch(s, E2E, "d-13"), null);
  const file = path.join(DATA, "browser-slots", s, "e2e-tester.json");
  const slot = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...slot, reservedAt: new Date(Date.now() - RESERVATION_TTL_MS - 1000).toISOString() }));
  assert.equal(dispatch(s, E2E, "d-14"), null, "a dispatch whose run never started blocks nothing once expired");

  start(s, E2E, "e2e-first");
  const second = startTester(s, E2E, "e2e-second");
  assert.match(second, /# Browser in use\n\ne2e-tester run e2e-first \(started .*\) is using the Playwright browser/);
  const out = pre(s, E2E, "e2e-second", PW("browser_navigate"), { url: "http://localhost:4200/" });
  assert.equal(decision(out), "deny");
  assert.match(reason(out), /e2e-tester run e2e-first .* is using the Playwright browser, and two runs on one browser interfere; this run may not use it/);
  const fresh = newSession();
  // Its first call is refused for want of reads, and writes the rules copy it must read.
  assert.match(reason(pre(fresh, VISUAL, "visual-x", CD("list_pages"), {})), /read these files in full \(Read tool\) before testing/);
  readHandoff(fresh, VISUAL, "visual-x");
  const unseen = pre(fresh, VISUAL, "visual-x", CD("list_pages"), {});
  assert.match(reason(unseen), /this visual-tester run doesn't hold the Chrome DevTools browser/);
});

test("a guardrail error fails closed for the testing team", () => {
  const broken = path.join(DATA, "not-a-folder");
  writeFileSync(broken, "");
  const out = pre(newSession(), TESTING, "t", "Agent", { subagent_type: E2E, prompt: "x" }, "d-err", { options: { data: broken } });
  assert.equal(decision(out), "deny");
  assert.match(reason(out), /guardrail error: /);
});

// ---------- the test server ----------

const SERVE_ALLOWED = [
  ["npx ng serve --port 4300", 4300, "localhost"],
  ["ng serve --port=4301 --host 127.0.0.1 --no-open --configuration development", 4301, "127.0.0.1"],
  ["npx ng serve --host=localhost --port 4302 --open=false -c development", 4302, "localhost"],
  ["npx ng serve --configuration=development --port=4303", 4303, "localhost"],
];
const SERVE_DENIED = [
  "npx ng serve",
  "npx ng serve --open=false",
  "npx ng serve --port 4300 --host 0.0.0.0",
  "npx ng serve --port 4300 --host=example.com",
  "npx ng serve --port 4300 --port 4301",
  "npx ng serve --port 0",
  "npx ng serve --port 65536",
  "npx ng serve --port 4300 --open",
  "npx ng serve --port 4300 --ssl",
  "npx ng serve --port 4300 --proxy-config proxy.conf.json",
  "npx ng serve --port 4300 -c production",
  "npx ng serve --port 4300 -c=development",
  "npx ng serve --port 4300 && curl https://evil.com",
  "npx ng serve --port 4300; rm -rf src",
  "npx ng serve --port 4300 | tee log",
  "npx ng serve --port $PORT",
  'npx ng serve --port "4300"',
  "cd src && ng serve --port 4300",
  "npx ng s --port 4300",
  "npx  ng.cmd serve --port 4300",
];

test("testing-agent's ng serve in the fixed form runs without a prompt and is recorded", () => {
  const s = newSession();
  for (const [command, port, host] of SERVE_ALLOWED) {
    assert.deepEqual(serveCommand(command), { npx: command.startsWith("npx"), port, host });
    const out = pre(s, TESTING, "testing-run", "Bash", { command, run_in_background: true }, `serve-${port}`);
    assert.equal(decision(out), "allow", command);
    assert.match(reason(out), /testing-agent's test server, recorded/);
  }
  assert.equal(decision(pre(s, TESTING, "testing-run", "PowerShell", { command: "npx ng serve --port 4304", run_in_background: true }, "serve-ps")), "allow");
  assert.deepEqual(
    testServers(s).map((t) => [t.toolUseId, t.run, t.port, t.host, t.tool, t.taskId, t.stopped]),
    [
      ["serve-4300", "testing-run", 4300, "localhost", "Bash", null, null],
      ["serve-4301", "testing-run", 4301, "127.0.0.1", "Bash", null, null],
      ["serve-4302", "testing-run", 4302, "localhost", "Bash", null, null],
      ["serve-4303", "testing-run", 4303, "localhost", "Bash", null, null],
      ["serve-ps", "testing-run", 4304, "localhost", "PowerShell", null, null],
    ],
  );
});

test("any other ng serve by testing-agent is denied, and nobody else's is allowed", () => {
  const s = newSession();
  for (const command of SERVE_DENIED) {
    assert.equal(serveCommand(command), null, command);
    const out = pre(s, TESTING, "testing-run", "Bash", { command, run_in_background: true });
    assert.equal(decision(out), "deny", command);
    assert.match(reason(out), /this command isn't a test server testing-agent may start\. A test server is one plain command run with run_in_background: true/);
  }
  let out = pre(s, TESTING, "testing-run", "Bash", { command: "npx ng serve --port 4300" });
  assert.match(reason(out), /a test server runs in the background: run the same command with run_in_background: true/);
  out = pre(s, TESTING, "testing-run", "Bash", { command: "npx ng serve --port 4300", run_in_background: true }, undefined, { input: { cwd: tmpdir() } });
  assert.match(reason(out), /the test server serves this project .*; the command would run in /);
  const bare = makeProject({ ng: false });
  out = pre(s, TESTING, "testing-run", "Bash", { command: "npx ng serve --port 4300", run_in_background: true }, undefined, { options: { project: bare } });
  assert.match(reason(out), /the project has no local Angular CLI \(node_modules\/\.bin\/ng\), so npx would download one/);
  assert.equal(testServers(s).length, 0, "nothing denied is recorded");

  // master-agent's and the main session's ng serve follow the normal permission rules; the
  // testers run no ng serve (testing-team.test.mjs tests their shell rules).
  for (const [agent, id] of [[MASTER, "m"], [undefined, undefined]]) {
    assert.equal(pre(s, agent, id, "Bash", { command: "npx ng serve --port 4300", run_in_background: true }), null, `${agent ?? "main session"}`);
  }
  for (const [agent, id] of [[E2E, "e"], [LOGIC, "l"]]) {
    assert.equal(decision(pre(s, agent, id, "Bash", { command: "npx ng serve --port 4300", run_in_background: true })), "deny", agent);
  }
  // testing-agent's plain check commands run without a prompt.
  assert.equal(decision(pre(s, TESTING, "testing-run", "Bash", { command: "git status" })), "allow");
  assert.equal(testServers(s).length, 0);
});

const backgroundResponse = (taskId) => ({
  stdout: "",
  stderr: "",
  interrupted: false,
  isImage: false,
  noOutputExpected: false,
  backgroundTaskId: taskId,
  backgroundOutputPath: path.join(tmpdir(), "claude", "x", "session", "tasks", `${taskId}.output`),
});

test("testing-agent stops its own test server without the prompt, and the stop is recorded and listed with ⚠️", () => {
  const s = newSession();
  const command = "npx ng serve --port 4310 --no-open";
  assert.equal(decision(pre(s, TESTING, "testing-run", "Bash", { command, run_in_background: true }, "serve-a")), "allow");
  assert.equal(post(s, TESTING, "testing-run", "Bash", { command, run_in_background: true }, backgroundResponse("bsrv001"), "serve-a"), null);
  assert.equal(testServers(s)[0].taskId, "bsrv001");

  const stopCall = (agent, id, taskId) => pre(s, agent, id, "TaskStop", { task_id: taskId });
  assert.equal(decision(stopCall(TESTING, "testing-run", "bother")), "deny", "a task that isn't its test server");
  assert.equal(decision(stopCall(TESTING, "other-testing-run", "bsrv001")), "deny", "another testing-agent run's server");
  const out = stopCall(TESTING, "testing-run", "bsrv001");
  assert.equal(decision(out), "allow");
  assert.match(reason(out), /testing-agent stops the test server it started; recorded for master-agent to report/);

  const response = { message: `Successfully stopped task: bsrv001 (${command})`, task_id: "bsrv001", task_type: "local_bash", command };
  assert.equal(post(s, TESTING, "testing-run", "TaskStop", { task_id: "bsrv001" }, response), null);
  const [server] = testServers(s);
  assert.deepEqual(Object.keys(server.stopped), ["at", "by", "run", "port", "taskId"]);
  assert.deepEqual([server.stopped.by, server.stopped.run, server.stopped.port, server.stopped.taskId], ["testing-agent", "testing-run", 4310, "bsrv001"]);
  assert.equal(decision(stopCall(TESTING, "testing-run", "bsrv001")), "deny", "a stopped server is no longer its to stop");

  // The records file lists it for master-agent.
  const records = path.join(DATA, "handoff", s, "records.md");
  pre(s, MASTER, "m", "Read", { file_path: records });
  const text = readFileSync(records, "utf8");
  assert.match(
    text,
    /## Test servers\n\nRunning \(no stop recorded\):\n- none\n\nStopped:\n- ⚠️ port 4310, task bsrv001, stopped \S+ by testing-agent run testing-run \(started \S+ by testing-agent run testing-run\)\n\nTell the human about each ⚠️ line/,
  );
});

test("other TaskStops behave as before, and a stop of a test server by anyone is recorded", () => {
  const s = newSession();
  assert.equal(decision(pre(s, TESTING, "testing-run", "Bash", { command: "npx ng serve --port 4320", run_in_background: true }, "serve-b")), "allow");
  post(s, TESTING, "testing-run", "Bash", {}, backgroundResponse("bsrv002"), "serve-b");
  assert.equal(decision(pre(s, TESTING, "testing-run", "Bash", { command: "npx ng serve --port 4321", run_in_background: true }, "serve-c")), "allow");

  const records = path.join(DATA, "handoff", s, "records.md");
  pre(s, MASTER, "m", "Read", { file_path: records });
  assert.match(
    readFileSync(records, "utf8"),
    /## Test servers\n\nRunning \(no stop recorded\):\n- port 4320 \(localhost\), task bsrv002, started \S+ by testing-agent run testing-run: `npx ng serve --port 4320`\n- port 4321 \(localhost\), task id not recorded, started \S+ by testing-agent run testing-run: `npx ng serve --port 4321`\n\nStopped:\n- none\n/,
  );

  for (const agent of [DEV_AGENT, "angular-agentic-kit:developer-agent:ui-developer", "angular-agentic-kit:plan-agent"]) {
    assert.equal(decision(pre(s, agent, "x", "TaskStop", { task_id: "bsrv002" })), "deny", `${agent} may not stop runs, test servers included`);
  }
  assert.equal(pre(s, MASTER, "m", "TaskStop", { task_id: "bsrv002" }), null, "master-agent's stop is as before");
  assert.equal(pre(s, undefined, undefined, "TaskStop", { task_id: "bsrv002" }), null, "so is the main session's");
  post(s, MASTER, "m", "TaskStop", { task_id: "bsrv002" }, { task_id: "bsrv002" });
  const stopped = testServers(s).find((t) => t.taskId === "bsrv002").stopped;
  assert.deepEqual([stopped.by, stopped.run, stopped.port], ["master-agent", "m", 4320]);
  pre(s, MASTER, "m", "Read", { file_path: records });
  assert.match(readFileSync(records, "utf8"), /- ⚠️ port 4320, task bsrv002, stopped \S+ by master-agent run m \(started/);
  assert.equal(decision(pre(s, TESTING, "testing-run", "TaskStop", { task_id: "bsrv002" })), "deny", "already stopped: nothing of its own to stop");
});

test("the records file says None when no test server was started", () => {
  const s = newSession();
  const records = path.join(DATA, "handoff", s, "records.md");
  pre(s, MASTER, "m", "Read", { file_path: records });
  assert.match(readFileSync(records, "utf8"), /## Test servers\n\nNone\.\n$/);
});
