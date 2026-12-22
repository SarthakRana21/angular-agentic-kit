// A tester's report (logic-tester, e2e-tester, visual-tester). Refused until the run has
// read its hand-off files (read-gate.mjs). Its scenarios (mode run) or issues (mode verify)
// must be exactly those of one of the current testing-agent run's dispatches of this role
// (lib/testing.mjs), and its evidence files must exist inside the run's own evidence folder.
// A valid DONE report takes that dispatch and records: each finding as an open issue
// (lib/issues.mjs recordFindings, source = the role), each verified entry as the issue's move
// fixed -> verified or fixed -> reopened, and the run's results for testing-agent's report.
// A BLOCKED report, or one let through after the send-back limit, records no issue; its text
// is kept, because testing-agent's report carries every tester report verbatim.
//
// visual-tester: the hook analyses the audit, states and hover files the report names itself
// (lib/visual-audit.mjs analyseVisual), with each hover file's screenshots. Every file must be
// in the run's measurement ledger with the same hash (lib/visual-ledger.mjs): written by the
// plugin's own script or the screenshot tool, unchanged since. Every check that fails, and
// every warning whose suggested severity is high, must be covered by a finding (its `check:`
// field, or the check id in its title) or dismissed with a reason; the checks in PER_ELEMENT
// (the hover, screenshot, focus and predicted contrast checks, a11y.keyboard) are covered
// element by element: each failing element's selector must appear in a covering finding's
// title, location or actual. A finding's severity may be raised above the suggested one, but
// lowered only with a dismissal giving the reason. A hover, screenshot, focus or predicted
// hover contrast below 1.5:1, or a hover screenshot with no visible text or icon (suggested
// severity critical), can't be dismissed. In verify mode an issue the report enters as
// reopened covers its check (for a PER_ELEMENT check, the elements its record names); an
// issue entered as verified covers nothing, so if its check still fails the report is
// refused like any other, and that check must have been measured by a file the report names.
// Each audits entry's states files (lib/visual-audit-states.js, no argument) cover 375, 768 and
// 1280 px, each collected after a real Tab, every batch of a page with more elements than one
// batch holds; they are required in a run. Each states file must name the same interactive
// elements as the audit file of its width and URL (the audit's visible, enabled ones are the
// states file's visible ones), with no selector twice. With states files the entry needs hover
// files at each of those widths recording every element of the states files of that width:
// hovered, visible (a hidden control by its stand-in, a revealed one after its revealer),
// with its screenshot (matched by selector; an element the audit finds covered at that width
// may be recorded without the pointer on it). In a run every interactive group of the states
// files needs an `interactions` entry (hover, focus and click screenshots of one member) or a
// dismissal with a reason.
//
// The contract (top-level keys; no others):
//   status: DONE | BLOCKED       blockers: [text]  (non-empty with BLOCKED, else empty or absent)
//   role: the tester's role
//   findings: [{ title, severity, category, scenario, check?, ac?, ticket?, files, location?,
//               steps?, expected, actual, evidence }]                       (a list, empty when none)
//   mode run:     scenarios: [{ id, result: pass | fail | blocked, evidence: [paths], note }]
//   mode verify:  verified: [{ id, result: verified | reopened, evidence: [paths], note }]
//   visual-tester only: audits: [{ files: [paths], states: [paths], hover: [paths], scenario? }]
//                       interactions: [{ group, selector, hover: [paths], focus: [paths],
//                                        click: [paths], note?, scenario? }]
//                       dismissed: [{ check | group, reason, scenario? }]
// Paths are project-relative, inside the run's folder .angular-kit/evidence/<architecture>/<run>/.

import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { contractYaml } from "../../../lib/contract-yaml.mjs";
import { EVIDENCE_DIR, evidenceRunDir } from "../../../lib/evidence.mjs";
import { contractBlock, squash } from "../../../lib/integrity.mjs";
import { recordFindings, SEVERITIES, setIssueStatus, validateFinding } from "../../../lib/issues.mjs";
import { comparablePath, isInsidePath } from "../../../lib/paths.mjs";
import {
  claimTesterDispatch,
  currentTestingRun,
  openTesterDispatches,
  saveTesterResult,
  TESTER_CATEGORIES,
  testerResult,
} from "../../../lib/testing.mjs";
import {
  analyseVisual,
  CHECKS,
  COLLECTION_KIND,
  HOVER_KIND,
  hoverGaps,
  loadHoverShots,
  PER_ELEMENT,
  stateGroups,
  STATES_KIND,
  STATES_WIDTHS,
  UNDISMISSABLE_CRITICAL,
} from "../../../lib/visual-audit.mjs";
import { provenanceProblem } from "../../../lib/visual-ledger.mjs";
import { loadState } from "../../../lib/workflow-state.mjs";
import { issueRecords } from "../fix-rounds.mjs";
import { unreadRequired } from "../read-gate.mjs";
import { listLines, projectRoot } from "../util.mjs";

const VISUAL = "visual-tester";
const STATUSES = ["DONE", "BLOCKED"];
const COMMON_KEYS = ["status", "role", "findings", "blockers"];
const MODE_KEYS = { run: ["scenarios"], verify: ["verified"] };
const VISUAL_KEYS = ["audits", "dismissed", "interactions"];
const AUDIT_KEYS = ["files", "states", "hover", "scenario"];
const INTERACTION_KEYS = ["group", "selector", "hover", "focus", "click", "note", "scenario"];
const SHOTS = ["hover", "focus", "click"];
const IMAGE = /\.(png|jpe?g|webp)$/i;
const KINDS = {
  files: { kind: COLLECTION_KIND, what: "audit collection (the page collector's output)", ledger: "audit", name: /_visual-(\d+)\.json$/i },
  states: { kind: STATES_KIND, what: "states collection (the state probe run with no argument)", ledger: "states", name: /_states-(\d+)(?:-b\d+)?\.json$/i },
  hover: { kind: HOVER_KIND, what: "hover store (the state probe run with a hovered element)", ledger: "hover", name: /_hover-(\d+)(?:-\d+)?\.json$/i },
};
const ENTRY_KEYS = ["id", "result", "evidence", "note"];
const SCENARIO_RESULTS = ["pass", "fail", "blocked"];
const VERIFY_RESULTS = ["verified", "reopened"];
const FINDING_KEYS = ["title", "severity", "category", "scenario", "check", "ac", "ticket", "files", "location", "steps", "expected", "actual", "evidence"];
const RANK = Object.fromEntries(SEVERITIES.map((s, i) => [s, SEVERITIES.length - i]));

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => (typeof value === "string" ? value.trim() : "");
const show = (value) => (value === undefined ? "nothing" : JSON.stringify(value));
const asList = (value) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);
const isTextList = (value) => Array.isArray(value) && value.length > 0 && value.every((item) => text(item) !== "");
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
const sameScenario = (a, b) => !a || !b || a === b;
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const NO_REPORT =
  "end your response with your Test Report YAML block (status: DONE or BLOCKED, role, findings, and scenarios in a run " +
  "or verified when you re-test issues; visual-tester also audits and dismissed).";

