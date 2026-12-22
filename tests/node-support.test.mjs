// Tests for the Node.js version check (lib/node-support.mjs), the SessionStart and
// SubagentStart hooks, and the Tailwind CSS MCP wrapper (mcp/tailwindcss.mjs). Run: bun run test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { cliNodeProblem } from "../plugins/angular-kit/lib/node-support.mjs";

const HOOK = path.resolve("plugins/angular-kit/hooks/session-start.mjs");
const TAILWIND = path.resolve("plugins/angular-kit/mcp/tailwindcss.mjs");

function writePackage(dir, name, manifest) {
  const pkgDir = path.join(dir, "node_modules", ...name.split("/"));
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name, ...manifest }));
  return pkgDir;
}

function projectWithCli(engines) {
  const dir = mkdtempSync(path.join(tmpdir(), "angular-kit-node-"));
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", devDependencies: { "@angular/cli": "^22.0.0" } }));
  writePackage(dir, "@angular/cli", { version: "22.1.6", engines: { node: engines } });
  return dir;
}

const CLI22 = "^22.22.3 || ^24.15.0 || >=26.0.0";

test("reports a Node.js version the project's Angular CLI doesn't support", () => {
  const problem = cliNodeProblem(projectWithCli(CLI22), "22.12.0");
  assert.match(problem, /Angular CLI 22\.1\.6 needs Node\.js \^22\.22\.3 \|\| \^24\.15\.0 \|\| >=26\.0\.0/);
  assert.match(problem, /v22\.12\.0/);
});

test("stays quiet when Node.js is supported or there is nothing to check", () => {
  assert.equal(cliNodeProblem(projectWithCli(CLI22), "24.23.0"), null);
  const notInstalled = mkdtempSync(path.join(tmpdir(), "angular-kit-node-"));
  writeFileSync(path.join(notInstalled, "package.json"), JSON.stringify({ devDependencies: { "@angular/cli": "^22.0.0" } }));
  assert.equal(cliNodeProblem(notInstalled, "10.0.0"), null);
  assert.equal(cliNodeProblem(mkdtempSync(path.join(tmpdir(), "angular-kit-node-")), "10.0.0"), null);
});

function runHook(script, event, project, extra = {}, env = {}) {
  const result = spawnSync(process.execPath, [script], {
    input: JSON.stringify({ hook_event_name: event, cwd: project, ...extra }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: project, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const RULES = readFileSync(path.resolve("plugins/angular-kit/rules/integrity.md"), "utf8");
const SKILLS_LINE = `angular-agentic-kit skills folder: ${realpathSync.native(path.resolve("plugins/angular-kit/skills"))}`;

test("SessionStart hook warns the user and Claude when Node.js is unsupported", () => {
  const out = runHook(HOOK, "SessionStart", projectWithCli(">=999.0.0"));
  assert.match(out.systemMessage, /^angular-agentic-kit: Angular CLI 22\.1\.6 needs Node\.js >=999\.0\.0/);
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.equal(out.hookSpecificOutput.additionalContext, `${RULES}\n\n${SKILLS_LINE}\n\n${out.systemMessage}`);
});

test("SessionStart hook adds the integrity rules and the skills folder when Node.js is supported", () => {
  const out = runHook(HOOK, "SessionStart", projectWithCli(">=1.0.0"));
  assert.equal(out.systemMessage, undefined);
  assert.equal(out.hookSpecificOutput.additionalContext, `${RULES}\n\n${SKILLS_LINE}`);
});

test("SessionStart hook tells master-agent, and only master-agent, where its records file is", () => {
  const data = mkdtempSync(path.join(tmpdir(), "angular-kit-data-"));
  const project = projectWithCli(">=1.0.0");
  const records = path.join(data, "handoff", "sess-1", "records.md");
  const master = runHook(HOOK, "SessionStart", project, { session_id: "sess-1", agent_type: "angular-agentic-kit:master-agent" }, { CLAUDE_PLUGIN_DATA: data });
  assert.equal(
    master.hookSpecificOutput.additionalContext,
    `${RULES}\n\n${SKILLS_LINE}\n\nangular-agentic-kit workflow records: ${records}\n` +
      "Read it with the Read tool for the hooks' current records of this session. It is rewritten on every Read.",
  );
  const other = runHook(HOOK, "SessionStart", project, { session_id: "sess-1", agent_type: "some-plugin:helper" }, { CLAUDE_PLUGIN_DATA: data });
  assert.equal(other.hookSpecificOutput.additionalContext, `${RULES}\n\n${SKILLS_LINE}`);
});

test("SubagentStart hook adds the integrity rules to every subagent", () => {
  const out = runHook(path.resolve("plugins/angular-kit/hooks/subagent-start.mjs"), "SubagentStart", projectWithCli(">=1.0.0"));
  assert.deepEqual(out, { hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: RULES } });
});

test("Tailwind wrapper runs an already installed server with node, without npm", () => {
  const data = mkdtempSync(path.join(tmpdir(), "angular-kit-data-"));
  const pkgDir = writePackage(path.join(data, "tailwindcss-mcp-server", "0.1.1"), "tailwindcss-mcp-server", {
    version: "0.1.1",
    bin: { "tailwindcss-server": "build/index.js" },
  });
  mkdirSync(path.join(pkgDir, "build"));
  writeFileSync(path.join(pkgDir, "build", "index.js"), 'process.stdout.write("server started");');
  const result = spawnSync(process.execPath, [TAILWIND], {
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_DATA: data, PATH: "" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "server started");
  assert.doesNotMatch(result.stderr, /installing/);
});
