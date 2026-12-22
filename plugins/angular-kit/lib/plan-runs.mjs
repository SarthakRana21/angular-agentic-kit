// plan-agent's runs and the human's part in them: the ids of a draft's questions, which run
// is a re-plan, the human's answers in the prompt of the next plan-agent run, a new request
// that drops the old plan, the changes between a re-plan and the plan before it (compared
// by the hook, and listed by plan-agent), the `Confirm plan` question that confirms a first
// plan, and the human's approval of a draft at architect-agent's start.
//
// State (lib/workflow-state.mjs, sessions/<session>.json):
//   lastPlanReport   { agentId, id, status, questionIds, at }
//                    the latest plan-agent report that had a status line, valid or not
//   lastPlanParts    { id, parts }
//                    the comparable parts (planParts) of the latest plan-agent report that
//                    checked out: the plan a re-plan is compared with
//   planRun          { agentId, previous, previousParts, at }
//                    the current plan-agent run; previous is lastPlanReport and previousParts
//                    lastPlanParts as they were when the run started (SubagentStart), or when
//                    its first report arrived if no start was recorded for it. A run with a
//                    previous report is a re-plan.
//   planAgentIds     [agentId, ...] every plan-agent run of the session
//   candidatePlan    { id, at, acIds, text, security, replan, acs, changes, previousId, diff }
//                    a fact-checked DRAFT_PLAN with no pending questions: the plan the human is
//                    asked to approve when master-agent starts architect-agent
//   architectRun     { agentId, at }                  the latest architect-agent run
//   architectPlans   { <agentId>: planId | null }     the verified plan each architect-agent
//                    run started on, stamped at its first start
// planasks/<session>/<agent_id>.json (lib/workflow-state.mjs recordPlanAnswer)
//                    each AskUserQuestion a plan-agent run got an answer to, oldest first:
//                    [{ at, answers, questions: [{ header, question, answer }], confirm }]
//                    confirm: { acIds, answer } for a `Confirm plan` question asked alone
// Pending dispatches (lib/pending-dispatch.mjs), each waiting on a permission prompt:
//   plan-approval-pending/<session>/<toolUseId>.json   { toolUseId, planId, at }
//                    architect-agent's dispatch on a candidate plan; its start takes it
//   plan-reset-pending/<session>/<toolUseId>.json      { toolUseId, key, at }
//                    a new request's plan-agent dispatch; its start drops the old plan work
//                    when that work is still what the human was asked about (key)

import { writeHandoff } from "./handoff.mjs";
import { claimPendingDispatch, clearPendingDispatches, pendingDispatches, recordPendingDispatch } from "./pending-dispatch.mjs";
import { toolCallEnded } from "./transcript.mjs";
import { planAnswers, recordPlanAnswer } from "./workflow-state.mjs";

export const QUESTION_ID = /^Q-\d+$/;
const CAUSE_NOTE = /^Human notes?\s+\d+$/i;
const CHANGE_KEYS = ["part", "change", "caused_by", "knock_on"];

// plan-agent confirms a first plan with one AskUserQuestion question in this form. Claude
// Code's AskUserQuestion schema allows a header of at most 12 characters.
export const CONFIRM_HEADER = "Confirm plan";
export const CONFIRM_LABEL = "Confirm Plan";
const CONFIRM_LINE = /^\s*Acceptance criteria:(.*)$/i;
export const CONFIRM_FORMAT =
  `one question, asked alone, headed exactly \`${CONFIRM_HEADER}\`, whose text has the line ` +
  "`Acceptance criteria: AC-1, AC-2, AC-3` listing every acceptance criterion id of the final plan (the criteria themselves go in the rest of the text), " +
  `an option labelled exactly \`${CONFIRM_LABEL}\` and at least one other (for example \`Request Adjustments\`), and multiSelect false`;

// master-agent marks a plan-agent dispatch for new work with this first prompt line.
export const NEW_REQUEST_LINE = "Request: new";