function unknownKeys(map, allowed, label) {
  return Object.keys(map)
    .filter((key) => !allowed.includes(key))
    .map((key) => `${label} has an unknown key ${show(key)}; its keys are ${allowed.join(", ")}`);
}

// A file the report names as evidence: project-relative, existing, inside the run's folder.
function runFileProblem(root, runDir, value) {
  const raw = text(value).replace(/\\/g, "/");
  if (!raw) return "is empty";
  if (path.posix.isAbsolute(raw) || path.win32.isAbsolute(raw) || /^[A-Za-z]:/.test(raw)) return "is an absolute path; give it relative to the project root";
  if (raw.split("/").includes("..")) return 'contains ".."';
  const abs = path.resolve(root, raw);
  if (!isInsidePath(runDir, abs) || comparablePath(abs) === comparablePath(runDir)) {
    return `is not inside this run's evidence folder ${path.relative(root, runDir).split(path.sep).join("/")}/`;
  }
  try {
    if (!statSync(abs).isFile()) return "is not a file";
  } catch {
    return "does not exist";
  }
  return null;
}

function evidenceProblems(root, runDir, evidence, label, { required }) {
  const items = asList(evidence);
  const problems = [];
  if (required && items.length === 0) problems.push(`${label}: evidence is missing; list the files in your run folder that show it`);
  for (const item of items) {
    if (typeof item !== "string") problems.push(`${label}: evidence ${show(item)} is not a path`);
    else {
      const problem = runFileProblem(root, runDir, item);
      if (problem) problems.push(`${label}: evidence ${show(item)} ${problem}`);
    }
  }
  return problems;
}

// ---------- the contract ----------

function commonProblems(data, agent, mode) {
  const problems = [];
  if (!STATUSES.includes(data.status)) problems.push(`status must be DONE or BLOCKED (got ${show(data.status)})`);
  if (data.role !== agent) problems.push(`role must be ${agent} (got ${show(data.role)})`);
  const blockers = data.blockers;
  if (data.status === "BLOCKED" && !isTextList(blockers)) problems.push("status is BLOCKED, so blockers must list what stopped the testing, as text");
  if (data.status === "DONE" && blockers !== undefined && blockers !== null && !(Array.isArray(blockers) && blockers.length === 0)) {
    problems.push("status is DONE but blockers lists something; report a scenario you couldn't run as blocked with a note, or report BLOCKED");
  }
  const own = [...COMMON_KEYS, ...(mode ? MODE_KEYS[mode] : [...MODE_KEYS.run, ...MODE_KEYS.verify]), ...(agent === VISUAL ? VISUAL_KEYS : [])];
  for (const key of Object.keys(data)) {
    if (own.includes(key)) continue;
    const other = Object.keys(MODE_KEYS).find((m) => MODE_KEYS[m].includes(key));
    problems.push(
      other
        ? `${key} belongs to a ${other === "run" ? "run of scenarios" : "re-test of issues"}, and this run ${mode === "run" ? "runs scenarios" : "re-tests issues"}; leave it out`
        : VISUAL_KEYS.includes(key)
          ? `${key} is visual-tester's; leave it out`
          : `the report has an unknown key ${show(key)}; its keys are ${own.join(", ")}`,
    );
  }
  return problems;
}

// The dispatch whose scenarios (run) or issues (verify) are exactly the report's ids.
function matchDispatch(open, mode, ids) {
  return open.filter((d) => sameSet(mode === "run" ? d.scenarioIds : d.issueIds, ids));
}

function describeOpen(open, mode) {
  if (open.length === 0) return "testing-agent has no open dispatch of your role";
  return `testing-agent's open dispatches of your role: ${open.map((d) => `[${(mode === "run" ? d.scenarioIds : d.issueIds).join(", ")}]`).join(", ")}`;
}

function entryIds(entries) {
  return Array.isArray(entries) ? entries.filter(isMap).map((e) => text(e.id)) : [];
}

function scenarioProblems(ctx) {
  const { data, root, runDir, dispatchIds } = ctx;
  if (!Array.isArray(data.scenarios)) return [`scenarios must be a list with one entry per scenario you were given (got ${show(data.scenarios)})`];
  const problems = [];
  const seen = [];
  data.scenarios.forEach((entry, i) => {
    const label = `scenarios entry ${i + 1}`;
    if (!isMap(entry)) {
      problems.push(`${label} must be a mapping with ${ENTRY_KEYS.join(", ")}`);
      return;
    }
    problems.push(...unknownKeys(entry, ENTRY_KEYS, label));
    const id = text(entry.id);
    if (dispatchIds && !dispatchIds.includes(id)) problems.push(`${label}: ${show(entry.id)} is not one of your scenarios (${dispatchIds.join(", ")})`);
    else if (seen.includes(id)) problems.push(`${id} is listed more than once`);
    seen.push(id);
    if (!SCENARIO_RESULTS.includes(entry.result)) problems.push(`${label}: result must be pass, fail or blocked (got ${show(entry.result)})`);
    if (entry.result === "blocked" && !text(entry.note)) problems.push(`${label}: result is blocked, so note must say what stopped it`);
    if (entry.note !== undefined && entry.note !== null && typeof entry.note !== "string") problems.push(`${label}: note must be text`);
    problems.push(...evidenceProblems(root, runDir, entry.evidence, `${label} (${id || "no id"})`, { required: ["pass", "fail"].includes(entry.result) }));
    if (entry.result === "fail" && !asList(data.findings).some((f) => isMap(f) && text(f.scenario) === id)) {
      problems.push(`${id} failed, so at least one finding must name it (scenario: ${id})`);
    }
  });
  if (dispatchIds) {
    const missing = dispatchIds.filter((id) => !seen.includes(id));
    if (missing.length) problems.push(`scenarios has no entry for ${missing.join(", ")}`);
  }
  return problems;
}

