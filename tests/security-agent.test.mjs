// Tests for security-agent, through the hook scripts: its tool limits (no file tools, only a
// dependency audit as a shell command, allowed without a prompt), its skill among the files it
// must read first, master-agent's dispatch per mode (`Mode: threat | code | verify`), one
// pending dispatch at a time, the threat review a security-relevant plan
// needs before developer-agent starts (from security_relevance and from keywords), the
// Security Report per mode and what a valid one records (threat reviews, security issues,
// verifications), and the records file's ## Security review section.
// Run: node --test tests/security-agent.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const SCRIPT = path.resolve("plugins/angular-kit/hooks/guardrails.mjs");
const START = path.resolve("plugins/angular-kit/hooks/subagent-start.mjs");
const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-security-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;
const lib = (file) => import(pathToFileURL(path.resolve("plugins/angular-kit/lib", file)).href);
const { EVIDENCE_DIR, loadIssues, recordFindings, setIssueStatus } = await lib("issues.mjs");
const { letThroughs, loadState, recordFinalCheck } = await lib("workflow-state.mjs");
const { isAuditCommand, isCheckCommand } = await lib("check-commands.mjs");
const { PENDING_TTL_MS, pendingSecurityDispatches, recordSecurityDispatch, SECURITY_KEYWORDS, securityDispatch, securityRelevance } = await lib(
  "security-review.mjs",
);
const { skillFile } = await lib("skills.mjs");
const SECURITY_SKILL = skillFile("security-agent");

const PROJECT = mkdtempSync(path.join(tmpdir(), "angular-kit-security-project-"));
for (const [file, content] of Object.entries({
  "package.json":
    '{\n  "name": "fixture",\n  "dependencies": {\n    "@angular/core": "^19.2.0"\n  },\n' +
    '  "scripts": {\n    "build": "node -e \\"process.exit(0)\\""\n  }\n}\n',
  "src/app/app.ts": "export class App {}\n",
  "src/app/foo.ts": "export class Foo {\n  token = '';\n}\n",
  "package-lock.json": "{}\n",
  [`${EVIDENCE_DIR}/run-1/out.txt`]: "1 failing\n",
})) {
  mkdirSync(path.dirname(path.join(PROJECT, file)), { recursive: true });
  writeFileSync(path.join(PROJECT, file), content);
}
const git = (...args) => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "core.autocrlf=false", ...args], { cwd: PROJECT });
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");

const MASTER = "angular-agentic-kit:master-agent";
const PLAN = "angular-agentic-kit:plan-agent";
const ARCHITECT = "angular-agentic-kit:architect-agent";
const DEV_AGENT = "angular-agentic-kit:developer-agent:developer-agent";
const SECURITY = "angular-agentic-kit:security-agent";
const LEAD = "lead-run";

