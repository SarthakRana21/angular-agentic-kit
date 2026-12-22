// Tests for plugins/angular-kit/lib/issues.mjs. Run: node --test tests/issues.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-issues-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;
const LIB = path.resolve("plugins/angular-kit/lib/issues.mjs");
const {
  CATEGORIES,
  EVIDENCE_DIR,
  isBlocking,
  ISSUE_STATUSES,
  issueBatchText,
  issuesTable,
  loadIssues,
  ownerRole,
  readIssues,
  recordFindings,
  setIssueStatus,
  SEVERITIES,
  SOURCES,
  unreadableReason,
  validateFinding,
} = await import(pathToFileURL(LIB).href);

let sessionCounter = 0;
const newSession = () => `issues-${process.pid}-${++sessionCounter}`;
const sessionFolder = (session) => path.join(DATA, "issues", session);
const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

// A project with real source files and evidence files.
function makeProject() {
  const root = mkdtempSync(path.join(tmpdir(), "angular-kit-issues-project-"));
  const files = {
    "src/app/cart.service.ts": lines(20),
    "src/app/cart.component.ts": lines(12),
    "src/app/cart.component.html": lines(5),
    "src/app/empty.ts": "",
    "notes.txt": "not evidence\n",
    [`${EVIDENCE_DIR}/cart-total.png`]: "png bytes",
    [`${EVIDENCE_DIR}/run-1/test-output.txt`]: "1 failing\n",
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}

const ROOT = makeProject();
const ACS = ["AC-1", "AC-2", "AC-3"];
const TICKETS = ["T-1", "T-2"];
const ctx = (source, extra = {}) => ({ root: ROOT, source, acIds: ACS, ticketIds: TICKETS, ...extra });

const testerFinding = (fields = {}) => ({
  title: "Cart total ignores quantity",
  severity: "high",
  category: "logic",
  ac: "AC-1",
  ticket: "T-1",
  files: ["src/app/cart.service.ts"],
  location: "src/app/cart.service.ts:4-6",
  steps: ["Add two of one item", "Read the total"],
  expected: "Total is 2 x price",
  actual: "Total is 1 x price",
  evidence: [`${EVIDENCE_DIR}/run-1/test-output.txt`],
  ...fields,
});

const securityFinding = (fields = {}) => ({
  title: "Unsanitised HTML binding",
  severity: "medium",
  category: "security",
  files: ["src/app/cart.component.html"],
  location: ["src/app/cart.component.html:3"],
  expected: "User text is rendered as text",
  actual: "User text is bound with [innerHTML]",
  ...fields,
});

const problemsOf = (finding, source) => validateFinding(finding, ctx(source));
const assertProblem = (finding, source, re) => {
  const problems = problemsOf(finding, source);
  assert.ok(problems.some((p) => re.test(p)), `expected a problem matching ${re}, got ${JSON.stringify(problems)}`);
};

// Runs a module script in a child process with the same data folder; resolves with its stdout.
function runChild(source) {
  const dir = mkdtempSync(path.join(tmpdir(), "angular-kit-issues-child-"));
  const script = path.join(dir, "child.mjs");
  writeFileSync(script, source);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA } });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`child exited ${code}: ${err}`))));
  });
}

// Every file and folder under dir, as paths relative to it with forward slashes.
function tree(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const full = path.join(d, name);
      out.push(path.relative(dir, full).split(path.sep).join("/"));
      if (statSync(full).isDirectory()) walk(full);
    }
  };
  walk(dir);
  return out;
}

const record = (session, findings, { source = "logic-tester", runId = "run-1", architectureId = "arch-1" } = {}) =>
  recordFindings(session, { source, runId, architectureId, findings });

// ---------- constants ----------

test("exports the agreed vocabularies", () => {
  assert.deepEqual(SEVERITIES, ["critical", "high", "medium", "low"]);
  assert.deepEqual(CATEGORIES, ["logic", "functional", "visual", "accessibility", "security"]);
  assert.deepEqual(SOURCES, ["logic-tester", "e2e-tester", "visual-tester", "security-agent"]);
  assert.deepEqual(ISSUE_STATUSES, ["open", "fixing", "fixed", "verified", "reopened", "accepted"]);
  assert.equal(EVIDENCE_DIR, ".angular-kit/evidence");
});

// ---------- validateFinding ----------

test("a valid finding from each source has no problems", () => {
  assert.deepEqual(problemsOf(testerFinding(), "logic-tester"), []);
  assert.deepEqual(
    problemsOf(testerFinding({ category: "functional", evidence: `${EVIDENCE_DIR}/cart-total.png`, location: undefined }), "e2e-tester"),
    [],
  );
  assert.deepEqual(
    problemsOf(
      testerFinding({ category: "visual", severity: "low", ac: undefined, ticket: undefined, files: ["src/app/cart.component.html"], location: "src/app/cart.component.html:1-5", evidence: [`${EVIDENCE_DIR}/cart-total.png`] }),
      "visual-tester",
    ),
    [],
  );
  assert.deepEqual(problemsOf(testerFinding({ category: "accessibility" }), "visual-tester"), []);
  assert.deepEqual(problemsOf(securityFinding(), "security-agent"), []);
  assert.deepEqual(problemsOf(securityFinding({ evidence: [`${EVIDENCE_DIR}/cart-total.png`] }), "security-agent"), []);
});

test("ac, location and evidence may be single values or lists, and paths may use backslashes or ./", () => {
  assert.deepEqual(
    problemsOf(
      testerFinding({
        ac: ["AC-1", "AC-2"],
        files: ["./src/app/cart.service.ts", "src\\app\\cart.component.ts"],
        location: ["src/app/cart.service.ts:20", "src\\app\\cart.component.ts:1-12"],
        evidence: `${EVIDENCE_DIR}/cart-total.png`,
      }),
      "logic-tester",
    ),
    [],
  );
});

test("a finding that isn't a mapping is one problem, and a missing root is a programming error", () => {
  assert.deepEqual(problemsOf(null, "logic-tester"), ["the finding is not a mapping (got null)"]);
  assert.deepEqual(problemsOf(["x"], "logic-tester"), ['the finding is not a mapping (got ["x"])']);
  assert.throws(() => validateFinding(testerFinding(), { source: "logic-tester" }), /needs the project root/);
});