function verifiedProblems(ctx) {
  const { data, root, runDir, dispatchIds, input, agent } = ctx;
  if (!Array.isArray(data.verified)) return [`verified must be a list with one entry per issue you re-tested (got ${show(data.verified)})`];
  const { issues, unreadable } = issueRecords(input.session_id);
  const problems = unreadable ? [unreadable] : [];
  const seen = [];
  data.verified.forEach((entry, i) => {
    const label = `verified entry ${i + 1}`;
    if (!isMap(entry)) {
      problems.push(`${label} must be a mapping with ${ENTRY_KEYS.join(", ")}`);
      return;
    }
    problems.push(...unknownKeys(entry, ENTRY_KEYS, label));
    const id = text(entry.id);
    if (dispatchIds && !dispatchIds.includes(id)) problems.push(`${label}: ${show(entry.id)} is not one of your issues (${dispatchIds.join(", ")})`);
    else if (seen.includes(id)) problems.push(`${id} is listed more than once`);
    else if (!unreadable) {
      const issue = issues.get(id);
      if (issue?.status !== "fixed") problems.push(`${id} is ${issue?.status ?? "not on record"} now, so it can't be verified or reopened`);
      else if (issue.source !== agent) problems.push(`${id} was reported by ${issue.source}, so ${agent} doesn't re-test it`);
    }
    seen.push(id);
    if (!VERIFY_RESULTS.includes(entry.result)) problems.push(`${label}: result must be verified or reopened (got ${show(entry.result)})`);
    if (entry.note !== undefined && entry.note !== null && typeof entry.note !== "string") problems.push(`${label}: note must be text`);
    problems.push(...evidenceProblems(root, runDir, entry.evidence, `${label} (${id || "no id"})`, { required: true }));
  });
  if (dispatchIds) {
    const missing = dispatchIds.filter((id) => !seen.includes(id));
    if (missing.length) problems.push(`verified has no entry for ${missing.join(", ")}`);
  }
  return problems;
}

function findingProblems(ctx) {
  const { data, root, runDir, agent, mode, dispatchIds, options } = ctx;
  if (!Array.isArray(data.findings)) return [`findings must be a list (empty when you found nothing; got ${show(data.findings)})`];
  const problems = [];
  data.findings.forEach((finding, i) => {
    const label = `findings entry ${i + 1}${isMap(finding) && text(finding.title) ? ` ("${text(finding.title)}")` : ""}`;
    const own = validateFinding(finding, options);
    if (isMap(finding)) {
      own.push(...unknownKeys(finding, FINDING_KEYS, "it"));
      const check = text(finding.check);
      if (finding.check !== undefined && agent !== VISUAL) own.push("check is visual-tester's (an audit check id); leave it out");
      else if (finding.check !== undefined && !Object.hasOwn(CHECKS, check)) own.push(`check ${show(finding.check)} is not an audit check (lib/visual-audit.mjs CHECKS)`);
      const category = text(finding.category);
      const scenario = text(finding.scenario);
      const allowed = agent === VISUAL && Object.hasOwn(CHECKS, check) ? checkCategories(ctx, check, scenario || null) : TESTER_CATEGORIES[agent];
      if (category && !allowed.includes(category)) {
        own.push(
          agent === VISUAL && Object.hasOwn(CHECKS, check)
            ? `category must be ${allowed.join(" or ")}, the category of the audit check ${check} (got "${category}")`
            : `${agent} reports category ${allowed.join(" or ")} (got "${category}")`,
        );
      }
      if (mode === "run" && !scenario) own.push(`scenario is missing; name the scenario you found it in (${dispatchIds?.join(", ") || "one of yours"})`);
      else if (mode === "run" && dispatchIds && !dispatchIds.includes(scenario)) own.push(`scenario ${show(finding.scenario)} is not one of your scenarios (${dispatchIds.join(", ")})`);
      else if (mode === "verify" && finding.scenario !== undefined) own.push("scenario is for a run of scenarios; this run re-tests issues, so leave it out");
      // validateFinding checks each file exists inside the evidence folder; it must also be this run's.
      for (const item of asList(finding.evidence).filter((e) => typeof e === "string" && text(e) !== "")) {
        const abs = path.resolve(root, text(item).replace(/\\/g, "/"));
        if (isInsidePath(path.join(root, EVIDENCE_DIR), abs) && !isInsidePath(runDir, abs)) {
          own.push(`evidence ${show(item)} is not inside this run's evidence folder ${path.relative(root, runDir).split(path.sep).join("/")}/`);
        }
      }
    }
    problems.push(...own.map((problem) => `${label}: ${problem}`));
  });
  return problems;
}

// ---------- visual-tester's audits ----------

// The categories a finding with `check` may take: the category of that check's flagged results
// in the audits of its scenario (visibility.occluded is functional when a control is covered,
// visual when only text is), else every category the check can have.
function checkCategories(ctx, check, scenario) {
  const seen = (ctx.groups || []).flatMap((g) => (sameScenario(scenario, g.scenario) ? g.result.checks.filter((c) => c.id === check && c.status !== "pass") : []));
  const categories = [...new Set(seen.map((c) => c.category))];
  if (categories.length) return categories;
  const meta = CHECKS[check];
  return [...new Set([meta.category, ...Object.values(meta.categoryByStatus || {})])];
}

