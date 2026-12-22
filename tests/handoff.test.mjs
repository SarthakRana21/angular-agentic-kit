// Tests for plugins/angular-kit/lib/handoff.mjs. Run: node --test tests/
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-handoff-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;
const LIB = path.resolve("plugins/angular-kit/lib/handoff.mjs");
const { handoffDir, handoffFiles, markRead, unreadFiles, writeHandoff, writeIssuesHandoff } = await import(pathToFileURL(LIB).href);

const WINDOWS = process.platform === "win32";
let sessionCounter = 0;
const newSession = () => `handoff-${process.pid}-${++sessionCounter}`;

function runChild(source) {
  const dir = mkdtempSync(path.join(tmpdir(), "angular-kit-child-"));
  const script = path.join(dir, "child.mjs");
  writeFileSync(script, source);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { env: { ...process.env, CLAUDE_PLUGIN_DATA: DATA } });
    let err = "";
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`child exited ${code}: ${err}`))));
  });
}

test("handoffDir replaces unsafe characters in the session id", () => {
  assert.equal(handoffDir("a/b:c d"), path.join(DATA, "handoff", "a_b_c_d"));
});

test("writeHandoff writes, keeps and removes the documents", () => {
  const session = newSession();
  assert.deepEqual(handoffFiles(session), { plan: null, architecture: null, issues: null });

  const files = writeHandoff(session, {
    plan: { id: "p1", text: "tickets:\n  - id: T1\n" },
    architecture: { id: "a1", text: "files: []" },
  });
  const dir = handoffDir(session);
  assert.deepEqual(files, { plan: path.join(dir, "plan.md"), architecture: path.join(dir, "architecture.md"), issues: null });
  assert.deepEqual(handoffFiles(session), files);
  assert.equal(readFileSync(files.plan, "utf8"), "# Approved plan (id p1)\n\n```yaml\ntickets:\n  - id: T1\n```\n");
  assert.equal(readFileSync(files.architecture, "utf8"), "# Approved architecture (id a1)\n\n```yaml\nfiles: []\n```\n");

  // A missing key leaves the document; null removes it.
  assert.deepEqual(writeHandoff(session, { architecture: null }), { plan: files.plan, architecture: null, issues: null });
  assert.deepEqual(handoffFiles(session), { plan: files.plan, architecture: null, issues: null });
  writeHandoff(session, { plan: { id: "p2", text: "x: 1" } });
  assert.match(readFileSync(files.plan, "utf8"), /^# Approved plan \(id p2\)/);
  writeHandoff(session, { plan: null });
  assert.deepEqual(handoffFiles(session), { plan: null, architecture: null, issues: null });
});

test("an architecture's component map follows its contract, in a fence its text can't close", () => {
  const session = newSession();
  const { architecture } = writeHandoff(session, { architecture: { id: "a1", text: "files: []", componentMap: "COMPONENT MAP\n└─ A  [dumb]  ```" } });
  assert.equal(
    readFileSync(architecture, "utf8"),
    "# Approved architecture (id a1)\n\n```yaml\nfiles: []\n```\n\n## Component map\n\n````text\nCOMPONENT MAP\n└─ A  [dumb]  ```\n````\n",
  );
  writeHandoff(session, { architecture: { id: "a2", text: "files: []", componentMap: null } });
  assert.equal(readFileSync(architecture, "utf8"), "# Approved architecture (id a2)\n\n```yaml\nfiles: []\n```\n");
});

test("writeIssuesHandoff writes the fix round's issues as given, and null removes them", () => {
  const session = newSession();
  const file = path.join(handoffDir(session), "issues.md");
  assert.deepEqual(writeIssuesHandoff(session, "# Issues to fix\n\n## ISS-1: x\n"), { plan: null, architecture: null, issues: file });
  assert.equal(readFileSync(file, "utf8"), "# Issues to fix\n\n## ISS-1: x\n", "written as given, without a fence");
  writeHandoff(session, { plan: { id: "p1", text: "x: 1" } });
  assert.equal(handoffFiles(session).issues, file, "the other documents leave it alone");
  assert.deepEqual(writeIssuesHandoff(session, null), { plan: path.join(handoffDir(session), "plan.md"), architecture: null, issues: null });
  assert.deepEqual(writeIssuesHandoff(session, null).issues, null, "removing a missing file is fine");
});

test("writeHandoff fences text that itself contains a fence", () => {
  const session = newSession();
  const { plan } = writeHandoff(session, { plan: { id: "p", text: "note: |\n  ```ts\n  x\n  ```" } });
  assert.equal(readFileSync(plan, "utf8"), "# Approved plan (id p)\n\n````yaml\nnote: |\n  ```ts\n  x\n  ```\n````\n");
});

test("writeHandoff puts a document's note between the title and the YAML", () => {
  const session = newSession();
  const { plan } = writeHandoff(session, { plan: { id: "p", text: "status: DRAFT_PLAN", note: "The human approved this plan.\n" } });
  assert.equal(readFileSync(plan, "utf8"), "# Approved plan (id p)\n\nThe human approved this plan.\n\n```yaml\nstatus: DRAFT_PLAN\n```\n");
});

test("writeHandoff refuses a document without text", () => {
  assert.throws(() => writeHandoff(newSession(), { plan: { id: "p" } }), TypeError);
});

test("markRead and unreadFiles compare short, long and differently cased paths", () => {
  const session = newSession();
  const { plan, architecture } = writeHandoff(session, {
    plan: { id: "p", text: "a: 1" },
    architecture: { id: "a", text: "b: 2" },
  });
  const required = [plan, architecture];
  assert.deepEqual(unreadFiles(session, "agent-1", required), required);

  // The data folder is under os.tmpdir(), which on this kind of machine is an 8.3 path:
  // the agent reads the long form while the hook lists the short form.
  const longPlan = realpathSync.native(plan);
  markRead(session, "agent-1", WINDOWS ? longPlan.toUpperCase().replace(/\\/g, "/") : longPlan);
  assert.deepEqual(unreadFiles(session, "agent-1", required), [architecture]);
  assert.deepEqual(unreadFiles(session, "agent-2", required), required);

  markRead(session, "agent-1", architecture);
  assert.deepEqual(unreadFiles(session, "agent-1", required), []);
  assert.deepEqual(unreadFiles(newSession(), "agent-1", required), required);
});

test("concurrent markRead from several processes records every read", async () => {
  const session = newSession();
  const dir = mkdtempSync(path.join(DATA, "files-"));
  const files = Array.from({ length: 6 }, (_, i) => path.join(dir, `f${i}.md`));
  for (const f of files) writeFileSync(f, "x");
  const href = pathToFileURL(LIB).href;
  await Promise.all(
    files.map((f, i) =>
      runChild(
        `import { markRead } from ${JSON.stringify(href)};\n` +
          `markRead(${JSON.stringify(session)}, "agent", ${JSON.stringify(f)});\n` +
          `markRead(${JSON.stringify(session)}, "agent", ${JSON.stringify(files[0])});\n` +
          `markRead(${JSON.stringify(session)}, "agent-${i % 2}", ${JSON.stringify(files[1])});\n`,
      ),
    ),
  );
  assert.deepEqual(unreadFiles(session, "agent", files), []);
  assert.deepEqual(unreadFiles(session, "agent-0", files), files.filter((_, i) => i !== 1));
  assert.deepEqual(unreadFiles(session, "agent-1", files), files.filter((_, i) => i !== 1));
});
