// security-agent's records: whether the verified plan needs a threat review, the
// dispatches master-agent made (mode, architecture, issues), the runs that took them, the
// accepted threat reviews per architecture, the code reviews and the verifications. The
// guardrail (hooks/checks/security.mjs, hooks/checks/reports/security.mjs) decides; this
// module keeps the facts in the session state (lib/workflow-state.mjs loadState/saveState).
//
// state.verifiedPlan.security   { required, touches, reason, keywords: [{ keyword, area }], areas }
//                               set when the plan is verified (hooks/checks/reports/plan.mjs)
// state.security
//   runs           { <agentId>: { agentId, mode, architectureId, issueIds, toolUseId, dispatchedAt, startedAt } }
//   threatReviews  { <architectureId>: { architectureId, run, at, summary, checks, threats } }
//                  the accepted threat review of each architecture (the latest valid one)
//   codeReviews    [{ run, at, architectureId, summary, checks, issues: [{ id, severity }], audit }]
//   verifications  [{ run, at, results: [{ id, result, evidence }] }]
//
// security-pending/<session>/<toolUseId>.json      { toolUseId, mode, architectureId, issueIds, at }
//                                                  a dispatch the guardrail let through whose run
//                                                  hasn't started; the next new security-agent run
//                                                  takes it (hooks/subagent-start.mjs)
// handoff/<session>/security-issues-<agentId>.md   the issues a verify run re-checks
//                                                  (lib/issues.mjs issueBatchText)

import { existsSync } from "node:fs";
import path from "node:path";
import { parseYaml } from "./contract-yaml.mjs";
import { handoffDir, writeHandoffFile } from "./handoff.mjs";
import { claimPendingDispatch, PENDING_TTL_MS, pendingDispatches, recordPendingDispatch } from "./pending-dispatch.mjs";

export const SECURITY_AGENT = "security-agent";
export const SECURITY_AREAS = ["auth", "user-input", "http", "storage"];
export const THREAT_AREAS = [...SECURITY_AREAS, "other"];
export const SECURITY_MODES = ["threat", "code", "verify"];

// How long a dispatch waits for its run (lib/pending-dispatch.mjs).
export { PENDING_TTL_MS };

// The keyword fallback: words or phrases in the plan's text that make a threat review
// required, with the area each one points at. Matched case-insensitively as whole words
// (no letter, digit or underscore on either side; the spaces of a phrase match any
// whitespace), so `loginForm` or `HttpClientModule` match nothing but `login` and
// `HttpClient` do. A bare "input" is left out on purpose: Angular plans name the
// `input()` signal API for every component property, which is no user input; the
// phrases below catch user input, and `security_relevance` declares it.
export const SECURITY_KEYWORDS = [
  ...[
    "login", "log in", "logs in", "logged in", "logout", "log out", "logs out", "logged out",
    "sign in", "signs in", "signed in", "sign-in", "signin", "sign up", "sign-up", "signup",
    "password", "passwords", "auth", "authentication", "authenticate", "authenticated", "authorization",
    "authorize", "token", "tokens", "session", "sessions", "jwt", "oauth", "credential", "credentials",
  ].map((keyword) => ({ keyword, area: "auth" })),
  ...["user input", "input field", "input fields", "text input", "textarea", "form", "forms", "upload", "uploads", "file upload"].map(
    (keyword) => ({ keyword, area: "user-input" }),
  ),
  ...["http", "https", "httpclient", "api", "apis", "endpoint", "endpoints", "fetch", "request", "requests", "websocket"].map(
    (keyword) => ({ keyword, area: "http" }),
  ),
  ...["cookie", "cookies", "localstorage", "sessionstorage", "indexeddb"].map((keyword) => ({ keyword, area: "storage" })),
];

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const KEYWORD_RE = SECURITY_KEYWORDS.map(({ keyword, area }) => ({
  keyword,
  area,
  re: new RegExp(`(?<![A-Za-z0-9_])${escape(keyword).replace(/ /g, "\\s+")}(?![A-Za-z0-9_])`, "i"),
}));

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => (typeof value === "string" ? value.trim() : "");
const show = (value) => (value === undefined ? "nothing" : JSON.stringify(value));
const unique = (items) => [...new Set(items)];
const safeName = (value) => String(value || "unknown").replace(/[^\w-]/g, "_");