// The collections of one key of an audits entry (files, states or hover), each of its kind,
// in the run's ledger unchanged, its width the one its name gives; a hover store carries its
// screenshots (`shots`).
function readCollections(ctx, files, label, key) {
  const { root, runDir, input } = ctx;
  const problems = [];
  const collections = [];
  const { kind, what, ledger, name } = KINDS[key];
  const runId = String(input.agent_id || "main");
  for (const file of files) {
    const problem = typeof file === "string" ? runFileProblem(root, runDir, file) : "is not a path";
    if (problem) {
      problems.push(`${label}: ${key} ${show(file)} ${problem}`);
      continue;
    }
    if (!file.toLowerCase().endsWith(".json")) {
      problems.push(`${label}: ${key} ${show(file)} is not a .json file`);
      continue;
    }
    const abs = path.resolve(root, file);
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(abs, "utf8"));
    } catch (error) {
      problems.push(`${label}: ${key} ${show(file)} doesn't parse as JSON: ${error.message}`);
      continue;
    }
    if (!isMap(parsed) || parsed.kind !== kind) {
      problems.push(`${label}: the files aren't audit collections the analyser reads: ${key} ${show(file)} is not a ${what} (kind "${kind}")`);
      continue;
    }
    const origin = provenanceProblem(input.session_id, runId, abs, [ledger]);
    if (origin) {
      problems.push(`${label}: ${key} ${show(file)} ${origin}; collect it again with the plugin's script and name that file`);
      continue;
    }
    const named = name.exec(path.basename(file));
    if (!named) problems.push(`${label}: ${key} ${show(file)} isn't named like a ${what}`);
    else if (Number(named[1]) !== parsed.viewport?.width) problems.push(`${label}: ${key} ${show(file)} says ${named[1]} px in its name but was collected at ${parsed.viewport?.width} px`);
    if (key === "hover") {
      const shots = loadHoverShots(abs, parsed);
      for (const shot of Object.values(shots)) {
        if (shot.missing) continue;
        const bad = provenanceProblem(input.session_id, runId, shot.file, ["shot"]);
        if (bad) {
          problems.push(`${label}: screenshot ${show(path.relative(root, shot.file).split(path.sep).join("/"))} ${bad}; take it again right after the element's hover record`);
          shot.png = null;
          shot.missing = true;
        }
      }
      Object.defineProperty(parsed, "shots", { value: shots, enumerable: false });
    }
    collections.push({ file, data: parsed });
  }
  return { problems, collections };
}

const widthOf = (c) => c.data.viewport?.width;
const listed = (items, n = 8) => `${items.slice(0, n).join("; ")}${items.length > n ? `; and ${items.length - n} more` : ""}`;
const drawnInteractive = (audit) => (audit.interactive || []).filter((t) => !t.disabled && !t.hiddenVisually).map((t) => t.selector);

// The states and hover files of one audits entry, width by width: states at every
// STATES_WIDTHS width, each collected after a real Tab, every batch present, naming the
// audit's interactive elements at that width and URL, no selector twice; hover stores at each
// of those widths recording every element of that width's states files, hovered and visible,
// with its screenshot. An element the audit finds covered at that width is excused from the
// pointer (visibility.occluded reports it).
function stateFileProblems(label, states, hovers, audits) {
  const problems = [];
  const widths = [...new Set(states.map(widthOf))];
  const missing = STATES_WIDTHS.filter((w) => !widths.includes(w));
  if (missing.length) {
    problems.push(`${label}: states has no collection at ${missing.join(", ")} px; run the state probe at ${STATES_WIDTHS.join(", ")} px for each page state`);
  }
  for (const width of widths) {
    const atWidth = states.filter((s) => widthOf(s) === width);
    const audit = audits.find((a) => widthOf(a) === width);
    const auditSelectors = audit ? drawnInteractive(audit.data) : [];
    for (const s of atWidth) {
      if ((s.data.elements || []).length + auditSelectors.length > 0 && s.data.primed?.focusVisible !== true) {
        problems.push(
          `${label}: states ${show(s.file)} was collected without a real Tab first (nothing matched :focus-visible when it started), so its focus measurements don't show ` +
            "keyboard focus styles: press_key Tab once, then run the state probe again",
        );
      }
    }
    // Batches: from 0, each continuing the last, the last with nothing after it.
    const batches = atWidth.map((s) => ({ s, b: s.data.batch || { from: 0, to: (s.data.elements || []).length, total: (s.data.elements || []).length, next: null } })).sort((a, b) => a.b.from - b.b.from);
    let expected = 0;
    for (const { s, b } of batches) {
      if (b.from !== expected) {
        problems.push(`${label}: the states files at ${width} px don't continue each other: ${show(s.file)} starts at element ${b.from}, after ${expected}; run the probe again at this width, without reloading, for each batch`);
        break;
      }
      expected = b.to;
    }
    const last = batches[batches.length - 1]?.b;
    if (last && last.next !== null && last.next !== undefined && expected === last.to) {
      problems.push(
        `${label}: the page has ${last.total} interactive elements to hover at ${width} px and the states files hold ${expected}: run the state probe again at this width ` +
          `(no reload) for the next batch, <id>_states-${width}-b${Math.floor(expected / (last.size || 300)) + 1}.json, until its batch.next is null, and name every batch`,
      );
    }
    const elements = atWidth.flatMap((s) => s.data.elements || []);
    const seen = new Set();
    const twice = new Set();
    for (const e of elements) (seen.has(e.selector) ? twice : seen).add(e.selector);
    if (twice.size) problems.push(`${label}: the states files at ${width} px name ${listed([...twice])} more than once; one selector must name one element: collect the states again`);
    // The page state: the audit at this width and URL names the same visible interactive elements.
    if (!audit) problems.push(`${label}: files has no audit collection at ${width} px, the width of a states file; collect both of each page state at each width`);
    else {
      const url = atWidth[0].data.url;
      if (audit.data.url !== url) problems.push(`${label}: the states files at ${width} px are of ${url} and the audit file of ${audit.data.url}: collect both on the same page state`);
      const visible = new Set(elements.filter((e) => !e.hidden).map((e) => e.selector));
      const inAudit = new Set(auditSelectors);
      const notInStates = [...inAudit].filter((x) => !visible.has(x));
      const whole = !audit.data.scope && !audit.data.truncated?.interactive && !batches.some(({ s }) => s.data.truncated?.nodes);
      const notInAudit = whole ? [...visible].filter((x) => !inAudit.has(x)) : [];
      if (notInStates.length || notInAudit.length) {
        problems.push(
          `${label}: the states files at ${width} px aren't of the page state the audit file ${show(audit.file)} measured: ` +
            (notInStates.length ? `the audit's ${listed(notInStates, 5)} ${notInStates.length === 1 ? "is" : "are"} not in them` : "") +
            (notInStates.length && notInAudit.length ? "; " : "") +
            (notInAudit.length ? `their ${listed(notInAudit, 5)} ${notInAudit.length === 1 ? "is" : "are"} not in the audit` : "") +
            ". Collect the audit and the states at this width again, one right after the other, on the same page state",
        );
      }
    }
    const hoverAtWidth = hovers.filter((h) => widthOf(h) === width);
    if (hoverAtWidth.length === 0) {
      problems.push(
        `${label}: hover names no hover store at ${width} px: at ${width} px, for every element of the states files of that width, hover it with the MCP hover tool, ` +
          `run evaluate_script with the state probe, its uid in args and filePath <id>_hover-${width}.json, then take_screenshot of that uid to <id>_hover-${width}.e<order>.png; name the hover file under hover`,
      );
      continue;
    }
    const covered = new Set((audit ? audit.data.occluded || [] : []).filter((o) => o.kind === "interactive").map((o) => o.selector));
    const gaps = hoverGaps({ elements }, hoverAtWidth.map((h) => h.data), { needShots: true }).filter((g) => !(g.why === "recorded without the pointer on it" && covered.has(g.selector)));
    if (gaps.length) {
      problems.push(
        `${label}: ${gaps.length} interactive element${gaps.length === 1 ? "" : "s"} of the states files at ${width} px ${gaps.length === 1 ? "has" : "have"} no complete hover measurement: ` +
          `${listed(gaps.map((g) => `order ${g.order} ${g.selector} (${g.why})`))}. For each: hover it (a hidden control's stand-in, or the revealer first, then the element), ` +
          `run the state probe with its uid in args and the hover file as filePath, then take_screenshot of the same uid to ${hoverAtWidth[0].file.replace(/\.json$/i, "")}.e<order>.png, ` +
          "without reloading the page; if the page reloaded, record the rest into a second hover file of that width and name both",
      );
    }
  }
  const orphan = [...new Set(hovers.map(widthOf))].filter((w) => !widths.includes(w));
  if (orphan.length) problems.push(`${label}: hover files at ${orphan.join(", ")} px have no states files of that width to be matched with`);
  return problems;
}

