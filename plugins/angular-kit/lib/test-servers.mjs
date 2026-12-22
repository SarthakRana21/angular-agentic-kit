// Test servers: the `ng serve` dev servers testing-agent starts in the background for the
// browser testers, and stops when testing is done. The guardrail lets an `ng serve` in its
// fixed form through without a prompt (lib/check-commands.mjs serveCommand) and records it
// here; it lets testing-agent stop a server it started without the human's prompt, and
// records each stop so master-agent can tell the human (lib/records.mjs ## Test servers).
//
// test-servers/<session>/<tool_use_id>.json
//   { toolUseId, run, agent, tool, command, port, host, at,       recorded at PreToolUse of the
//                                                                  Bash or PowerShell call
//     taskId, taskAt,                                              from its PostToolUse: the
//                                                                  background task's id
//     stopped: { at, by, run, port, taskId } | null }              from the PostToolUse of the
//                                                                  TaskStop that stopped it
//
// Each server has its own file, and its events (the call, its result, its stop) come one
// after another, so no two processes write one file at once.

import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { dataDir } from "./npm-install.mjs";
import { writeWhole } from "./write-whole.mjs";

const safeName = (value) => String(value || "unknown").replace(/[^\w-]/g, "_");
const serversDir = (sessionId) => path.join(dataDir(), "test-servers", safeName(sessionId));
const serverFile = (sessionId, toolUseId) => path.join(serversDir(sessionId), `${safeName(toolUseId)}.json`);

function readServer(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeServer(sessionId, server) {
  mkdirSync(serversDir(sessionId), { recursive: true });
  writeWhole(serverFile(sessionId, server.toolUseId), JSON.stringify(server, null, 2));
}

// Every test server on record, oldest first. Creates no folder.
export function testServers(sessionId) {
  const dir = serversDir(sessionId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^[\w-]+\.json$/.test(name))
    .map((name) => readServer(path.join(dir, name)))
    .filter(Boolean)
    .sort((a, b) => a.at.localeCompare(b.at));
}

// PreToolUse of an allowed `ng serve`: { toolUseId, run, agent, tool, command, port, host }.
export function recordTestServer(sessionId, entry) {
  writeServer(sessionId, { ...entry, toolUseId: String(entry.toolUseId), at: new Date().toISOString(), taskId: null, taskAt: null, stopped: null });
}

export const testServerByCall = (sessionId, toolUseId) => readServer(serverFile(sessionId, toolUseId));

// PostToolUse of the `ng serve` call: the background task it became. Returns the record, or
// null when the call isn't a test server on record.
export function recordTestServerTask(sessionId, toolUseId, taskId) {
  const server = testServerByCall(sessionId, toolUseId);
  if (!server) return null;
  const updated = { ...server, taskId: String(taskId), taskAt: new Date().toISOString() };
  writeServer(sessionId, updated);
  return updated;
}

// The test server running as background task taskId (not stopped), or null.
export const runningTestServer = (sessionId, taskId) =>
  testServers(sessionId).find((s) => s.taskId !== null && s.taskId === String(taskId) && !s.stopped) ?? null;

// PostToolUse of a TaskStop that stopped background task taskId: records the stop on the
// test server it ran, as { at, by, run, port, taskId }. by is the agent that stopped it
// ("main session" for the main session), run its agent id. Returns the record, or null when
// the task is no test server on record.
export function recordTestServerStop(sessionId, taskId, { by, run }) {
  const server = runningTestServer(sessionId, taskId);
  if (!server) return null;
  const stopped = { at: new Date().toISOString(), by: String(by), run: run ? String(run) : null, port: server.port, taskId: String(taskId) };
  const updated = { ...server, stopped };
  writeServer(sessionId, updated);
  return updated;
}
