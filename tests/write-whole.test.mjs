// Tests for plugins/angular-kit/lib/write-whole.mjs. Run: node --test tests/write-whole.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const LIB = path.resolve("plugins/angular-kit/lib/write-whole.mjs");
const { WRITE_RETRIES, WRITE_RETRY_MS, writeWhole } = await import(pathToFileURL(LIB).href);

const tempDir = () => mkdtempSync(path.join(tmpdir(), "angular-kit-write-whole-"));

function runChild(source) {
  const script = path.join(tempDir(), "child.mjs");
  writeFileSync(script, source);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script]);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`child exited ${code}: ${err}`))));
  });
}

// A child whose fs[method] fails with `code` for the first `failures` calls (Infinity:
// every call), as a virus scanner or the search indexer holding the file does on Windows.
// It runs `body`, then prints { tries, error, files } for the folder `dir`.
const blocked = ({ method, code, failures, dir, body }) => `
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  const real = fs.${method};
  let tries = 0;
  fs.${method} = (...args) => {
    tries++;
    if (tries <= ${failures}) throw Object.assign(new Error("${code}: blocked, ${method}"), { code: "${code}" });
    return real(...args);
  };
  syncBuiltinESMExports();
  const { renameWhole, writeWhole } = await import(${JSON.stringify(pathToFileURL(LIB).href)});
  let error = null;
  try {
    ${body}
  } catch (e) {
    error = e.code;
  }
  process.stdout.write(JSON.stringify({ tries, error, files: fs.readdirSync(${JSON.stringify(dir)}).sort() }));
`;

test("the retry budget stays well under the issue lock's LOCK_ABANDONED_MS of 2000 ms, two steps included", () => {
  assert.equal(WRITE_RETRIES, 20);
  assert.equal(WRITE_RETRY_MS, 25);
  assert.ok(2 * WRITE_RETRIES * WRITE_RETRY_MS <= 1000);
});

test("writeWhole writes a new file and replaces an existing one, leaving no temporary file", () => {
  const dir = tempDir();
  const file = path.join(dir, "record.json");
  writeWhole(file, "first");
  assert.equal(readFileSync(file, "utf8"), "first");
  writeWhole(file, "second");
  assert.equal(readFileSync(file, "utf8"), "second");
  assert.deepEqual(readdirSync(dir), ["record.json"]);
});

test("writeWhole with overwrite false creates a new file, and refuses an existing one with EEXIST", () => {
  const dir = tempDir();
  const file = path.join(dir, "ISS-1.json");
  writeWhole(file, "one", { overwrite: false });
  assert.equal(readFileSync(file, "utf8"), "one");
  assert.throws(
    () => writeWhole(file, "other", { overwrite: false }),
    (error) => error.code === "EEXIST" && error.message === `angular-agentic-kit: ${file} already exists, so it was not overwritten` && error.cause?.code === "EEXIST",
  );
  assert.equal(readFileSync(file, "utf8"), "one", "the existing file is unchanged");
  assert.deepEqual(readdirSync(dir), ["ISS-1.json"], "and no temporary file is left");
});

for (const code of ["EPERM", "EACCES", "EBUSY"]) {
  test(`a rename blocked with ${code} for a moment is retried and succeeds`, async () => {
    const dir = tempDir();
    const file = path.join(dir, "record.json");
    writeFileSync(file, "old");
    const out = await runChild(blocked({ method: "renameSync", code, failures: 3, dir, body: `writeWhole(${JSON.stringify(file)}, "new");` }));
    assert.deepEqual(out, { tries: 4, error: null, files: ["record.json"] });
    assert.equal(readFileSync(file, "utf8"), "new");
  });
}

test("a rename that stays blocked is tried WRITE_RETRIES times, rethrows, and leaves the file as it was and no temporary file", async () => {
  const dir = tempDir();
  const file = path.join(dir, "record.json");
  writeFileSync(file, "old");
  const out = await runChild(blocked({ method: "renameSync", code: "EPERM", failures: Infinity, dir, body: `writeWhole(${JSON.stringify(file)}, "new");` }));
  assert.deepEqual(out, { tries: WRITE_RETRIES, error: "EPERM", files: ["record.json"] });
  assert.equal(readFileSync(file, "utf8"), "old");
});

test("an error that isn't a passing block is not retried", async () => {
  const dir = tempDir();
  const file = path.join(dir, "record.json");
  const out = await runChild(blocked({ method: "renameSync", code: "EXDEV", failures: Infinity, dir, body: `writeWhole(${JSON.stringify(file)}, "new");` }));
  assert.deepEqual(out, { tries: 1, error: "EXDEV", files: [] });
});

test("a new file's link blocked for a moment is retried; one that stays blocked rethrows and leaves nothing", async () => {
  const dir = tempDir();
  const file = path.join(dir, "ISS-1.json");
  const body = `writeWhole(${JSON.stringify(file)}, "new", { overwrite: false });`;
  assert.deepEqual(await runChild(blocked({ method: "linkSync", code: "EBUSY", failures: 2, dir, body })), { tries: 3, error: null, files: ["ISS-1.json"] });
  assert.equal(readFileSync(file, "utf8"), "new");

  const other = tempDir();
  const stuck = await runChild(blocked({ method: "linkSync", code: "EPERM", failures: Infinity, dir: other, body: `writeWhole(${JSON.stringify(path.join(other, "ISS-1.json"))}, "new", { overwrite: false });` }));
  assert.deepEqual(stuck, { tries: WRITE_RETRIES, error: "EPERM", files: [] });
});

test("removing a new file's temporary name is retried while it is blocked", async () => {
  const dir = tempDir();
  const file = path.join(dir, "ISS-1.json");
  const out = await runChild(blocked({ method: "unlinkSync", code: "EBUSY", failures: 2, dir, body: `writeWhole(${JSON.stringify(file)}, "new", { overwrite: false });` }));
  assert.deepEqual(out, { tries: 3, error: null, files: ["ISS-1.json"] });
});

test("renameWhole retries a blocked rename, and removes its source when the rename stays blocked", async () => {
  const dir = tempDir();
  const from = path.join(dir, "base.index.key");
  const to = path.join(dir, "base.index");
  writeFileSync(from, "fresh");
  assert.deepEqual(await runChild(blocked({ method: "renameSync", code: "EACCES", failures: 1, dir, body: `renameWhole(${JSON.stringify(from)}, ${JSON.stringify(to)});` })), {
    tries: 2,
    error: null,
    files: ["base.index"],
  });
  assert.equal(readFileSync(to, "utf8"), "fresh");

  writeFileSync(from, "fresher");
  assert.deepEqual(await runChild(blocked({ method: "renameSync", code: "EACCES", failures: Infinity, dir, body: `renameWhole(${JSON.stringify(from)}, ${JSON.stringify(to)});` })), {
    tries: WRITE_RETRIES,
    error: "EACCES",
    files: ["base.index"],
  });
  assert.equal(readFileSync(to, "utf8"), "fresh");
});