// The audit groups the report names, each analysed:
// [{ label, scenario, files, states, hover, result, stateCollections }].
function analyseAudits(ctx) {
  const { data, mode, dispatchIds } = ctx;
  const problems = [];
  const groups = [];
  if (data.audits === undefined || data.audits === null) return { problems, groups };
  if (!Array.isArray(data.audits)) return { problems: [`audits must be a list of { files: [...], states: [...], hover: [...], scenario } (got ${show(data.audits)})`], groups };
  data.audits.forEach((entry, i) => {
    const label = `audits entry ${i + 1}`;
    if (!isMap(entry)) {
      problems.push(`${label} must be a mapping { files: [the audit .json files of one page state, one per viewport], states: [...], hover: [...], scenario }`);
      return;
    }
    problems.push(...unknownKeys(entry, AUDIT_KEYS, label));
    const scenario = text(entry.scenario) || null;
    if (entry.scenario !== undefined && mode === "verify") problems.push(`${label}: scenario is for a run of scenarios; leave it out`);
    else if (scenario && dispatchIds && !dispatchIds.includes(scenario)) problems.push(`${label}: scenario ${show(entry.scenario)} is not one of your scenarios (${dispatchIds.join(", ")})`);
    const files = asList(entry.files);
    const statesFiles = asList(entry.states);
    const hoverFiles = asList(entry.hover);
    if (files.length === 0) {
      problems.push(`${label}: files lists no audit file`);
      return;
    }
    if (mode === "run" && statesFiles.length === 0) {
      problems.push(
        `${label}: states lists no states file; after one real Tab, run the state probe (no args) at ${STATES_WIDTHS.join(", ")} px ` +
          "(S-<n>_states-<width>.json) and name the files under states",
      );
    }
    const read = { files: readCollections(ctx, files, label, "files") };
    read.states = readCollections(ctx, statesFiles, label, "states");
    read.hover = readCollections(ctx, hoverFiles, label, "hover");
    const readProblems = [...read.files.problems, ...read.states.problems, ...read.hover.problems];
    problems.push(...readProblems);
    if (readProblems.length) return;
    if (read.states.collections.length) problems.push(...stateFileProblems(label, read.states.collections, read.hover.collections, read.files.collections));
    else if (read.hover.collections.length) problems.push(`${label}: hover files need the states files of the same page state (states), whose elements they are matched with`);
    try {
      const all = [...read.files.collections, ...read.states.collections, ...read.hover.collections].map((c) => c.data);
      const result = analyseVisual(all, { maxOffenders: Infinity });
      // A screenshot that isn't of its element, or can't be decoded, measures nothing.
      for (const c of result.checks.filter((x) => x.id === "states.hover-pixels")) {
        const bad = c.offenders.filter((o) => o.value === "unmeasured");
        if (bad.length) {
          problems.push(
            `${label}: ${bad.length} hover screenshot${bad.length === 1 ? "" : "s"} can't be measured: ${listed(bad.map((o) => `${o.file} (order ${o.order}, at ${o.viewports.join(", ")} px): ${o.reason}`), 4)}. ` +
              "Take each again right after its hover record, with take_screenshot and the same uid",
          );
        }
      }
      groups.push({
        label: `${label}${scenario ? ` (${scenario})` : ""}`,
        scenario,
        files,
        states: statesFiles,
        hover: hoverFiles,
        result,
        stateCollections: read.states.collections.map((c) => c.data),
      });
    } catch (error) {
      problems.push(`${label}: the files aren't audit collections the analyser reads: ${error.message}`);
    }
  });
  return { problems, groups };
}

