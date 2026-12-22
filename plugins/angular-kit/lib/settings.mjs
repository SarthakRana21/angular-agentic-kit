// User-editable settings of the plugin.
//
// maxParallelDevelopers: how many runs of one developer role may be active at once.
// Read from, first match wins:
//   1. the plugin option maxParallelDevelopers (userConfig in .claude-plugin/plugin.json),
//      which the user sets when enabling the plugin or in /config. Claude Code exports it
//      to hook processes as CLAUDE_PLUGIN_OPTION_MAXPARALLELDEVELOPERS.
//   2. <project>/.angular-kit/settings.json: { "maxParallelDevelopers": 3 }
//   3. the default, 3.
// A value that is not a whole number from 1 to 10 counts as not set.

import { readFileSync } from "node:fs";
import path from "node:path";

export const DEFAULT_PARALLEL_LIMIT = 3;
export const MIN_PARALLEL_LIMIT = 1;
export const MAX_PARALLEL_LIMIT = 10;
export const PARALLEL_LIMIT_OPTION_ENV = "CLAUDE_PLUGIN_OPTION_MAXPARALLELDEVELOPERS";

const projectDir = () => process.env.CLAUDE_PROJECT_DIR || process.cwd();

export const projectSettingsPath = () => path.join(projectDir(), ".angular-kit", "settings.json");

// The project's settings file, or {} when it is missing or not a JSON object.
export function projectSettings() {
  try {
    const settings = JSON.parse(readFileSync(projectSettingsPath(), "utf8"));
    return settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {};
  } catch {
    return {};
  }
}

// The value as a limit, or null when it is empty or out of range.
function asLimit(value) {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const number = Number(value);
  return Number.isInteger(number) && number >= MIN_PARALLEL_LIMIT && number <= MAX_PARALLEL_LIMIT ? number : null;
}

export function parallelLimit() {
  return (
    asLimit(process.env[PARALLEL_LIMIT_OPTION_ENV]) ??
    asLimit(projectSettings().maxParallelDevelopers) ??
    DEFAULT_PARALLEL_LIMIT
  );
}