// How long a dispatch that waits on the human's permission prompt stays pending: the
// approval of a plan at architect-agent's dispatch, and dropping the old plan at a new
// request. A security-agent dispatch waits 30 s (lib/pending-dispatch.mjs), measured
// without a prompt; these wait for the human to read and answer one, which has no
// measured bound, so 30 minutes is a chosen limit. A prompt answered later lets the Agent
// call through, but its run finds no pending dispatch: architect-agent starts on no plan
// and plan-agent keeps the old plan, and each says so in its start context. A refused
// prompt ends its Agent call at once, and its dispatch is dropped then (pendingOptions).
export const PLAN_PROMPT_TTL_MS = 30 * 60 * 1000;
const APPROVAL_KIND = "plan-approval-pending";
const RESET_KIND = "plan-reset-pending";

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const show = (value) => (value === undefined ? "nothing" : JSON.stringify(value));
const isEmptyList = (value) => value === undefined || value === null || (Array.isArray(value) && value.length === 0);
const asArray = (value) => (Array.isArray(value) ? value : []);
const stripAgent = (id) => String(id).replace(/^agent-/, "");

// A value as JSON with its mapping keys sorted and its strings trimmed, so two plans that
// say the same thing compare equal.
function canonical(value) {
  const norm = (v) => {
    if (typeof v === "string") return v.trim();
    if (Array.isArray(v)) return v.map(norm);
    if (isMap(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k])]));
    return v === undefined ? null : v;
  };
  return JSON.stringify(norm(value));
}
const shown = (json) => (json === null || json === undefined ? "none" : json);

// verification_brief.pending_questions: [{ id: "Q-1", question }]. A VERIFIED_PLAN has none.
// Returns the problems found and the valid, distinct ids.
export function checkPendingQuestions(plan, status) {
  const problems = [];
  const questionIds = [];
  const brief = isMap(plan) ? plan.verification_brief : undefined;
  const list = isMap(brief) ? brief.pending_questions : undefined;
  if (isEmptyList(list)) return { problems, questionIds };
  if (!Array.isArray(list)) {
    problems.push("verification_brief.pending_questions must be a list of { id: Q-1, question: \"...\" }");
    return { problems, questionIds };
  }
  if (status === "VERIFIED_PLAN") {
    problems.push("a VERIFIED_PLAN has no pending questions; return DRAFT_PLAN while questions are open, or empty pending_questions");
  }
  list.forEach((entry, i) => {
    if (!isMap(entry)) {
      problems.push(`pending_questions entry ${i + 1} must be a mapping with id: Q-${i + 1} and question: "..." (got ${show(entry)})`);
      return;
    }
    const id = text(entry.id);
    const label = QUESTION_ID.test(id) ? id : `pending_questions entry ${i + 1}`;
    if (!QUESTION_ID.test(id)) problems.push(`${label}: id must look like Q-1 (got ${show(entry.id)})`);
    else if (questionIds.includes(id)) problems.push(`${id} is listed more than once in pending_questions`);
    else questionIds.push(id);
    if (!text(entry.question)) problems.push(`${label} has no question text`);
  });
  return { problems, questionIds };
}

// ---------- comparing a re-plan with the plan before it ----------

// The parts of a plan the hook compares: its acceptance criteria (id, description,
// verify), constraints, angular_context (key by key) and security_relevance, each as
// canonical JSON (canonical) apart from the criteria's fields.
export function planParts(plan) {
  const data = isMap(plan) ? plan : {};
  const acs = asArray(data.acceptance_criteria)
    .filter(isMap)
    .map((ac) => ({ id: text(ac.id), description: text(ac.description), verify: text(ac.verify) }))
    .filter((ac) => ac.id);
  const constraints = (data.constraints === undefined || data.constraints === null ? [] : Array.isArray(data.constraints) ? data.constraints : [data.constraints]).map(
    canonical,
  );
  const context = isMap(data.angular_context)
    ? Object.fromEntries(Object.keys(data.angular_context).sort().map((key) => [key, canonical(data.angular_context[key])]))
    : data.angular_context === undefined
      ? {}
      : { "": canonical(data.angular_context) };
  const security = data.security_relevance === undefined ? null : canonical(data.security_relevance);
  return { acs, constraints, context, security };
}

