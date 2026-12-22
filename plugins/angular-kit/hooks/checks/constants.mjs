// Constants shared by the guardrail's checks: which agents are guarded and how, who may
// start whom, the tool groups the checks look at, the send-back limit and the forms of the
// "Accept ISS" and "Test files" questions. Constants used by one module only are kept in
// that module.

import { BROWSER_TESTERS } from "../../lib/browser-slots.mjs";
import { SECURITY_AGENT } from "../../lib/security-review.mjs";
import { DEVELOPERS, TESTERS, TESTING_AGENT } from "../../lib/workflow-state.mjs";

export const READ_ONLY = new Set(["plan-agent", "architect-agent"]);
// Agents that may run shell commands but not change files.
export const OPERATORS = new Set(["master-agent", "developer-agent"]);
export const DEVELOPER_SET = new Set(DEVELOPERS);
// Reads like the read-only agents, and may run only a dependency audit (lib/check-commands.mjs
// isAuditCommand; hooks/checks/security.mjs).
export { SECURITY_AGENT };
// The testing team: testing-agent leads logic-tester, e2e-tester and visual-tester
// (checks/testing.mjs, checks/test-files.mjs, checks/browser.mjs, checks/test-server.mjs).
export { BROWSER_TESTERS, TESTERS, TESTING_AGENT };
export const TESTER_SET = new Set(TESTERS);
export const TESTING_TEAM = new Set([TESTING_AGENT, ...TESTERS]);
export const GUARDED = new Set([...READ_ONLY, ...OPERATORS, ...DEVELOPERS, SECURITY_AGENT, ...TESTING_TEAM]);
// Agents whose plain check commands run without a permission prompt.
export const CHECK_RUNNERS = new Set([...OPERATORS, ...DEVELOPERS, TESTING_AGENT, "logic-tester"]);
// Every agent of the plugin, by bare name (lib/workflow-state.mjs agentName).
export const ANGULAR_KIT_AGENTS = GUARDED;
export const MAX_BLOCKS = 3;
export const MAY_START = {
  "master-agent": ["plan-agent", "architect-agent", "developer-agent", SECURITY_AGENT, TESTING_AGENT],
  "developer-agent": DEVELOPERS,
  [TESTING_AGENT]: TESTERS,
};

export const FILE_WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
export const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
export const READ_TOOLS = new Set(["Read", "Grep", "Glob"]);

// Claude Code's AskUserQuestion schema allows a header of at most 12 characters.
export const ACCEPT_HEADER = "Accept ISS";
export const ACCEPT_LABEL = "Accept";
export const ACCEPT_FORMAT =
  `one question headed exactly \`${ACCEPT_HEADER}\`, whose text has a line \`Accept unfixed: ISS-3, ISS-7\` ` +
  "(each issue's title and severity go in the rest of the text), " +
  `an option labelled exactly \`${ACCEPT_LABEL}\` and at least one other (for example \`Keep open\`), and multiSelect false.`;

// The human decides per architecture whether logic-tester's new specs stay in the repo
// (checks/test-files.mjs).
export const TEST_FILES_HEADER = "Test files";
export const TEST_FILES_LINE = "Keep test files: yes|no?";
export const TEST_FILES_KEEP = "Keep";
export const TEST_FILES_EVIDENCE = "Evidence only";
export const TEST_FILES_FORMAT =
  `one question headed exactly \`${TEST_FILES_HEADER}\`, whose text has the line \`${TEST_FILES_LINE}\` ` +
  `(say in the rest of the text what each answer means), exactly two options labelled \`${TEST_FILES_KEEP}\` ` +
  `(logic-tester's new src/**/*.qa.spec.ts files stay in the repo) and \`${TEST_FILES_EVIDENCE}\` ` +
  "(its tests and output stay in the git-ignored evidence folder), and multiSelect false.";
