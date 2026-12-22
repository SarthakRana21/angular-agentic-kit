// The plugin's two browser servers (.mcp.json): Playwright MCP for e2e-tester and Chrome
// DevTools MCP for visual-tester. PreToolUse of their tools, for every caller:
//   - Each server belongs to one tester. The other angular-agentic-kit agents, the other tester
//     included, may not use it; the main session and agents outside the plugin may, when
//     the user lets them. The tester's run must hold its server's slot (below).
//   - A tester uses only its server's allow list below: navigating, reading the page,
//     the page interactions a test needs, screenshots, console and network lists and
//     evaluating JavaScript in the page. Nothing that runs code in the server process,
//     uploads or drops local files, installs, records, traces or changes cookies and storage.
//   - Every URL argument is http(s) on localhost, 127.0.0.1 or [::1], any port, written
//     plainly (urlProblem). The servers' own origin flags don't stop redirects, so they
//     aren't relied on.
//   - Every file the call writes is an absolute path inside the project's evidence folder
//     (lib/evidence.mjs), and a script file it reads is inside the evidence folder or the
//     plugin's own folder.
//   - visual-tester's measurements can only come from the plugin (visualCallProblems):
//     evaluate_script runs only the page collector or the state probe, from the exact copies
//     in its own run folder (no inline function: one could change the page it measures or
//     write a made-up file), and writes only its run folder's measurement files, each named
//     for the script that made it (<id>_visual-<width>.json by the collector,
//     <id>_states-<width>[-b<k>].json and <id>_hover-<width>[-<n>].json by the probe). A hover
//     record (the probe with one uid) must follow a hover of that same uid, and a hover
//     screenshot (<hover file>.e<order>.png, take_screenshot with that uid) must follow that
//     record, with only take_snapshot and list calls (which move nothing) in between, and
//     name the order the record wrote. Every call and the hash of every file it wrote are
//     kept in the run's ledger at PostToolUse (onBrowserToolDone, lib/visual-ledger.mjs),
//     which the report check uses to accept only files the plugin produced, unchanged.
// The tool and parameter names are those of the pinned versions' tools/list
// (@playwright/mcp 0.0.87, chrome-devtools-mcp 1.16.0, started with the .mcp.json flags).
//
// Dispatch (checks/testing.mjs checkTesterDispatch): one run per browser server at a time
// (lib/browser-slots.mjs). The slot is freed at the run's SubagentStop (checks/testing.mjs
// onTesterStop), at a TaskStop of it and at the main session's Stop (checks/runs.mjs).
// A call that passes every rule here is allowed without a prompt, last (checks/testing.mjs
// isAllowedBrowserCall), so a tester in the background never waits on one.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BROWSER_TESTERS, browserSlotHolder, claimBrowserSlot, reserveBrowserSlot } from "../../lib/browser-slots.mjs";
import { EVIDENCE_DIR, evidenceRoot, evidenceRunDir, isInsideEvidence } from "../../lib/evidence.mjs";
import { comparablePath, isInsidePath } from "../../lib/paths.mjs";
import { currentTestingRun } from "../../lib/testing.mjs";
import { HOVER_SHOT } from "../../lib/visual-audit.mjs";
import { recordVisualCall, visualCalls } from "../../lib/visual-ledger.mjs";
import { loadState } from "../../lib/workflow-state.mjs";
import { ANGULAR_KIT_AGENTS } from "./constants.mjs";
import { deny } from "./output.mjs";
import { projectRoot, shortId } from "./util.mjs";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// Per tool: urls, parameters holding a URL the browser loads; files, parameters naming a
// file the server writes; sources, parameters naming a file the server reads.
const NONE = {};
export const BROWSER_SERVERS = {
  playwright: {
    label: "Playwright",
    owner: "e2e-tester",
    tools: {
      browser_navigate: { urls: ["url"] },
      browser_navigate_back: NONE,
      browser_tabs: { urls: ["url"] },
      browser_snapshot: { files: ["filename"] },
      browser_click: NONE,
      browser_type: NONE,
      browser_fill_form: NONE,
      browser_select_option: NONE,
      browser_press_key: NONE,
      browser_hover: NONE,
      browser_wait_for: NONE,
      browser_handle_dialog: NONE,
      browser_resize: NONE,
      browser_take_screenshot: { files: ["filename"] },
      browser_console_messages: { files: ["filename"] },
      browser_network_requests: { files: ["filename"] },
      browser_evaluate: { files: ["filename"] },
      browser_close: NONE,
    },
  },
  "chrome-devtools": {
    label: "Chrome DevTools",
    owner: "visual-tester",
    tools: {
      list_pages: NONE,
      select_page: NONE,
      new_page: { urls: ["url"] },
      navigate_page: { urls: ["url"] },
      close_page: NONE,
      resize_page: NONE,
      emulate: NONE,
      take_snapshot: { files: ["filePath"] },
      click: NONE,
      hover: NONE,
      fill: NONE,
      fill_form: NONE,
      type_text: NONE,
      press_key: NONE,
      wait_for: NONE,
      handle_dialog: NONE,
      take_screenshot: { files: ["filePath"] },
      list_console_messages: NONE,
      list_network_requests: NONE,
      evaluate_script: { files: ["filePath"], sources: ["sourcePath"] },
    },
  },
};