// What differs between two plans' parts (planParts), as [{ part, what }] in plan order:
// each criterion by id (AC-3), constraints, each angular_context key
// (angular_context.styling) and security_relevance. Constraints are compared as a set
// of entries, so reordering them changes nothing.
export function diffPlanParts(before, after) {
  const diff = [];
  const prevAcs = new Map(asArray(before?.acs).map((ac) => [ac.id, ac]));
  const nextAcs = new Map(asArray(after?.acs).map((ac) => [ac.id, ac]));
  for (const id of new Set([...prevAcs.keys(), ...nextAcs.keys()])) {
    const a = prevAcs.get(id);
    const b = nextAcs.get(id);
    if (!a) diff.push({ part: id, what: `added: ${JSON.stringify(b.description)} (verify: ${b.verify || "none"})` });
    else if (!b) diff.push({ part: id, what: `removed (was ${JSON.stringify(a.description)})` });
    else {
      const changed = [];
      if (a.description !== b.description) changed.push(`description ${JSON.stringify(a.description)} → ${JSON.stringify(b.description)}`);
      if (a.verify !== b.verify) changed.push(`verify ${JSON.stringify(a.verify)} → ${JSON.stringify(b.verify)}`);
      if (changed.length) diff.push({ part: id, what: changed.join("; ") });
    }
  }
  const counts = (items) => items.reduce((m, item) => m.set(item, (m.get(item) || 0) + 1), new Map());
  const prevC = counts(asArray(before?.constraints));
  const nextC = counts(asArray(after?.constraints));
  const added = [...nextC].flatMap(([c, n]) => Array(Math.max(0, n - (prevC.get(c) || 0))).fill(c));
  const removed = [...prevC].flatMap(([c, n]) => Array(Math.max(0, n - (nextC.get(c) || 0))).fill(c));
  if (added.length || removed.length) {
    diff.push({
      part: "constraints",
      what: [...added.map((c) => `added ${c}`), ...removed.map((c) => `removed ${c}`)].join("; "),
    });
  }
  const prevCtx = isMap(before?.context) ? before.context : {};
  const nextCtx = isMap(after?.context) ? after.context : {};
  for (const key of [...new Set([...Object.keys(prevCtx), ...Object.keys(nextCtx)])].sort()) {
    if (prevCtx[key] === nextCtx[key]) continue;
    const part = key ? `angular_context.${key}` : "angular_context";
    diff.push({ part, what: `${shown(prevCtx[key])} → ${shown(nextCtx[key])}` });
  }
  if ((before?.security ?? null) !== (after?.security ?? null)) {
    diff.push({ part: "security_relevance", what: `${shown(before?.security)} → ${shown(after?.security)}` });
  }
  return diff;
}

// The parts a changes_from_previous `part` names: "AC-2, AC-3" -> ["AC-2", "AC-3"].
const partTokens = (part) => part.split(/\s*(?:,|;|\band\b)\s*/i).map((t) => t.trim()).filter(Boolean);
// A part the hook compares (diffPlanParts), as a changes_from_previous entry may name it.
const COMPARED = [/^AC-\d+$/i, /^constraints$/i, /^angular_context(?:\.[\w-]+)?$/i, /^security_relevance(?:\.[\w-]+)?$/i];
const isCompared = (token) => COMPARED.some((re) => re.test(token));
// A named part covers a changed part when it is the same, or one holds the other
// (angular_context covers angular_context.styling).
function covers(token, part) {
  const t = token.toLowerCase();
  const p = part.toLowerCase();
  return t === p || p.startsWith(`${t}.`) || t.startsWith(`${p}.`);
}