// The interactions entries: each names a group and one of its members from the states files,
// with screenshots of it hovered, focused and clicked, inside the run folder.
function interactionEntryProblems(ctx, groupsByKey) {
  const { data, root, runDir, mode, dispatchIds } = ctx;
  if (data.interactions === undefined || data.interactions === null) return [];
  if (!Array.isArray(data.interactions)) return [`interactions must be a list of { group, selector, hover, focus, click, note } (got ${show(data.interactions)})`];
  const problems = [];
  data.interactions.forEach((entry, i) => {
    const label = `interactions entry ${i + 1}`;
    if (!isMap(entry)) {
      problems.push(`${label} must be a mapping { group, selector, hover: [screenshots], focus: [screenshots], click: [screenshots], note }`);
      return;
    }
    problems.push(...unknownKeys(entry, INTERACTION_KEYS, label));
    const group = text(entry.group);
    const selector = text(entry.selector);
    if (!group) problems.push(`${label}: group is missing; name an interactive group of your states files (tag and classes, for example button.btn.primary)`);
    else if (groupsByKey && !groupsByKey.has(group)) {
      problems.push(`${label}: group ${show(entry.group)} is not an interactive group of the states files you named (${listed([...groupsByKey.keys()], 10) || "none"})`);
    } else if (groupsByKey && !groupsByKey.get(group).members.has(selector)) {
      problems.push(`${label}: selector ${show(entry.selector)} is not a member of ${group} in your states files (${listed([...groupsByKey.get(group).members], 5)})`);
    }
    for (const key of SHOTS) {
      const shots = asList(entry[key]);
      if (shots.length === 0) problems.push(`${label} (${group || "no group"}): ${key} lists no screenshot`);
      for (const shot of shots) {
        const problem = typeof shot !== "string" ? "is not a path" : !IMAGE.test(shot) ? "is not a .png, .jpg or .webp screenshot" : runFileProblem(root, runDir, shot);
        if (problem) problems.push(`${label} (${group || "no group"}): ${key} ${show(shot)} ${problem}`);
      }
    }
    if (entry.note !== undefined && entry.note !== null && typeof entry.note !== "string") problems.push(`${label}: note must be text`);
    if (entry.scenario !== undefined && mode === "verify") problems.push(`${label}: scenario is for a run of scenarios; leave it out`);
    else if (text(entry.scenario) && dispatchIds && !dispatchIds.includes(text(entry.scenario))) problems.push(`${label}: scenario ${show(entry.scenario)} is not one of your scenarios (${dispatchIds.join(", ")})`);
  });
  return problems;
}

// The checks a finding reports: its check field, and any check id its title names.
function findingChecks(finding) {
  const ids = new Set();
  if (Object.hasOwn(CHECKS, text(finding.check))) ids.add(text(finding.check));
  for (const id of Object.keys(CHECKS)) {
    if (new RegExp(`(^|[^\\w.-])${escape(id)}($|[^\\w.-])`).test(text(finding.title))) ids.add(id);
  }
  return ids;
}

// In verify mode, the audit checks of the issues the report re-tests (their recorded `check`),
// by the entry's result: { reopened: Map<check, [ids]>, verified: Map<check, [ids]>, texts:
// Map<check, [text]> } (texts: the reopened issues' title, location and actual, which name
// the elements a PER_ELEMENT check's issue is about). Only the run's own issues count; an
// issue file that can't be read gives no check.
function retestedChecks(ctx) {
  const { data, input, dispatchIds } = ctx;
  const byResult = { reopened: new Map(), verified: new Map(), texts: new Map() };
  const { issues } = issueRecords(input.session_id);
  for (const entry of asList(data.verified).filter(isMap)) {
    const id = text(entry.id);
    const issue = issues.get(id);
    const check = text(issue?.check);
    if (!check || !byResult[entry.result] || (dispatchIds && !dispatchIds.includes(id))) continue;
    byResult[entry.result].set(check, [...(byResult[entry.result].get(check) ?? []), id]);
    if (entry.result === "reopened") byResult.texts.set(check, [...(byResult.texts.get(check) ?? []), [issue.title, issue.location, issue.actual].map((v) => (typeof v === "string" ? v : "")).join("\n")]);
  }
  return byResult;
}

// The failing elements of a PER_ELEMENT check: offenders with a selector that failed (a ratio
// below the threshold, no visible ink, a pointer-only clickable), not the ones measured
// nowhere (those are refused as gaps).
const failingElements = (check) =>
  check.offenders.filter((o) => o.selector && (check.id === "a11y.keyboard" || o.reason === "no-ink" || typeof o.ratio === "number"));
const findingText = (f) => [f.title, f.location, f.actual].map((v) => (typeof v === "string" ? v : "")).join("\n");