// mcp__plugin_angular-agentic-kit_playwright__browser_navigate -> { server: "playwright", tool: "browser_navigate" }
const BROWSER_TOOL = /^mcp__plugin_angular-agentic-kit_(playwright|chrome-devtools)__(.+)$/;
export function browserTool(toolName) {
  const match = BROWSER_TOOL.exec(String(toolName ?? ""));
  return match ? { server: match[1], tool: match[2] } : null;
}

// A URL as the browser testers may load it: http or https, the host exactly localhost,
// 127.0.0.1 or [::1], an optional port, then nothing but a path, query or fragment. The text
// must say this plainly, so encodings and spellings a parser would turn into a loopback
// address (0x7f000001, 127.1, [0:0::1], localhost.) are refused as well as other hosts,
// user info (http://localhost@evil.com), lookalike hosts (http://localhost.evil.com) and
// other schemes (file:, data:, javascript:). Returns a problem, or null.
const LOCAL_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(?=[/?#]|$)/i;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
export function urlProblem(value) {
  if (typeof value !== "string" || value === "") return "is not a URL";
  if (/[\s\\\u0000-\u001f\u007f]/.test(value)) return "contains whitespace, a control character or a backslash";
  const match = LOCAL_URL.exec(value);
  if (!match) return "is not an http(s) URL on localhost, 127.0.0.1 or [::1]";
  if (match[1] !== undefined && !(Number(match[1]) >= 1 && Number(match[1]) <= 65535)) return "has a port outside 1-65535";
  let url;
  try {
    url = new URL(value);
  } catch {
    return "is not a valid URL";
  }
  if (!["http:", "https:"].includes(url.protocol) || !LOCAL_HOSTS.has(url.hostname) || url.username || url.password) {
    return "is not an http(s) URL on localhost, 127.0.0.1 or [::1]";
  }
  return null;
}

// A file the server writes: an absolute path inside the evidence folder. A relative one is
// resolved by the server against its own working folder or workspace root, which the
// guardrail can't see, so it is refused. Returns a problem, or null.
function outputProblem(root, value) {
  if (typeof value !== "string" || value === "") return "is not a file path";
  if (!path.isAbsolute(value)) return `is relative; give an absolute path inside ${evidenceRoot(root)}`;
  if (!isInsideEvidence(root, value)) return `is outside the evidence folder ${evidenceRoot(root)}`;
  return null;
}

// A script file the server reads: an absolute local path inside the evidence folder or the
// plugin's own folder, not a URL (chrome-devtools-mcp fetches an http(s) sourcePath).
function sourceProblem(root, value) {
  if (typeof value !== "string" || value === "") return "is not a file path";
  if (!path.isAbsolute(value)) return `is not an absolute local path inside ${evidenceRoot(root)} or ${PLUGIN_ROOT}`;
  if (!isInsideEvidence(root, value) && !isInsidePath(PLUGIN_ROOT, value)) return `is outside ${evidenceRoot(root)} and ${PLUGIN_ROOT}`;
  return null;
}

const allowList = (server) => Object.keys(BROWSER_SERVERS[server].tools).join(", ");

// ---------- visual-tester's measurements ----------

const VISUAL = "visual-tester";
const SCRIPTS = {
  collector: { name: "visual-audit-page.js", source: path.join(PLUGIN_ROOT, "lib", "visual-audit-page.js") },
  states: { name: "visual-audit-states.js", source: path.join(PLUGIN_ROOT, "lib", "visual-audit-states.js") },
};
// The measurement files, by name: which script writes each.
const AUDIT_FILE = /_visual-\d+\.json$/i;
const STATES_FILE = /_states-\d+(?:-b\d+)?\.json$/i;
const HOVER_FILE = /_hover-\d+(?:-\d+)?\.json$/i;
// Calls that neither move the pointer nor scroll, so a hover stays where it was.
const STILL = new Set(["take_snapshot", "list_pages", "list_console_messages", "list_network_requests"]);

// visual-tester's run folder, from the current testing-agent run; null without one.
function visualRunDir(input) {
  const run = currentTestingRun(loadState(input.session_id));
  return run ? evidenceRunDir(projectRoot(input), run.architectureId, String(input.agent_id || "main")) : null;
}
const samePath = (a, b) => comparablePath(a) === comparablePath(b);
const scriptOf = (runDir, sourcePath) => Object.keys(SCRIPTS).find((key) => runDir && samePath(sourcePath, path.join(runDir, SCRIPTS[key].name))) || null;
// The last call that may have moved the pointer or the page, with the still calls after it skipped.
const lastMove = (calls) => [...calls].reverse().find((c) => !STILL.has(c.tool) && !(c.tool === "take_screenshot" && !c.uid)) || null;
const shown = (value) => JSON.stringify(value);

// What is wrong with one of visual-tester's Chrome DevTools calls, as a list.
function visualCallProblems(input, tool, args) {
  const problems = [];
  const runDir = visualRunDir(input);
  const runId = String(input.agent_id || "main");
  const filePath = typeof args.filePath === "string" ? args.filePath : null;
  if (filePath && !runDir) problems.push("no testing-agent run is on record, so this run has no evidence folder to write to");
  if (filePath && runDir && !isInsidePath(runDir, filePath)) problems.push(`filePath ${shown(filePath)} is outside your run folder ${runDir}`);
  if (tool === "evaluate_script") {
    if (args.function !== undefined) {
      problems.push(
        "evaluate_script runs only the plugin's two scripts, by sourcePath (the page collector and the state probe copied into your run folder); " +
          "an inline function could change the page you measure or write a made-up measurement",
      );
      return problems;
    }
    const script = typeof args.sourcePath === "string" ? scriptOf(runDir, args.sourcePath) : null;
    if (!script) {
      problems.push(`sourcePath must be ${runDir ? Object.values(SCRIPTS).map((s) => path.join(runDir, s.name)).join(" or ") : "a script copy in your run folder"} (got ${shown(args.sourcePath)})`);
      return problems;
    }
    let same = false;
    try {
      same = readFileSync(args.sourcePath, "utf8") === readFileSync(SCRIPTS[script].source, "utf8");
    } catch {
      same = false;
    }
    if (!same) problems.push(`${args.sourcePath} is not an exact copy of the plugin's lib/${SCRIPTS[script].name}; report BLOCKED, so testing-agent starts a new run that gets fresh copies`);
    const uids = Array.isArray(args.args) ? args.args : [];
    if (filePath) {
      const name = path.basename(filePath);
      const kind = AUDIT_FILE.test(name) ? "collector" : STATES_FILE.test(name) ? "states" : HOVER_FILE.test(name) ? "hover" : null;
      if (!kind) problems.push(`filePath ${shown(name)} is not a measurement file's name: <id>_visual-<width>.json (the collector), <id>_states-<width>.json (the probe, no args) or <id>_hover-<width>.json (the probe, one uid)`);
      else if (kind === "collector" && script !== "collector") problems.push(`${name} is a page collection: write it with the page collector (${SCRIPTS.collector.name})`);
      else if (kind !== "collector" && script !== "states") problems.push(`${name} is the state probe's: write it with ${SCRIPTS.states.name}`);
      else if (kind === "states" && uids.length) problems.push(`${name} is a states collection: run the probe with no args`);
      else if (kind === "hover" && uids.length !== 1) problems.push(`${name} is a hover store: run the probe with exactly one uid in args, the element you just hovered`);
    }
    if (script === "states" && uids.length) {
      if (uids.length !== 1) problems.push("the state probe takes no args (the states collection) or one uid (a hover record)");
      if (!filePath || !HOVER_FILE.test(path.basename(filePath))) problems.push("save every hover record to the hover file of this width: filePath <your run folder>/<id>_hover-<width>.json");
      const last = lastMove(visualCalls(input.session_id, runId));
      if (!last || last.tool !== "hover" || last.uid !== uids[0]) {
        problems.push(
          `a hover record measures the element the pointer is on: run hover with uid ${shown(uids[0])} right before it ` +
            `(the last call that moved anything was ${last ? `${last.tool}${last.uid ? ` on ${shown(last.uid)}` : ""}` : "none"}; take_snapshot and list calls may come in between)`,
        );
      }
    }
  }
  if (tool === "take_screenshot" && filePath && HOVER_SHOT.test(path.basename(filePath))) {
    const order = Number(HOVER_SHOT.exec(path.basename(filePath))[1]);
    const hoverFile = filePath.replace(HOVER_SHOT, ".json");
    if (typeof args.uid !== "string" || !args.uid) problems.push("a hover screenshot is of the element alone: give the uid you hovered and recorded");
    if (args.fullPage) problems.push("a hover screenshot is of the element alone, not the full page");
    if (args.format !== undefined && args.format !== "png") problems.push("a hover screenshot is a PNG (format png)");
    const last = lastMove(visualCalls(input.session_id, runId));
    const recordCall = last && last.tool === "evaluate_script" && last.script === "states" && Array.isArray(last.args) && last.args.length === 1 ? last : null;
    if (!recordCall) {
      problems.push("a hover screenshot comes right after the element's hover record (hover, then evaluate_script with the state probe and its uid, then this screenshot; take_snapshot and list calls may come in between)");
    } else {
      if (recordCall.args[0] !== args.uid) problems.push(`the hover record before it was of uid ${shown(recordCall.args[0])}; screenshot that same uid`);
      if (!samePath(recordCall.filePath || "", hoverFile)) problems.push(`the hover record before it went to ${shown(recordCall.filePath)}; this screenshot's name must be that file's name with .json replaced by .e<order>.png`);
      let store = null;
      try {
        store = existsSync(hoverFile) ? JSON.parse(readFileSync(hoverFile, "utf8")) : null;
      } catch {
        store = null;
      }
      if (!store || !store.targetFound) problems.push(`${path.basename(hoverFile)} holds no record of the element: the probe didn't find an interactive element at that uid`);
      else if (store.target !== order) problems.push(`the hover record is of order ${store.target} (${store.targetSelector}), so name the screenshot ${path.basename(hoverFile).replace(/\.json$/i, "")}.e${store.target}.png`);
      else if (store.targetIs === "descendant") problems.push(`that uid is inside the element ${store.targetSelector}, not the element: hover, record and screenshot the element's own uid (or its stand-in's)`);
      else if (store.targetIs === "hidden") problems.push(`that uid is a hidden control: hover, record and screenshot its stand-in (the states file's proxy) instead`);
    }
  }
  if (tool === "take_snapshot" && filePath && /\.(json|m?js|png|jpe?g|webp)$/i.test(filePath)) {
    problems.push("a snapshot is text: save it as .txt or .md, not as a measurement, script or image file");
  }
  return problems;
}

// PostToolUse of visual-tester's Chrome DevTools calls: the call, and the hash of the file it
// wrote, go into its run's ledger (lib/visual-ledger.mjs).
export function onBrowserToolDone(ctx) {
  const { input, agent } = ctx;
  const found = browserTool(input.tool_name);
  if (!found || agent !== VISUAL || BROWSER_SERVERS[found.server].owner !== VISUAL) return;
  const args = input.tool_input ?? {};
  const runDir = visualRunDir(input);
  const runId = String(input.agent_id || "main");
  const script = found.tool === "evaluate_script" && typeof args.sourcePath === "string" ? scriptOf(runDir, args.sourcePath) : null;
  const call = {
    tool: found.tool,
    uid: typeof args.uid === "string" ? args.uid : null,
    filePath: typeof args.filePath === "string" ? args.filePath : null,
    sourcePath: typeof args.sourcePath === "string" ? args.sourcePath : null,
    args: Array.isArray(args.args) ? args.args.map(String) : null,
    script,
  };
  let written = null;
  if (call.filePath && runDir && isInsidePath(runDir, call.filePath)) {
    const name = path.basename(call.filePath);
    if (found.tool === "evaluate_script" && script) {
      const kind = AUDIT_FILE.test(name) ? "audit" : STATES_FILE.test(name) ? "states" : HOVER_FILE.test(name) ? "hover" : null;
      if (kind) written = { path: call.filePath, kind };
    } else if (found.tool === "take_screenshot") {
      // chrome-devtools-mcp gives the file the format's extension (McpContext ensureExtension).
      const extension = args.format === "jpeg" ? ".jpeg" : args.format === "webp" ? ".webp" : ".png";
      const actual = call.filePath.slice(0, call.filePath.length - path.extname(call.filePath).length) + extension;
      written = { path: actual, kind: HOVER_SHOT.test(path.basename(actual)) ? "shot" : "screenshot" };
    }
  }
  recordVisualCall(input.session_id, runId, call, written);
}

export function checkBrowserTool(ctx) {
  const { input, agent } = ctx;
  const found = browserTool(input.tool_name);
  if (!found) return;
  const server = BROWSER_SERVERS[found.server];
  const caller = agent || "the main session";
  if (ANGULAR_KIT_AGENTS.has(agent) && agent !== server.owner) {
    deny(`the ${server.label} browser belongs to ${server.owner}; ${caller} may not use it (blocked ${found.tool}).`);
  }
  const rules = Object.hasOwn(server.tools, found.tool) ? server.tools[found.tool] : null;
  if (agent === server.owner && !rules) {
    deny(`${agent} may only use these ${server.label} tools: ${allowList(found.server)}; blocked ${found.tool}.`);
  }
  if (agent === server.owner) {
    const holder = browserSlotHolder(input.session_id, agent);
    if (holder?.agentId !== String(input.agent_id ?? "")) {
      deny(
        holder
          ? `${agent} run ${holder.agentId} (started ${holder.startedAt}) is using the ${server.label} browser, and two runs on one browser interfere; this run may not use it. Report that the browser was in use.`
          : `this ${agent} run doesn't hold the ${server.label} browser: it wasn't started through a dispatch the guardrail let through, or its slot was freed. Report that, so testing-agent can start a new run.`,
      );
    }
  }
  if (!rules) return;
  const args = input.tool_input ?? {};
  const root = projectRoot(input);
  const problems = [];
  for (const name of rules.urls ?? []) {
    if (args[name] === undefined) continue;
    const problem = urlProblem(args[name]);
    if (problem) problems.push(`${name} ${JSON.stringify(args[name])} ${problem}`);
  }
  for (const name of rules.files ?? []) {
    if (args[name] === undefined) continue;
    const problem = outputProblem(root, args[name]);
    if (problem) problems.push(`${name} ${JSON.stringify(args[name])} ${problem}`);
  }
  for (const name of rules.sources ?? []) {
    if (args[name] === undefined) continue;
    const problem = sourceProblem(root, args[name]);
    if (problem) problems.push(`${name} ${JSON.stringify(args[name])} ${problem}`);
  }
  if (problems.length > 0) {
    deny(
      `${caller} may not call ${found.tool} this way: ${problems.join("; ")}. ` +
        `The test browsers load only the app under test (http or https on localhost, 127.0.0.1 or [::1], any port) ` +
        `and write files only inside ${EVIDENCE_DIR}/, given as absolute paths.`,
    );
  }
  if (agent === VISUAL && server.owner === VISUAL) {
    const own = visualCallProblems(input, found.tool, args);
    if (own.length > 0) deny(`visual-tester may not call ${found.tool} this way: ${own.join("; ")}.`);
  }
}

// PreToolUse of an Agent call starting e2e-tester or visual-tester, after every other
// dispatch check: reserves the role's browser slot, or denies while another run holds it.
export function checkBrowserTesterDispatch(ctx, target) {
  const { input } = ctx;
  const args = input.tool_input ?? {};
  const slot = reserveBrowserSlot(input.session_id, target, input.tool_use_id || shortId(JSON.stringify(args)));
  if (slot.ok) return;
  const { holder } = slot;
  const label = BROWSER_SERVERS[BROWSER_TESTERS[target]].label;
  deny(
    holder.agentId
      ? `${target} run ${holder.agentId} (started ${holder.startedAt}) is still using the ${label} browser, and two runs on one browser interfere. ` +
          `Start the next ${target} run after that one has finished or was stopped.`
      : `another ${target} run was requested at ${holder.reservedAt} and hasn't started yet; two runs on one ${label} browser interfere. ` +
          `Start ${target} runs one at a time, after the previous one has finished.`,
  );
}

// SubagentStart of a browser tester: the run takes its role's slot.
export function onBrowserTesterStart(input, role) {
  if (!input.agent_id) return null;
  const claim = claimBrowserSlot(input.session_id, role, input.agent_id);
  if (claim.ok) return null;
  return (
    `# Browser in use\n\n${role} run ${claim.holder.agentId} (started ${claim.holder.startedAt}) is using the ` +
    `${BROWSER_SERVERS[BROWSER_TESTERS[role]].label} browser. Two runs on one browser interfere, so use no browser tool; ` +
    "report that the browser was in use, so testing-agent can start you again once that run has finished."
  );
}
