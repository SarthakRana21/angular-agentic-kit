// SessionStart hook: adds the integrity rules (rules/integrity.md) to the main
// session's context, tells it where the plugin's skills are (master-agent runs as
// the main session and reads its skill from there), tells master-agent where its
// session's records file is (lib/records.mjs), and tells the user and Claude when the
// installed Node.js can't run the project's Angular CLI.

import { readFileSync } from "node:fs";
import { integrityRules } from "../lib/integrity.mjs";
import { cliNodeProblem } from "../lib/node-support.mjs";
import { recordsFile } from "../lib/records.mjs";
import { SKILLS_DIR } from "../lib/skills.mjs";
import { agentName } from "../lib/workflow-state.mjs";

// Input that isn't Claude Code's (not JSON, or JSON that isn't an object with a string
// agent_type when set) counts as no input: the parts that need it are left out.
let input = {};
try {
  const parsed = JSON.parse(readFileSync(0, "utf8"));
  const isObject = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  if (isObject && (parsed.agent_type == null || typeof parsed.agent_type === "string")) input = parsed;
} catch {
  // Not JSON: no input.
}

const problem = cliNodeProblem();
const warning = problem ? `angular-agentic-kit: ${problem}` : null;
const skills = `angular-agentic-kit skills folder: ${SKILLS_DIR}`;
// agent_type is set when the session was started with `claude --agent <name>`.
const records =
  agentName(input.agent_type) === "master-agent" && input.session_id
    ? `angular-agentic-kit workflow records: ${recordsFile(input.session_id)}\n` +
      "Read it with the Read tool for the hooks' current records of this session. It is rewritten on every Read."
    : null;

process.stdout.write(
  JSON.stringify({
    ...(warning && { systemMessage: warning }),
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: [integrityRules(), skills, records, warning].filter(Boolean).join("\n\n"),
    },
  }),
);