function coverageProblems(ctx, groups) {
  const { data, mode } = ctx;
  const retested = mode === "verify" ? retestedChecks(ctx) : { reopened: new Map(), verified: new Map(), texts: new Map() };
  const findings = asList(data.findings).filter(isMap);
  const problems = [];
  const dismissed = [];
  const dismissedGroups = new Set();
  const flagged = new Set(groups.flatMap((g) => g.result.checks.filter((c) => c.status !== "pass").map((c) => c.id)));
  const groupsByKey = stateGroups(groups.flatMap((g) => g.stateCollections));
  if (data.dismissed !== undefined && data.dismissed !== null && !Array.isArray(data.dismissed)) {
    problems.push(`dismissed must be a list of { check, reason } or { group, reason } (got ${show(data.dismissed)})`);
  }
  asList(Array.isArray(data.dismissed) ? data.dismissed : []).forEach((entry, i) => {
    const label = `dismissed entry ${i + 1}`;
    if (!isMap(entry)) {
      problems.push(`${label} must be a mapping { check, reason } or { group, reason }`);
      return;
    }
    problems.push(...unknownKeys(entry, ["check", "group", "reason", "scenario"], label));
    if (entry.scenario !== undefined && mode === "verify") problems.push(`${label}: scenario is for a run of scenarios; leave it out`);
    if (entry.group !== undefined) {
      const group = text(entry.group);
      if (entry.check !== undefined) problems.push(`${label}: name a check or a group, not both`);
      if (!groupsByKey.has(group)) problems.push(`${label}: group ${show(entry.group)} is not an interactive group of the states files you named`);
      if (!text(entry.reason)) problems.push(`${label}: reason is missing; say why ${group || "the group"} gets no hover, focus and click sample`);
      dismissedGroups.add(group);
      return;
    }
    const check = text(entry.check);
    const scenario = text(entry.scenario) || null;
    if (!Object.hasOwn(CHECKS, check)) problems.push(`${label}: check ${show(entry.check)} is not an audit check`);
    else if (!flagged.has(check)) problems.push(`${label}: ${check} passed in every audit you named, so there is nothing to dismiss`);
    else if (UNDISMISSABLE_CRITICAL.includes(check)) {
      const invisible = groups.flatMap((g) => (sameScenario(scenario, g.scenario) ? g.result.checks.filter((c) => c.id === check && c.severity === "critical") : []));
      if (invisible.length) {
        problems.push(
          `${label}: ${check} can't be dismissed: ${invisible[0].measured}. Text or an icon below 1.5:1 is invisible in that state; ` +
            `report it as a finding with check: ${check} and severity critical` +
            (check === "states.hover-contrast-predicted" ? ", or measure those elements for real (hover them and record them in a hover file at that width), which replaces the prediction" : ""),
        );
      }
    }
    if (!text(entry.reason)) problems.push(`${label}: reason is missing; say why ${check || "the check"} isn't a problem here, or why a lower severity is right`);
    dismissed.push({ check, scenario });
  });
  const isDismissed = (id, scenario) => dismissed.some((d) => d.check === id && sameScenario(d.scenario, scenario));

  // A run samples one member of every interactive group for real: hovered, focused, clicked.
  if (mode === "run") {
    const sampled = new Set(asList(data.interactions).filter(isMap).map((e) => text(e.group)));
    for (const [key, group] of groupsByKey) {
      if (sampled.has(key) || dismissedGroups.has(key)) continue;
      problems.push(
        `interactive group ${key} (${group.count} element${group.count === 1 ? "" : "s"}, for example ${[...group.members][0]}) has no interactions entry: ` +
          "hover, Tab-focus and click one of them with the MCP tools, screenshot each (S-<n>_<group>-hover-<width>.png, -focus-, -active-), " +
          `and add { group: ${key}, selector, hover, focus, click } under interactions, or list the group under dismissed with the reason`,
      );
    }
  }

  // An issue entered as verified needs its check measured by a file the report names.
  for (const [check, ids] of retested.verified) {
    if (groups.some((g) => g.result.checks.some((c) => c.id === check))) continue;
    const what = CHECKS[check]?.source === "hover" ? "hover files (hover)" : CHECKS[check]?.source === "states" ? "states files (states)" : "audit files";
    problems.push(`${ids.join(", ")} ${ids.length === 1 ? "reports" : "report"} ${check}, and no file you named measures it: name the ${what} of the re-collection that shows it fixed, or report ${ids.length === 1 ? "it" : "them"} reopened`);
  }

  for (const g of groups) {
    for (const c of g.result.checks) {
      const required = c.status === "fail" || (c.status === "warn" && c.severity === "high");
      if (!required || isDismissed(c.id, g.scenario)) continue;
      if (PER_ELEMENT.includes(c.id)) {
        const covering = findings.filter((f) => findingChecks(f).has(c.id) && sameScenario(text(f.scenario) || null, g.scenario)).map(findingText);
        const texts = [...covering, ...(retested.texts.get(c.id) ?? [])];
        const uncovered = failingElements(c).filter((o) => !texts.some((t) => t.includes(o.selector)));
        if (uncovered.length) {
          problems.push(
            `${g.label}: ${c.id} (${c.title}) is ${c.status}${c.severity ? ` with suggested severity ${c.severity}` : ""}, and ${uncovered.length} failing element${uncovered.length === 1 ? "" : "s"} ` +
              `${uncovered.length === 1 ? "is" : "are"} in no finding${retested.texts.has(c.id) ? " or reopened issue" : ""}: ${listed(uncovered.map((o) => `${o.selector} (${o.value} at ${(o.viewports || []).join(", ")} px)`), 6)}. ` +
              `Each failing element's selector must appear in the title, location or actual of a finding with check: ${c.id}${c.severity ? ` and severity ${c.severity} or higher` : ""}` +
              (UNDISMISSABLE_CRITICAL.includes(c.id) && c.severity === "critical" ? "" : ", or list the check under dismissed with the reason"),
          );
        }
        if (uncovered.length || failingElements(c).length) continue;
      }
      if (retested.reopened.has(c.id)) continue;
      if (!findings.some((f) => findingChecks(f).has(c.id) && sameScenario(text(f.scenario) || null, g.scenario))) {
        const verified = retested.verified.get(c.id);
        problems.push(
          `${g.label}: ${c.id} (${c.title}) is ${c.status}${c.severity ? ` with suggested severity ${c.severity}` : ""}: ${c.measured}. ` +
            (verified
              ? `${verified.join(", ")} ${verified.length === 1 ? "reports" : "report"} ${c.id} and your report enters ${verified.length === 1 ? "it" : "them"} as verified: ` +
                `report ${verified.length === 1 ? "it" : "them"} reopened if this is the same problem; otherwise report it as a finding with check: ${c.id}, or list it under dismissed with the reason`
              : `No finding covers it: report it as a finding with check: ${c.id}${c.severity ? ` and severity ${c.severity} or higher` : ""}, or list it under dismissed with the reason`),
        );
      }
    }
  }
  findings.forEach((f, i) => {
    const label = `findings entry ${i + 1}${text(f.title) ? ` ("${text(f.title)}")` : ""}`;
    for (const id of findingChecks(f)) {
      const scenario = text(f.scenario) || null;
      const seen = groups.flatMap((g) => (sameScenario(scenario, g.scenario) ? g.result.checks.filter((c) => c.id === id && c.status !== "pass") : []));
      if (seen.length === 0) {
        if (text(f.check) === id) problems.push(`${label}: check ${id} passed in every audit${scenario ? ` of ${scenario}` : ""} you named; name the audit that shows it, or leave check out`);
        continue;
      }
      const suggested = seen.map((c) => c.severity).filter(Boolean).sort((a, b) => RANK[b] - RANK[a])[0];
      if (suggested && RANK[text(f.severity)] < RANK[suggested] && !isDismissed(id, scenario)) {
        problems.push(
          `${label}: severity ${text(f.severity)} is below the severity the audit suggests for ${id} (${suggested}); ` +
            `raise it, or list ${id} under dismissed with the reason for the lower severity`,
        );
      }
    }
  });
  return problems;
}

// ---------- the check ----------

function saveResult(input, agent, fields) {
  saveTesterResult(input.session_id, { run: String(input.agent_id || "main"), role: agent, ...fields });
}

