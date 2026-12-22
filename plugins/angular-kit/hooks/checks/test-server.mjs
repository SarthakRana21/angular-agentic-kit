// testing-agent's test server: the app under test, started with `ng serve` in the
// background and stopped when testing is done (lib/test-servers.mjs keeps the records).
//
// PreToolUse of Bash or PowerShell by testing-agent: an `ng serve` in the fixed form of
// lib/check-commands.mjs serveCommand, run in the background inside the project (and, with
// npx, with the project's own ng) is let through without a prompt, last, and recorded.
// Any other command naming `ng serve` is denied, so the app is never served another way
// (another host, chained commands, a foreground server that never returns).
// PostToolUse of that call: the background task's id, from tool_response.backgroundTaskId.
// PreToolUse of TaskStop: testing-agent stopping a test server it started (same run) is let
// through without the human's prompt; every other TaskStop is left to checks/runs.mjs.
// PostToolUse of TaskStop: a stop of any test server on record is recorded, so master-agent
// shows it to the human with a ⚠️ line.

import path from "node:path";
import { mentionsServe, serveCommand } from "../../lib/check-commands.mjs";
import { isInsidePath } from "../../lib/paths.mjs";
import { recordTestServer, recordTestServerStop, recordTestServerTask, runningTestServer, testServerByCall } from "../../lib/test-servers.mjs";
import { SHELL_TOOLS, TESTING_AGENT } from "./constants.mjs";
import { deny } from "./output.mjs";
import { npxRunsLocal } from "./shell.mjs";
import { projectRoot } from "./util.mjs";

const SERVE_FORMS =
  "one plain command run with run_in_background: true, inside the project: `npx ng serve` or `ng serve` with `--port <n>` (required), " +
  "optionally `--host localhost` or `--host 127.0.0.1`, `--no-open` or `--open=false`, and `--configuration development` or `-c development`; " +
  "each flag at most once, nothing chained.";

const cwdInProject = (input) => isInsidePath(projectRoot(input), path.resolve(input.cwd || projectRoot(input)));

// The test server a testing-agent shell call starts, { npx, port, host }, or null.
function serveCall(ctx) {
  const { input, agent } = ctx;
  if (agent !== TESTING_AGENT || !SHELL_TOOLS.has(input.tool_name)) return null;
  return serveCommand(input.tool_input?.command);
}

// Why this testing-agent `ng serve` can't run without a prompt, or null when it can.
function serveProblem(ctx, serve) {
  const { input } = ctx;
  if (!serve) return `this command isn't a test server testing-agent may start. A test server is ${SERVE_FORMS}`;
  if (input.tool_input?.run_in_background !== true) return "a test server runs in the background: run the same command with run_in_background: true";
  if (!cwdInProject(input)) return `the test server serves this project (${projectRoot(input)}); the command would run in ${input.cwd}`;
  if (serve.npx && !npxRunsLocal(input, "ng")) {
    return "the project has no local Angular CLI (node_modules/.bin/ng), so npx would download one; install the project's dependencies first";
  }
  return null;
}

// PreToolUse, with the other agent checks: a testing-agent command naming `ng serve` must be
// a test server in the fixed form.
export function checkServeCommand(ctx) {
  const { input, agent } = ctx;
  if (agent !== TESTING_AGENT || !SHELL_TOOLS.has(input.tool_name) || !mentionsServe(input.tool_input?.command)) return;
  const problem = serveProblem(ctx, serveCall(ctx));
  if (problem) deny(`testing-agent may not run "${String(input.tool_input?.command ?? "")}": ${problem}`);
}

// PreToolUse, last: an allowed test server start is recorded, then let through.
export function isAllowedServe(ctx) {
  const serve = serveCall(ctx);
  if (!serve || serveProblem(ctx, serve)) return false;
  const { input } = ctx;
  if (!input.tool_use_id) return false;
  recordTestServer(input.session_id, {
    toolUseId: input.tool_use_id,
    run: input.agent_id ?? null,
    agent: TESTING_AGENT,
    tool: input.tool_name,
    command: String(input.tool_input.command).trim(),
    port: serve.port,
    host: serve.host,
  });
  return true;
}

// PostToolUse of Bash or PowerShell: a recorded test server's background task id. A call
// run in the background returns at once, with tool_response.backgroundTaskId (and
// backgroundOutputPath) set.
export function onServeStarted(ctx) {
  const { input } = ctx;
  if (!SHELL_TOOLS.has(input.tool_name) || !input.tool_use_id || !testServerByCall(input.session_id, input.tool_use_id)) return;
  const taskId = input.tool_response?.backgroundTaskId;
  if (typeof taskId === "string" && taskId !== "") recordTestServerTask(input.session_id, input.tool_use_id, taskId);
}

// PreToolUse of TaskStop, last: testing-agent stopping the test server this run started.
export function isAllowedServerStop(ctx) {
  const { input, agent } = ctx;
  if (agent !== TESTING_AGENT || input.tool_name !== "TaskStop" || !input.agent_id) return false;
  const server = runningTestServer(input.session_id, String(input.tool_input?.task_id ?? ""));
  return Boolean(server) && server.run === String(input.agent_id);
}

// PostToolUse of TaskStop, which only follows a successful stop: records the stop of a test
// server on record, whoever stopped it.
export function onServerStopped(ctx) {
  const { input, agent } = ctx;
  const id = String(input.tool_input?.task_id ?? "");
  const stoppedId = input.tool_response?.task_id;
  if (!id || (stoppedId !== undefined && String(stoppedId) !== id)) return;
  recordTestServerStop(input.session_id, id, { by: agent || "main session", run: input.agent_id ?? null });
}