function runScript(script, input) {
  const result = spawnSync(process.execPath, [script], {
    input: JSON.stringify({ cwd: PROJECT, ...input }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PROJECT_DIR: PROJECT },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim() ? JSON.parse(result.stdout) : null;
}
const run = (input) => runScript(SCRIPT, input);
const pre = (session, agent, agentId, tool_name, tool_input, tool_use_id, extra = {}) =>
  run({ session_id: session, hook_event_name: "PreToolUse", agent_type: agent, agent_id: agentId, tool_name, tool_input, tool_use_id, ...extra });
const stop = (session, agent, agentId, message) =>
  run({ session_id: session, hook_event_name: "SubagentStop", agent_type: agent, agent_id: agentId, last_assistant_message: message, stop_hook_active: true });
// plan-agent's run ends with the `Confirm plan` AskUserQuestion, listing every criterion id
// of its plan, and the human answers Confirm Plan, so its VERIFIED_PLAN may say
// intent_confirmed_by_human: true; then the report arrives.
const stopPlan = (session, agentId, message) => {
  const acIds = [...message.matchAll(/^\s*-\s*id:\s*["']?(AC-\d+)/gm)].map((m) => m[1]);
  const question = {
    question: `Is this the plan?\nAcceptance criteria: ${acIds.join(", ")}`,
    header: "Confirm plan",
    multiSelect: false,
    options: [{ label: "Confirm Plan" }, { label: "Request Adjustments" }],
  };
  run({
    session_id: session,
    hook_event_name: "PostToolUse",
    agent_type: PLAN,
    agent_id: agentId,
    tool_name: "AskUserQuestion",
    tool_input: { questions: [question] },
    tool_response: { questions: [question], answers: { [question.question]: "Confirm Plan" } },
  });
  return stop(session, PLAN, agentId, message);
};
const handback = (session, agentId, message) => pre(session, SECURITY, agentId, "SubagentHandback", { message });
const start = (session, agent, agentId) =>
  runScript(START, { session_id: session, hook_event_name: "SubagentStart", agent_type: agent, agent_id: agentId }).hookSpecificOutput.additionalContext;
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? out?.decision ?? "none";
const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? out?.reason ?? "";

let sessionCounter = 0;
const newSession = () => `sec-${process.pid}-${++sessionCounter}`;

const EVIDENCE_YAML = "evidence:\n  - claim: \"Angular 19.2\"\n    source: \"package.json:4\"\n    quote: '\"@angular/core\": \"^19.2.0\"'\n";
// A plan; `ac` is the description of AC-1, `relevance` the security_relevance block.
const planReport = ({ ac = "the store holds the items", relevance = "" } = {}) =>
  "Plan...\n```yaml\nstatus: VERIFIED_PLAN\nintent_confirmed_by_human: true\n" +
  'summary_for_master: "a store and a view"\nangular_context:\n  version: "19.2.0"\n' +
  EVIDENCE_YAML +
  `acceptance_criteria:\n  - id: AC-1\n    description: ${JSON.stringify(ac)}\n    verify: "unit test"\n` +
  '  - id: AC-2\n    description: "the app shows the items"\n    verify: "browser"\n' +
  `${relevance}constraints: []\n\`\`\``;

const ticketYaml = (id, layer, covers, modify, create) =>
  `  - id: ${id}\n    title: "ticket ${id}"\n    layer: ${layer}\n    depends_on: []\n` +
  `    covers: ["${covers}"]\n    implements: []\n    uses: []\n` +
  `    modify_files: ${modify}\n    create_files: ${create}\n    acceptance:\n      - "it works"\n`;
const architectureReport = (summary = "foo store and app view") =>
  `Architecture...\n\`\`\`yaml\nstatus: ARCHITECTURE_PROPOSED\nsummary_for_master: ${JSON.stringify(summary)}\n` +
  'angular_context:\n  version: "19.2.0"\n' +
  EVIDENCE_YAML +
  "design: |\n  A store and a view.\n" +
  'shared_contract:\n  state:\n    - name: "Foo"\n      file: "src/app/foo.ts"\n      members:\n        - signature: "readonly items: Signal<readonly string[]>"\n' +
  `tickets:\n${ticketYaml("T-1", "logic", "AC-1", '["src/app/foo.ts"]', "[]")}${ticketYaml("T-2", "ui", "AC-2", '["src/app/app.ts"]', "[]")}open_questions: []\n` +
  "```";

const handoff = (s, name) => path.join(DATA, "handoff", s, name);
const readFiles = (s, agent, agentId, files) => {
  for (const file of files) assert.equal(decision(pre(s, agent, agentId, "Read", { file_path: file })), "allow", `${agentId} reads ${file}`);
};
const SECURITY_READS = (s) => [handoff(s, "plan.md"), handoff(s, "architecture.md"), SECURITY_SKILL, handoff(s, "integrity-rules.md")];

// A session with a verified plan and a proposed architecture.
function proposedSession(plan = planReport()) {
  const s = newSession();
  assert.equal(stopPlan(s, "plan-run", plan), null, "the plan checks out");
  start(s, ARCHITECT, "architect-run");
  readFiles(s, ARCHITECT, "architect-run", [handoff(s, "plan.md"), handoff(s, "integrity-rules.md")]);
  assert.equal(stop(s, ARCHITECT, "architect-run", architectureReport()), null, "the architecture checks out");
  return s;
}
// ...whose architecture the human approved and developer-agent (LEAD) built, its build gate passed.
function builtSession() {
  const s = proposedSession();
  start(s, DEV_AGENT, LEAD);
  passBuildGate(s, LEAD);
  return s;
}
const passBuildGate = (s, leadId, outcome = "passed") =>
  recordFinalCheck(s, leadId, { event: "SubagentHandback", build: { command: "npm run build", result: outcome === "passed" ? "passed" : "failed", exitCode: outcome === "passed" ? 0 : 1 }, duplicates: [], outcome });

const dispatch = (s, prompt, toolUseId = "sec-call", caller = MASTER) =>
  pre(s, caller, caller === MASTER ? undefined : "caller-run", "Agent", { subagent_type: SECURITY, description: "security review", prompt }, toolUseId);
const devDispatch = (s) => pre(s, MASTER, undefined, "Agent", { subagent_type: DEV_AGENT, description: "build", prompt: "Build the approved architecture." }, "build-call");

// master-agent starts security-agent (agentId) for `prompt`, and it reads its hand-off files.
function startSecurity(s, prompt, agentId, extraReads = []) {
  assert.equal(dispatch(s, prompt, `call-${agentId}`), null, `the dispatch ${prompt.split("\n")[0]} goes through`);
  const context = start(s, SECURITY, agentId);
  readFiles(s, SECURITY, agentId, [...SECURITY_READS(s), ...extraReads]);
  return context;
}

const report = (yaml) => "Review done.\n```yaml\n" + yaml + "```";
const THREATS =
  "threats:\n" +
  '  - title: "Token kept in localStorage"\n    severity: high\n    area: storage\n    risk: "an XSS can read it"\n    mitigation: "keep it in memory"\n    design_change: true\n' +
  '  - title: "No rate limit on login"\n    severity: medium\n    area: auth\n    risk: "password guessing"\n    mitigation: "server-side limit"\n    design_change: false\n';
const threatYaml = (extra = THREATS, head = "status: REVIEWED\nmode: threat\n") =>
  `${head}summary_for_master: "two threats"\nchecks: ["auth flow", "token storage"]\n${extra}`;
const AUDIT = "audit:\n  command: \"npm audit --json\"\n  exit_code: 1\n  counts: { critical: 0, high: 1, moderate: 0, low: 2 }\n";
const FINDING =
  '  - title: "Token logged to the console"\n    severity: high\n    category: security\n    files: ["src/app/foo.ts"]\n' +
  '    location: ["src/app/foo.ts:2"]\n    expected: "the token stays private"\n    actual: "it is printed"\n    fix: "remove the log"\n    ticket: T-1\n';
const FINDING_LOW =
  '  - title: "Verbose error text"\n    severity: low\n    category: security\n    files: ["src/app/app.ts"]\n' +
  '    location: ["src/app/app.ts:1"]\n    expected: "a generic message"\n    actual: "a stack trace"\n    fix: "show a generic message"\n';
const codeYaml = (findings = `findings:\n${FINDING}${FINDING_LOW}`, audit = AUDIT) =>
  `status: REVIEWED\nmode: code\nsummary_for_master: "one high finding"\nchecks: ["xss", "secrets", "dependencies"]\n${audit}${findings}`;
const verifyYaml = (entries) =>
  `status: REVIEWED\nmode: verify\nsummary_for_master: "re-checked"\nchecks: ["the fixed issues"]\nverified:\n${entries}`;

const readRecords = (s) => {
  const file = handoff(s, "records.md");
  assert.equal(decision(pre(s, MASTER, undefined, "Read", { file_path: file })), "allow");
  return readFileSync(file, "utf8");
};
const section = (text, title) => text.split(`## ${title}\n\n`)[1].split("\n\n## ")[0].trimEnd();

// ---------- tool limits ----------

test("isAuditCommand accepts each package manager's read-only audit and nothing else", () => {
  for (const command of [
    "npm audit",
    "npm audit --json",
    "npm audit --json --omit=dev --audit-level=high",
    "npm audit --omit dev --audit-level moderate",
    "pnpm audit --json --prod --audit-level critical",
    "pnpm audit -P --audit-level=low",
    "yarn audit --json --groups dependencies --level high",
    "yarn npm audit --json --all --recursive --environment production --severity moderate",
    "yarn npm audit -A -R",
    "bun audit --json --audit-level=high",
  ]) {
    assert.equal(isAuditCommand(command), true, command);
    assert.equal(isCheckCommand(command), false, `${command} is no check command of the build team`);
  }
  for (const command of [
    "npm audit fix",
    "npm audit fix --force",
    "npm audit --force",
    "npm audit signatures",
    "npm audit --json --json",
    "npm audit --audit-level=info",
    "npm audit --omit=optional",
    "npm audit --registry=https://evil.example",
    "npm install",
    "npm ci",
    "pnpm audit --fix",
    "pnpm audit --ignore GHSA-1",
    "pnpm audit -i",
    "pnpm audit --dev",
    "yarn audit --level=high",
    "yarn audit --groups devDependencies",
    "yarn npm audit --environment development",
    "yarn npm audit --severity=high",
    "bun audit --audit-level high",
    "bun audit --prod",
    "npx audit",
    "npm audit; rm -rf src",
    "npm audit && npm install",
    "npm audit > out.json",
    "Npm audit",
    "",
  ]) {
    assert.equal(isAuditCommand(command), false, command);
  }
  assert.equal(isAuditCommand(undefined), false);
});

test("security-agent may not write files or run anything but an audit, and an audit is allowed without a prompt once it has read its files", () => {
  const s = proposedSession();
  assert.equal(dispatch(s, "Mode: threat\nReview the architecture."), null);
  start(s, SECURITY, "sec-tools");
  for (const [tool, args] of [
    ["Write", { file_path: "src/app/x.ts", content: "export const x = 1;\n" }],
    ["Edit", { file_path: "src/app/app.ts", old_string: "App", new_string: "Root" }],
    ["MultiEdit", { file_path: "src/app/app.ts", edits: [{ old_string: "App", new_string: "Root" }] }],
    ["NotebookEdit", { notebook_path: "src/x.ipynb", new_source: "1" }],
  ]) {
    const out = pre(s, SECURITY, "sec-tools", tool, args);
    assert.equal(decision(out), "deny", tool);
    assert.match(reason(out), new RegExp(`security-agent is read-only; ${tool} is not allowed`));
  }

  const early = pre(s, SECURITY, "sec-tools", "Bash", { command: "npm audit --json" }, "audit-0");
  assert.equal(decision(early), "deny");
  assert.match(
    reason(early),
    /read these files in full \(Read tool\) before running the audit:\n {2}- .*plan\.md\n {2}- .*architecture\.md\n {2}- .*security-agent[\\/]SKILL\.md\n {2}- .*integrity-rules\.md$/,
  );

  readFiles(s, SECURITY, "sec-tools", SECURITY_READS(s));
  for (const [tool, command] of [
    ["Bash", "npm audit --json"],
    ["PowerShell", "npm audit --omit=dev"],
    ["Bash", "pnpm audit --prod --json"],
    ["Bash", "yarn audit --groups dependencies"],
    ["Bash", "yarn npm audit --environment production"],
    ["Bash", "bun audit --audit-level=high"],
  ]) {
    const out = pre(s, SECURITY, "sec-tools", tool, { command }, `audit-${command}`);
    assert.equal(decision(out), "allow", command);
    assert.equal(reason(out), "angular-agentic-kit guardrail: allowed dependency audit");
  }
  const audits = JSON.parse(readFileSync(path.join(DATA, "audits", s, "sec-tools.json"), "utf8")).map((a) => a.command);
  assert.deepEqual(audits.slice(0, 2), ["npm audit --json", "npm audit --omit=dev"], "each allowed audit is recorded for the run");

  for (const [tool, command] of [
    ["Bash", "npm audit fix"],
    ["Bash", "npm audit --force"],
    ["Bash", "npm install"],
    ["Bash", "git status"],
    ["Bash", "npm run build"],
    ["Bash", "cat src/app/app.ts"],
    ["Bash", "npm audit && rm -rf src"],
    ["PowerShell", "Get-Content .env"],
  ]) {
    const out = pre(s, SECURITY, "sec-tools", tool, { command }, `bad-${command}`);
    assert.equal(decision(out), "deny", command);
    assert.match(reason(out), /security-agent may not run ".*"\. Its only shell command is one dependency audit: `npm audit`/);
  }
  const outside = pre(s, SECURITY, "sec-tools", "Bash", { command: "npm audit" }, "outside", { cwd: tmpdir() });
  assert.equal(decision(outside), "deny");
  assert.match(reason(outside), /security-agent audits only this project/);

  assert.equal(decision(pre(s, SECURITY, "sec-tools", "Read", { file_path: path.join(PROJECT, ".env") })), "deny", "the secret rules apply");
  assert.equal(decision(pre(s, SECURITY, "sec-tools", "Read", { file_path: path.join(tmpdir(), "other.ts") })), "deny", "and the project boundary");
  assert.equal(pre(s, SECURITY, "sec-tools", "Grep", { pattern: "innerHTML", path: "src" }), null, "project reads go through");
  const agent = pre(s, SECURITY, "sec-tools", "Agent", { subagent_type: "general-purpose", prompt: "x" });
  assert.equal(decision(agent), "deny");
  assert.match(reason(agent), /security-agent may not start other agents/);
});

// ---------- dispatch ----------

test("only master-agent starts security-agent, with a known mode line", () => {
  const s = proposedSession();
  const main = pre(s, undefined, undefined, "Agent", { subagent_type: SECURITY, prompt: "Mode: threat" }, "main-call");
  assert.equal(decision(main), "deny");
  assert.match(reason(main), /security-agent reviews for master-agent; only master-agent may start it\./);
  readFiles(s, DEV_AGENT, "caller-run", SECURITY_READS(s));
  const lead = dispatch(s, "Mode: threat", "lead-call", DEV_AGENT);
  assert.equal(decision(lead), "deny");
  assert.match(reason(lead), /developer-agent may only start typescript-developer, ui-developer; blocked/);

  for (const [prompt, re] of [
    ["", /the prompt's first line must be its mode line, and it is missing/],
    ["Review the architecture.\nMode: threat", /the prompt's first line must be its mode line, and it is "Review the architecture\."/],
    ["Mode: pentest", /"Mode: pentest" names an unknown mode; the modes are threat, code, verify/],
    ["Mode: verify\nCheck them all.", /a verify prompt's second line must be `Issues: ISS-3, ISS-5`/],
  ]) {
    const out = dispatch(s, prompt);
    assert.equal(decision(out), "deny", prompt);
    assert.match(reason(out), re);
    assert.match(reason(out), /Start security-agent with its mode on the first line of the prompt: `Mode: threat`/);
  }
  assert.deepEqual(securityDispatch("\n  Mode: Verify \nIssues: ISS-2, ISS-4.\nmore"), { mode: "verify", issueIds: ["ISS-2", "ISS-4"] });
  assert.equal(loadState(s).security, undefined, "a denied dispatch records nothing");
});

test("Mode: threat needs a verified plan and an architecture for it, not an approved one", () => {
  const empty = newSession();
  const noPlan = dispatch(empty, "Mode: threat");
  assert.equal(decision(noPlan), "deny");
  assert.match(reason(noPlan), /a threat review needs a verified plan, and this session has none/);

  const planned = newSession();
  stopPlan(planned, "plan-run", planReport());
  const noArchitecture = dispatch(planned, "Mode: threat");
  assert.equal(decision(noArchitecture), "deny");
  assert.match(reason(noArchitecture), /a threat review needs an architecture for the current plan/);

  const s = proposedSession();
  assert.equal(dispatch(s, "Mode: threat\nReview it.", "threat-call"), null);
  assert.deepEqual(
    pendingSecurityDispatches(s).map(({ at, ...rest }) => rest),
    [{ toolUseId: "threat-call", mode: "threat", architectureId: loadState(s).architecture.id, issueIds: null }],
  );
  const context = start(s, SECURITY, "sec-threat");
  assert.match(
    context,
    /# Read these files first[\s\S]*- approved plan: .*plan\.md\n- proposed architecture: .*architecture\.md\n- your skill \(security-agent\): .*security-agent[\\/]SKILL\.md\n- integrity rules: .*integrity-rules\.md/,
  );
  assert.ok(context.includes(`- your skill (security-agent): ${SECURITY_SKILL}\n`), "the skill's path is the plugin's own");
  assert.match(context, /# Security review\n\nmaster-agent started you with `Mode: threat`: a threat review of architecture \w+, before the human approves it\./);
  const state = loadState(s);
  assert.deepEqual(pendingSecurityDispatches(s), [], "the run took the dispatch");
  assert.equal(state.security.runs["sec-threat"].mode, "threat");
  start(s, SECURITY, "sec-threat"); // a resume
  assert.equal(loadState(s).security.runs["sec-threat"].startedAt, state.security.runs["sec-threat"].startedAt, "a resume keeps its run");
  assert.match(start(s, SECURITY, "sec-none"), /No security-agent dispatch is on record for this run/);
});

test("Mode: code needs the approved architecture and a passed final check of its latest developer-agent run", () => {
  const s = proposedSession();
  const unapproved = dispatch(s, "Mode: code");
  assert.equal(decision(unapproved), "deny");
  assert.match(reason(unapproved), /a code review needs the approved architecture/);

  start(s, DEV_AGENT, LEAD);
  const unbuilt = dispatch(s, "Mode: code");
  assert.equal(decision(unbuilt), "deny");
  assert.match(reason(unbuilt), /a code review comes after the build gate passed, and developer-agent run lead-run \(the latest, for architecture \w+\) has no end-of-task check on record yet/);
  passBuildGate(s, LEAD, "sent back");
  const failed = dispatch(s, "Mode: code");
  assert.equal(decision(failed), "deny");
  assert.match(reason(failed), /the latest end-of-task check of developer-agent run lead-run \(.*\) didn't pass: sent back/);
  passBuildGate(s, LEAD);
  assert.equal(dispatch(s, "Mode: code", "code-1"), null, "after the build gate passed");
  start(s, SECURITY, "sec-code-1");

  // A fix round is a new developer-agent run: its own final check must pass.
  const [id] = recordFindings(s, {
    source: "e2e-tester", runId: "tester", architectureId: loadState(s).architecture.id,
    findings: [{ title: "x", severity: "low", category: "visual", files: ["src/app/app.ts"], expected: "a", actual: "b", evidence: [`${EVIDENCE_DIR}/run-1/out.txt`] }],
  }).created.map((i) => i.id);
  assert.equal(decision(pre(s, MASTER, undefined, "Agent", { subagent_type: DEV_AGENT, prompt: `Issues: ${id}\nFix.` }, "fix-call")), "ask");
  start(s, DEV_AGENT, "fix-lead");
  const during = dispatch(s, "Mode: code");
  assert.equal(decision(during), "deny");
  assert.match(reason(during), /developer-agent run fix-lead .* has no end-of-task check on record yet/);
  passBuildGate(s, "fix-lead");
  assert.equal(dispatch(s, "Mode: code", "code-2"), null, "after the fix round's final check passed");
});

test("Mode: verify needs every listed issue to be a fixed security issue", () => {
  const s = builtSession();
  const architectureId = loadState(s).architecture.id;
  recordFindings(s, {
    source: "e2e-tester", runId: "tester", architectureId,
    findings: [{ title: "x", severity: "low", category: "visual", files: ["src/app/app.ts"], expected: "a", actual: "b", evidence: [`${EVIDENCE_DIR}/run-1/out.txt`] }],
  });
  const finding = { title: "y", severity: "high", category: "security", files: ["src/app/foo.ts"], location: ["src/app/foo.ts:2"], expected: "a", actual: "b" };
  recordFindings(s, { source: "security-agent", runId: "sec", architectureId, findings: [finding, finding] }); // ISS-2, ISS-3
  for (const [id, status] of [["ISS-1", "fixing"], ["ISS-1", "fixed"], ["ISS-2", "fixing"], ["ISS-2", "fixed"]]) setIssueStatus(s, id, status, { by: "test" });

  const out = dispatch(s, "Mode: verify\nIssues: ISS-1, ISS-2, ISS-3, ISS-9");
  assert.equal(decision(out), "deny");
  assert.equal(
    reason(out),
    "angular-agentic-kit guardrail: security-agent can't verify these issues:\n" +
      "  - ISS-1 was reported by e2e-tester; security-agent verifies only its own security issues\n" +
      "  - ISS-3 is open; only fixed issues are verified\n" +
      "  - ISS-9 is not an issue on record\n" +
      "Read the records file's ## Issues section for the current statuses.",
  );
  assert.match(reason(dispatch(s, "Mode: verify\nIssues:")), /the Issues: line lists no issue/);
  assert.equal(dispatch(s, "Mode: verify\nIssues: ISS-2", "verify-call"), null);
  assert.deepEqual(pendingSecurityDispatches(s).at(-1).issueIds, ["ISS-2"]);
});

// A dispatch, as the hook script runs it, without waiting: resolves to its output.
const hookAsync = (script, input) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PROJECT_DIR: PROJECT } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(stdout.trim() ? JSON.parse(stdout) : null) : reject(new Error(stderr))));
    child.stdin.end(JSON.stringify({ cwd: PROJECT, ...input }));
  });
const dispatchAsync = (s, prompt, toolUseId) =>
  hookAsync(SCRIPT, {
    session_id: s, hook_event_name: "PreToolUse", agent_type: MASTER, tool_name: "Agent",
    tool_input: { subagent_type: SECURITY, description: "security review", prompt }, tool_use_id: toolUseId,
  });
const startAsync = async (s, agentId) =>
  (await hookAsync(START, { session_id: s, hook_event_name: "SubagentStart", agent_type: SECURITY, agent_id: agentId })).hookSpecificOutput.additionalContext;

test("a security-agent dispatch is denied while another waits for its run to start", () => {
  assert.equal(PENDING_TTL_MS, 30 * 1000);
  const s = builtSession();
  assert.equal(dispatch(s, "Mode: code", "first"), null);
  const second = dispatch(s, "Mode: threat", "second");
  assert.equal(decision(second), "deny");
  const first = pendingSecurityDispatches(s)[0];
  assert.equal(
    reason(second),
    `angular-agentic-kit guardrail: another security-agent dispatch (\`Mode: code\`, made at ${first.at}) is waiting for its run to start, and a new run ` +
      "can't tell two dispatches apart, so two runs started together could swap modes. Start security-agent in the foreground, one run at a time: " +
      "start this one again after the first one's Agent call has returned. " +
      `If that Agent call never started security-agent (it was refused or cancelled), its dispatch expires at ${new Date(Date.parse(first.at) + PENDING_TTL_MS).toISOString()}; start this one again after that.`,
  );
  assert.deepEqual(pendingSecurityDispatches(s).map((p) => p.toolUseId), ["first"], "the denied dispatch is not recorded");
  assert.equal(dispatch(s, "Mode: code", "first"), null, "the same Agent call may be checked again");
  assert.deepEqual(pendingSecurityDispatches(s).map((p) => p.toolUseId), ["first"]);

  assert.match(start(s, SECURITY, "sec-first"), /started you with `Mode: code`/);
  assert.deepEqual(pendingSecurityDispatches(s), []);
  assert.equal(dispatch(s, "Mode: threat", "third"), null, "once the first run started, the next dispatch goes through");
  assert.match(start(s, SECURITY, "sec-third"), /started you with `Mode: threat`/);
  assert.match(start(s, SECURITY, "sec-first"), /started you with `Mode: code`/, "a resume keeps its own mode");
});

test("an expired pending dispatch is dropped: it blocks no dispatch and no run takes it", () => {
  const s = builtSession();
  const architectureId = loadState(s).architecture.id;
  const old = Date.now() - PENDING_TTL_MS - 1;
  assert.equal(recordSecurityDispatch(s, { toolUseId: "lost", mode: "threat", architectureId, issueIds: null }, old), null);
  const file = path.join(DATA, "security-pending", s, "lost.json");
  assert.ok(existsSync(file));
  assert.match(start(s, SECURITY, "sec-late"), /No security-agent dispatch is on record for this run/, "a run doesn't take an expired dispatch");
  assert.ok(!existsSync(file), "and the expired dispatch is removed");

  assert.equal(recordSecurityDispatch(s, { toolUseId: "lost-2", mode: "threat", architectureId, issueIds: null }, old), null);
  assert.equal(dispatch(s, "Mode: code", "fresh"), null, "an expired dispatch doesn't block a new one");
  assert.deepEqual(pendingSecurityDispatches(s).map((p) => p.toolUseId), ["fresh"]);
  assert.ok(!existsSync(path.join(DATA, "security-pending", s, "lost-2.json")));
  assert.match(start(s, SECURITY, "sec-fresh"), /started you with `Mode: code`/);

  // Inside its lifetime a dispatch still blocks the next one.
  assert.equal(recordSecurityDispatch(s, { toolUseId: "recent", mode: "threat", architectureId, issueIds: null }, Date.now() - PENDING_TTL_MS + 5000), null);
  assert.equal(decision(dispatch(s, "Mode: code", "blocked")), "deny");
});

test("of two security-agent dispatches made at once, at most one is let through, and one run takes it", async () => {
  for (let round = 1; round <= 4; round++) {
    const s = builtSession();
    const outs = await Promise.all([dispatchAsync(s, "Mode: code", `a-${round}`), dispatchAsync(s, "Mode: threat", `b-${round}`)]);
    const through = outs.filter((out) => out === null).length;
    assert.ok(through <= 1, `round ${round}: ${through} dispatches let through`);
    for (const out of outs.filter((o) => o !== null)) assert.match(reason(out), /another security-agent dispatch .* is waiting for its run to start/);
    assert.equal(pendingSecurityDispatches(s).length, through, `round ${round}: only a let-through dispatch is pending`);
    if (through === 0) assert.equal(dispatch(s, "Mode: code", `c-${round}`), null, "with both refused, the next one goes through");

    const contexts = await Promise.all([startAsync(s, `run-a-${round}`), startAsync(s, `run-b-${round}`)]);
    assert.equal(contexts.filter((c) => /master-agent started you with `Mode:/.test(c)).length, 1, `round ${round}: exactly one run takes the dispatch`);
    assert.equal(contexts.filter((c) => /No security-agent dispatch is on record for this run/.test(c)).length, 1);
    assert.deepEqual(pendingSecurityDispatches(s), []);
  }
});

test("security-agent's skill is listed in its start context and must be read first, in every mode", () => {
  assert.ok(existsSync(SECURITY_SKILL), SECURITY_SKILL);
  const s = builtSession();
  const architectureId = loadState(s).architecture.id;
  const finding = { title: "y", severity: "high", category: "security", files: ["src/app/foo.ts"], location: ["src/app/foo.ts:2"], expected: "a", actual: "b" };
  recordFindings(s, { source: "security-agent", runId: "sec", architectureId, findings: [finding] });
  setIssueStatus(s, "ISS-1", "fixing", { by: "lead" });
  setIssueStatus(s, "ISS-1", "fixed", { by: "dev" });
  const verifyReport = report(verifyYaml('  - id: ISS-1\n    result: verified\n    evidence: "src/app/foo.ts:2 is fixed"\n'));
  for (const [prompt, agentId, extra, valid] of [
    ["Mode: code", "skill-code", [], report(codeYaml("findings: []\n"))],
    ["Mode: verify\nIssues: ISS-1", "skill-verify", [path.join(DATA, "handoff", s, "security-issues-skill-verify.md")], verifyReport],
  ]) {
    assert.equal(dispatch(s, prompt, `call-${agentId}`), null);
    const context = start(s, SECURITY, agentId);
    assert.ok(context.includes(`- your skill (security-agent): ${SECURITY_SKILL}\n`), `${prompt}: the skill is listed`);
    readFiles(s, SECURITY, agentId, [...SECURITY_READS(s).filter((f) => f !== SECURITY_SKILL), ...extra]);
    const out = handback(s, agentId, valid);
    assert.equal(decision(out), "deny", prompt);
    assert.match(reason(out), /read these files in full \(Read tool\) before delivering your review:\n {2}- .*security-agent[\\/]SKILL\.md\nFix this, then deliver your report again\.$/, prompt);
    if (prompt === "Mode: code") {
      const audit = pre(s, SECURITY, agentId, "Bash", { command: "npm audit --json" }, `audit-${agentId}`);
      assert.equal(decision(audit), "deny");
      assert.match(reason(audit), /before running the audit:\n {2}- .*security-agent[\\/]SKILL\.md$/);
    }
    assert.equal(decision(pre(s, SECURITY, agentId, "Read", { file_path: SECURITY_SKILL })), "allow", "the skill is readable outside the project");
    start(s, SECURITY, agentId);
    if (prompt === "Mode: code") assert.equal(decision(pre(s, SECURITY, agentId, "Bash", { command: "npm audit --json" }, `audit2-${agentId}`)), "allow");
    assert.equal(handback(s, agentId, valid), null, `${prompt}: with the skill read, the review goes through`);
  }
});

// ---------- threat review requirement ----------

test("the plan's security_relevance and keywords decide whether a threat review is required", () => {
  const declared = proposedSession(planReport({ relevance: 'security_relevance:\n  touches: [auth, storage]\n  reason: "sign-in keeps a session"\n' }));
  assert.deepEqual(loadState(declared).verifiedPlan.security, {
    required: true, touches: ["auth", "storage"], reason: "sign-in keeps a session", keywords: [], areas: ["auth", "storage"],
  }, "the reason's own words don't count as keywords");

  const keywords = proposedSession(planReport({ ac: "the user can Log In with a password and the HttpClient posts it to the API" }));
  assert.deepEqual(loadState(keywords).verifiedPlan.security, {
    required: true,
    touches: [],
    reason: null,
    keywords: [
      { keyword: "log in", area: "auth" },
      { keyword: "password", area: "auth" },
      { keyword: "httpclient", area: "http" },
      { keyword: "api", area: "http" },
    ],
    areas: ["auth", "http"],
  });

  const none = proposedSession(planReport({ ac: "the counter reads input() and shows a loginForm label", relevance: 'security_relevance:\n  touches: []\n  reason: "no login, no http, no storage"\n' }));
  assert.equal(loadState(none).verifiedPlan.security.required, false, "input(), loginForm and the reason's words are no keyword hits");
  assert.equal(securityRelevance({ summary_for_master: "Save drafts to localStorage" }).areas.join(), "storage");
  assert.ok(SECURITY_KEYWORDS.every(({ area }) => ["auth", "user-input", "http", "storage"].includes(area)));

  const s = newSession();
  for (const [relevance, re] of [
    ['security_relevance:\n  touches: [database]\n  reason: "x"\n', /security_relevance\.touches: "database" is not one of auth, user-input, http, storage/],
    ['security_relevance:\n  touches: auth\n  reason: "x"\n', /security_relevance\.touches must be a list of auth, user-input, http, storage/],
    ["security_relevance:\n  touches: [auth]\n", /security_relevance\.reason is missing/],
    ['security_relevance:\n  touches: [auth, auth]\n  reason: "x"\n  level: high\n', /unknown key "level"; only touches and reason\n {2}- security_relevance\.touches lists an area more than once/],
    ['security_relevance: "yes"\n', /security_relevance must be a mapping/],
  ]) {
    const out = stopPlan(s, `plan-${relevance.length}`, planReport({ relevance }));
    assert.equal(decision(out), "block", relevance);
    assert.match(reason(out), re);
    assert.equal(loadState(s).verifiedPlan, null, "an invalid declaration verifies no plan");
  }
});

test("developer-agent waits for a threat review of its architecture, and a new architecture needs its own", () => {
  const s = proposedSession(planReport({ ac: "the user logs in with a password" }));
  const firstId = loadState(s).architecture.id;
  const denied = devDispatch(s);
  assert.equal(decision(denied), "deny");
  assert.equal(
    reason(denied),
    `angular-agentic-kit guardrail: the verified plan touches auth (keywords: logs in, password), so architecture ${firstId} needs a threat review before it is built, ` +
      "and none is on record for it. Start security-agent with the first line `Mode: threat`, then show its threats to the human " +
      "together with the architecture, and get the human's approval with both in view.",
  );

  startSecurity(s, "Mode: threat", "sec-1");
  assert.equal(handback(s, "sec-1", report(threatYaml())), null, "a valid threat review is accepted");
  const review = loadState(s).security.threatReviews[firstId];
  assert.deepEqual({ ...review, at: undefined }, {
    architectureId: firstId,
    run: "sec-1",
    at: undefined,
    summary: "two threats",
    checks: ["auth flow", "token storage"],
    threats: [
      { title: "Token kept in localStorage", severity: "high", area: "storage", risk: "an XSS can read it", mitigation: "keep it in memory", design_change: true },
      { title: "No rate limit on login", severity: "medium", area: "auth", risk: "password guessing", mitigation: "server-side limit", design_change: false },
    ],
  });
  assert.equal(decision(devDispatch(s)), "ask", "now the human is asked to approve the architecture");

  start(s, ARCHITECT, "architect-2");
  readFiles(s, ARCHITECT, "architect-2", [handoff(s, "plan.md"), handoff(s, "integrity-rules.md")]);
  assert.equal(stop(s, ARCHITECT, "architect-2", architectureReport("a revised design")), null);
  const secondId = loadState(s).architecture.id;
  assert.notEqual(secondId, firstId);
  const again = devDispatch(s);
  assert.equal(decision(again), "deny");
  assert.match(reason(again), new RegExp(`architecture ${secondId} needs a threat review[\\s\\S]*The threat reviews of ${firstId} don't count: each architecture needs its own\\.`));
  startSecurity(s, "Mode: threat", "sec-2");
  assert.equal(handback(s, "sec-2", report(threatYaml("threats: []\n"))), null, "a review that found no threats counts too");
  assert.equal(decision(devDispatch(s)), "ask");

  const plain = proposedSession();
  assert.equal(decision(devDispatch(plain)), "ask", "a plan that touches nothing needs no threat review");
});

// ---------- reports ----------

test("a threat report is checked against the contract and the run's mode", () => {
  const s = proposedSession();
  assert.equal(dispatch(s, "Mode: threat"), null);
  start(s, SECURITY, "sec-t");
  const unread = handback(s, "sec-t", report(threatYaml()));
  assert.equal(decision(unread), "deny");
  assert.match(reason(unread), /read these files in full \(Read tool\) before delivering your review:/);
  readFiles(s, SECURITY, "sec-t", SECURITY_READS(s));

  const cases = [
    ["no YAML", "I found nothing.", /end your response with the Security Report YAML block \(status: REVIEWED or BLOCKED, mode, summary_for_master, checks/],
    ["bad status", report(threatYaml(THREATS, "status: DONE\nmode: threat\n")), /status must be REVIEWED or BLOCKED \(got "DONE"\)/],
    ["wrong mode", report(threatYaml(THREATS, "status: REVIEWED\nmode: code\n")), /mode is code, but master-agent started this run with `Mode: threat`/],
    ["unknown mode", report(threatYaml(THREATS, "status: REVIEWED\nmode: audit\n")), /mode must be one of threat, code, verify \(got "audit"\)/],
    ["no summary", report(threatYaml().replace('summary_for_master: "two threats"\n', "")), /summary_for_master is missing/],
    ["empty checks", report(threatYaml().replace('checks: ["auth flow", "token storage"]', "checks: []")), /checks must list each area you checked, as text, even when you found nothing/],
    ["no threats", report(threatYaml("")), /threats must be a list \(empty when you found none; got nothing\)/],
    ["bad severity", report(threatYaml(THREATS.replace("severity: high", "severity: severe"))), /threats entry 1: severity must be one of critical, high, medium, low \(got "severe"\)/],
    ["bad area", report(threatYaml(THREATS.replace("area: storage", "area: network"))), /threats entry 1: area must be one of auth, user-input, http, storage, other \(got "network"\)/],
    ["design_change text", report(threatYaml(THREATS.replace("design_change: true", 'design_change: "yes"'))), /threats entry 1: design_change must be true or false \(got "yes"\)/],
    ["missing risk", report(threatYaml(THREATS.replace('    risk: "password guessing"\n', ""))), /threats entry 2: risk is missing/],
    ["other mode's key", report(threatYaml(`${THREATS}findings: []\n`)), /findings belongs to a code review, and this run's mode is threat; leave it out/],
    ["unknown key", report(threatYaml(`${THREATS}notes: "x"\n`)), /the report has an unknown key "notes"; its keys are status, mode, summary_for_master, checks, blockers, threats/],
    ["BLOCKED without blockers", report(threatYaml("", "status: BLOCKED\nmode: threat\n")), /status is BLOCKED, so blockers must list what stopped the review/],
    ["REVIEWED with blockers", report(threatYaml(`${THREATS}blockers: ["no access"]\n`)), /status is REVIEWED but blockers lists something/],
  ];
  for (const [what, message, re] of cases) {
    const out = handback(s, "sec-t", message);
    assert.equal(decision(out), "deny", what);
    assert.match(reason(out), re, what);
    // Each case is one refusal; a fresh run per case keeps the send-back allowance.
    start(s, SECURITY, "sec-t");
  }
  assert.equal(loadState(s).security.threatReviews && Object.keys(loadState(s).security.threatReviews).length, 0, "no refused report is recorded");

  assert.equal(handback(s, "sec-t", report(threatYaml('blockers: ["the design text is missing"]\n', "status: BLOCKED\nmode: threat\n"))), null, "a valid BLOCKED report goes through");
  assert.deepEqual(loadState(s).security.threatReviews, {}, "and records no threat review");
  start(s, SECURITY, "sec-t");
  assert.equal(handback(s, "sec-t", report(threatYaml())), null);
  assert.deepEqual(Object.keys(loadState(s).security.threatReviews), [loadState(s).architecture.id]);
});

test("a run without a dispatch on record, and a refusal past the limit, record nothing", () => {
  const s = proposedSession();
  start(s, SECURITY, "sec-x");
  readFiles(s, SECURITY, "sec-x", SECURITY_READS(s));
  const out = handback(s, "sec-x", report(threatYaml()));
  assert.equal(decision(out), "deny");
  assert.match(reason(out), /no security-agent dispatch is on record for this run/);

  assert.equal(dispatch(s, "Mode: threat"), null);
  start(s, SECURITY, "sec-limit");
  readFiles(s, SECURITY, "sec-limit", SECURITY_READS(s));
  const bad = report(threatYaml(THREATS.replace("severity: high", "severity: severe")));
  for (let i = 1; i <= 3; i++) assert.equal(decision(handback(s, "sec-limit", bad)), "deny", `refusal ${i}`);
  assert.equal(handback(s, "sec-limit", bad), null, "let through after 3 refusals");
  assert.equal(loadState(s).security.threatReviews?.[loadState(s).architecture.id], undefined, "with no threat review recorded");
  const [letThrough] = letThroughs(s).filter((l) => l.agentId === "sec-limit");
  assert.equal(letThrough.agent, "security-agent");
  assert.match(letThrough.reason, /threats entry 1: severity must be one of/);
});

test("a code report needs an audit the run ran and valid security findings, which become issues", () => {
  const s = builtSession();
  startSecurity(s, "Mode: code", "sec-c");
  // A REVIEWED code review needs an audit this run ran, whatever its audit key says.
  for (const [what, yaml] of [
    ["an audit it didn't run", codeYaml()],
    ["no audit key", codeYaml("findings: []\n", "")],
  ]) {
    const out = handback(s, "sec-c", report(yaml));
    assert.equal(decision(out), "deny", what);
    assert.match(
      reason(out),
      /this run ran no dependency audit, and a REVIEWED code review needs one\. Run the audit, then report its real command and output; if it can't run \(no network, no lockfile\), report BLOCKED with that reason under blockers/,
      what,
    );
    assert.doesNotMatch(reason(out), /is not an audit this run ran/, what);
    start(s, SECURITY, "sec-c");
  }
  const blockedNoAudit = report(
    'status: BLOCKED\nmode: code\nsummary_for_master: "no audit"\nchecks: ["xss"]\nblockers: ["npm audit failed: ENOTFOUND registry.npmjs.org (no network)"]\n',
  );
  assert.equal(handback(s, "sec-c", blockedNoAudit), null, "a run whose audit couldn't run reports BLOCKED");
  assert.deepEqual(loadState(s).security.codeReviews, [], "which records no code review");
  start(s, SECURITY, "sec-c");

  assert.equal(decision(pre(s, SECURITY, "sec-c", "Bash", { command: "npm  audit   --json" }, "a-1")), "allow");
  const cases = [
    ["missing audit", codeYaml(`findings: []\n`, ""), /audit must be a mapping \{ command, exit_code, counts: \{ critical, high, moderate, low \} \} \(got nothing\)/],
    ["other audit", codeYaml(undefined, AUDIT.replace("npm audit --json", "npm audit --omit=dev")), /audit\.command `npm audit --omit=dev` is not an audit this run ran; it ran: `npm audit --json`/],
    ["not an audit", codeYaml(undefined, AUDIT.replace("npm audit --json", "npm audit fix")), /audit\.command "npm audit fix" is not a dependency audit you may run/],
    ["bad counts", codeYaml(undefined, AUDIT.replace("high: 1", "high: 1.5").replace("low: 2", 'low: "2"')), /audit\.counts\.high must be a whole number of 0 or more \(got 1\.5\)[\s\S]*audit\.counts\.low must be a whole number of 0 or more \(got "2"\)/],
    ["missing count", codeYaml(undefined, AUDIT.replace(", low: 2", "")), /audit\.counts\.low must be a whole number of 0 or more \(got nothing\)/],
    ["bad exit code", codeYaml(undefined, AUDIT.replace("exit_code: 1", "exit_code: one")), /audit\.exit_code must be the command's exit code, an integer \(got "one"\)/],
    ["no findings", codeYaml(""), /findings must be a list \(empty when you found none; got nothing\)/],
    ["wrong category", codeYaml(`findings:\n${FINDING.replace("category: security", "category: logic")}`), /findings entry 1 \("Token logged to the console"\): security-agent may only report category "security" \(got "logic"\)/],
    ["no location", codeYaml(`findings:\n${FINDING.replace('    location: ["src/app/foo.ts:2"]\n', "")}`), /findings entry 1 .*: location is missing; security-agent findings need at least one path:line/],
    ["line past the end", codeYaml(`findings:\n${FINDING.replace("foo.ts:2", "foo.ts:9")}`), /location "src\/app\/foo\.ts:9": the file has 3 lines/],
    ["no fix", codeYaml(`findings:\n${FINDING.replace('    fix: "remove the log"\n', "")}`), /findings entry 1 .*: fix is missing; say what change removes the risk/],
    ["bad ticket", codeYaml(`findings:\n${FINDING.replace("ticket: T-1", "ticket: T-9")}`), /ticket "T-9" is not a ticket of the approved architecture/],
    ["unknown finding key", codeYaml(`findings:\n${FINDING}    cvss: 9\n`), /findings entry 1 .*: it has an unknown key "cvss"/],
    ["threats in code mode", `${codeYaml()}threats: []\n`, /threats belongs to a threat review, and this run's mode is code/],
  ];
  for (const [what, yaml, re] of cases) {
    const out = handback(s, "sec-c", report(yaml));
    assert.equal(decision(out), "deny", what);
    assert.match(reason(out), re, what);
    start(s, SECURITY, "sec-c");
  }
  assert.deepEqual(loadIssues(s), [], "no refused report records an issue");

  assert.equal(handback(s, "sec-c", report(codeYaml())), null, "a valid code review goes through");
  const issues = loadIssues(s);
  assert.deepEqual(
    issues.map((i) => [i.id, i.source, i.runId, i.category, i.severity, i.blocking, i.status, i.fix, i.ticket, i.location]),
    [
      ["ISS-1", "security-agent", "sec-c", "security", "high", true, "open", "remove the log", "T-1", ["src/app/foo.ts:2"]],
      ["ISS-2", "security-agent", "sec-c", "security", "low", false, "open", "show a generic message", null, ["src/app/app.ts:1"]],
    ],
  );
  assert.equal(issues[0].architectureId, loadState(s).architecture.id);
  const [review] = loadState(s).security.codeReviews;
  assert.deepEqual({ ...review, at: undefined }, {
    run: "sec-c",
    at: undefined,
    architectureId: loadState(s).architecture.id,
    summary: "one high finding",
    checks: ["xss", "secrets", "dependencies"],
    issues: [{ id: "ISS-1", severity: "high" }, { id: "ISS-2", severity: "low" }],
    audit: { command: "npm audit --json", exit_code: 1, counts: { critical: 0, high: 1, moderate: 0, low: 2 } },
  });

  // Delivered as the final message instead, the report is checked at SubagentStop.
  startSecurity(s, "Mode: code", "sec-c2");
  assert.equal(decision(pre(s, SECURITY, "sec-c2", "Bash", { command: "npm audit --json" }, "a-2")), "allow");
  const blocked = stop(s, SECURITY, "sec-c2", report(codeYaml(`findings:\n${FINDING.replace("severity: high", "severity: urgent")}`)));
  assert.equal(decision(blocked), "block");
  assert.match(reason(blocked), /severity must be one of critical, high, medium, low/);
  assert.equal(stop(s, SECURITY, "sec-c2", report(codeYaml("findings: []\n"))), null, "a review with no findings is valid");
  assert.equal(loadIssues(s).length, 2);
  assert.deepEqual(loadState(s).security.codeReviews.at(-1).issues, []);
});

test("a verify report moves each listed issue from fixed to verified or reopened", () => {
  const s = builtSession();
  const finding = { title: "Token logged", severity: "high", category: "security", files: ["src/app/foo.ts"], location: ["src/app/foo.ts:2"], expected: "a", actual: "b", fix: "c" };
  recordFindings(s, { source: "security-agent", runId: "sec-c", architectureId: loadState(s).architecture.id, findings: [finding, { ...finding, title: "Other" }] });
  for (const id of ["ISS-1", "ISS-2"]) {
    setIssueStatus(s, id, "fixing", { by: "lead" });
    setIssueStatus(s, id, "fixed", { by: "dev" });
  }
  const issuesFile = path.join(DATA, "handoff", s, "security-issues-sec-v.md");
  const context = startSecurity(s, "Mode: verify\nIssues: ISS-1, ISS-2", "sec-v", [issuesFile]);
  assert.match(context, /- issues to verify: .*security-issues-sec-v\.md/);
  assert.match(context, /a re-check of the fixed security issues ISS-1, ISS-2/);
  const markdown = readFileSync(issuesFile, "utf8");
  assert.match(markdown, /^# Security issues to verify\n\n## ISS-1: Token logged\n[\s\S]*- Suggested fix: c\n[\s\S]*## ISS-2: Other/);

  const entry = (id, result = "verified", evidence = "src/app/foo.ts:2 no longer logs") =>
    `  - id: ${id}\n    result: ${result}\n    evidence: ${JSON.stringify(evidence)}\n`;
  const cases = [
    ["missing entry", verifyYaml(entry("ISS-1")), /verified has no entry for ISS-2/],
    ["other issue", verifyYaml(entry("ISS-1") + entry("ISS-2") + entry("ISS-7")), /verified entry 3: "ISS-7" is not one of this run's issues \(ISS-1, ISS-2\)/],
    ["twice", verifyYaml(entry("ISS-1") + entry("ISS-2") + entry("ISS-1")), /ISS-1 is listed more than once/],
    ["bad result", verifyYaml(entry("ISS-1", "fixed") + entry("ISS-2")), /verified entry 1: result must be verified or reopened \(got "fixed"\)/],
    ["no evidence", verifyYaml(entry("ISS-1", "verified", "") + entry("ISS-2")), /verified entry 1: evidence is missing; give path:line or explain what you checked/],
    ["not a list", verifyYaml("  {}\n").replace("verified:\n  {}", "verified: {}"), /verified must be a list with one entry per issue you re-checked/],
    ["audit in verify mode", `${verifyYaml(entry("ISS-1") + entry("ISS-2"))}${AUDIT}`, /audit belongs to a code review, and this run's mode is verify/],
  ];
  for (const [what, yaml, re] of cases) {
    const out = handback(s, "sec-v", report(yaml));
    assert.equal(decision(out), "deny", what);
    assert.match(reason(out), re, what);
    start(s, SECURITY, "sec-v");
  }
  assert.deepEqual(loadIssues(s).map((i) => i.status), ["fixed", "fixed"]);

  assert.equal(handback(s, "sec-v", report(verifyYaml(entry("ISS-1") + entry("ISS-2", "reopened", "src/app/foo.ts:2 still logs the token")))), null);
  const [one, two] = loadIssues(s);
  assert.deepEqual([one.status, one.history.at(-1).by, one.history.at(-1).note], ["verified", "sec-v", "src/app/foo.ts:2 no longer logs"]);
  assert.deepEqual([two.status, two.history.at(-1).by, two.history.at(-1).note], ["reopened", "sec-v", "src/app/foo.ts:2 still logs the token"]);
  assert.deepEqual(
    loadState(s).security.verifications.map((v) => v.results.map((r) => [r.id, r.result, r.recorded])),
    [[["ISS-1", "verified", true], ["ISS-2", "reopened", true]]],
  );

  // An issue that moved since the dispatch can't be verified.
  setIssueStatus(s, "ISS-2", "fixing", { by: "lead-2" });
  setIssueStatus(s, "ISS-2", "fixed", { by: "dev" });
  startSecurity(s, "Mode: verify\nIssues: ISS-2", "sec-v2", [path.join(DATA, "handoff", s, "security-issues-sec-v2.md")]);
  setIssueStatus(s, "ISS-2", "reopened", { by: "test" });
  const moved = handback(s, "sec-v2", report(verifyYaml(entry("ISS-2"))));
  assert.equal(decision(moved), "deny");
  assert.match(reason(moved), /ISS-2 is reopened now, so it can't be verified or reopened/);
});

// ---------- records ----------

test("the records file's Security review section shows the requirement, the threat review, code reviews and verifications", () => {
  const plain = proposedSession();
  assert.equal(
    section(readRecords(plain), "Security review"),
    [
      "- Threat review required: no; the plan declares no security area and names none of the keywords.",
      `- Threat review of architecture ${loadState(plain).architecture.id}: none yet.`,
      "",
      "Code reviews:",
      "- none",
      "",
      "Verifications:",
      "- none",
    ].join("\n"),
  );
  const text = readRecords(plain);
  assert.match(text, /## Current fix batch\n\n[\s\S]*\n\n## Security review\n\n/, "after every earlier section");

  const s = proposedSession(planReport({ ac: "the user logs in", relevance: 'security_relevance:\n  touches: [auth]\n  reason: "a login form"\n' }));
  const architectureId = loadState(s).architecture.id;
  assert.match(
    section(readRecords(s), "Security review"),
    new RegExp(
      "^- Threat review required: yes, the plan touches auth \\(declared in security_relevance: auth; keywords: logs in\\)\\.\n" +
        `- Threat review of architecture ${architectureId}: none yet; developer-agent can't start for it until one is recorded\\.`,
    ),
  );
  startSecurity(s, "Mode: threat", "sec-r");
  assert.equal(handback(s, "sec-r", report(threatYaml())), null);
  start(s, DEV_AGENT, LEAD);
  passBuildGate(s, LEAD);
  startSecurity(s, "Mode: code", "sec-rc");
  assert.equal(decision(pre(s, SECURITY, "sec-rc", "Bash", { command: "npm audit --json" }, "a-r")), "allow");
  assert.equal(handback(s, "sec-rc", report(codeYaml())), null);
  for (const id of ["ISS-1", "ISS-2"]) {
    setIssueStatus(s, id, "fixing", { by: "lead" });
    setIssueStatus(s, id, "fixed", { by: "dev" });
  }
  startSecurity(s, "Mode: verify\nIssues: ISS-1, ISS-2", "sec-rv", [path.join(DATA, "handoff", s, "security-issues-sec-rv.md")]);
  const entries = '  - id: ISS-1\n    result: verified\n    evidence: "gone"\n  - id: ISS-2\n    result: reopened\n    evidence: "still there"\n';
  assert.equal(handback(s, "sec-rv", report(verifyYaml(entries))), null);

  const records = section(readRecords(s), "Security review").split("\n");
  const state = loadState(s);
  const threat = state.security.threatReviews[architectureId];
  const [code] = state.security.codeReviews;
  const [verification] = state.security.verifications;
  assert.deepEqual(records, [
    "- Threat review required: yes, the plan touches auth (declared in security_relevance: auth; keywords: logs in).",
    `- Threat review of architecture ${architectureId}: ${threat.at}, run sec-r: 2 threats (critical 0, high 1, medium 1, low 0); design changes: "Token kept in localStorage".`,
    "",
    "Code reviews:",
    `- ${code.at}, run sec-rc, architecture ${architectureId}: findings critical: none; high: ISS-1; medium: none; low: ISS-2; ` +
      "audit `npm audit --json` exit code 1: critical 0, high 1, moderate 0, low 2",
    "",
    "Verifications:",
    `- ${verification.at}, run sec-rv: ISS-1 verified, ISS-2 reopened`,
  ]);
  assert.ok(existsSync(handoff(s, "records.md")));
});
