// Edit content (PreToolUse of the file tools, every agent and normal sessions): an edit
// that adds shortcuts (lib/integrity.mjs addedShortcuts), breaks the Angular rules
// (lib/angular-rules.mjs) or breaks the security rules (lib/security-rules.mjs) is
// denied in subagents, and the main session asks the human first. Only what an edit
// adds is checked; config files (JSON, YAML, .env and the like) are checked for secrets
// only. contentProblems is also used for the files a shell command changed (shell.mjs).

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { angularRuleViolations } from "../../lib/angular-rules.mjs";
import { addedShortcuts, editChange, isCheckedFile, toProjectPath } from "../../lib/integrity.mjs";
import { projectPackage } from "../../lib/project-versions.mjs";
import { securityRuleViolations } from "../../lib/security-rules.mjs";
import { deny } from "./output.mjs";
import { listLines, projectRoot } from "./util.mjs";

const angularVersion = (root) => projectPackage("@angular/core", root)?.version ?? null;

// The project's models folder, so a blocked interface is pointed somewhere that exists.
function modelsDir(root) {
  for (const dir of ["src/app/models", "src/app/shared/models", "src/app/core/models"]) {
    if (existsSync(path.join(root, dir))) return dir;
  }
  return "src/app/models";
}

// What a before/after pair of texts adds to `file` (absolute, or relative to the
// project root): `integrity`, the shortcuts and Angular rule breaks (code, templates and
// styles only), and `security`, the security problems. The Angular rules report `any`
// with a fuller message, so the shortcut list's `any` cast entry is dropped when they
// already caught it.
export function contentProblems(root, file, before, after, fileText) {
  const security = securityRuleViolations({ file: toProjectPath(root, file), before, after });
  if (!isCheckedFile(file)) return { integrity: [], security };
  const angular = angularRuleViolations({ file, before, after, fileText, angularVersion: angularVersion(root), modelsDir: modelsDir(root) });
  const anyCaught = angular.some((problem) => problem.includes("instead of `any`"));
  const shortcuts = addedShortcuts(before, after).filter((s) => !(anyCaught && s.startsWith("`any` cast")));
  return { integrity: [...shortcuts, ...angular], security };
}

// The rules named in a problem heading: the integrity rules (shortcuts, Angular rules,
// protected config, assignments), the security rules, or both.
export function brokenRules(integrity, security) {
  if (integrity && security) return "the integrity and security rules";
  return security ? "the security rules" : "the integrity rules";
}

// Applies to every agent and to normal sessions.
export function checkEditContent(ctx) {
  const { input } = ctx;
  const cwd = input.cwd || process.cwd();
  const change = editChange(input.tool_name, input.tool_input, cwd);
  if (!change) return;
  const root = projectRoot(input);
  const abs = path.resolve(cwd, change.file);
  // Only the Angular rules read the whole file, and they only check code and templates.
  const onDisk = isCheckedFile(abs) && input.tool_name !== "Write" && existsSync(abs) ? readFileSync(abs, "utf8") : "";
  const fileText = input.tool_name === "Write" ? change.after : `${onDisk}\n${change.after}`;

  const { integrity, security } = contentProblems(root, abs, change.before, change.after, fileText);
  const problems = [...integrity, ...security];
  if (problems.length === 0) return;
  const heading = `this edit to ${change.file} breaks ${brokenRules(integrity.length > 0, security.length > 0)}:${listLines(problems)}\n`;
  if (input.agent_id) {
    deny(`${heading}Fix the underlying problem. If it can't be fixed within the task, stop and report the root cause with evidence.`);
  }
  ctx.asks.push(`${heading}Approve only if you want this in the code.`);
}
