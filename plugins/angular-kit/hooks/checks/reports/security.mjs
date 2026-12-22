// security-agent's Security Report. Refused until the run has read its hand-off files
// (read-gate.mjs); its YAML contract is checked against the mode master-agent started the
// run for (lib/security-review.mjs securityRun). Only a valid REVIEWED report is recorded:
//   threat  the architecture's threat review, which lets developer-agent start for it
//   code    each finding as an open security issue (lib/issues.mjs recordFindings) and a
//           code-review record with the audit the run actually ran. A REVIEWED code report
//           needs a run that ran an audit; one whose audit couldn't run reports BLOCKED.
//   verify  each listed issue fixed -> verified or fixed -> reopened
// A BLOCKED report, or one let through after the send-back limit, records nothing.
//
// The contract (top-level keys; no others):
//   status: REVIEWED | BLOCKED       blockers: [text, ...]   (non-empty with BLOCKED, else empty or absent)
//   mode: threat | code | verify     the run's mode
//   summary_for_master: text         checks: [text, ...]     (non-empty)
//   threat:  threats: [{ title, severity, area, risk, mitigation, design_change }]
//   code:    audit: { command, exit_code, counts: { critical, high, moderate, low } }
//            findings: [{ title, severity, category: security, files, location, expected, actual, fix, ac?, ticket? }]
//   verify:  verified: [{ id, result: verified | reopened, evidence }]
// With BLOCKED the mode's own keys are optional and unchecked; another mode's keys are refused.

import { auditCommandKey, isAuditCommand } from "../../../lib/check-commands.mjs";
import { contractYaml } from "../../../lib/contract-yaml.mjs";
import { recordFindings, setIssueStatus, SEVERITIES, validateFinding } from "../../../lib/issues.mjs";
import {
  addCodeReview,
  addVerification,
  saveThreatReview,
  SECURITY_AGENT,
  SECURITY_MODES,
  securityRun,
  THREAT_AREAS,
} from "../../../lib/security-review.mjs";
import { auditsRun, loadState, saveState } from "../../../lib/workflow-state.mjs";
import { issueRecords } from "../fix-rounds.mjs";
import { unreadRequired } from "../read-gate.mjs";
import { listLines, projectRoot } from "../util.mjs";

export const REPORT_STATUSES = ["REVIEWED", "BLOCKED"];
const COMMON_KEYS = ["status", "mode", "summary_for_master", "checks", "blockers"];
const MODE_KEYS = { threat: ["threats"], code: ["audit", "findings"], verify: ["verified"] };
const THREAT_KEYS = ["title", "severity", "area", "risk", "mitigation", "design_change"];
const FINDING_KEYS = ["title", "severity", "category", "files", "location", "expected", "actual", "fix", "ac", "ticket"];
const COUNT_KEYS = ["critical", "high", "moderate", "low"];
const VERIFY_RESULTS = ["verified", "reopened"];

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => (typeof value === "string" ? value.trim() : "");
const show = (value) => (value === undefined ? "nothing" : JSON.stringify(value));
const isTextList = (value) => Array.isArray(value) && value.length > 0 && value.every((item) => text(item) !== "");
const isCount = (value) => Number.isInteger(value) && value >= 0;

const NO_REPORT =
  "end your response with the Security Report YAML block (status: REVIEWED or BLOCKED, mode, summary_for_master, checks, " +
  "and for your mode threats, audit and findings, or verified).";

function unknownKeys(map, allowed, label) {
  return Object.keys(map)
    .filter((key) => !allowed.includes(key))
    .map((key) => `${label} has an unknown key ${show(key)}; its keys are ${allowed.join(", ")}`);
}

function commonProblems(data, run) {
  const problems = [];
  if (!REPORT_STATUSES.includes(data.status)) problems.push(`status must be REVIEWED or BLOCKED (got ${show(data.status)})`);
  if (!SECURITY_MODES.includes(data.mode)) problems.push(`mode must be one of ${SECURITY_MODES.join(", ")} (got ${show(data.mode)})`);
  else if (data.mode !== run.mode) problems.push(`mode is ${data.mode}, but master-agent started this run with \`Mode: ${run.mode}\``);
  if (!text(data.summary_for_master)) problems.push("summary_for_master is missing");
  if (!isTextList(data.checks)) problems.push("checks must list each area you checked, as text, even when you found nothing");
  const blockers = data.blockers;
  if (data.status === "BLOCKED" && !isTextList(blockers)) problems.push("status is BLOCKED, so blockers must list what stopped the review, as text");
  if (data.status === "REVIEWED" && blockers !== undefined && blockers !== null && !(Array.isArray(blockers) && blockers.length === 0)) {
    problems.push("status is REVIEWED but blockers lists something; report BLOCKED, or leave blockers empty");
  }
  const own = MODE_KEYS[run.mode];
  for (const key of Object.keys(data)) {
    if (COMMON_KEYS.includes(key) || own.includes(key)) continue;
    const mode = SECURITY_MODES.find((m) => MODE_KEYS[m].includes(key));
    problems.push(
      mode
        ? `${key} belongs to a ${mode} review, and this run's mode is ${run.mode}; leave it out`
        : `the report has an unknown key ${show(key)}; its keys are ${[...COMMON_KEYS, ...own].join(", ")}`,
    );
  }
  return problems;
}