// changes_from_previous: [{ part, change, caused_by, knock_on }]. On a re-plan it lists
// every part the hook found changed since the previous plan (diff, from diffPlanParts;
// null when no fact-checked previous plan is on record, so nothing can be compared), and
// names no compared part as changed that the hook found the same; empty is right when
// nothing changed. Empty or absent on a first plan. caused_by is a question of the
// previous draft or one this run asked the human itself (Q-n), or a Human notes entry
// ("Human note 3"). Returns the problems and the valid entries.
export function checkChangesFromPrevious(plan, { replan, previousQuestionIds = [], ownQuestionIds = [], diff = null, previousId = null }) {
  const problems = [];
  const changes = [];
  const list = isMap(plan) ? plan.changes_from_previous : undefined;
  if (!replan) {
    if (!isEmptyList(list)) {
      problems.push("changes_from_previous must be empty or left out: this is the session's first plan, so there is no previous plan to compare with");
    }
    return { problems, changes };
  }
  if (!isEmptyList(list) && !Array.isArray(list)) {
    problems.push("changes_from_previous must be a list of { part, change, caused_by: Q-n or Human note <n>, knock_on: true | false }");
    return { problems, changes };
  }
  const causes = [...new Set([...previousQuestionIds, ...ownQuestionIds])];
  asArray(list).forEach((entry, i) => {
    const label = `changes_from_previous entry ${i + 1}`;
    if (!isMap(entry)) {
      problems.push(`${label} must be a mapping with part, change, caused_by and knock_on (got ${show(entry)})`);
      return;
    }
    const unknown = Object.keys(entry).filter((key) => !CHANGE_KEYS.includes(key));
    if (unknown.length) problems.push(`${label}: unknown key ${unknown.map((k) => `"${k}"`).join(", ")}; only ${CHANGE_KEYS.join(", ")}`);
    const part = text(entry.part);
    const change = text(entry.change);
    const cause = text(entry.caused_by);
    if (!part) problems.push(`${label} has no part (what changed, for example AC-3, constraints or angular_context.styling)`);
    if (!change) problems.push(`${label} has no change (what changed in it)`);
    if (QUESTION_ID.test(cause)) {
      if (!causes.includes(cause)) {
        problems.push(
          `${label}: caused_by ${cause} is neither a question of the previous plan nor one this run asked the human` +
            (causes.length ? ` (${causes.join(", ")})` : "; none was asked"),
        );
      }
    } else if (!CAUSE_NOTE.test(cause)) {
      problems.push(
        `${label}: caused_by must be a question id (Q-1, of the previous plan or one this run asked the human) or a Human notes entry (Human note 2), got ${show(entry.caused_by)}`,
      );
    }
    if (typeof entry.knock_on !== "boolean") {
      problems.push(`${label}: knock_on must be true (a change beyond what the answer asked) or false, got ${show(entry.knock_on)}`);
    }
    changes.push({ part, change, causedBy: cause, knockOn: entry.knock_on === true, index: i + 1 });
  });
  if (diff) {
    const than = previousId ? `plan ${previousId}` : "the previous plan";
    for (const d of diff) {
      if (!changes.some((c) => partTokens(c.part).some((t) => covers(t, d.part)))) {
        problems.push(`changes_from_previous leaves out ${d.part}, which changed since ${than}: ${d.what}`);
      }
    }
    for (const c of changes) {
      for (const token of partTokens(c.part).filter(isCompared)) {
        if (!diff.some((d) => covers(token, d.part))) {
          problems.push(`changes_from_previous entry ${c.index} names ${token} as changed, but it is the same as in ${than}`);
        }
      }
    }
  }
  return { problems, changes: changes.map(({ index, ...c }) => c) };
}

// The plan's acceptance criteria as [{ id, description }], for the approval prompt.
export const criteriaOf = (plan) =>
  (Array.isArray(plan?.acceptance_criteria) ? plan.acceptance_criteria : [])
    .filter(isMap)
    .map((ac) => ({ id: text(ac.id), description: text(ac.description) }));

// ---------- the human's answers in a plan-agent dispatch ----------