test("required fields: title, severity, category, source, expected, actual, files", () => {
  assertProblem(testerFinding({ title: "  " }), "logic-tester", /^title is missing$/);
  assertProblem(testerFinding({ severity: "urgent" }), "logic-tester", /^severity must be one of critical, high, medium, low \(got "urgent"\)$/);
  assertProblem(testerFinding({ severity: undefined }), "logic-tester", /severity must be one of .* \(got nothing\)/);
  assertProblem(testerFinding({ category: "performance" }), "logic-tester", /^category must be one of .* \(got "performance"\)$/);
  assertProblem(testerFinding(), "qa-agent", /^source must be one of logic-tester, e2e-tester, visual-tester, security-agent \(got "qa-agent"\)$/);
  assertProblem(testerFinding({ expected: "" }), "logic-tester", /^expected is missing$/);
  assertProblem(testerFinding({ actual: undefined }), "logic-tester", /^actual is missing$/);
  assertProblem(testerFinding({ files: [] }), "logic-tester", /^files is missing/);
  assertProblem(testerFinding({ files: undefined }), "logic-tester", /^files is missing/);
});

test("ac and ticket must belong to the approved plan and architecture", () => {
  assertProblem(testerFinding({ ac: "AC-9" }), "logic-tester", /^ac "AC-9" is not an acceptance criterion of the approved plan$/);
  assertProblem(testerFinding({ ac: ["AC-1", "AC-7"] }), "logic-tester", /^ac "AC-7" is not/);
  assertProblem(testerFinding({ ticket: "T-9" }), "logic-tester", /^ticket "T-9" is not a ticket of the approved architecture$/);
  assertProblem(testerFinding({ ac: [{ id: "AC-1" }] }), "logic-tester", /^ac has an entry that isn't a plain value/);
});

test("files must be existing project files given as relative paths", () => {
  assertProblem(testerFinding({ files: [path.join(ROOT, "src/app/cart.service.ts")] }), "logic-tester", /^files entry .* is an absolute path/);
  assertProblem(testerFinding({ files: ["C:/elsewhere/x.ts"] }), "logic-tester", /^files entry "C:\/elsewhere\/x.ts" is an absolute path/);
  assertProblem(testerFinding({ files: ["/etc/passwd"] }), "logic-tester", /^files entry "\/etc\/passwd" is an absolute path/);
  assertProblem(testerFinding({ files: ["../outside.ts"] }), "logic-tester", /^files entry "..\/outside.ts" contains ".."$/);
  assertProblem(testerFinding({ files: ["src/../src/app/cart.service.ts"] }), "logic-tester", /contains "\.\."/);
  assertProblem(testerFinding({ files: ["src/app/missing.ts"] }), "logic-tester", /^files entry "src\/app\/missing.ts" does not exist in the project$/);
  assertProblem(testerFinding({ files: ["src/app"] }), "logic-tester", /^files entry "src\/app" is not a file$/);
  assertProblem(testerFinding({ files: [""] }), "logic-tester", /^files entry "" is empty$/);
});

test("locations must be path:line or path:start-end within an existing file", () => {
  assertProblem(testerFinding({ location: "src/app/cart.service.ts" }), "logic-tester", /^location "src\/app\/cart.service.ts" must look like path:line or path:start-end$/);
  assertProblem(testerFinding({ location: "src/app/cart.service.ts:4-" }), "logic-tester", /must look like path:line/);
  assertProblem(testerFinding({ location: "src/app/gone.ts:3" }), "logic-tester", /^location "src\/app\/gone.ts:3": the file does not exist in the project$/);
  assertProblem(testerFinding({ location: "../x.ts:3" }), "logic-tester", /^location "..\/x.ts:3": the file contains ".."$/);
  assertProblem(testerFinding({ location: "src/app/cart.service.ts:21" }), "logic-tester", /^location "src\/app\/cart.service.ts:21": the file has 20 lines$/);
  assertProblem(testerFinding({ location: "src/app/cart.service.ts:18-25" }), "logic-tester", /the file has 20 lines/);
  assertProblem(testerFinding({ location: "src/app/cart.service.ts:0" }), "logic-tester", /lines start at 1/);
  assertProblem(testerFinding({ location: "src/app/cart.service.ts:9-3" }), "logic-tester", /the range ends before it starts/);
  assertProblem(testerFinding({ location: "src/app/empty.ts:1" }), "logic-tester", /the file has 0 lines/);
  assert.deepEqual(problemsOf(testerFinding({ location: "src/app/cart.service.ts:1-20" }), "logic-tester"), []);
});

test("testers must give evidence files inside the evidence folder", () => {
  for (const source of ["logic-tester", "e2e-tester", "visual-tester"]) {
    const category = source === "logic-tester" ? "logic" : source === "e2e-tester" ? "functional" : "visual";
    assertProblem(testerFinding({ category, evidence: undefined }), source, new RegExp(`^evidence is missing; ${source} findings need at least one file under \\.angular-kit/evidence/$`));
    assertProblem(testerFinding({ category, evidence: [] }), source, /^evidence is missing/);
  }
  assertProblem(testerFinding({ evidence: ["notes.txt"] }), "logic-tester", /^evidence "notes.txt" is not inside \.angular-kit\/evidence\/$/);
  assertProblem(testerFinding({ evidence: [`${EVIDENCE_DIR}/../../notes.txt`] }), "logic-tester", /contains "\.\."/);
  assertProblem(testerFinding({ evidence: [path.join(ROOT, EVIDENCE_DIR, "cart-total.png")] }), "logic-tester", /is an absolute path/);
  assertProblem(testerFinding({ evidence: [`${EVIDENCE_DIR}/missing.png`] }), "logic-tester", /^evidence ".angular-kit\/evidence\/missing.png" does not exist in the project$/);
  assertProblem(testerFinding({ evidence: [EVIDENCE_DIR] }), "logic-tester", /^evidence ".angular-kit\/evidence" is not a file$/);
});

test("security-agent needs a location instead of evidence, and checks evidence it does give", () => {
  assertProblem(securityFinding({ location: undefined }), "security-agent", /^location is missing; security-agent findings need at least one path:line$/);
  assertProblem(securityFinding({ location: [] }), "security-agent", /^location is missing/);
  assert.ok(!problemsOf(securityFinding(), "security-agent").some((p) => p.startsWith("evidence")));
  assertProblem(securityFinding({ evidence: ["notes.txt"] }), "security-agent", /^evidence "notes.txt" is not inside/);
});

test("category security belongs to security-agent alone", () => {
  for (const source of ["logic-tester", "e2e-tester", "visual-tester"]) {
    assertProblem(testerFinding({ category: "security" }), source, new RegExp(`^category "security" may only be reported by security-agent, not ${source}$`));
  }
  for (const category of ["logic", "functional", "visual", "accessibility"]) {
    assertProblem(securityFinding({ category }), "security-agent", new RegExp(`^security-agent may only report category "security" \\(got "${category}"\\)$`));
  }
});

test("a finding with several problems reports each one", () => {
  const problems = problemsOf(testerFinding({ title: "", severity: "x", ac: "AC-9", files: ["nope.ts"], evidence: [] }), "logic-tester");
  assert.equal(problems.length, 5, JSON.stringify(problems));
});

// ---------- isBlocking ----------

test("isBlocking: critical and high always, medium only for a failed acceptance criterion", () => {
  const cases = [
    [{ severity: "critical", category: "visual", ac: [] }, true],
    [{ severity: "high", category: "accessibility", ac: [] }, true],
    [{ severity: "high", category: "security", ac: [] }, true],
    [{ severity: "critical", category: "security" }, true],
    [{ severity: "medium", category: "logic", ac: ["AC-1"] }, true],
    [{ severity: "medium", category: "functional", ac: ["AC-2"] }, true],
    [{ severity: "medium", category: "functional", ac: "AC-2" }, true],
    [{ severity: "medium", category: "logic", ac: [] }, false],
    [{ severity: "medium", category: "functional" }, false],
    [{ severity: "medium", category: "visual", ac: ["AC-1"] }, false],
    [{ severity: "medium", category: "accessibility", ac: ["AC-1"] }, false],
    [{ severity: "medium", category: "security", ac: [] }, false],
    [{ severity: "low", category: "logic", ac: ["AC-1"] }, false],
    [{ severity: "low", category: "security", ac: [] }, false],
  ];
  for (const [issue, expected] of cases) assert.equal(isBlocking(issue), expected, JSON.stringify(issue));
});

// ---------- recording ----------

test("recordFindings stores open issues with consecutive numbers and the full record", () => {
  const session = newSession();
  const before = Date.now();
  const { created, duplicates, unreadable } = record(session, [
    testerFinding({ files: ["./src/app/cart.service.ts"], location: "src\\app\\cart.service.ts:4-4" }),
    testerFinding({ title: "Low thing", severity: "low", ac: undefined, ticket: undefined, location: undefined, steps: undefined }),
  ]);
  assert.deepEqual(duplicates, []);
  assert.deepEqual(unreadable, []);
  assert.deepEqual(created.map((i) => i.id), ["ISS-1", "ISS-2"]);
  const [first, second] = created;
  assert.deepEqual(
    { ...first, history: undefined, createdAt: undefined },
    {
      id: "ISS-1",
      number: 1,
      source: "logic-tester",
      runId: "run-1",
      architectureId: "arch-1",
      title: "Cart total ignores quantity",
      severity: "high",
      category: "logic",
      ac: ["AC-1"],
      ticket: "T-1",
      files: ["src/app/cart.service.ts"],
      location: ["src/app/cart.service.ts:4"],
      steps: ["Add two of one item", "Read the total"],
      expected: "Total is 2 x price",
      actual: "Total is 1 x price",
      evidence: [".angular-kit/evidence/run-1/test-output.txt"],
      status: "open",
      blocking: true,
      duplicateOf: null,
      duplicateCheck: { complete: true, unreadable: [] },
      history: undefined,
      createdAt: undefined,
    },
  );
  assert.ok(Date.parse(first.createdAt) >= before - 1000);
  assert.deepEqual(first.history, [{ status: "open", by: "run-1", at: first.createdAt, note: "reported by logic-tester" }]);
  assert.equal(second.blocking, false);
  assert.deepEqual([second.ac, second.ticket, second.location, second.steps], [[], null, [], []]);

  assert.deepEqual(loadIssues(session), created);
  assert.deepEqual(JSON.parse(readFileSync(path.join(sessionFolder(session), "ISS-1.json"), "utf8")), first);

  const more = record(session, [testerFinding({ title: "Third", location: undefined, ac: undefined })], { runId: "run-2" });
  assert.deepEqual(more.created.map((i) => i.id), ["ISS-3"]);
});

test("loadIssues sorts by number, not by name, and creates no folder for an unknown session", () => {
  const session = newSession();
  const findings = Array.from({ length: 11 }, (_, i) => testerFinding({ title: `F${i + 1}`, ac: undefined, location: undefined, files: [i % 2 ? "src/app/cart.service.ts" : "src/app/cart.component.ts"] }));
  record(session, findings);
  assert.deepEqual(loadIssues(session).map((i) => i.id), Array.from({ length: 11 }, (_, i) => `ISS-${i + 1}`));
  const unknown = newSession();
  assert.deepEqual(loadIssues(unknown), []);
  assert.equal(existsSync(sessionFolder(unknown)), false);
  assert.deepEqual(record(unknown, []), { created: [], duplicates: [], unreadable: [] });
  assert.equal(existsSync(sessionFolder(unknown)), false);
});

test("six processes recording at once never share a number", async () => {
  const session = newSession();
  const startAt = Date.now() + 1500;
  const source = (runId) => `
    import { recordFindings } from ${JSON.stringify(pathToFileURL(LIB).href)};
    while (Date.now() < ${startAt}) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    const findings = [1, 2, 3].map((n) => ({
      title: ${JSON.stringify(runId)} + " finding " + n, severity: "low", category: "visual",
      files: ["src/app/cart.component.html"], expected: "e", actual: "a", evidence: [".angular-kit/evidence/cart-total.png"],
    }));
    const { created } = recordFindings(${JSON.stringify(session)}, { source: "visual-tester", runId: ${JSON.stringify(runId)}, architectureId: "arch-1", findings });
    process.stdout.write(JSON.stringify(created.map((i) => i.number)));
  `;
  const outputs = await Promise.all(Array.from({ length: 6 }, (_, i) => runChild(source(`run-${i}`))));
  const numbers = outputs.flatMap((out) => JSON.parse(out));
  assert.deepEqual([...numbers].sort((a, b) => a - b), Array.from({ length: 18 }, (_, i) => i + 1));
  for (const out of outputs) {
    const own = JSON.parse(out);
    assert.deepEqual(own, [own[0], own[0] + 1, own[0] + 2], "one batch gets consecutive numbers");
  }
  const issues = loadIssues(session);
  assert.equal(issues.length, 18);
  assert.equal(new Set(issues.map((i) => i.id)).size, 18);
  for (const issue of issues) assert.equal(issue.title.split(" ")[0], issue.runId, "each file holds its own run's finding");
  assert.equal(existsSync(path.join(sessionFolder(session), ".lock")), false);
});

// The child makes creating the session's lock folder fail with EPERM the first `failures`
// times, as Windows does when the last holder's lock is still being removed.
const failingLock = (failures) => `
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  const realMkdir = fs.mkdirSync;
  let left = ${failures};
  fs.mkdirSync = (dir, options) => {
    if (dir.endsWith(".lock") && left-- > 0) throw Object.assign(new Error(\`EPERM: operation not permitted, mkdir '\${dir}'\`), { code: "EPERM" });
    return realMkdir(dir, options);
  };
  syncBuiltinESMExports();
`;

test("a lock folder that can't be created for a moment counts as held; one that never can ends in the timeout, named", async () => {
  const session = newSession();
  const child = (failures) => `
    ${failingLock(failures)}
    const { recordFindings } = await import(${JSON.stringify(pathToFileURL(LIB).href)});
    const finding = { title: "t", severity: "low", category: "visual", files: ["src/app/cart.component.html"], expected: "e", actual: "a" };
    try {
      const { created } = recordFindings(${JSON.stringify(session)}, { source: "visual-tester", runId: "run-1", architectureId: "arch-1", findings: [finding] });
      process.stdout.write(created.map((i) => i.id).join());
    } catch (error) {
      process.stdout.write(error.message);
    }
  `;
  assert.equal(await runChild(child(3)), "ISS-1");
  assert.match(await runChild(child(Infinity)), /^angular-agentic-kit: could not lock the issues of session [\w-]+ within 3000 ms \(EPERM: operation not permitted, mkdir '.*\.lock'\)$/);
  assert.deepEqual(readdirSync(sessionFolder(session)), ["ISS-1.json"]);
});

test("a lock left by a dead process is taken over", () => {
  const session = newSession();
  const lock = path.join(sessionFolder(session), ".lock");
  mkdirSync(lock, { recursive: true });
  const old = new Date(Date.now() - 10_000);
  utimesSync(lock, old, old);
  assert.deepEqual(record(session, [testerFinding()]).created.map((i) => i.id), ["ISS-1"]);
  assert.equal(existsSync(lock), false);
});

// On Windows a virus scanner or the search indexer can hold a just-written issue file for
// a moment, and a rename onto it (a status change) or a link to it (a new issue) fails with
// EPERM. The child makes the first `failures` of each fail that way.
const failingRenames = (failures) => `
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  for (const method of ["renameSync", "linkSync"]) {
    const real = fs[method];
    let left = ${failures};
    fs[method] = (from, to) => {
      if (to.endsWith(".json") && left-- > 0) throw Object.assign(new Error(\`EPERM: operation not permitted, \${method}\`), { code: "EPERM" });
      return real(from, to);
    };
  }
  syncBuiltinESMExports();
`;

test("a rename that the system blocks for a moment is retried", async () => {
  const session = newSession();
  record(session, [testerFinding()]);
  const out = await runChild(`
    ${failingRenames(3)}
    const { recordFindings, setIssueStatus } = await import(${JSON.stringify(pathToFileURL(LIB).href)});
    const finding = { title: "t", severity: "low", category: "visual", files: ["src/app/cart.component.html"], expected: "e", actual: "a" };
    const { created } = recordFindings(${JSON.stringify(session)}, { source: "visual-tester", runId: "run-2", architectureId: "arch-1", findings: [finding] });
    const moved = setIssueStatus(${JSON.stringify(session)}, "ISS-1", "fixing", { by: "dev-run" });
    process.stdout.write(JSON.stringify({ created: created.map((i) => i.id), status: moved.status }));
  `);
  assert.deepEqual(JSON.parse(out), { created: ["ISS-2"], status: "fixing" });
  assert.deepEqual(loadIssues(session).map((i) => [i.id, i.status]), [["ISS-1", "fixing"], ["ISS-2", "open"]]);
  assert.deepEqual(readdirSync(sessionFolder(session)).sort(), ["ISS-1.json", "ISS-2.json"]);
});

test("a rename or link that stays blocked fails, leaving the issues as they were and no partial file", async () => {
  const session = newSession();
  record(session, [testerFinding()]);
  const out = await runChild(`
    ${failingRenames(Infinity)}
    const { recordFindings, setIssueStatus } = await import(${JSON.stringify(pathToFileURL(LIB).href)});
    const codes = [];
    const finding = { title: "t", severity: "low", category: "visual", files: ["src/app/cart.component.html"], expected: "e", actual: "a" };
    for (const change of [
      () => setIssueStatus(${JSON.stringify(session)}, "ISS-1", "fixing", { by: "dev-run" }),
      () => recordFindings(${JSON.stringify(session)}, { source: "visual-tester", runId: "run-2", architectureId: "arch-1", findings: [finding] }),
    ]) {
      try {
        change();
        codes.push("no error");
      } catch (error) {
        codes.push(error.code);
      }
    }
    process.stdout.write(JSON.stringify(codes));
  `);
  assert.deepEqual(JSON.parse(out), ["EPERM", "EPERM"]);
  assert.deepEqual(loadIssues(session).map((i) => [i.id, i.status]), [["ISS-1", "open"]]);
  assert.deepEqual(readdirSync(sessionFolder(session)).sort(), ["ISS-1.json"]);
});

test("the next number comes from the file names, so an issue file that can't be read keeps its number", async () => {
  const { recordsText } = await import(pathToFileURL(path.resolve("plugins/angular-kit/lib/records.mjs")).href);
  const session = newSession();
  record(session, [1, 2, 3].map((n) => testerFinding({ title: `F${n}`, location: `src/app/cart.service.ts:${n}` })));
  const cut = path.join(sessionFolder(session), "ISS-3.json");
  const cutText = readFileSync(cut, "utf8").slice(0, 40);
  writeFileSync(cut, cutText); // the highest issue, cut short
  const { issues, unreadable } = readIssues(session);
  assert.deepEqual(issues.map((i) => i.id), ["ISS-1", "ISS-2"]);
  assert.deepEqual(unreadable.map((u) => u.file), ["ISS-3.json"]);
  assert.match(unreadable[0].error, /JSON/);
  assert.deepEqual(loadIssues(session), issues, "loadIssues gives the issues that could be read");

  assert.deepEqual(record(session, [testerFinding({ title: "F4" })]).created.map((i) => i.id), ["ISS-4"]);
  assert.equal(readFileSync(cut, "utf8"), cutText, "the unreadable file is left as it was");

  mkdirSync(path.join(sessionFolder(session), "ISS-7.json")); // a name that can't be read at all
  assert.deepEqual(readIssues(session).unreadable.map((u) => u.file).sort(), ["ISS-3.json", "ISS-7.json"]);
  assert.deepEqual(record(session, [testerFinding({ title: "F8" })]).created.map((i) => i.id), ["ISS-8"]);

  const section = recordsText(session).split("## Issues\n\n")[1].split("\n\n## ")[0];
  assert.match(section, /^\| Issue \|/);
  assert.match(section, /\| ISS-8 \|/);
  const notes = section.split("\n\n")[1].split("\n");
  assert.equal(notes[0], "These issue files could not be read, so their issues are missing above. Read the records file again; if a file stays unreadable, it is damaged:");
  assert.deepEqual(notes.slice(1).map((line) => line.split(":")[0]).sort(), ["- ISS-3.json", "- ISS-7.json"]);
  assert.match(notes.find((line) => line.startsWith("- ISS-7.json")), /EISDIR/);
});

test("unreadableReason names each unreadable file with its error on one line, and is null when there are none", () => {
  assert.equal(unreadableReason([]), null);
  assert.equal(
    unreadableReason([
      { file: "ISS-3.json", error: "Unexpected end\r\n   of JSON input" },
      { file: "ISS-7.json", error: "EISDIR: illegal operation on a directory, read" },
    ]),
    "issue records can't be read: ISS-3.json (Unexpected end of JSON input); ISS-7.json (EISDIR: illegal operation on a directory, read); fix or remove them before continuing",
  );
  const session = newSession();
  record(session, [testerFinding()]);
  mkdirSync(path.join(sessionFolder(session), "ISS-2.json"));
  assert.match(unreadableReason(readIssues(session).unreadable), /^issue records can't be read: ISS-2\.json \(EISDIR[^)]*\); fix or remove them before continuing$/);
});

test("a new issue never replaces an existing issue file: recording fails with EEXIST instead", async () => {
  const session = newSession();
  record(session, [testerFinding({ title: "one" }), testerFinding({ title: "two", location: "src/app/cart.service.ts:9" })]);
  const second = path.join(sessionFolder(session), "ISS-2.json");
  const before = readFileSync(second, "utf8");
  // The child doesn't see ISS-2.json in the folder listing, like a stalled writer that
  // listed the folder before another process took over its lock and wrote ISS-2, so it
  // picks number 2 again.
  const out = await runChild(`
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const realReaddir = fs.readdirSync;
    fs.readdirSync = (...args) => realReaddir(...args).filter((name) => name !== "ISS-2.json");
    syncBuiltinESMExports();
    const { recordFindings } = await import(${JSON.stringify(pathToFileURL(LIB).href)});
    const finding = { title: "three", severity: "low", category: "visual", files: ["src/app/cart.component.html"], expected: "e", actual: "a" };
    try {
      recordFindings(${JSON.stringify(session)}, { source: "visual-tester", runId: "run-2", architectureId: "arch-1", findings: [finding] });
      process.stdout.write("no error");
    } catch (error) {
      process.stdout.write(\`\${error.code}|\${error.message}\`);
    }
  `);
  assert.equal(out, `EEXIST|angular-agentic-kit: ${second} already exists, so it was not overwritten`);
  assert.equal(readFileSync(second, "utf8"), before, "the existing issue is unchanged");
  assert.deepEqual(readdirSync(sessionFolder(session)).sort(), ["ISS-1.json", "ISS-2.json"], "no partial file and no lock left");
});

test("files are written under the session's issue folder only, with no lock or partial files left", () => {
  const session = newSession();
  const before = new Set(tree(DATA));
  const { created } = record(session, [testerFinding(), securityFinding()], { source: "security-agent" });
  setIssueStatus(session, created[0].id, "fixing", { by: "dev-run" });
  const added = tree(DATA).filter((p) => !before.has(p));
  assert.deepEqual(added.sort(), ["issues", `issues/${session}`, `issues/${session}/ISS-1.json`, `issues/${session}/ISS-2.json`].filter((p) => !before.has(p)).sort());
});

test("session ids are made safe for file names", () => {
  const { created } = record("../odd session", [testerFinding()]);
  assert.equal(created[0].id, "ISS-1");
  assert.ok(existsSync(path.join(DATA, "issues", "___odd_session", "ISS-1.json")));
  assert.deepEqual(loadIssues("../odd session").map((i) => i.id), ["ISS-1"]);
});

// ---------- duplicates ----------

test("a finding with an identical location entry is flagged as a duplicate, and still created", () => {
  const session = newSession();
  record(session, [testerFinding({ ac: undefined, location: ["src/app/cart.service.ts:4-6", "src/app/cart.service.ts:10"] })]);
  const { created, duplicates } = record(session, [
    testerFinding({ title: "Same spot", ac: undefined, files: ["src/app/cart.component.ts"], location: "src/app/cart.service.ts:10" }),
  ]);
  assert.deepEqual(duplicates, [{ id: "ISS-2", of: "ISS-1" }]);
  assert.equal(created[0].duplicateOf, "ISS-1");
  assert.equal(loadIssues(session).length, 2);
});

test("a shared acceptance criterion plus a shared file is a duplicate; either alone is not", () => {
  const session = newSession();
  record(session, [testerFinding({ ac: ["AC-1", "AC-2"], location: undefined, files: ["src/app/cart.service.ts", "src/app/cart.component.ts"] })]);
  const { duplicates } = record(session, [
    testerFinding({ title: "ac+file", ac: "AC-2", location: undefined, files: ["src/app/cart.component.ts"] }),
    testerFinding({ title: "ac only", ac: "AC-1", location: undefined, files: ["src/app/cart.component.html"] }),
    testerFinding({ title: "file only", ac: "AC-3", location: undefined, files: ["src/app/cart.service.ts"] }),
    testerFinding({ title: "no ac", ac: undefined, location: undefined, files: ["src/app/cart.service.ts"] }),
  ]);
  assert.deepEqual(duplicates, [{ id: "ISS-2", of: "ISS-1" }]);
});

test("the duplicate points at the lowest-numbered match, including one from the same batch", () => {
  const session = newSession();
  const { duplicates } = record(session, [
    testerFinding({ ac: undefined, location: "src/app/cart.service.ts:2" }),
    testerFinding({ ac: undefined, location: "src/app/cart.service.ts:2" }),
    testerFinding({ ac: undefined, location: "src/app/cart.service.ts:2" }),
  ]);
  assert.deepEqual(duplicates, [
    { id: "ISS-2", of: "ISS-1" },
    { id: "ISS-3", of: "ISS-1" },
  ]);
});

test("verified and accepted issues are not matched, and a different category is not a duplicate", () => {
  const session = newSession();
  record(session, [
    testerFinding({ location: "src/app/cart.service.ts:7" }),
    testerFinding({ location: "src/app/cart.service.ts:8" }),
    testerFinding({ location: "src/app/cart.service.ts:9" }),
  ]);
  for (const status of ["fixing", "fixed", "verified"]) setIssueStatus(session, "ISS-1", status, { by: "r" });
  setIssueStatus(session, "ISS-2", "accepted", { by: "human" });
  for (const status of ["fixing", "fixed", "reopened"]) setIssueStatus(session, "ISS-3", status, { by: "r" });

  const { duplicates } = record(session, [
    testerFinding({ ac: undefined, location: "src/app/cart.service.ts:7" }),
    testerFinding({ ac: undefined, location: "src/app/cart.service.ts:8" }),
    testerFinding({ ac: undefined, category: "functional", location: "src/app/cart.service.ts:9" }),
    testerFinding({ ac: undefined, location: "src/app/cart.service.ts:9" }),
  ]);
  assert.deepEqual(duplicates, [{ id: "ISS-7", of: "ISS-3" }], "a reopened issue still counts");
});

// ---------- status transitions ----------

test("every allowed transition moves the issue and adds to its history", () => {
  const session = newSession();
  record(session, Array.from({ length: 4 }, (_, i) => testerFinding({ title: `F${i}`, ac: undefined, location: undefined })));
  const paths = {
    "ISS-1": ["fixing", "fixed", "verified"],
    "ISS-2": ["fixing", "open", "accepted"],
    "ISS-3": ["fixing", "fixed", "reopened", "fixing", "fixed", "reopened", "accepted"],
    "ISS-4": ["fixing", "open", "fixing", "fixed", "verified"],
  };
  for (const [id, steps] of Object.entries(paths)) {
    for (const [n, status] of steps.entries()) {
      const updated = setIssueStatus(session, id, status, { by: `run-${n}`, note: `step ${n}` });
      assert.equal(updated.status, status);
    }
    const stored = loadIssues(session).find((i) => i.id === id);
    assert.equal(stored.status, steps.at(-1));
    assert.deepEqual(stored.history.map((h) => h.status), ["open", ...steps]);
    assert.deepEqual(stored.history.at(-1), { status: steps.at(-1), by: `run-${steps.length - 1}`, at: stored.history.at(-1).at, note: `step ${steps.length - 1}` });
  }
});

test("a status change without a note records the note as null", () => {
  const session = newSession();
  record(session, [testerFinding()]);
  const updated = setIssueStatus(session, "ISS-1", "accepted", { by: "human" });
  assert.deepEqual(updated.history.at(-1), { status: "accepted", by: "human", at: updated.history.at(-1).at, note: null });
});

test("forbidden transitions, unknown statuses and unknown issues throw", () => {
  const session = newSession();
  record(session, [testerFinding({ location: "src/app/cart.service.ts:1" }), testerFinding({ location: "src/app/cart.service.ts:2" })]);
  assert.throws(() => setIssueStatus(session, "ISS-1", "fixed", { by: "r" }), /ISS-1 is open and cannot move to fixed; it can move to fixing, accepted/);
  assert.throws(() => setIssueStatus(session, "ISS-1", "verified", { by: "r" }), /cannot move to verified/);
  assert.throws(() => setIssueStatus(session, "ISS-1", "reopened", { by: "r" }), /cannot move to reopened/);
  assert.throws(() => setIssueStatus(session, "ISS-1", "open", { by: "r" }), /cannot move to open/);
  setIssueStatus(session, "ISS-1", "fixing", { by: "r" });
  assert.throws(() => setIssueStatus(session, "ISS-1", "accepted", { by: "r" }), /ISS-1 is fixing and cannot move to accepted/);
  assert.throws(() => setIssueStatus(session, "ISS-1", "verified", { by: "r" }), /cannot move to verified/);
  setIssueStatus(session, "ISS-1", "fixed", { by: "r" });
  assert.throws(() => setIssueStatus(session, "ISS-1", "fixing", { by: "r" }), /ISS-1 is fixed and cannot move to fixing/);
  assert.throws(() => setIssueStatus(session, "ISS-1", "accepted", { by: "r" }), /cannot move to accepted/);
  setIssueStatus(session, "ISS-1", "verified", { by: "r" });
  for (const status of ISSUE_STATUSES) {
    assert.throws(() => setIssueStatus(session, "ISS-1", status, { by: "r" }), /ISS-1 is verified and cannot move to .*; it can move to nothing \(it is settled\)/);
  }
  setIssueStatus(session, "ISS-2", "accepted", { by: "human" });
  assert.throws(() => setIssueStatus(session, "ISS-2", "fixing", { by: "r" }), /ISS-2 is accepted and cannot move to fixing/);

  assert.throws(() => setIssueStatus(session, "ISS-1", "done", { by: "r" }), /issue status must be one of open, fixing, fixed, verified, reopened, accepted, got done/);
  assert.throws(() => setIssueStatus(session, "ISS-9", "fixing", { by: "r" }), /unknown issue ISS-9/);
  assert.throws(() => setIssueStatus(session, "T-1", "fixing", { by: "r" }), /unknown issue T-1 \(issue ids look like ISS-1\)/);
  assert.throws(() => setIssueStatus(session, "../ISS-1", "fixing", { by: "r" }), /unknown issue/);
  assert.throws(() => setIssueStatus(session, "ISS-01", "fixing", { by: "r" }), /unknown issue ISS-01 \(issue ids look like ISS-1\)/);
  const empty = newSession();
  assert.throws(() => setIssueStatus(empty, "ISS-1", "fixing", { by: "r" }), /unknown issue ISS-1/);
  assert.equal(existsSync(sessionFolder(empty)), false);

  const stored = loadIssues(session);
  assert.deepEqual(stored[0].history.map((h) => h.status), ["open", "fixing", "fixed", "verified"], "failed moves change nothing");
  assert.deepEqual(stored[1].history.map((h) => h.status), ["open", "accepted"]);
});

// ---------- ownerRole ----------

const ARCHITECTURE = {
  id: "arch-1",
  files: {
    "typescript-developer": ["src/app/cart.service.ts", "src/app/cart.service.spec.ts"],
    "ui-developer": ["src/app/cart.component.ts", "src/app/cart.component.html"],
  },
};

test("ownerRole maps the issue's files and location paths to one developer, or none", () => {
  const issue = (files, location = []) => ({ files, location });
  assert.equal(ownerRole(issue(["src/app/cart.service.ts"]), ARCHITECTURE), "typescript-developer");
  assert.equal(ownerRole(issue(["src/app/cart.service.ts", "src/app/cart.service.spec.ts"], ["src/app/cart.service.ts:3"]), ARCHITECTURE), "typescript-developer");
  assert.equal(ownerRole(issue(["src/app/cart.component.html"], ["src/app/cart.component.ts:2-4"]), ARCHITECTURE), "ui-developer");
  assert.equal(ownerRole(issue(["src/app/cart.component.ts", "src/app/cart.service.ts"]), ARCHITECTURE), null, "mixed");
  assert.equal(ownerRole(issue(["src/app/cart.service.ts"], ["src/app/cart.component.html:1"]), ARCHITECTURE), null, "a location in the other layer");
  assert.equal(ownerRole(issue(["src/main.ts"]), ARCHITECTURE), null, "a file in neither");
  assert.equal(ownerRole(issue(["src/app/cart.service.ts", "src/main.ts"]), ARCHITECTURE), null, "one file in neither");
  assert.equal(ownerRole(issue([]), ARCHITECTURE), null, "no files");
  assert.equal(ownerRole(issue(["src/app/cart.service.ts"]), null), null, "no architecture");
  assert.equal(ownerRole(issue(["src/app/cart.service.ts"]), { files: { "typescript-developer": ["src/app/cart.service.ts"], "ui-developer": ["src/app/cart.service.ts"] } }), null, "listed for both");
});

// ---------- text ----------

const storedIssue = (fields = {}) => ({
  id: "ISS-1",
  number: 1,
  source: "logic-tester",
  runId: "run-1",
  architectureId: "arch-1",
  title: "Cart total ignores quantity",
  severity: "high",
  category: "logic",
  ac: ["AC-1"],
  ticket: "T-1",
  files: ["src/app/cart.service.ts"],
  location: ["src/app/cart.service.ts:4-6"],
  steps: ["Add two of one item", "Read the total"],
  expected: "Total is 2 x price",
  actual: "Total is 1 x price",
  evidence: [".angular-kit/evidence/run-1/test-output.txt"],
  status: "open",
  blocking: true,
  duplicateOf: null,
  history: [],
  createdAt: "2026-12-11T00:00:00.000Z",
  ...fields,
});

test("issuesTable lists every issue, escapes cells and notes possible duplicates", () => {
  assert.equal(issuesTable([]), "None.");
  const table = issuesTable([
    storedIssue({ id: "ISS-2", number: 2, title: "Total | shown\ntwice", severity: "medium", blocking: false, category: "visual", ac: [], ticket: null, source: "visual-tester", duplicateOf: "ISS-1", status: "fixing", scenario: "S-3" }),
    storedIssue({ ac: ["AC-1", "AC-2"] }),
    storedIssue({ id: "ISS-3", number: 3, ac: [], ticket: "T-2", category: "security", source: "security-agent" }),
  ]);
  assert.equal(
    table,
    [
      "| Issue | Severity | Blocking | Category | Title | AC / Ticket | Scenario | Status | Source | Notes |",
      "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |",
      "| ISS-1 | high | yes | logic | Cart total ignores quantity | AC-1, AC-2 / T-1 | - | open | logic-tester | - |",
      "| ISS-2 | medium | no | visual | Total \\| shown twice | - | S-3 | fixing | visual-tester | possible duplicate of ISS-1 |",
      "| ISS-3 | high | yes | security | Cart total ignores quantity | - / T-2 | - | open | security-agent | - |",
    ].join("\n"),
  );
});

test("issueBatchText is a deterministic hand-off with every field and the owner", () => {
  const issues = [
    storedIssue({
      id: "ISS-3",
      number: 3,
      title: "Button | label",
      severity: "medium",
      blocking: false,
      category: "accessibility",
      source: "visual-tester",
      ac: [],
      ticket: null,
      files: ["src/app/cart.component.ts", "src/app/cart.service.ts"],
      location: [],
      steps: [],
      expected: "Has a label",
      actual: "No label\nscreen reader says 'button'",
      evidence: [".angular-kit/evidence/cart-total.png"],
      duplicateOf: "ISS-1",
    }),
    storedIssue(),
  ];
  const text = issueBatchText(issues, ARCHITECTURE);
  assert.equal(text, issueBatchText([...issues].reverse(), ARCHITECTURE), "input order does not matter");
  assert.equal(
    text,
    [
      "# Issues to fix",
      "",
      "## ISS-1: Cart total ignores quantity",
      "",
      "- Severity: high (blocking)",
      "- Category: logic",
      "- AC / Ticket: AC-1 / T-1",
      "- Owner: typescript-developer",
      "- Reported by: logic-tester, run run-1",
      "- Status: open",
      "- Files: `src/app/cart.service.ts`",
      "- Location: `src/app/cart.service.ts:4-6`",
      "- Steps:",
      "  1. Add two of one item",
      "  2. Read the total",
      "- Expected: Total is 2 x price",
      "- Actual: Total is 1 x price",
      "- Evidence: `.angular-kit/evidence/run-1/test-output.txt`",
      "",
      "## ISS-3: Button | label",
      "",
      "- Severity: medium (not blocking)",
      "- Category: accessibility",
      "- AC / Ticket: -",
      "- Owner: unassigned: files span both layers or none — developer-agent decides or reports BLOCKED",
      "- Reported by: visual-tester, run run-1",
      "- Status: open",
      "- Possible duplicate of ISS-1",
      "- Files: `src/app/cart.component.ts`, `src/app/cart.service.ts`",
      "- Location: none",
      "- Steps: none given",
      "- Expected: Has a label",
      "- Actual: No label",
      "  screen reader says 'button'",
      "- Evidence: `.angular-kit/evidence/cart-total.png`",
      "",
    ].join("\n"),
  );
  assert.equal(issueBatchText([], ARCHITECTURE), "# Issues to fix\n\nNo issues.\n");
  assert.match(issueBatchText([storedIssue({ files: ["src/app/cart.component.html"], location: [] })], ARCHITECTURE), /- Owner: ui-developer/);
  assert.match(issueBatchText([storedIssue()], null), /- Owner: unassigned: /);
});

test("recorded issues round-trip into the table and the batch", () => {
  const session = newSession();
  record(session, [testerFinding(), securityFinding()], { source: "security-agent", runId: "sec-1" });
  const issues = loadIssues(session);
  assert.match(issuesTable(issues), /\| ISS-2 \| medium \| no \| security \| Unsanitised HTML binding \| - \| - \| open \| security-agent \| - \|/);
  const batch = issueBatchText(issues, ARCHITECTURE);
  assert.match(batch, /## ISS-2: Unsanitised HTML binding\n\n- Severity: medium \(not blocking\)/);
  assert.match(batch, /- Owner: ui-developer/);
  assert.match(batch, /- Evidence: none/);
});

test("an issue file that can't be read doesn't stop recording: the new issue says its duplicate check was incomplete", () => {
  const session = newSession();
  record(session, [testerFinding({ ac: undefined, location: "src/app/cart.service.ts:3" })]);
  const cut = path.join(sessionFolder(session), "ISS-1.json");
  const whole = readFileSync(cut, "utf8");
  writeFileSync(cut, whole.slice(0, 40)); // the issue the new finding repeats, cut short
  const folder = path.join(sessionFolder(session), "ISS-5.json");
  mkdirSync(folder); // and one that can't be read at all

  const repeat = testerFinding({ title: "Same spot", ac: undefined, location: "src/app/cart.service.ts:3" });
  const { created, duplicates, unreadable } = record(session, [repeat]);
  assert.deepEqual(created.map((i) => i.id), ["ISS-6"], "the finding is recorded");
  assert.deepEqual(duplicates, [], "the match in ISS-1 couldn't be seen");
  assert.deepEqual([...unreadable].sort(), ["ISS-1.json", "ISS-5.json"]);
  assert.equal(created[0].duplicateOf, null);
  assert.deepEqual({ ...created[0].duplicateCheck, unreadable: [...created[0].duplicateCheck.unreadable].sort() }, { complete: false, unreadable: ["ISS-1.json", "ISS-5.json"] });
  assert.deepEqual(JSON.parse(readFileSync(path.join(sessionFolder(session), "ISS-6.json"), "utf8")), created[0], "and stored with the issue");
  assert.equal(created[0].history.length, 1, "the history is unchanged");

  const gap = `duplicates not fully checked: ${created[0].duplicateCheck.unreadable.join(", ")} could not be read`;
  assert.match(issuesTable(created), new RegExp(`\\n\\| ISS-6 \\| [^\\n]* \\| logic-tester \\| ${gap.replace(/\./g, "\\.")} \\|$`));
  assert.match(issueBatchText(created, ARCHITECTURE), new RegExp(`\\n- Status: open\\n- Note: ${gap.replace(/\./g, "\\.")}\\n- Files: `));
  const both = storedIssue({ duplicateOf: "ISS-1", duplicateCheck: { complete: false, unreadable: ["ISS-3.json"] } });
  assert.match(issuesTable([both]), /\| possible duplicate of ISS-1; duplicates not fully checked: ISS-3\.json could not be read \|$/);
  assert.match(issueBatchText([both], ARCHITECTURE), /- Possible duplicate of ISS-1\n- Note: duplicates not fully checked: ISS-3\.json could not be read\n/);
  assert.doesNotMatch(issuesTable([storedIssue({ duplicateCheck: { complete: true, unreadable: [] } })]), /not fully checked/);

  writeFileSync(cut, whole);
  rmSync(folder, { recursive: true });
  const again = record(session, [repeat]);
  assert.deepEqual(again.duplicates, [{ id: "ISS-7", of: "ISS-1" }], "once ISS-1 can be read, the repeat is matched");
  assert.deepEqual(again.created[0].duplicateCheck, { complete: true, unreadable: [] });
  assert.deepEqual(again.unreadable, []);
});