// Every refusal below exits the hook when it sends the run back; when it returns, the report
// was let through after the send-back limit: its text is kept, and no issue is recorded.
export function checkTesterReport(input, agent, message, reject) {
  const runId = String(input.agent_id || "main");
  const report = contractBlock(message);
  const unread = unreadRequired(input, agent);
  const state = loadState(input.session_id);
  const testingRun = currentTestingRun(state);
  const base = { testingRun: testingRun?.agentId ?? null, architectureId: testingRun?.architectureId ?? null, mode: testingRun?.mode ?? null, report };
  const letThrough = (status) => saveResult(input, agent, { ...base, status: status ?? null, valid: false });
  if (unread.length > 0) {
    reject(input, `read these files in full (Read tool) before delivering your report:${listLines(unread)}`);
    letThrough(null);
    return;
  }

  const { data, error } = contractYaml(message);
  if (!data) {
    reject(input, `${NO_REPORT}${error && error !== "no ```yaml block" ? ` The YAML block doesn't parse: ${error}.` : ""}`);
    letThrough(null);
    return;
  }
  const earlier = testerResult(input.session_id, runId);
  if (earlier?.valid && earlier.status === "DONE") {
    if (squash(earlier.report) === squash(report)) return;
    reject(
      input,
      `this run's report was recorded at ${earlier.at}, with its findings. Deliver that report unchanged; ` +
        "testing-agent starts a new tester run for anything new.",
    );
    return;
  }
  const mode = testingRun && testingRun.mode !== "plan" ? testingRun.mode : null;
  const problems = commonProblems(data, agent, mode);
  if (problems.length === 0 && data.status === "BLOCKED") {
    saveResult(input, agent, { ...base, status: "BLOCKED", valid: true, blockers: data.blockers.map(text) });
    return;
  }
  if (!mode) {
    problems.push(
      "no testing-agent run in run or verify mode is on record, so this report can't be matched to its dispatch. " +
        "Report BLOCKED with this reason; master-agent starts testing-agent again.",
    );
  }
  if (problems.length > 0) {
    reject(input, `your Test Report doesn't check out:${listLines(problems)}\nCorrect the report (or the work) and deliver it again.`);
    letThrough(data.status);
    return;
  }

  const root = projectRoot(input);
  const runDir = evidenceRunDir(root, testingRun.architectureId, runId);
  const ids = mode === "run" ? entryIds(data.scenarios) : entryIds(data.verified);
  const open = openTesterDispatches(input.session_id, testingRun.agentId, agent);
  const matches = matchDispatch(open, mode, ids);
  const architecture = state.architecture?.id === testingRun.architectureId ? state.architecture : null;
  const ctx = {
    input,
    agent,
    data,
    root,
    runDir,
    mode,
    dispatchIds: matches.length ? (mode === "run" ? matches[0].scenarioIds : matches[0].issueIds) : null,
    options: { root, source: agent, acIds: state.verifiedPlan?.acIds || [], ticketIds: (architecture?.tickets || []).map((t) => t.id) },
  };
  if (matches.length === 0) {
    problems.push(
      `your ${mode === "run" ? "scenarios" : "issues"} (${ids.join(", ") || "none"}) must be exactly those on the first line of your prompt, ` +
        `and no dispatch of this testing-agent run has exactly those: ${describeOpen(open, mode)}`,
    );
  }
  // visual-tester's files are analysed first: a finding's category depends on its check's result.
  const audits = agent === VISUAL ? analyseAudits(ctx) : { problems: [], groups: [] };
  const groups = audits.groups;
  ctx.groups = groups;
  problems.push(...(mode === "run" ? scenarioProblems(ctx) : verifiedProblems(ctx)), ...findingProblems(ctx));
  if (agent === VISUAL) {
    problems.push(...audits.problems);
    const statesSeen = groups.flatMap((g) => g.stateCollections);
    problems.push(...interactionEntryProblems(ctx, audits.problems.length === 0 ? stateGroups(statesSeen) : null));
    const ran = mode === "run" && asList(data.scenarios).some((s) => isMap(s) && ["pass", "fail"].includes(s.result));
    if (ran && asList(data.audits).length === 0) {
      problems.push(
        "audits is empty: name the audit files you saved in your run folder (for example S-1_visual-375.json, S-1_visual-768.json, S-1_visual-1280.json), " +
          "grouped per page state, so the hook can check them",
      );
    }
    if (audits.problems.length === 0) problems.push(...coverageProblems(ctx, groups));
  }
  if (problems.length > 0) {
    reject(input, `your Test Report doesn't check out:${listLines(problems)}\nCorrect the report (or the work) and deliver it again.`);
    letThrough("DONE");
    return;
  }

  const dispatch = matches.find((d) => claimTesterDispatch(input.session_id, testingRun.agentId, d.toolUseId, runId));
  if (!dispatch) {
    reject(input, "another run of your role reported the same scenarios or issues first, so its dispatch is taken. Report BLOCKED with this reason.");
    letThrough("DONE");
    return;
  }
  const { created } = recordFindings(input.session_id, { source: agent, runId, architectureId: testingRun.architectureId, findings: data.findings });
  const verified = asList(data.verified).map((entry) => {
    const result = { id: text(entry.id), result: entry.result, evidence: asList(entry.evidence).map(text), note: text(entry.note) || null };
    try {
      setIssueStatus(input.session_id, result.id, entry.result, { by: runId, note: [result.evidence.join(", "), result.note].filter(Boolean).join(": ") });
      return { ...result, recorded: true };
    } catch (setError) {
      return { ...result, recorded: false, error: setError.message };
    }
  });
  saveResult(input, agent, {
    ...base,
    status: "DONE",
    valid: true,
    dispatch: dispatch.toolUseId,
    scenarios: asList(data.scenarios).map((s) => ({ id: text(s.id), result: s.result, evidence: asList(s.evidence).map(text), note: text(s.note) || null })),
    verified,
    issues: created.map((i) => ({ id: i.id, severity: i.severity, blocking: i.blocking, scenario: i.scenario ?? null, check: i.check ?? null, ac: i.ac })),
    audits: groups.map((g) => ({
      scenario: g.scenario,
      files: g.files.map(text),
      states: g.states.map(text),
      hover: g.hover.map(text),
      fail: g.result.summary.fail,
      warn: g.result.summary.warn,
    })),
    interactions: asList(data.interactions)
      .filter(isMap)
      .map((e) => ({ group: text(e.group), selector: text(e.selector) })),
  });
}
