// Tests for plan-agent's runs (lib/plan-runs.mjs, hooks/checks/reports/plan.mjs, the
// plan-agent and architect-agent parts of hooks/checks/dispatch.mjs and
// hooks/subagent-start.mjs, hooks/checks/plan-gate.mjs, hooks/checks/reports/architect.mjs):
// question ids, the answer gate on plan-agent's dispatch, a new request that drops the old
// plan, re-plans as drafts whose changes_from_previous matches the hook's own diff, the
// human's approval of a draft at architect-agent's dispatch (one at a time, with an
// expiry), intent_confirmed_by_human backed by the `Confirm plan` question, no resume of
// plan-agent or architect-agent by SendMessage, and the plan an architect-agent run
// started on. Run: node --test tests/plan-runs.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const SCRIPT = path.resolve("plugins/angular-kit/hooks/guardrails.mjs");
const START = path.resolve("plugins/angular-kit/hooks/subagent-start.mjs");
const PROJECT = mkdtempSync(path.join(tmpdir(), "angular-kit-plan-project-"));
mkdirSync(path.join(PROJECT, "src", "app"), { recursive: true });
writeFileSync(path.join(PROJECT, "package.json"), '{\n  "name": "fixture",\n  "dependencies": {\n    "@angular/core": "^19.2.0"\n  }\n}\n');
const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-plan-data-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;

const {
  answeredQuestionIds,
  checkChangesFromPrevious,
  checkPendingQuestions,
  describeCandidate,
  diffPlanParts,
  isNewRequest,
  pendingPlanApprovals,
  PLAN_PROMPT_TTL_MS,
  planParts,
  recordPlanApprovalDispatch,
  recordPlanResetDispatch,
  pendingPlanResets,
} = await import("../plugins/angular-kit/lib/plan-runs.mjs");
const { loadState } = await import("../plugins/angular-kit/lib/workflow-state.mjs");


const MASTER = "angular-agentic-kit:master-agent";
const PLAN = "angular-agentic-kit:plan-agent";
const ARCHITECT = "angular-agentic-kit:architect-agent";
let sessionCounter = 0;
const newSession = () => `plan-s${++sessionCounter}`;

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
const decision = (out) => out?.hookSpecificOutput?.permissionDecision ?? out?.decision ?? "none";
const reason = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? out?.reason ?? "";

const stop = (session, agentId, message, agent = PLAN) =>
  run({ session_id: session, hook_event_name: "SubagentStop", agent_type: agent, agent_id: agentId, last_assistant_message: message, stop_hook_active: true });
const handback = (session, agentId, message) =>
  run({ session_id: session, hook_event_name: "PreToolUse", agent_type: PLAN, agent_id: agentId, tool_name: "SubagentHandback", tool_input: { message } });
const start = (session, agent, agentId, extra = {}) =>
  runScript(START, { session_id: session, hook_event_name: "SubagentStart", agent_type: agent, agent_id: agentId, ...extra }).hookSpecificOutput.additionalContext;
// caller null: the main session without --agent.
const dispatch = (session, subagent_type, prompt = "Plan it.", caller = MASTER, { toolUseId = `tu-${++sessionCounter}`, transcript } = {}) =>
  run({
    session_id: session,
    hook_event_name: "PreToolUse",
    ...(caller && { agent_type: caller }),
    tool_name: "Agent",
    tool_input: { subagent_type, description: "task", prompt },
    tool_use_id: toolUseId,
    ...(transcript && { transcript_path: transcript }),
  });
const sendMessage = (session, to, caller = MASTER) =>
  run({ session_id: session, hook_event_name: "PreToolUse", ...(caller && { agent_type: caller }), tool_name: "SendMessage", tool_input: { to, summary: "more", message: "Go on." } });
// A session transcript in which the tool calls `ended` got their result (a refused prompt).
function transcriptWith(ended) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "angular-kit-plan-transcript-")), "session.jsonl");
  const lines = ended.map((id) =>
    JSON.stringify({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: "The user doesn't want to proceed with this tool use." }] },
    }),
  );
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

// plan-agent's questions to the human. confirmQuestion is the `Confirm plan` question
// listing acIds; QUESTION any other question.
const confirmQuestion = (acIds = ["AC-1", "AC-2"]) => ({
  question: `Is this the plan?\nAcceptance criteria: ${acIds.join(", ")}`,
  header: "Confirm plan",
  multiSelect: false,
  options: [{ label: "Confirm Plan" }, { label: "Request Adjustments" }],
});
const QUESTION = { question: "Paginate the list?", header: "Paging", multiSelect: false, options: [{ label: "Yes" }, { label: "No" }] };
const askAnswer = (session, agentId, answer = "Confirm Plan", { agent = PLAN, question = confirmQuestion() } = {}) =>
  run({
    session_id: session,
    hook_event_name: "PostToolUse",
    agent_type: agent,
    ...(agentId && { agent_id: agentId }),
    tool_name: "AskUserQuestion",
    tool_input: { questions: [question] },
    tool_response: { questions: [question], answers: { [question.question]: answer } },
  });
const ask = (session, agentId, toolInput) =>
  run({ session_id: session, hook_event_name: "PreToolUse", agent_type: PLAN, agent_id: agentId, tool_name: "AskUserQuestion", tool_input: toolInput });

const ACS =
  'acceptance_criteria:\n  - id: AC-1\n    description: "the store holds the items"\n    verify: "unit test"\n' +
  '  - id: AC-2\n    description: "the app shows the items"\n    verify: "browser"\n';
const PAGED_ACS = ACS.replace("the app shows the items", "the app shows 20 items per page");
const questions = (...ids) => `verification_brief:\n  pending_questions:\n${ids.map((id) => `    - id: ${id}\n      question: "question ${id}?"\n`).join("")}`;
const change = ({ part = "AC-2", text = "the list shows 20 items per page", causedBy = "Q-1", knockOn = false } = {}) =>
  `  - part: "${part}"\n    change: "${text}"\n    caused_by: "${causedBy}"\n    knock_on: ${knockOn}\n`;