const ANSWERS_HEADING = /^\s*(?:#{1,6}\s*)?\**\s*Human answers\s*:?\s*\**\s*:?\s*$/i;
const ANSWER_LINE = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?\**(Q-\d+)\**\s*:\s*(\S.*)$/;

// The question ids answered in the prompt's "Human answers" section: each line after the
// heading of the form `Q-1: <answer>` (optionally a list item). Indented lines continue an
// answer, blank lines are skipped, and the first other line ends the section.
export function answeredQuestionIds(prompt) {
  const ids = new Set();
  const lines = String(prompt ?? "").split(/\r?\n/);
  let inside = false;
  for (const line of lines) {
    if (ANSWERS_HEADING.test(line)) {
      inside = true;
      continue;
    }
    if (!inside || line.trim() === "") continue;
    const m = ANSWER_LINE.exec(line);
    if (m) ids.add(m[1]);
    else if (!/^\s/.test(line)) inside = false;
  }
  return ids;
}

// The questions of the latest plan-agent report still waiting for the human: its ids when it
// was a DRAFT_PLAN that asked any, otherwise none.
export function openPlanQuestions(state) {
  const last = state.lastPlanReport;
  return last?.status === "DRAFT_PLAN" && Array.isArray(last.questionIds) ? last.questionIds : [];
}

// The ids of the open questions a plan-agent prompt doesn't answer.
export function unansweredQuestions(state, prompt) {
  const answered = answeredQuestionIds(prompt);
  return openPlanQuestions(state).filter((id) => !answered.has(id));
}

// ---------- pending dispatches that wait on a permission prompt ----------

// A pending dispatch whose Agent call already has its result in the session's transcript
// is over: its prompt was refused, or its run ended without taking it.
const pendingOptions = (transcriptPath) => ({ ttlMs: PLAN_PROMPT_TTL_MS, ended: (entry) => toolCallEnded(transcriptPath, entry.toolUseId) });

// Records architect-agent's dispatch on candidate plan planId: { toolUseId, planId }.
// Returns null when recorded, or the other dispatch still waiting, which records nothing.
export const recordPlanApprovalDispatch = (sessionId, entry, transcriptPath, now = Date.now()) =>
  recordPendingDispatch(APPROVAL_KIND, sessionId, entry, now, pendingOptions(transcriptPath));
export const pendingPlanApprovals = (sessionId, transcriptPath, now = Date.now()) => pendingDispatches(APPROVAL_KIND, sessionId, now, pendingOptions(transcriptPath));

// Records a new request's plan-agent dispatch: { toolUseId, key }. Same returns.
export const recordPlanResetDispatch = (sessionId, entry, transcriptPath, now = Date.now()) =>
  recordPendingDispatch(RESET_KIND, sessionId, entry, now, pendingOptions(transcriptPath));
export const pendingPlanResets = (sessionId, transcriptPath, now = Date.now()) => pendingDispatches(RESET_KIND, sessionId, now, pendingOptions(transcriptPath));

// ---------- a new request ----------

// Drops every pending new-request dispatch: a plan-agent dispatch without `Request: new`
// was let through, so the next plan-agent run may be that one, which must not drop the
// old plan work. A new-request prompt still waiting is then asked again on its next try.
export const clearPlanResets = (sessionId) => clearPendingDispatches(RESET_KIND, sessionId);

// True when the prompt's first non-empty line is `Request: new`.
export function isNewRequest(prompt) {
  const first = String(prompt ?? "").split(/\r?\n/).find((line) => line.trim() !== "");
  return /^\s*Request:\s*new\s*$/i.test(first ?? "");
}

// The plan work a new request drops, or null when there is none: { key, lines }. key
// names the work as it is now, so the start can tell whether it changed after the human
// was asked; lines describe it for the prompt.
export function oldPlanWork(sessionId, state, transcriptPath, now = Date.now()) {
  const lines = [];
  const plan = state.verifiedPlan;
  const candidate = state.candidatePlan;
  const last = state.lastPlanReport;
  const questions = openPlanQuestions(state);
  const architecture = state.architecture && plan && state.architecture.planId === plan.id ? state.architecture : null;
  if (plan) lines.push(`the verified plan ${plan.id} (recorded ${plan.at})`);
  if (architecture) lines.push(`its architecture ${architecture.id}${state.approvedArchitectureId === architecture.id ? ", approved by the human" : ""}`);
  if (candidate) lines.push(`the plan awaiting the human's approval, ${candidate.id}`);
  if (questions.length) lines.push(`the open questions ${questions.join(", ")} of DRAFT_PLAN ${last.id}`);
  if (last && (!plan || last.id !== plan.id) && (!candidate || last.id !== candidate.id) && !questions.length) {
    lines.push(`plan-agent's last report, ${last.status} ${last.id}`);
  }
  const approvals = pendingPlanApprovals(sessionId, transcriptPath, now);
  if (approvals.length) lines.push(`the approval of plan ${approvals.map((a) => a.planId).join(", ")} asked at architect-agent's dispatch`);
  if (lines.length === 0) return null;
  const key = JSON.stringify([plan?.id ?? null, architecture?.id ?? null, candidate?.id ?? null, last?.id ?? null, last?.at ?? null]);
  return { key, lines };
}

// The prompt for starting plan-agent on a new request while old plan work is on record.
export function describeReset(work) {
  return (
    `start plan-agent on a new request (\`${NEW_REQUEST_LINE}\`)? Allowing this start drops the session's plan work, ` +
    "and plan-agent starts a first plan:" +
    work.lines.map((line) => `\n  - ${line}`).join("") +
    "\nApprove only if the human asked for new work and agreed to drop the old plan and its open questions."
  );
}

// Called at plan-agent's SubagentStart, before startPlanRun: a new run takes the pending
// new-request dispatch, if any, and drops the old plan work when it is still what the
// human was asked about. Changes `state`; the caller saves it. Returns null when no
// dispatch was pending, otherwise { applied }.
export function applyPlanReset(sessionId, state, agentId, transcriptPath, now = Date.now()) {
  const claim = claimPendingDispatch(RESET_KIND, sessionId, agentId, now, pendingOptions(transcriptPath));
  if (!claim) return null;
  const work = oldPlanWork(sessionId, state, transcriptPath, now);
  if (work && work.key !== claim.key) return { applied: false };
  state.verifiedPlan = null;
  state.candidatePlan = null;
  state.lastPlanReport = null;
  state.lastPlanParts = null;
  state.planRun = null;
  state.architecture = null;
  clearPendingDispatches(APPROVAL_KIND, sessionId);
  writeHandoff(sessionId, { plan: null, architecture: null });
  return { applied: true };
}

// ---------- plan-agent runs ----------

const remember = (state, key, agentId) => {
  const ids = asArray(state[key]);
  if (!ids.includes(String(agentId))) state[key] = [...ids, String(agentId)];
};

// Called at every SubagentStart of plan-agent: a run that starts while a plan-agent report
// is on record (an earlier run's, or its own before a resume) is a re-plan. The candidate
// plan and any approval asked for it are dropped: the run replaces them. Changes `state`.
export function startPlanRun(sessionId, state, agentId, now = new Date()) {
  state.planRun = {
    agentId: String(agentId),
    previous: state.lastPlanReport ?? null,
    previousParts: state.lastPlanParts ?? null,
    at: now.toISOString(),
  };
  remember(state, "planAgentIds", agentId);
  state.candidatePlan = null;
  clearPendingDispatches(APPROVAL_KIND, sessionId);
  return state.planRun;
}

// The current plan-agent run. A run whose start wasn't recorded is recorded at its first
// report, with the latest report of an earlier run as its previous one. Changes `state`.
export function currentPlanRun(sessionId, state, agentId) {
  if (state.planRun?.agentId === String(agentId)) return state.planRun;
  return startPlanRun(sessionId, state, agentId);
}

// Records the latest plan-agent report that had a status. Changes `state`.
export function recordPlanReport(state, { agentId, id, status, questionIds }, now = new Date()) {
  state.lastPlanReport = { agentId: String(agentId), id, status, questionIds: status === "DRAFT_PLAN" ? questionIds : [], at: now.toISOString() };
}

// Drops the approvals asked at architect-agent's dispatch for any plan but keepPlanId.
export const clearPlanApprovals = (sessionId, keepPlanId = null) =>
  clearPendingDispatches(APPROVAL_KIND, sessionId, (entry) => keepPlanId === null || entry.planId !== keepPlanId);

// ---------- plan-agent's questions to the human ----------

// The criterion ids a `Confirm plan` question lists on its Acceptance criteria line.
function confirmAcIds(question) {
  const line = String(question?.question ?? "")
    .split(/\r?\n/)
    .map((l) => CONFIRM_LINE.exec(l))
    .find(Boolean);
  return line ? [...line[1].matchAll(/\bAC-\d+\b/g)].map((m) => m[0]) : null;
}

// What keeps a plan-agent AskUserQuestion call from being recorded as asked: a `Confirm
// plan` question in another form than CONFIRM_FORMAT, and a question headed with a Q-id of
// the previous draft (previousQuestionIds), which a change's caused_by couldn't tell apart.
export function planQuestionProblems(toolInput, previousQuestionIds = []) {
  const questions = asArray(toolInput?.questions).filter(isMap);
  const problems = [];
  const confirms = questions.filter((q) => q.header === CONFIRM_HEADER);
  if (confirms.length > 0) {
    if (questions.length > 1) problems.push(`ask the \`${CONFIRM_HEADER}\` question alone; this call has ${questions.length} questions`);
    const q = confirms[0];
    const ids = confirmAcIds(q);
    if (ids === null) problems.push("the question text has no `Acceptance criteria: AC-1, AC-2` line");
    else if (ids.length === 0) problems.push("the Acceptance criteria: line lists no AC id");
    else if (new Set(ids).size !== ids.length) problems.push("the Acceptance criteria: line lists an id more than once");
    const labels = asArray(q.options).map((o) => o?.label);
    if (!labels.includes(CONFIRM_LABEL)) problems.push(`no option is labelled exactly \`${CONFIRM_LABEL}\``);
    if (!labels.some((label) => label !== CONFIRM_LABEL)) problems.push(`there is no option besides \`${CONFIRM_LABEL}\`; add one such as \`Request Adjustments\``);
    if (q.multiSelect === true) problems.push("multiSelect is true; the human gives one answer, so set it to false");
  }
  for (const q of questions) {
    const header = text(q.header);
    if (QUESTION_ID.test(header) && previousQuestionIds.includes(header)) {
      problems.push(`${header} is a question id of the previous draft; give this run's own questions new ids, after ${previousQuestionIds.at(-1)}`);
    }
  }
  return problems;
}

// PostToolUse of AskUserQuestion: records that a plan-agent run asked the human and got an
// answer. Claude Code's tool result is { questions, answers }, answers mapping each
// question's text to the label the human chose or the text they typed. Only answers that
// aren't empty count. A `Confirm plan` question asked alone is recorded as a confirmation
// with the criterion ids it listed.
export function recordPlanQuestionAnswer(ctx) {
  const { input, agent } = ctx;
  if (agent !== "plan-agent" || !input.agent_id) return;
  const answers = input.tool_response?.answers;
  if (!isMap(answers)) return;
  const given = Object.fromEntries(Object.entries(answers).filter(([, answer]) => typeof answer === "string" && answer.trim() !== ""));
  if (Object.keys(given).length === 0) return;
  const asked = asArray(input.tool_input?.questions).filter(isMap);
  const questions = asked
    .map((q) => ({ header: text(q.header), question: String(q.question ?? ""), answer: text(given[q.question]) }))
    .filter((q) => q.answer);
  const confirmQuestion = asked.length === 1 && asked[0].header === CONFIRM_HEADER ? asked[0] : null;
  const confirm = confirmQuestion && questions.length === 1 ? { acIds: confirmAcIds(confirmQuestion) || [], answer: questions[0].answer } : null;
  recordPlanAnswer(input.session_id, input.agent_id, { answers: given, questions, confirm });
}

// The Q-ids of the questions this plan-agent run asked the human itself (an AskUserQuestion
// question headed Q-n) and got an answer to.
export const ownQuestionIds = (sessionId, agentId) => [
  ...new Set(planAnswers(sessionId, agentId).flatMap((e) => asArray(e.questions).map((q) => q.header).filter((h) => QUESTION_ID.test(h)))),
];

// Why the human's confirmation doesn't back a VERIFIED_PLAN with these criterion ids, or
// null when it does: the run's last answered question must be a `Confirm plan` question
// answered `Confirm Plan` that listed exactly these ids. A question answered after it may
// have changed the plan it confirmed.
export function confirmationProblem(sessionId, agentId, acIds) {
  const entries = planAnswers(sessionId, agentId);
  if (!entries.some((e) => e.confirm)) return `no \`${CONFIRM_HEADER}\` AskUserQuestion of this run got an answer from the human`;
  const last = entries.at(-1).confirm;
  if (!last) return `the human answered another question after the last \`${CONFIRM_HEADER}\` question, which may have changed the plan it confirmed`;
  if (last.answer !== CONFIRM_LABEL) return `the human answered ${JSON.stringify(last.answer)} to the last \`${CONFIRM_HEADER}\` question, not ${JSON.stringify(CONFIRM_LABEL)}`;
  const listed = [...last.acIds].sort().join(", ");
  const planned = [...acIds].sort().join(", ");
  if (listed !== planned) {
    return `the last \`${CONFIRM_HEADER}\` question listed ${listed || "no criterion"}, but this plan's acceptance criteria are ${planned || "none"}`;
  }
  return null;
}

// ---------- the human's approval of a draft ----------

// The approval prompt's text for starting architect-agent on a candidate plan. For a
// re-plan it shows what the hook found changed since the previous plan, each change with
// plan-agent's cause for it, knock-on changes first, then the changes plan-agent lists in
// parts the hook doesn't compare.
export function describeCandidate(candidate) {
  const criteria = (candidate.acs || []).map((ac) => `\n  - ${ac.id}: ${ac.description}`).join("");
  const kind = candidate.replan ? "a re-planned DRAFT_PLAN" : "a DRAFT_PLAN";
  const changes = candidate.changes || [];
  const changeLine = (c) => `\n  - ${c.knockOn ? "[knock-on] " : ""}${c.part} (${c.causedBy}): ${c.change}`;
  let changed = "";
  if (candidate.replan && Array.isArray(candidate.diff)) {
    const than = candidate.previousId ? `plan ${candidate.previousId}` : "the previous plan";
    const rows = candidate.diff.map((d) => {
      const why = changes.filter((c) => partTokens(c.part).some((t) => covers(t, d.part)));
      const knockOn = why.some((c) => c.knockOn);
      const causes = why.map((c) => `${c.causedBy}: ${c.change}`).join("; ");
      return { knockOn, line: `\n  - ${knockOn ? "[knock-on] " : ""}${d.part}: ${d.what}${causes ? ` (plan-agent: ${causes})` : ""}` };
    });
    rows.sort((a, b) => Number(b.knockOn) - Number(a.knockOn));
    const others = changes.filter((c) => !partTokens(c.part).some(isCompared)).sort((a, b) => Number(b.knockOn) - Number(a.knockOn));
    changed =
      `Changed since ${than}, as the guardrail compared the two plans, knock-on changes first:` +
      (rows.length ? rows.map((r) => r.line).join("") : "\n  - (no change in the acceptance criteria, constraints, angular_context or security_relevance)") +
      "\n" +
      (others.length ? `Other changes plan-agent lists, in parts the guardrail doesn't compare:${others.map(changeLine).join("")}\n` : "");
  } else if (candidate.replan) {
    const listed = [...changes].sort((a, b) => Number(b.knockOn) - Number(a.knockOn));
    changed =
      "The guardrail has no fact-checked previous plan to compare this one with. Changes plan-agent lists, knock-on changes first:" +
      (listed.length ? listed.map(changeLine).join("") : "\n  - (none)") +
      "\n";
  }
  return (
    `start architect-agent on plan ${candidate.id}? It is ${kind}: plan-agent did not confirm it with the human, ` +
    "and allowing this start records the human's approval of it.\n" +
    `Acceptance criteria:${criteria || "\n  - (none)"}\n` +
    changed +
    "Approve only if the human has approved this plan in chat."
  );
}

// Called at SubagentStart of architect-agent. A new run (an agent id with no start on
// record) takes the pending approval dispatch, if any; when it was asked for the candidate
// plan on record, the dispatch was allowed, so the candidate becomes the verified plan and
// the hand-off plan.md is written. The run is stamped with the verified plan it starts on
// (architectPlans), which its report must still match (hooks/checks/reports/architect.mjs).
// A resume (the same agent id) promotes nothing and keeps its stamp. SubagentStart's input
// has no tool_use_id, so a run can't name its Agent call; a pending dispatch whose Agent
// call already ended in the transcript is skipped. Changes `state`; the caller saves it.
// Returns true when it promoted the candidate.
export function startArchitectRun(sessionId, state, agentId, transcriptPath = null, now = new Date()) {
  const plans = isMap(state.architectPlans) ? state.architectPlans : {};
  const newRun = !agentId || !Object.hasOwn(plans, String(agentId));
  if (agentId) state.architectRun = { agentId: String(agentId), at: now.toISOString() };
  if (!newRun) return false;
  const claim = claimPendingDispatch(APPROVAL_KIND, sessionId, agentId ?? "unknown", now.getTime(), pendingOptions(transcriptPath));
  const candidate = state.candidatePlan;
  let promoted = false;
  if (claim && candidate && claim.planId === candidate.id) {
    const { id, at, acIds, text: planText, security } = candidate;
    const approvedAt = now.toISOString();
    // lib/handoff.mjs writes the note above the plan in plan.md.
    const note =
      `The human approved this plan at ${approvedAt}, when master-agent started architect-agent. ` +
      "Its status line reads DRAFT_PLAN as plan-agent wrote it; it is the approved plan.";
    state.verifiedPlan = { id, at, acIds, text: planText, security, approvedByHumanAt: approvedAt, note };
    state.candidatePlan = null;
    if (state.architecture && state.architecture.planId !== id) state.architecture = null;
    writeHandoff(sessionId, { plan: state.verifiedPlan, architecture: state.architecture });
    promoted = true;
  }
  if (agentId) state.architectPlans = { ...plans, [String(agentId)]: state.verifiedPlan?.id ?? null };
  return promoted;
}

// True when `to`, a SendMessage recipient, is a plan-agent or architect-agent run of the
// session, by agent id or by name. Returns the agent's name, or null.
export function gatedRecipient(state, to, agentName) {
  const id = stripAgent(text(to));
  if (!id) return null;
  if (asArray(state.planAgentIds).map(stripAgent).includes(id) || agentName(text(to)) === "plan-agent") return "plan-agent";
  if (Object.keys(isMap(state.architectPlans) ? state.architectPlans : {}).map(stripAgent).includes(id) || agentName(text(to)) === "architect-agent") {
    return "architect-agent";
  }
  return null;
}