// Problems with the plan's optional security_relevance field:
// { touches: [auth | user-input | http | storage], reason: "..." }.
export function checkSecurityRelevance(plan) {
  if (!isMap(plan) || plan.security_relevance === undefined) return [];
  const field = plan.security_relevance;
  const shape = `security_relevance must be a mapping { touches: [${SECURITY_AREAS.join(" | ")}], reason: "..." }`;
  if (!isMap(field)) return [`${shape} (got ${show(field)})`];
  const problems = [];
  for (const key of Object.keys(field)) {
    if (!["touches", "reason"].includes(key)) problems.push(`security_relevance has an unknown key ${show(key)}; only touches and reason`);
  }
  if (!Array.isArray(field.touches)) problems.push(`security_relevance.touches must be a list of ${SECURITY_AREAS.join(", ")} (an empty list when none; got ${show(field.touches)})`);
  else {
    for (const area of field.touches) {
      if (!SECURITY_AREAS.includes(area)) problems.push(`security_relevance.touches: ${show(area)} is not one of ${SECURITY_AREAS.join(", ")}`);
    }
    if (unique(field.touches).length !== field.touches.length) problems.push("security_relevance.touches lists an area more than once");
  }
  if (!text(field.reason)) problems.push("security_relevance.reason is missing; say why the plan touches these areas, or why none");
  return problems;
}

// Every string value of a parsed contract, except under security_relevance: its reason
// explains the declaration ("no login here") and would otherwise trigger the fallback.
function planStrings(value, top = true) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap((item) => planStrings(item, false));
  if (!isMap(value)) return [];
  return Object.entries(value).flatMap(([key, item]) => (top && key === "security_relevance" ? [] : planStrings(item, false)));
}

// The keywords found in the texts, each once, in SECURITY_KEYWORDS order.
export function securityKeywords(texts) {
  const all = texts.join("\n");
  return KEYWORD_RE.filter(({ re }) => re.test(all)).map(({ keyword, area }) => ({ keyword, area }));
}

// Whether the plan needs a threat review: the areas it declares in security_relevance
// (valid values only), and the keywords its text names. Required when either is non-empty.
export function securityRelevance(plan) {
  const field = isMap(plan) && isMap(plan.security_relevance) ? plan.security_relevance : null;
  const touches = unique((Array.isArray(field?.touches) ? field.touches : []).filter((a) => SECURITY_AREAS.includes(a)));
  const keywords = securityKeywords(planStrings(plan));
  const areas = SECURITY_AREAS.filter((area) => touches.includes(area) || keywords.some((k) => k.area === area));
  return { required: touches.length > 0 || keywords.length > 0, touches, reason: text(field?.reason) || null, keywords, areas };
}

// The verified plan's decision. A plan recorded before the decision was kept has it
// worked out from its contract text.
export function threatReviewRequirement(plan) {
  if (!plan) return null;
  if (plan.security) return plan.security;
  let data = null;
  try {
    data = parseYaml(String(plan.text ?? ""));
  } catch {
    data = null;
  }
  return isMap(data) ? securityRelevance(data) : { ...securityRelevance({}), ...requirementFromText(plan.text) };
}

function requirementFromText(planText) {
  const keywords = securityKeywords([String(planText ?? "")]);
  return { keywords, areas: SECURITY_AREAS.filter((a) => keywords.some((k) => k.area === a)), required: keywords.length > 0 };
}

// "auth, http (declared: auth; keywords: login, http)".
export function describeRequirement(requirement) {
  const parts = [];
  if (requirement.touches.length) parts.push(`declared in security_relevance: ${requirement.touches.join(", ")}`);
  if (requirement.keywords.length) parts.push(`keywords: ${requirement.keywords.map((k) => k.keyword).join(", ")}`);
  return `${requirement.areas.join(", ")} (${parts.join("; ")})`;
}

// ---------- dispatch prompt ----------