function threatProblems(data) {
  if (!Array.isArray(data.threats)) return [`threats must be a list (empty when you found none; got ${show(data.threats)})`];
  const problems = [];
  data.threats.forEach((threat, i) => {
    const label = `threats entry ${i + 1}`;
    if (!isMap(threat)) {
      problems.push(`${label} must be a mapping with ${THREAT_KEYS.join(", ")}`);
      return;
    }
    problems.push(...unknownKeys(threat, THREAT_KEYS, label));
    for (const key of ["title", "risk", "mitigation"]) if (!text(threat[key])) problems.push(`${label}: ${key} is missing`);
    if (!SEVERITIES.includes(threat.severity)) problems.push(`${label}: severity must be one of ${SEVERITIES.join(", ")} (got ${show(threat.severity)})`);
    if (!THREAT_AREAS.includes(threat.area)) problems.push(`${label}: area must be one of ${THREAT_AREAS.join(", ")} (got ${show(threat.area)})`);
    if (typeof threat.design_change !== "boolean") problems.push(`${label}: design_change must be true or false (got ${show(threat.design_change)})`);
  });
  return problems;
}

// `ran`: the audits the guardrail let this run start (lib/workflow-state.mjs auditsRun).
function auditProblems(audit, ran) {
  const problems =
    ran.length === 0
      ? [
          "this run ran no dependency audit, and a REVIEWED code review needs one. Run the audit, then report its real command and output; " +
            "if it can't run (no network, no lockfile), report BLOCKED with that reason under blockers",
        ]
      : [];
  const shape = "audit must be a mapping { command, exit_code, counts: { critical, high, moderate, low } }";
  if (!isMap(audit)) return [...problems, `${shape} (got ${show(audit)})`];
  problems.push(...unknownKeys(audit, ["command", "exit_code", "counts"], "audit"));
  const command = text(audit.command);
  if (!isAuditCommand(command)) problems.push(`audit.command ${show(audit.command)} is not a dependency audit you may run`);
  else if (ran.length > 0 && !ran.includes(auditCommandKey(command))) {
    problems.push(`audit.command \`${command}\` is not an audit this run ran; it ran: ${ran.map((c) => `\`${c}\``).join(", ")}`);
  }
  if (!Number.isInteger(audit.exit_code)) problems.push(`audit.exit_code must be the command's exit code, an integer (got ${show(audit.exit_code)})`);
  if (!isMap(audit.counts)) problems.push(`audit.counts must be a mapping of ${COUNT_KEYS.join(", ")} to counts (got ${show(audit.counts)})`);
  else {
    problems.push(...unknownKeys(audit.counts, COUNT_KEYS, "audit.counts"));
    for (const key of COUNT_KEYS) {
      if (!isCount(audit.counts[key])) problems.push(`audit.counts.${key} must be a whole number of 0 or more (got ${show(audit.counts[key])})`);
    }
  }
  return problems;
}

function findingProblems(findings, options) {
  if (!Array.isArray(findings)) return [`findings must be a list (empty when you found none; got ${show(findings)})`];
  const problems = [];
  findings.forEach((finding, i) => {
    const label = `findings entry ${i + 1}${isMap(finding) && text(finding.title) ? ` ("${text(finding.title)}")` : ""}`;
    const own = validateFinding(finding, options);
    if (isMap(finding)) {
      own.push(...unknownKeys(finding, FINDING_KEYS, "it"));
      if (!text(finding.fix)) own.push("fix is missing; say what change removes the risk");
    }
    problems.push(...own.map((problem) => `${label}: ${problem}`));
  });
  return problems;
}

