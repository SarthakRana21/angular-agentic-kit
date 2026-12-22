// Where the plugin's skills live. subagent-start.mjs lists a developer's or
// security-agent's skill from here, session-start.mjs gives the main session the folder's path, and guardrails.mjs
// lets angular-agentic-kit's agents read inside it although it is outside the project.

import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SKILLS_DIR = realpathSync.native(fileURLToPath(new URL("../skills", import.meta.url)));

export const skillFile = (name) => path.join(SKILLS_DIR, name, "SKILL.md");

// True when abs is the skills folder or inside it. Both sides are resolved to real
// paths first, so neither `..` nor a symlink can lead out of the folder. A path that
// doesn't exist isn't inside it.
export function isSkillPath(abs) {
  let real;
  try {
    real = realpathSync.native(abs);
  } catch {
    return false;
  }
  const rel = path.relative(SKILLS_DIR, real);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
