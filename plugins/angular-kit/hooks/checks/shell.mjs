// Shell commands (Bash, PowerShell). PreToolUse: a command that deletes files asks the
// human; the project is snapshotted before each command; a plain check command
// (lib/check-commands.mjs) by the build team runs without a permission prompt.
// PostToolUse: the files the command changed are checked, and Claude is told to undo
// shortcuts, Angular rule breaks, security problems, protected config changes,
// master-agent's, developer-agent's, security-agent's, testing-agent's, e2e-tester's and
// visual-tester's changes, developers' changes outside every assignment, and logic-tester's
// changes to anything but the qa specs a logic-tester created (lib/testing.mjs).

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { isCheckCommand, npxBinary } from "../../lib/check-commands.mjs";
import { isContentChecked } from "../../lib/integrity.mjs";
import { comparablePath } from "../../lib/paths.mjs";
import { deletionCommands, isProtectedConfig } from "../../lib/protection.mjs";
import { changesSince, snapshotBefore } from "../../lib/shell-changes.mjs";
import { qaSpecRecord } from "../../lib/testing.mjs";
import { approvedArchitecture, DEVELOPERS, loadState, snapshotDir } from "../../lib/workflow-state.mjs";
import { CHECK_RUNNERS, DEVELOPER_SET, OPERATORS, SECURITY_AGENT, SHELL_TOOLS, TESTING_TEAM } from "./constants.mjs";
import { brokenRules, contentProblems } from "./edits.mjs";
import { block } from "./output.mjs";
import { listLines, projectRoot } from "./util.mjs";

// Same key for a command's PreToolUse and PostToolUse calls.
const commandKey = (input) =>
  input.tool_use_id
    ? String(input.tool_use_id).replace(/[^\w-]/g, "_")
    : createHash("sha256").update(JSON.stringify([input.agent_id, input.tool_name, input.tool_input])).digest("hex").slice(0, 16);

// Applies to every agent and to normal sessions.
export function checkDeletion(ctx) {
  const { input } = ctx;
  if (!SHELL_TOOLS.has(input.tool_name)) return;
  const found = deletionCommands(input.tool_input?.command || "", input.tool_name === "PowerShell" ? "powershell" : "bash");
  if (found.length > 0) {
    ctx.asks.push(`this command deletes files:${listLines(found)}\nApprove only if you explicitly asked for these files to be deleted.`);
  }
}

// Shell commands can edit files without the Write/Edit tools, so the project is
// snapshotted before each one and the changes are checked after it.
export function snapshotShell(ctx) {
  const { input } = ctx;
  if (!SHELL_TOOLS.has(input.tool_name)) return;
  snapshotBefore(projectRoot(input), snapshotDir(input.session_id), commandKey(input));
}

// npm's local prefix for a command run in `dir`: the nearest folder, from `dir` up, that
// holds a package.json or node_modules. npx looks for the binary there.
function npmPrefix(dir) {
  for (let current = path.resolve(dir); ; current = path.dirname(current)) {
    if (existsSync(path.join(current, "package.json")) || existsSync(path.join(current, "node_modules"))) return current;
    if (path.dirname(current) === current) return null;
  }
}

// True when `npx <binary>` run in the command's working folder won't download a package:
// that folder's npm prefix is the project root, and the project has the binary.
export function npxRunsLocal(input, binary) {
  const root = projectRoot(input);
  const prefix = npmPrefix(input.cwd || root);
  if (!prefix || comparablePath(prefix) !== comparablePath(root)) return false;
  const bin = path.join(root, "node_modules", ".bin", binary);
  return ["", ".cmd", ".ps1"].some((extension) => existsSync(bin + extension));
}

// A plain check command, run by the build team, that won't make npx download a package.
export function isAllowedCheck(ctx) {
  const { input, agent } = ctx;
  const command = input.tool_input?.command;
  if (!CHECK_RUNNERS.has(agent) || !SHELL_TOOLS.has(input.tool_name) || !isCheckCommand(command)) return false;
  const binary = npxBinary(command);
  return !binary || npxRunsLocal(input, binary);
}

export function checkShellChanges(ctx) {
  const { input, agent } = ctx;
  if (!SHELL_TOOLS.has(input.tool_name)) return;
  const changes = changesSince(projectRoot(input), snapshotDir(input.session_id), commandKey(input));
  if (!changes) return;

  const root = projectRoot(input);
  const problems = [];
  let securityProblems = 0;
  for (const [file, { before, after }] of Object.entries(changes)) {
    if (isProtectedConfig(file)) problems.push(`${file}: workspace configuration, which needs the human's explicit approval to change`);
    if (!isContentChecked(file)) continue;
    const { integrity, security } = contentProblems(root, file, before, after, after);
    problems.push(...[...integrity, ...security].map((problem) => `${file}: ${problem}`));
    securityProblems += security.length;
  }
  if (OPERATORS.has(agent) || agent === SECURITY_AGENT || (TESTING_TEAM.has(agent) && agent !== "logic-tester")) {
    for (const file of Object.keys(changes)) problems.push(`${file}: ${agent} may not change files`);
  }
  // logic-tester's runs work in parallel, so a qa spec any of them created counts as its own.
  // The evidence folder is git-ignored, so its files never show up here.
  if (agent === "logic-tester") {
    const architecture = approvedArchitecture(loadState(input.session_id));
    for (const file of Object.keys(changes)) {
      if (!architecture || qaSpecRecord(input.session_id, file)?.architectureId !== architecture.id) {
        problems.push(`${file}: logic-tester may change only the qa specs it created; the project's code and specs are read-only for the testers`);
      }
    }
  }
  // The other developer may have changed its own files with the file tools during this
  // command, so only files outside both developers' assignments can be attributed.
  if (DEVELOPER_SET.has(agent)) {
    const architecture = approvedArchitecture(loadState(input.session_id));
    const assigned = DEVELOPERS.flatMap((role) => architecture?.files?.[role] || []);
    for (const file of Object.keys(changes)) {
      if (!assigned.includes(file)) problems.push(`${file}: not assigned to either developer in the approved architecture`);
    }
  }
  if (problems.length === 0) return;

  const rules = brokenRules(problems.length > securityProblems, securityProblems > 0);
  block(
    `this command changed files in ways ${rules} don't allow:${listLines(problems)}\n` +
      (input.agent_id
        ? "Undo these changes and fix the root cause. If it can't be fixed within the task, stop and report it with evidence."
        : "Undo these changes and fix the root cause, unless the user explicitly asked for exactly this."),
  );
}