const ISSUE_LIST = (line) => [...new Set(line.split(/[\s,;]+/).map((id) => id.replace(/\.+$/, "")).filter(Boolean))];

// The mode a security-agent prompt asks for: its first non-empty line is `Mode: threat`,
// `Mode: code` or `Mode: verify`; a verify prompt's next non-empty line is
// `Issues: ISS-3, ISS-5`. Returns { mode, issueIds } (issueIds null outside verify), or
// { problem } naming what is wrong.
export function securityDispatch(prompt) {
  const lines = String(prompt ?? "").split(/\r?\n/).filter((line) => line.trim() !== "");
  const first = lines[0]?.trim() ?? "";
  const mode = /^Mode:\s*(\S+)\s*$/i.exec(first)?.[1]?.toLowerCase();
  if (!mode) return { problem: `the prompt's first line must be its mode line, and it is ${first ? `"${first}"` : "missing"}` };
  if (!SECURITY_MODES.includes(mode)) return { problem: `"${first}" names an unknown mode; the modes are ${SECURITY_MODES.join(", ")}` };
  if (mode !== "verify") return { mode, issueIds: null };
  const issues = /^Issues:(.*)$/i.exec(lines[1]?.trim() ?? "");
  if (!issues) return { problem: "a verify prompt's second line must be `Issues: ISS-3, ISS-5`, naming the fixed security issues to re-check" };
  return { mode, issueIds: ISSUE_LIST(issues[1]) };
}

// ---------- state ----------

const security = (state) => {
  state.security = {
    runs: {},
    threatReviews: {},
    codeReviews: [],
    verifications: [],
    ...state.security,
  };
  return state.security;
};

// ---------- pending dispatches ----------
// One security-agent dispatch pending at a time (lib/pending-dispatch.mjs explains why).

const PENDING_KIND = "security-pending";

// The dispatches waiting for their run to start, oldest first.
export const pendingSecurityDispatches = (sessionId, now = Date.now()) => pendingDispatches(PENDING_KIND, sessionId, now);

// Records a dispatch the guardrail let through: { toolUseId, mode, architectureId, issueIds }.
// One Agent call holds one entry. Returns null when it is recorded; when another fresh
// dispatch is pending, records nothing and returns that one, the oldest.
export const recordSecurityDispatch = (sessionId, entry, now = Date.now()) => recordPendingDispatch(PENDING_KIND, sessionId, entry, now);

// Called at the start of a new security-agent run: the oldest pending dispatch becomes
// the run's. A resumed run (agent id on record) keeps its own. Returns the run, or null
// when no dispatch was pending. Changes `state`; the caller saves it.
export function claimSecurityDispatch(sessionId, state, agentId, now = Date.now()) {
  const records = security(state);
  if (records.runs[agentId]) return records.runs[agentId];
  const entry = claimPendingDispatch(PENDING_KIND, sessionId, agentId, now);
  if (!entry) return null;
  records.runs[agentId] = { agentId: String(agentId), ...entry, startedAt: new Date(now).toISOString() };
  return records.runs[agentId];
}

export const securityRun = (state, agentId) => state.security?.runs?.[agentId] ?? null;
export const threatReviewFor = (state, architectureId) => (architectureId ? (state.security?.threatReviews?.[architectureId] ?? null) : null);
export const codeReviews = (state) => state.security?.codeReviews ?? [];
export const verifications = (state) => state.security?.verifications ?? [];

export function saveThreatReview(state, review) {
  security(state).threatReviews[review.architectureId] = review;
}
export function addCodeReview(state, review) {
  security(state).codeReviews.push(review);
}
export function addVerification(state, verification) {
  security(state).verifications.push(verification);
}

// ---------- hand-off ----------

const issuesName = (agentId) => `security-issues-${safeName(agentId)}.md`;

// The issues a verify run re-checks; null when the run has none written.
export function securityIssuesFile(sessionId, agentId) {
  const file = path.join(handoffDir(sessionId), issuesName(agentId));
  return existsSync(file) ? file : null;
}
export const writeSecurityIssues = (sessionId, agentId, markdown) => writeHandoffFile(sessionId, issuesName(agentId), markdown);