const changes = (...entries) => `changes_from_previous:\n${entries.join("")}`;
const plan = (status, { confirmed = status === "VERIFIED_PLAN", brief = "", extra = "", acs = ACS, constraints = "[]" } = {}) =>
  "Plan...\n```yaml\n" +
  `status: ${status}\nintent_confirmed_by_human: ${confirmed}\n` +
  'summary_for_master: "a list of items"\nangular_context:\n  version: "19.2.0"\n' +
  brief +
  'evidence:\n  - claim: "Angular 19.2"\n    source: "package.json:4"\n    quote: \'"@angular/core": "^19.2.0"\'\n' +
  acs +
  `constraints: ${constraints}\n` +
  extra +
  "```";
const ASKING = plan("DRAFT_PLAN", { brief: questions("Q-1", "Q-2") });
const ANSWERS = 'Original request: "list the items"\n\nHuman answers\n- Q-1: "Paginate, 20 per page."\n- Q-2: "Keep the old API."\n\nHuman notes\n1. (plan, Q-1) "Paginate, 20 per page."';
const OLD_API = '["the old /items API stays"]';
const REPLAN = plan("DRAFT_PLAN", {
  acs: PAGED_ACS,
  constraints: OLD_API,
  extra: changes(change(), change({ part: "constraints", text: "the old /items API stays", causedBy: "Q-2", knockOn: true })),
});
const ARCHITECTURE = 'Architecture...\n```yaml\nstatus: ARCHITECTURE_PROPOSED\nsummary_for_master: "a design"\n```';

// A session whose first plan-agent run returned a draft with Q-1 and Q-2.
function askedSession() {
  const s = newSession();
  start(s, PLAN, "plan-1");
  assert.equal(stop(s, "plan-1", ASKING), null, "the draft with questions checks out");
  return s;
}

// A session with a re-planned draft, ready for the human's approval.
function candidateSession() {
  const s = askedSession();
  assert.equal(dispatch(s, PLAN, ANSWERS), null);
  start(s, PLAN, "plan-2");
  assert.equal(stop(s, "plan-2", REPLAN), null, "the re-plan checks out");
  return s;
}

// A session whose first plan the human confirmed with `Confirm plan`.
function verifiedSession() {
  const s = newSession();
  start(s, PLAN, "plan-1");
  askAnswer(s, "plan-1");
  assert.equal(stop(s, "plan-1", plan("VERIFIED_PLAN")), null, "the confirmed first plan checks out");
  return s;
}

test("pending questions need unique Q-n ids and a question; the latest draft's ids are recorded", () => {
  assert.deepEqual(checkPendingQuestions({ verification_brief: { pending_questions: [] } }, "DRAFT_PLAN"), { problems: [], questionIds: [] });
  assert.deepEqual(checkPendingQuestions({}, "VERIFIED_PLAN"), { problems: [], questionIds: [] });
  const bad = checkPendingQuestions(
    { verification_brief: { pending_questions: [{ id: "Q-1", question: "a?" }, { id: "Q-1", question: "b?" }, { id: "Q2", question: "c?" }, { id: "Q-3" }, "plain text?"] } },
    "DRAFT_PLAN",
  );
  assert.deepEqual(bad.questionIds, ["Q-1", "Q-3"]);
  assert.deepEqual(bad.problems, [
    "Q-1 is listed more than once in pending_questions",
    'pending_questions entry 3: id must look like Q-1 (got "Q2")',
    "Q-3 has no question text",
    'pending_questions entry 5 must be a mapping with id: Q-5 and question: "..." (got "plain text?")',
  ]);
  assert.match(
    checkPendingQuestions({ verification_brief: { pending_questions: [{ id: "Q-1", question: "a?" }] } }, "VERIFIED_PLAN").problems.join(),
    /a VERIFIED_PLAN has no pending questions/,
  );

  const s = newSession();
  start(s, PLAN, "plan-1");
  const out = stop(s, "plan-1", plan("DRAFT_PLAN", { brief: questions("Q-1", "Q-1") }));
  assert.equal(decision(out), "block");
  assert.match(reason(out), /the plan's questions or changes don't check out: \n {2}- Q-1 is listed more than once in pending_questions/);
  assert.equal(stop(s, "plan-1", ASKING), null);
  const state = loadState(s);
  assert.deepEqual(state.lastPlanReport.questionIds, ["Q-1", "Q-2"]);
  assert.equal(state.lastPlanReport.status, "DRAFT_PLAN");
  assert.equal(state.candidatePlan, null, "a draft with open questions is no candidate");
  assert.equal(decision(dispatch(s, ARCHITECT)), "deny", "and unlocks no architect");
});

