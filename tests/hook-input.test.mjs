// Tests for how the hook scripts treat stdin that isn't Claude Code's hook input: valid
// JSON that isn't an object, or an object whose agent_type isn't a string. None of them
// may break the session. Run: node --test tests/
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const HOOKS = path.resolve("plugins/angular-kit/hooks");
const GUARDRAILS = path.join(HOOKS, "guardrails.mjs");
const SUBAGENT_START = path.join(HOOKS, "subagent-start.mjs");
const SESSION_START = path.join(HOOKS, "session-start.mjs");

const PROJECT = mkdtempSync(path.join(tmpdir(), "angular-kit-input-project-"));
writeFileSync(path.join(PROJECT, "package.json"), '{ "name": "fixture" }\n');
const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-input-data-"));

const ODD_INPUTS = ["null", "[]", '[{"agent_type":"angular-agentic-kit:plan-agent"}]', '"PreToolUse"', "42", "true", '{"agent_type":5}', '{"agent_type":["plan-agent"]}'];

function runRaw(script, stdin) {
  const result = spawnSync(process.execPath, [script], {
    input: stdin,
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PROJECT_DIR: PROJECT },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const decisionOf = (stdout) => {
  if (!stdout.trim()) return null;
  const out = JSON.parse(stdout);
  return out.hookSpecificOutput?.permissionDecision ?? out.decision ?? null;
};

test("guardrails.mjs exits 0 with no output for input that isn't an object", () => {
  for (const stdin of ["not json", ...ODD_INPUTS]) {
    const { status, stdout, stderr } = runRaw(GUARDRAILS, stdin);
    assert.equal(status, 0, `${stdin}: ${stderr}`);
    assert.equal(stdout, "", `${stdin} gets no decision`);
    assert.equal(stderr, "", `${stdin} reports no error`);
  }
});

test("guardrails.mjs still decides for real input", () => {
  const input = {
    cwd: PROJECT,
    session_id: "input-real",
    hook_event_name: "PreToolUse",
    agent_type: "angular-agentic-kit:plan-agent",
    agent_id: "id-plan",
    tool_name: "Write",
    tool_input: { file_path: "src/a.ts", content: "" },
  };
  const { status, stdout } = runRaw(GUARDRAILS, JSON.stringify(input));
  assert.equal(status, 0);
  assert.equal(decisionOf(stdout), "deny", "plan-agent is read-only");
  const normal = runRaw(GUARDRAILS, JSON.stringify({ ...input, agent_type: undefined, agent_id: undefined, tool_name: "Read", tool_input: { file_path: "package.json" } }));
  assert.equal(normal.status, 0);
  assert.equal(normal.stdout, "", "a normal session's read is left to Claude Code");
});

test("a guardrail error over an Agent call with a non-string subagent_type fails open for normal sessions and closed for angular-agentic-kit's agents", () => {
  const call = (agent_type) =>
    runRaw(
      GUARDRAILS,
      JSON.stringify({ cwd: PROJECT, session_id: "input-agent", hook_event_name: "PreToolUse", agent_type, tool_name: "Agent", tool_input: { subagent_type: 5 } }),
    );
  const normal = call(undefined);
  assert.equal(normal.status, 0, normal.stderr);
  assert.equal(normal.stdout, "", "a normal session's call is let through");
  assert.match(normal.stderr, /angular-agentic-kit guardrail error/);
  const guarded = call("angular-agentic-kit:master-agent");
  assert.equal(guarded.status, 0, guarded.stderr);
  assert.equal(decisionOf(guarded.stdout), "deny", "master-agent's call is blocked");
});

// The start hooks add context rather than decide, so input that isn't Claude Code's is
// treated like no input at all (stdin that isn't JSON): the same output, no decision.
for (const [name, script, event] of [
  ["subagent-start.mjs", SUBAGENT_START, "SubagentStart"],
  ["session-start.mjs", SESSION_START, "SessionStart"],
]) {
  test(`${name} treats input that isn't an object as no input`, () => {
    const baseline = runRaw(script, "not json");
    assert.equal(baseline.status, 0, baseline.stderr);
    const expected = JSON.parse(baseline.stdout);
    assert.equal(expected.hookSpecificOutput.hookEventName, event);
    assert.match(expected.hookSpecificOutput.additionalContext, /\S/, "the no-input context isn't empty");
    for (const stdin of ODD_INPUTS) {
      const { status, stdout, stderr } = runRaw(script, stdin);
      assert.equal(status, 0, `${stdin}: ${stderr}`);
      assert.equal(stderr, "", `${stdin} reports no error`);
      assert.equal(decisionOf(stdout), null, `${stdin} gets no decision`);
      assert.deepEqual(JSON.parse(stdout), expected, `${stdin} gets the no-input output`);
    }
  });
}

test("the start hooks still use real input", () => {
  const master = runRaw(SESSION_START, JSON.stringify({ session_id: "input-session", hook_event_name: "SessionStart", agent_type: "angular-agentic-kit:master-agent" }));
  assert.equal(master.status, 0, master.stderr);
  assert.match(JSON.parse(master.stdout).hookSpecificOutput.additionalContext, /angular-agentic-kit workflow records: /);

  const noInput = JSON.parse(runRaw(SUBAGENT_START, "not json").stdout).hookSpecificOutput.additionalContext;
  const lead = runRaw(
    SUBAGENT_START,
    JSON.stringify({ cwd: PROJECT, session_id: "input-subagent", hook_event_name: "SubagentStart", agent_type: "angular-agentic-kit:architect-agent", agent_id: "id-arch" }),
  );
  assert.equal(lead.status, 0, lead.stderr);
  const context = JSON.parse(lead.stdout).hookSpecificOutput.additionalContext;
  assert.notEqual(context, noInput, "architect-agent gets its hand-off index, not the inline rules");
  assert.match(context, /# Read these files first/);
});