// verified must name each issue of the run exactly once, each still a fixed security issue.
function verifyProblems(input, verified, run) {
  if (!Array.isArray(verified)) return [`verified must be a list with one entry per issue you re-checked (got ${show(verified)})`];
  const { issues, unreadable } = issueRecords(input.session_id);
  const problems = unreadable ? [unreadable] : [];
  const seen = [];
  verified.forEach((entry, i) => {
    const label = `verified entry ${i + 1}`;
    if (!isMap(entry)) {
      problems.push(`${label} must be a mapping with id, result and evidence`);
      return;
    }
    problems.push(...unknownKeys(entry, ["id", "result", "evidence"], label));
    const id = text(entry.id);
    if (!run.issueIds.includes(id)) problems.push(`${label}: ${show(entry.id)} is not one of this run's issues (${run.issueIds.join(", ")})`);
    else if (seen.includes(id)) problems.push(`${id} is listed more than once`);
    else {
      seen.push(id);
      const issue = issues.get(id);
      if (!unreadable && issue?.status !== "fixed") problems.push(`${id} is ${issue?.status ?? "not on record"} now, so it can't be verified or reopened`);
    }
    if (!VERIFY_RESULTS.includes(entry.result)) problems.push(`${label}: result must be verified or reopened (got ${show(entry.result)})`);
    if (!text(entry.evidence)) problems.push(`${label}: evidence is missing; give path:line or explain what you checked`);
  });
  const missing = run.issueIds.filter((id) => !seen.includes(id));
  if (missing.length) problems.push(`verified has no entry for ${missing.join(", ")}`);
  return problems;
}

function modeProblems(input, data, run, state) {
  if (run.mode === "threat") return threatProblems(data);
  if (run.mode === "verify") return verifyProblems(input, data.verified, run);
  const architecture = state.architecture?.id === run.architectureId ? state.architecture : null;
  const options = {
    root: projectRoot(input),
    source: SECURITY_AGENT,
    acIds: state.verifiedPlan?.acIds || [],
    ticketIds: (architecture?.tickets || []).map((t) => t.id),
  };
  return [...auditProblems(data.audit, auditsRun(input.session_id, input.agent_id || "main").map((a) => a.command)), ...findingProblems(data.findings, options)];
}

const at = () => new Date().toISOString();

function recordReview(input, data, run) {
  const agentId = input.agent_id || "main";
  if (run.mode === "threat") {
    const state = loadState(input.session_id);
    saveThreatReview(state, {
      architectureId: run.architectureId,
      run: agentId,
      at: at(),
      summary: text(data.summary_for_master),
      checks: data.checks.map(text),
      threats: data.threats.map((t) => ({
        title: text(t.title), severity: t.severity, area: t.area, risk: text(t.risk), mitigation: text(t.mitigation), design_change: t.design_change,
      })),
    });
    saveState(input.session_id, state);
    return;
  }
  if (run.mode === "code") {
    const { created } = recordFindings(input.session_id, { source: SECURITY_AGENT, runId: agentId, architectureId: run.architectureId, findings: data.findings });
    const state = loadState(input.session_id);
    addCodeReview(state, {
      run: agentId,
      at: at(),
      architectureId: run.architectureId,
      summary: text(data.summary_for_master),
      checks: data.checks.map(text),
      issues: created.map((issue) => ({ id: issue.id, severity: issue.severity })),
      audit: { command: auditCommandKey(data.audit.command), exit_code: data.audit.exit_code, counts: Object.fromEntries(COUNT_KEYS.map((k) => [k, data.audit.counts[k]])) },
    });
    saveState(input.session_id, state);
    return;
  }
  // Each status change is recorded on its own; one that fails (the issue changed since
  // the check) is kept with its error, so the records show it wasn't made.
  const results = data.verified.map((entry) => {
    const result = { id: text(entry.id), result: entry.result, evidence: text(entry.evidence) };
    try {
      setIssueStatus(input.session_id, result.id, entry.result, { by: agentId, note: result.evidence });
      return { ...result, recorded: true };
    } catch (error) {
      return { ...result, recorded: false, error: error.message };
    }
  });
  const state = loadState(input.session_id);
  addVerification(state, { run: agentId, at: at(), results });
  saveState(input.session_id, state);
}

// Every refusal below exits the hook when it sends the run back; when it returns, the
// report was let through after the send-back limit, and nothing is recorded.
export function checkSecurityReport(input, message, reject) {
  const unread = unreadRequired(input, SECURITY_AGENT);
  if (unread.length > 0) {
    reject(input, `read these files in full (Read tool) before delivering your review:${listLines(unread)}`);
    return;
  }
  const state = loadState(input.session_id);
  const run = securityRun(state, input.agent_id || "main");
  if (!run) {
    reject(
      input,
      "no security-agent dispatch is on record for this run, so its review can't be checked or recorded. " +
        "Report BLOCKED with this reason; master-agent starts security-agent again with its `Mode:` line.",
    );
    return;
  }
  const { data, error } = contractYaml(message);
  if (!data) {
    reject(input, `${NO_REPORT}${error && error !== "no ```yaml block" ? ` The YAML block doesn't parse: ${error}.` : ""}`);
    return;
  }
  const problems = commonProblems(data, run);
  if (data.status === "REVIEWED" && data.mode === run.mode) problems.push(...modeProblems(input, data, run, state));
  if (problems.length > 0) {
    reject(input, `your Security Report doesn't check out:${listLines(problems)}\nCorrect the report (re-read the files if need be) and deliver it again.`);
    return;
  }
  if (data.status === "REVIEWED") recordReview(input, data, run);
}