test("plan-agent's next start needs a Human answers entry for every question of the last draft", () => {
  const s = askedSession();
  const none = dispatch(s, PLAN, "Original request verbatim. Re-plan.");
  assert.equal(decision(none), "deny");
  assert.match(reason(none), /plan-agent's last plan \(DRAFT_PLAN \w+\) asked Q-1, Q-2, and this prompt has no answer for Q-1, Q-2\./);
  assert.match(reason(none), /add a "Human answers" section to the prompt with one line per question, for example Q-1: "<the human's answer, word for word>"/);
  assert.match(reason(none), /If the human asked for new work instead, put `Request: new` on the prompt's first line/);

  const one = dispatch(s, PLAN, 'Human answers\nQ-1: "Paginate."');
  assert.equal(decision(one), "deny");
  assert.match(reason(one), /has no answer for Q-2\./);
  assert.equal(decision(dispatch(s, PLAN, 'Human answers\nQ-1: "Paginate."\nQ-2:')), "deny", "an empty answer is no answer");
  assert.equal(decision(dispatch(s, PLAN, 'Q-1: "Paginate."\nQ-2: "Keep it."')), "deny", "answers outside a Human answers section don't count");
  assert.equal(decision(dispatch(s, PLAN, "Re-plan.", null)), "deny", "the main session gets the same gate");
  assert.equal(decision(dispatch(s, PLAN, "Re-plan.\nRequest: new")), "deny", "the new-request line counts only as the first line");
  assert.equal(dispatch(s, PLAN, ANSWERS, null), null);
  assert.equal(dispatch(s, PLAN, ANSWERS), null);

  const fresh = newSession();
  assert.equal(dispatch(fresh, PLAN, "Plan it."), null, "no draft with questions on record: no answers needed");
});

test("the Human answers section is read line by line", () => {
  const ids = (prompt) => [...answeredQuestionIds(prompt)].sort();
  assert.deepEqual(ids('## Human answers\n- Q-1: "a"\n* Q-2: b\n1. Q-3: c\n**Q-4**: d'), ["Q-1", "Q-2", "Q-3", "Q-4"]);
  assert.deepEqual(ids('**Human answers:**\n\nQ-1: "first line\n  goes on here"\n\nQ-2: "b"'), ["Q-1", "Q-2"]);
  assert.deepEqual(ids('Human answers\nQ-1: "a"\nHuman notes\nQ-2: "b"'), ["Q-1"], "the first other line ends the section");
  assert.deepEqual(ids("Human answers\nQ-1:\nQ-2 \"b\""), [], "an id needs a colon and an answer");
  assert.deepEqual(ids("Q-1: a"), []);
});

test("a new request is marked by the prompt's first non-empty line", () => {
  assert.equal(isNewRequest("Request: new\nOriginal request: \"x\""), true);
  assert.equal(isNewRequest("\n  request:  NEW  \nx"), true);
  assert.equal(isNewRequest("Original request\nRequest: new"), false);
  assert.equal(isNewRequest("Request: newer"), false);
  assert.equal(isNewRequest(undefined), false);
});

test("a new request asks the human to drop the old plan and its open questions, and plan-agent's start drops them", () => {
  const s = askedSession();
  const draftId = loadState(s).lastPlanReport.id;
  const out = dispatch(s, PLAN, 'Request: new\nOriginal request: "export the items"', MASTER, { toolUseId: "new-1" });
  assert.equal(decision(out), "ask");
  assert.equal(
    reason(out),
    "angular-agentic-kit guardrail: start plan-agent on a new request (`Request: new`)? Allowing this start drops the session's plan work, and plan-agent starts a first plan:\n" +
      `  - the open questions Q-1, Q-2 of DRAFT_PLAN ${draftId}\n` +
      "Approve only if the human asked for new work and agreed to drop the old plan and its open questions.",
  );
  assert.equal(pendingPlanResets(s).length, 1, "the dispatch the human was asked about is recorded");
  const second = dispatch(s, PLAN, "Request: new\nsomething else", MASTER, { toolUseId: "new-2" });
  assert.equal(decision(second), "deny", "one new-request dispatch at a time");
  assert.match(reason(second), /another new-request dispatch of plan-agent \(made at \S+\) is waiting for the human's answer or for its run to start/);

  const context = start(s, PLAN, "plan-new");
  assert.match(context, /# Plan run\n\nmaster-agent started you on a new request: the session's old plan work was dropped, as the human allowed\. This is the session's first plan\./);
  const state = loadState(s);
  assert.equal(state.lastPlanReport, null);
  assert.equal(state.planRun.previous, null);
  assert.equal(pendingPlanResets(s).length, 0, "the start took the dispatch");
  askAnswer(s, "plan-new");
  assert.equal(stop(s, "plan-new", plan("VERIFIED_PLAN")), null, "a first plan again: the human's confirmation verifies it");
  assert.equal(loadState(s).verifiedPlan.acIds.join(), "AC-1,AC-2");
});

test("a new request drops a verified plan with its architecture, a candidate and an approval asked for it", () => {
  const verified = verifiedSession();
  const planId = loadState(verified).verifiedPlan.id;
  const out = dispatch(verified, PLAN, "Request: new\nNew work.");
  assert.equal(decision(out), "ask");
  assert.match(reason(out), new RegExp(`  - the verified plan ${planId} \\(recorded \\S+\\)\n`));
  start(verified, PLAN, "plan-2");
  assert.equal(loadState(verified).verifiedPlan, null, "the approved start dropped the verified plan");
  assert.equal(decision(dispatch(verified, ARCHITECT)), "deny", "and architect-agent has nothing to design from");

  const s = candidateSession();
  const candidateId = loadState(s).candidatePlan.id;
  assert.equal(decision(dispatch(s, ARCHITECT)), "ask");
  const text = reason(dispatch(s, PLAN, "Request: new\nNew work."));
  assert.match(text, new RegExp(`  - the plan awaiting the human's approval, ${candidateId}\n  - the approval of plan ${candidateId} asked at architect-agent's dispatch\n`));
});

test("a new request with nothing on record needs no prompt, and a dispatch without the line keeps re-planning", () => {
  const fresh = newSession();
  assert.equal(dispatch(fresh, PLAN, "Request: new\nList the items."), null);
  assert.equal(pendingPlanResets(fresh).length, 0);

  const s = verifiedSession();
  assert.equal(dispatch(s, PLAN, "Re-plan: the human wants paging.\n\nHuman notes\n1. paging"), null, "no open questions: a re-plan needs no answers");
  assert.match(start(s, PLAN, "plan-2"), /This run is a re-plan: plan-agent's VERIFIED_PLAN/);
});

test("a plain plan-agent dispatch let through drops a pending new request, so its run drops nothing", () => {
  const s = verifiedSession();
  const planId = loadState(s).verifiedPlan.id;
  assert.equal(decision(dispatch(s, PLAN, "Request: new\nNew work.")), "ask");
  assert.equal(pendingPlanResets(s).length, 1);
  // The human refused that prompt (in a transcript the hook couldn't read); master-agent re-plans instead.
  assert.equal(dispatch(s, PLAN, "Re-plan.\n\nHuman notes\n1. paging"), null);
  assert.equal(pendingPlanResets(s).length, 0);
  assert.match(start(s, PLAN, "plan-2"), /This run is a re-plan: plan-agent's VERIFIED_PLAN/);
  assert.equal(loadState(s).verifiedPlan.id, planId, "the plan the human didn't allow to drop is kept");
});

test("a new-request start keeps the old plan work when it changed after the human was asked", () => {
  const s = askedSession();
  // The human was asked about other plan work than what is on record now (a run reported in between).
  assert.equal(recordPlanResetDispatch(s, { toolUseId: "new-1", key: JSON.stringify(["gone", null, null, "gone", "then"]) }, null), null);
  const context = start(s, PLAN, "plan-new");
  assert.match(context, /but the session's plan work changed after the human allowed dropping it, so it was kept, and this run is a re-plan of it/);
  assert.equal(loadState(s).lastPlanReport.questionIds.join(), "Q-1,Q-2", "nothing was dropped");
  assert.equal(pendingPlanResets(s).length, 0, "the start took the dispatch");
});

test("a re-plan must be a DRAFT_PLAN whose changes_from_previous matches what the hook finds changed", () => {
  const s = askedSession();
  const previousId = loadState(s).lastPlanReport.id;
  assert.equal(dispatch(s, PLAN, ANSWERS), null);
  assert.match(start(s, PLAN, "plan-2"), /# Plan run\n\nThis run is a re-plan: plan-agent's DRAFT_PLAN \w+ .* The guardrail compares your plan with the fact-checked plan \w+: .* Its questions were Q-1, Q-2/);

  askAnswer(s, "plan-2");
  const verified = stop(s, "plan-2", plan("VERIFIED_PLAN", { extra: changes(change()) }));
  assert.equal(decision(verified), "block");
  assert.match(reason(verified), /this run is a re-plan: a plan-agent report \(DRAFT_PLAN, [^)]+\) was on record when it started\. A re-plan is always a DRAFT_PLAN/);
  assert.equal(loadState(s).verifiedPlan, null, "a re-plan never verifies a plan, even after asking the human");

  const bare = stop(s, "plan-2", plan("DRAFT_PLAN", { acs: PAGED_ACS, constraints: OLD_API }));
  assert.equal(decision(bare), "block");
  assert.match(
    reason(bare),
    new RegExp(`changes_from_previous leaves out AC-2, which changed since plan ${previousId}: description "the app shows the items" → "the app shows 20 items per page"`),
  );
  assert.match(reason(bare), new RegExp(`changes_from_previous leaves out constraints, which changed since plan ${previousId}: added "the old /items API stays"`));
  assert.equal(loadState(s).candidatePlan, null);

  const claimed = stop(
    s,
    "plan-2",
    plan("DRAFT_PLAN", {
      acs: PAGED_ACS,
      constraints: OLD_API,
      extra: changes(change(), change({ part: "constraints", causedBy: "Q-2" }), change({ part: "AC-1, angular_context.version", causedBy: "Q-1", knockOn: true })),
    }),
  );
  assert.equal(decision(claimed), "block");
  assert.match(reason(claimed), new RegExp(`changes_from_previous entry 3 names AC-1 as changed, but it is the same as in plan ${previousId}`));
  assert.match(reason(claimed), /changes_from_previous entry 3 names angular_context\.version as changed, but it is the same/);

  // A run is sent back at most three times, so the causes are checked in another session.
  const other = askedSession();
  dispatch(other, PLAN, ANSWERS);
  start(other, PLAN, "plan-2");
  const wrongCause = stop(
    other,
    "plan-2",
    plan("DRAFT_PLAN", { acs: PAGED_ACS, constraints: OLD_API, extra: changes(change({ causedBy: "Q-7" }), change({ part: "constraints", causedBy: "the architect" })) }),
  );
  assert.equal(decision(wrongCause), "block");
  assert.match(reason(wrongCause), /caused_by Q-7 is neither a question of the previous plan nor one this run asked the human \(Q-1, Q-2\)/);
  assert.match(reason(wrongCause), /caused_by must be a question id \(Q-1, of the previous plan or one this run asked the human\) or a Human notes entry \(Human note 2\), got "the architect"/);

  assert.equal(stop(s, "plan-2", REPLAN), null, "a re-plan that lists exactly what changed passes");
  const candidate = loadState(s).candidatePlan;
  assert.equal(candidate.replan, true);
  assert.equal(candidate.previousId, previousId);
  assert.deepEqual(candidate.acs, [
    { id: "AC-1", description: "the store holds the items" },
    { id: "AC-2", description: "the app shows 20 items per page" },
  ]);
  assert.deepEqual(candidate.changes, [
    { part: "AC-2", change: "the list shows 20 items per page", causedBy: "Q-1", knockOn: false },
    { part: "constraints", change: "the old /items API stays", causedBy: "Q-2", knockOn: true },
  ]);
  assert.deepEqual(candidate.diff, [
    { part: "AC-2", what: 'description "the app shows the items" → "the app shows 20 items per page"' },
    { part: "constraints", what: 'added "the old /items API stays"' },
  ]);
});

test("a re-plan that changes nothing may leave changes_from_previous empty, and may cite its own questions", () => {
  const s = askedSession();
  dispatch(s, PLAN, ANSWERS);
  start(s, PLAN, "plan-2");
  assert.equal(stop(s, "plan-2", plan("DRAFT_PLAN")), null, "no difference, no changes");
  assert.deepEqual(loadState(s).candidatePlan.diff, []);

  const own = askedSession();
  dispatch(own, PLAN, ANSWERS);
  start(own, PLAN, "plan-2");
  const reused = ask(own, "plan-2", { questions: [{ ...QUESTION, header: "Q-2" }] });
  assert.equal(decision(reused), "deny");
  assert.match(reason(reused), /Q-2 is a question id of the previous draft; give this run's own questions new ids, after Q-2/);
  const q3 = { ...QUESTION, header: "Q-3" };
  assert.equal(ask(own, "plan-2", { questions: [q3] }), null);
  askAnswer(own, "plan-2", "Yes", { question: q3 });
  assert.equal(stop(own, "plan-2", plan("DRAFT_PLAN", { acs: PAGED_ACS, extra: changes(change({ causedBy: "Q-3" })) })), null, "Q-3, asked in this run, is a cause");
});

test("changes_from_previous entries are checked; a first plan has none", () => {
  const first = checkChangesFromPrevious({ changes_from_previous: [{ part: "AC-1", change: "x", caused_by: "Q-1", knock_on: false }] }, { replan: false });
  assert.match(first.problems.join(), /this is the session's first plan/);
  assert.deepEqual(checkChangesFromPrevious({ changes_from_previous: [] }, { replan: false }).problems, []);
  const entries = checkChangesFromPrevious(
    { changes_from_previous: [{ part: "", change: "x", caused_by: "Human notes 4", knock_on: "yes", why: "?" }, { part: "AC-1", change: "y", caused_by: "human note 2", knock_on: true }] },
    { replan: true, previousQuestionIds: [] },
  );
  assert.deepEqual(entries.problems, [
    'changes_from_previous entry 1: unknown key "why"; only part, change, caused_by, knock_on',
    "changes_from_previous entry 1 has no part (what changed, for example AC-3, constraints or angular_context.styling)",
    'changes_from_previous entry 1: knock_on must be true (a change beyond what the answer asked) or false, got "yes"',
  ]);
  assert.match(
    checkChangesFromPrevious({ changes_from_previous: [{ part: "AC-1", change: "y", caused_by: "Q-1", knock_on: true }] }, { replan: true, previousQuestionIds: [] }).problems.join(),
    /caused_by Q-1 is neither a question of the previous plan nor one this run asked the human; none was asked/,
  );
  assert.deepEqual(
    checkChangesFromPrevious({ changes_from_previous: [{ part: "AC-1", change: "y", caused_by: "Q-4", knock_on: false }] }, { replan: true, ownQuestionIds: ["Q-4"] }).problems,
    [],
  );
  assert.deepEqual(checkChangesFromPrevious({ changes_from_previous: { part: "AC-1" } }, { replan: true }).problems, [
    "changes_from_previous must be a list of { part, change, caused_by: Q-n or Human note <n>, knock_on: true | false }",
  ]);
  // A parent part covers its keys, and a list of parts covers each.
  const diff = [{ part: "angular_context.styling", what: "x" }, { part: "AC-3", what: "added" }, { part: "AC-4", what: "removed" }];
  const covered = checkChangesFromPrevious(
    {
      changes_from_previous: [
        { part: "angular_context", change: "Tailwind", caused_by: "Q-1", knock_on: false },
        { part: "AC-3 and AC-4", change: "split", caused_by: "Q-1", knock_on: true },
        { part: "key_decisions", change: "not compared", caused_by: "Q-1", knock_on: false },
      ],
    },
    { replan: true, previousQuestionIds: ["Q-1"], diff },
  );
  assert.deepEqual(covered.problems, []);
  assert.deepEqual(checkChangesFromPrevious({}, { replan: true, diff }).problems, [
    "changes_from_previous leaves out angular_context.styling, which changed since the previous plan: x",
    "changes_from_previous leaves out AC-3, which changed since the previous plan: added",
    "changes_from_previous leaves out AC-4, which changed since the previous plan: removed",
  ]);

  const s = newSession();
  start(s, PLAN, "plan-1");
  askAnswer(s, "plan-1");
  const out = stop(s, "plan-1", plan("VERIFIED_PLAN", { extra: changes(change()) }));
  assert.equal(decision(out), "block");
  assert.match(reason(out), /changes_from_previous must be empty or left out: this is the session's first plan/);
});

test("diffPlanParts compares criteria by id, constraints as a set, angular_context by key and security_relevance", () => {
  const before = planParts({
    acceptance_criteria: [
      { id: "AC-1", description: "a", verify: "unit test" },
      { id: "AC-2", description: "b", verify: "browser" },
      { id: "AC-3", description: "c", verify: "both" },
    ],
    constraints: ["x", "y"],
    angular_context: { version: "19.2.0", styling: "css" },
  });
  const after = planParts({
    acceptance_criteria: [
      { id: "AC-1", description: " a ", verify: "unit test" },
      { id: "AC-2", description: "b", verify: "both" },
      { id: "AC-4", description: "d", verify: "browser" },
    ],
    constraints: ["y", "x", "z"],
    angular_context: { styling: "tailwind", version: "19.2.0", ssr_enabled: false },
    security_relevance: { touches: ["http"], reason: "an API call" },
  });
  assert.deepEqual(diffPlanParts(before, after), [
    { part: "AC-2", what: 'verify "browser" → "both"' },
    { part: "AC-3", what: 'removed (was "c")' },
    { part: "AC-4", what: 'added: "d" (verify: browser)' },
    { part: "constraints", what: 'added "z"' },
    { part: "angular_context.ssr_enabled", what: "none → false" },
    { part: "angular_context.styling", what: '"css" → "tailwind"' },
    { part: "security_relevance", what: 'none → {"reason":"an API call","touches":["http"]}' },
  ]);
  assert.deepEqual(diffPlanParts(before, before), []);
  // Malformed plans never throw, and compare as what they hold.
  for (const odd of [null, "text", 7, [], { acceptance_criteria: "AC-1", constraints: { a: 1 }, angular_context: "19" }]) {
    assert.doesNotThrow(() => diffPlanParts(planParts(odd), before));
  }
  assert.deepEqual(diffPlanParts(planParts({ angular_context: "19" }), planParts({ angular_context: "20" })), [
    { part: "angular_context", what: '"19" → "20"' },
  ]);
});

test("starting architect-agent on a re-planned draft asks the human with the hook's own diff, knock-on first", () => {
  const s = candidateSession();
  const out = dispatch(s, ARCHITECT, "Design it.", MASTER, { toolUseId: "arch-call-1" });
  assert.equal(decision(out), "ask");
  const text = reason(out);
  const { id, previousId } = loadState(s).candidatePlan;
  assert.match(text, new RegExp(`start architect-agent on plan ${id}\\? It is a re-planned DRAFT_PLAN: plan-agent did not confirm it with the human`));
  assert.match(text, /Acceptance criteria:\n {2}- AC-1: the store holds the items\n {2}- AC-2: the app shows 20 items per page\n/);
  assert.match(
    text,
    new RegExp(
      `Changed since plan ${previousId}, as the guardrail compared the two plans, knock-on changes first:\n` +
        ' {2}- \\[knock-on\\] constraints: added "the old /items API stays" \\(plan-agent: Q-2: the old /items API stays\\)\n' +
        ' {2}- AC-2: description "the app shows the items" → "the app shows 20 items per page" \\(plan-agent: Q-1: the list shows 20 items per page\\)\n',
    ),
  );
  assert.match(text, /Approve only if the human has approved this plan in chat\.$/);
  assert.deepEqual(
    pendingPlanApprovals(s).map((p) => [p.planId, p.toolUseId]),
    [[id, "arch-call-1"]],
    "the candidate the human was asked about is recorded with the Agent call",
  );
  assert.equal(loadState(s).verifiedPlan, null, "asking approves nothing yet");
  const again = dispatch(s, ARCHITECT, "Design it.", MASTER, { toolUseId: "arch-call-2" });
  assert.equal(decision(again), "deny", "a second dispatch while the first waits is refused");
  assert.match(reason(again), new RegExp(`another architect-agent dispatch on plan ${id} \\(made at \\S+\\) is waiting for the human's answer or for its run to start`));
  assert.match(reason(again), /If it was never answered, it expires at \S+\./);
  // The human refused the first prompt: its Agent call ended, so a new dispatch asks again.
  const refused = transcriptWith(["arch-call-1"]);
  assert.equal(decision(dispatch(s, ARCHITECT, "Design it.", MASTER, { toolUseId: "arch-call-3", transcript: refused })), "ask");
  assert.deepEqual(pendingPlanApprovals(s, refused).map((p) => p.toolUseId), ["arch-call-3"]);
  assert.equal(decision(dispatch(s, "angular-agentic-kit:developer-agent:developer-agent")), "deny", "developer-agent still has no verified plan");

  const rendered = describeCandidate({ id: "p", acs: [], changes: [{ part: "key_decisions", change: "k", causedBy: "Q-1", knockOn: false }], replan: true, diff: [] });
  assert.match(rendered, /\n {2}- \(no change in the acceptance criteria, constraints, angular_context or security_relevance\)\nOther changes plan-agent lists, in parts the guardrail doesn't compare:\n {2}- key_decisions \(Q-1\): k\n/);
  assert.match(describeCandidate({ id: "p", acs: [], changes: [], replan: true, diff: null }), /The guardrail has no fact-checked previous plan to compare this one with\. Changes plan-agent lists, knock-on changes first:\n {2}- \(none\)/);
});

test("a pending approval expires, and one whose Agent call ended is dropped", () => {
  const s = newSession();
  const old = Date.now() - PLAN_PROMPT_TTL_MS - 1000;
  assert.equal(recordPlanApprovalDispatch(s, { toolUseId: "old", planId: "p1" }, null, old), null);
  assert.deepEqual(pendingPlanApprovals(s), [], "an approval older than PLAN_PROMPT_TTL_MS is gone");
  assert.equal(recordPlanApprovalDispatch(s, { toolUseId: "fresh", planId: "p1" }, null), null);
  assert.equal(recordPlanApprovalDispatch(s, { toolUseId: "other", planId: "p1" }, null)?.toolUseId, "fresh", "a fresh one blocks another");
  assert.equal(recordPlanApprovalDispatch(s, { toolUseId: "other", planId: "p1" }, transcriptWith(["fresh"])), null, "an ended one doesn't");
});

test("architect-agent's start after the approval makes the candidate the verified plan", () => {
  const s = candidateSession();
  const candidate = loadState(s).candidatePlan;
  assert.match(start(s, ARCHITECT, "arch-early"), /# No verified plan\n\nThis session has no verified plan/);
  assert.equal(loadState(s).verifiedPlan, null, "a start the human was never asked about promotes nothing");
  assert.equal(decision(dispatch(s, ARCHITECT)), "ask");
  start(s, ARCHITECT, "arch-early");
  assert.equal(loadState(s).verifiedPlan, null, "a resume of an earlier run promotes nothing");

  // A pending approval whose Agent call already ended (a refused prompt) is skipped.
  const ended = transcriptWith(pendingPlanApprovals(s).map((p) => p.toolUseId));
  start(s, ARCHITECT, "arch-ended", { transcript_path: ended });
  assert.equal(loadState(s).verifiedPlan, null, "the refused dispatch approves nothing");

  assert.equal(decision(dispatch(s, ARCHITECT)), "ask");
  const context = start(s, ARCHITECT, "arch-1");
  const state = loadState(s);
  assert.equal(state.verifiedPlan.id, candidate.id);
  assert.deepEqual(state.verifiedPlan.acIds, ["AC-1", "AC-2"]);
  assert.match(state.verifiedPlan.approvedByHumanAt, /^\d{4}-/);
  assert.equal(state.candidatePlan, null);
  assert.deepEqual(pendingPlanApprovals(s), []);
  assert.equal(state.architectPlans["arch-1"], candidate.id, "the run is stamped with the plan it starts on");
  assert.equal(state.architectPlans["arch-early"], null);
  assert.match(context, /approved plan: .*plan\.md/);
  assert.doesNotMatch(context, /No verified plan/);
  const handoff = readFileSync(path.join(DATA, "handoff", s, "plan.md"), "utf8");
  assert.match(handoff, new RegExp(`^# Approved plan \\(id ${candidate.id}\\)\n\nThe human approved this plan at \\S+, when master-agent started architect-agent\\. Its status line reads DRAFT_PLAN as plan-agent wrote it; it is the approved plan\\.\n\n\`\`\`yaml\nstatus: DRAFT_PLAN`));
  assert.equal(dispatch(s, ARCHITECT), null, "the verified plan needs no more prompts");

  const records = path.join(DATA, "handoff", s, "records.md");
  assert.equal(decision(run({ session_id: s, hook_event_name: "PreToolUse", agent_type: MASTER, tool_name: "Read", tool_input: { file_path: records } })), "allow");
  assert.match(readFileSync(records, "utf8"), new RegExp(`- Verified plan: ${candidate.id}, recorded \\S+, approved by the human at \\S+ when architect-agent started`));
});

test("a first-plan draft with no questions is approved the same way, and the records show open questions and the candidate", () => {
  const s = newSession();
  start(s, PLAN, "plan-1");
  assert.equal(stop(s, "plan-1", plan("DRAFT_PLAN")), null);
  const out = dispatch(s, ARCHITECT);
  assert.equal(decision(out), "ask");
  assert.match(reason(out), /It is a DRAFT_PLAN: plan-agent did not confirm it/);
  assert.doesNotMatch(reason(out), /Changed since/, "a first plan has no previous one");

  const readRecords = (session) => {
    const file = path.join(DATA, "handoff", session, "records.md");
    run({ session_id: session, hook_event_name: "PreToolUse", agent_type: MASTER, tool_name: "Read", tool_input: { file_path: file } });
    return readFileSync(file, "utf8");
  };
  assert.match(readRecords(s), /- Plan awaiting the human's approval: \w+, recorded \S+ \(a draft\); approved when the human allows architect-agent's start/);
  assert.match(readRecords(askedSession()), /- Open plan questions: Q-1, Q-2, from DRAFT_PLAN \w+; plan-agent's next start needs a "Human answers" line for each/);
  assert.match(readRecords(candidateSession()), /\(a re-plan\)/);
});

test("a plan-agent start drops the candidate and the approval asked for it", () => {
  const s = candidateSession();
  assert.equal(decision(dispatch(s, ARCHITECT)), "ask");
  start(s, PLAN, "plan-3");
  let state = loadState(s);
  assert.equal(state.candidatePlan, null, "the re-plan replaces the candidate as soon as it starts");
  assert.deepEqual(pendingPlanApprovals(s), []);
  start(s, ARCHITECT, "arch-during-replan");
  assert.equal(loadState(s).verifiedPlan, null, "the old candidate can't be approved while the re-plan runs");

  assert.equal(stop(s, "plan-3", plan("DRAFT_PLAN", { acs: PAGED_ACS, constraints: OLD_API, brief: questions("Q-1"), extra: changes(change({ part: "key_decisions", causedBy: "Human note 2" })) })), null);
  state = loadState(s);
  assert.equal(state.candidatePlan, null, "a draft with a new question is no candidate");
  start(s, ARCHITECT, "arch-late");
  assert.equal(loadState(s).verifiedPlan, null);
  assert.equal(decision(dispatch(s, PLAN, "Re-plan.")), "deny", "its new question needs an answer");
});

test("intent_confirmed_by_human counts only when the run's last answered question is a matching Confirm plan", () => {
  const s = newSession();
  assert.match(
    start(s, PLAN, "plan-1"),
    /# Plan run\n\nThis is the session's first plan\. Return VERIFIED_PLAN only after the human confirmed it through your own AskUserQuestion, asked last: one question, asked alone, headed exactly `Confirm plan`/,
  );
  const unasked = stop(s, "plan-1", plan("VERIFIED_PLAN"));
  assert.equal(decision(unasked), "block");
  assert.match(
    reason(unasked),
    /intent_confirmed_by_human is true, but no `Confirm plan` AskUserQuestion of this run got an answer from the human\. End the conversation with the human with the `Confirm plan` AskUserQuestion: one question, asked alone, headed exactly `Confirm plan`.*Or return status: DRAFT_PLAN/,
  );

  // Each case is its own first-plan run: a run is sent back at most three times.
  const refused = (answers, pattern, why) => {
    const t = newSession();
    start(t, PLAN, "plan-1");
    for (const [agentId, answer, options] of answers) askAnswer(t, agentId, answer, options);
    const out = handback(t, "plan-1", plan("VERIFIED_PLAN"));
    assert.equal(decision(out), "deny", why);
    assert.match(reason(out), pattern, why);
    assert.equal(loadState(t).verifiedPlan, null, why);
  };
  const none = /no `Confirm plan` AskUserQuestion of this run got an answer from the human/;
  refused([["plan-1", "   "]], none, "a blank answer");
  refused([["other-plan-run", "Confirm Plan"]], none, "another run's answer");
  refused([[undefined, "Confirm Plan", { agent: MASTER }]], none, "master-agent's question");
  refused(
    [["plan-1", "Confirm Plan", { question: { ...QUESTION, question: "Is this the plan?", options: [{ label: "Confirm Plan" }, { label: "No" }] } }]],
    none,
    "an answer to a question not headed Confirm plan",
  );
  refused(
    [["plan-1", "Confirm Plan", { question: confirmQuestion(["AC-1"]) }]],
    /the last `Confirm plan` question listed AC-1, but this plan's acceptance criteria are AC-1, AC-2/,
    "a confirmation of other criteria",
  );
  refused([["plan-1", "Request Adjustments"]], /the human answered "Request Adjustments" to the last `Confirm plan` question, not "Confirm Plan"/, "another answer");
  refused(
    [
      ["plan-1", "Confirm Plan"],
      ["plan-1", "Yes", { question: QUESTION }],
    ],
    /the human answered another question after the last `Confirm plan` question, which may have changed the plan it confirmed/,
    "a question after the confirmation",
  );

  askAnswer(s, "plan-1", "Yes", { question: QUESTION });
  askAnswer(s, "plan-1", "Confirm Plan", { question: confirmQuestion(["AC-2", "AC-1"]) });
  assert.equal(handback(s, "plan-1", plan("VERIFIED_PLAN")), null, "the confirmation lists every criterion, in any order, and came last");
  assert.equal(loadState(s).verifiedPlan.acIds.join(), "AC-1,AC-2");
  assert.equal(dispatch(s, ARCHITECT), null, "the first plan, confirmed by the human, unlocks the architect");
});

test("plan-agent's Confirm plan question is checked before the human is asked", () => {
  const s = newSession();
  start(s, PLAN, "plan-1");
  const denied = (toolInput, pattern) => {
    const out = ask(s, "plan-1", toolInput);
    assert.equal(decision(out), "deny", JSON.stringify(toolInput));
    assert.match(reason(out), pattern);
  };
  assert.equal(ask(s, "plan-1", { questions: [confirmQuestion()] }), null);
  assert.equal(ask(s, "plan-1", { questions: [QUESTION] }), null, "other questions pass");
  denied({ questions: [confirmQuestion(), QUESTION] }, /ask the `Confirm plan` question alone; this call has 2 questions/);
  denied({ questions: [{ ...confirmQuestion(), question: "Is this the plan?" }] }, /the question text has no `Acceptance criteria: AC-1, AC-2` line/);
  denied({ questions: [{ ...confirmQuestion(), question: "Acceptance criteria: none" }] }, /the Acceptance criteria: line lists no AC id/);
  denied({ questions: [confirmQuestion(["AC-1", "AC-1"])] }, /lists an id more than once/);
  denied({ questions: [{ ...confirmQuestion(), options: [{ label: "Confirm" }, { label: "No" }] }] }, /no option is labelled exactly `Confirm Plan`/);
  denied({ questions: [{ ...confirmQuestion(), options: [{ label: "Confirm Plan" }] }] }, /there is no option besides `Confirm Plan`/);
  denied({ questions: [{ ...confirmQuestion(), multiSelect: true }] }, /multiSelect is true/);
  assert.equal(
    run({ session_id: s, hook_event_name: "PreToolUse", agent_type: MASTER, tool_name: "AskUserQuestion", tool_input: { questions: [confirmQuestion(), QUESTION] } }),
    null,
    "only plan-agent's questions are checked",
  );
});

test("a resumed plan-agent run that already reported is a re-plan", () => {
  const s = verifiedSession();
  assert.match(start(s, PLAN, "plan-1"), /This run is a re-plan: plan-agent's VERIFIED_PLAN/);
  const again = stop(s, "plan-1", plan("VERIFIED_PLAN"));
  assert.equal(decision(again), "block");
  assert.match(reason(again), /this run is a re-plan/);
  assert.equal(loadState(s).verifiedPlan, null, "the refused report replaced the plan");
});

test("a plan-agent run whose start wasn't recorded is a re-plan when an earlier run reported", () => {
  const s = newSession();
  askAnswer(s, "plan-a");
  assert.equal(stop(s, "plan-a", plan("VERIFIED_PLAN")), null, "no start recorded, no earlier report: a first plan");
  askAnswer(s, "plan-b");
  assert.match(reason(stop(s, "plan-b", plan("VERIFIED_PLAN"))), /this run is a re-plan/);
  assert.equal(stop(s, "plan-b", plan("DRAFT_PLAN", { extra: changes(change({ part: "key_decisions", causedBy: "Human note 1" })) })), null);
});

test("plan-agent and architect-agent runs aren't resumed by SendMessage", () => {
  const s = candidateSession();
  assert.equal(decision(dispatch(s, ARCHITECT)), "ask");
  start(s, ARCHITECT, "arch-1");
  for (const to of ["plan-1", "plan-2", "agent-plan-2", "plan-agent", "angular-agentic-kit:plan-agent"]) {
    const out = sendMessage(s, to);
    assert.equal(decision(out), "deny", to);
    assert.match(reason(out), new RegExp(`${to} is a plan-agent run, and a message would resume it without the checks of a plan-agent dispatch\\. Start a new plan-agent run with the Agent tool instead`));
  }
  const arch = sendMessage(s, "arch-1", null);
  assert.equal(decision(arch), "deny", "the main session too");
  assert.match(reason(arch), /arch-1 is an architect-agent run, and a message would resume it without the checks of an architect-agent dispatch/);
  assert.equal(sendMessage(s, "dev-lead"), null, "other agents may be messaged");
  assert.equal(sendMessage(newSession(), "plan-1"), null, "an id unknown to the session passes");

  const hooks = JSON.parse(readFileSync(path.resolve("plugins/angular-kit/hooks/hooks.json"), "utf8")).hooks;
  assert.ok(new RegExp(`^(?:${hooks.PreToolUse[0].matcher})$`).test("SendMessage"), "the guardrail runs before SendMessage");
});

test("an architect-agent report needs a recorded start on the plan that is still verified", () => {
  const s = verifiedSession();
  const first = loadState(s).verifiedPlan.id;
  const readAll = (agentId) => {
    for (const file of ["plan.md", "integrity-rules.md"]) {
      run({ session_id: s, hook_event_name: "PreToolUse", agent_type: ARCHITECT, agent_id: agentId, tool_name: "Read", tool_input: { file_path: path.join(DATA, "handoff", s, file) } });
    }
  };
  start(s, ARCHITECT, "arch-1");
  assert.equal(loadState(s).architectPlans["arch-1"], first);

  readAll("arch-unstarted");
  const unstarted = stop(s, "arch-unstarted", ARCHITECTURE, ARCHITECT);
  assert.equal(decision(unstarted), "block");
  assert.match(reason(unstarted), /no start of this architect-agent run is on record, so the plan it designed from is unknown/);

  // The plan changes while arch-1 runs: a re-plan the human approves at a second architect start.
  start(s, PLAN, "plan-2");
  assert.equal(stop(s, "plan-2", plan("DRAFT_PLAN", { acs: PAGED_ACS, extra: changes(change({ causedBy: "Human note 1" })) })), null);
  assert.equal(decision(dispatch(s, ARCHITECT)), "ask");
  start(s, ARCHITECT, "arch-2");
  const second = loadState(s).verifiedPlan.id;
  assert.notEqual(second, first);
  readAll("arch-1");
  const stale = stop(s, "arch-1", ARCHITECTURE, ARCHITECT);
  assert.equal(decision(stale), "block");
  assert.match(reason(stale), new RegExp(`this run started on plan ${first}, and the verified plan is now ${second}; an architecture designed from another plan doesn't apply`));
  assert.equal(loadState(s).architecture, null);
});
