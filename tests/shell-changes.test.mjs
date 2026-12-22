// Tests for plugins/angular-kit/lib/shell-changes.mjs. Run: node --test tests/shell-changes.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { changesSince, snapshotBefore } from "../plugins/angular-kit/lib/shell-changes.mjs";

// The name Claude Code's file writer gave a temp file in a live run.
const TEMP = ".tmp.20328.1f03b06b0c39";

const git = (root, ...args) => execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "ignore"] });

function write(root, file, content) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), content);
}

function repo(files = { "src/app/app.css": "h1 { color: red; }\n", "src/app/app.ts": "export const a = 1;\n" }) {
  const root = mkdtempSync(path.join(tmpdir(), "angular-kit-shell-changes-"));
  for (const [file, content] of Object.entries(files)) write(root, file, content);
  git(root, "init", "-q");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  git(root, "config", "core.autocrlf", "false");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "initial");
  return root;
}

// Snapshots `root`, runs `command` (which stands in for the shell command), and returns
// the sorted list of files changesSince reports.
function changedFiles(root, command) {
  const dir = mkdtempSync(path.join(tmpdir(), "angular-kit-shell-snapshots-"));
  assert.equal(snapshotBefore(root, dir, "cmd"), true);
  command();
  const changes = changesSince(root, dir, "cmd");
  assert.ok(changes, "a snapshot was taken, so changes are returned");
  return Object.keys(changes).sort();
}

test("a temp file of an existing file, created during the command, is ignored", () => {
  const root = repo();
  assert.deepEqual(
    changedFiles(root, () => write(root, `src/app/app.css${TEMP}`, "h1 { color: blue; }\n")),
    [],
  );
});

test("a temp file of an existing untracked file is ignored", () => {
  const root = repo();
  write(root, "src/app/draft.ts", "export const d = 1;\n");
  assert.deepEqual(changedFiles(root, () => write(root, `src/app/draft.ts${TEMP}`, "x\n")), []);
});

test("a temp file whose original doesn't exist is reported", () => {
  const root = repo();
  assert.deepEqual(changedFiles(root, () => write(root, `src/app/missing.css${TEMP}`, "junk\n")), [
    `src/app/missing.css${TEMP}`,
  ]);
});

test("a temp file whose original is a folder is reported", () => {
  const root = repo();
  assert.deepEqual(changedFiles(root, () => write(root, `src/app${TEMP}`, "junk\n")), [`src/app${TEMP}`]);
});

test("a temp file of a file the command created is ignored", () => {
  const root = repo();
  const files = changedFiles(root, () => {
    write(root, "src/app/new.ts", "export const n = 1;\n");
    write(root, `src/app/new.ts${TEMP}`, "export const n = 2;\n");
  });
  assert.deepEqual(files, ["src/app/new.ts"]);
});

test("names that aren't exactly the temp pattern are reported", () => {
  const lookalikes = [
    "app.css.tmp",
    "app.css.tmp.123",
    "app.css.tmp.abc.def",
    "app.css.tmp.20328",
    "app.css.tmp..1f03b06b0c39",
    "app.css.tmp.0.1f03b06b0c39",
    "app.css.tmp.pid.1f03b06b0c39",
    "app.css.tmp.20328.1F03B06B0C39",
    "app.css.tmp.20328.1f03b06b0c3",
    "app.css.tmp.20328.1f03b06b0c39a",
    "app.css.tmp.20328.1f03b06b0c3g",
    "app.css.tmp.20328.1f03b06b0c39.bak",
    "app.css.TMP.20328.aaaaaaaaaaaa",
    "app.css-tmp.20328.1f03b06b0c39",
  ].map((name) => `src/app/${name}`);
  const root = repo();
  assert.deepEqual(
    changedFiles(root, () => {
      for (const file of lookalikes) write(root, file, "junk\n");
    }),
    [...lookalikes].sort(),
  );
});

test("a temp name of a temp name is reported", () => {
  const root = repo();
  write(root, `src/app/app.css${TEMP}`, "staged\n");
  const nested = `src/app/app.css${TEMP}.tmp.4242.aaaaaaaaaaaa`;
  assert.deepEqual(changedFiles(root, () => write(root, nested, "junk\n")), [nested]);
});

test("a real change next to a temp file is still reported", () => {
  const root = repo();
  const files = changedFiles(root, () => {
    write(root, `src/app/app.css${TEMP}`, "h1 { color: blue; }\n");
    write(root, "src/app/app.ts", "export const a = 2;\n");
    write(root, "src/app/extra.ts", "export const e = 1;\n");
  });
  assert.deepEqual(files, ["src/app/app.ts", "src/app/extra.ts"]);
});

test("a temp file in the snapshot that is gone after the command is ignored", () => {
  const root = repo();
  // Another agent was mid-save when the snapshot was taken, and finished during the command.
  write(root, `src/app/app.css${TEMP}`, "h1 { color: blue; }\n");
  const files = changedFiles(root, () => {
    rmSync(path.join(root, `src/app/app.css${TEMP}`));
    write(root, "src/app/app.css", "h1 { color: blue; }\n");
  });
  assert.deepEqual(files, ["src/app/app.css"]);
});

test("a temp file in the snapshot without an original is reported when it is gone after", () => {
  const root = repo();
  write(root, `src/app/missing.css${TEMP}`, "junk\n");
  const files = changedFiles(root, () => rmSync(path.join(root, `src/app/missing.css${TEMP}`)));
  assert.deepEqual(files, [`src/app/missing.css${TEMP}`]);
});

test("a temp file in the snapshot whose original the command deleted is ignored", () => {
  const root = repo();
  write(root, `src/app/app.css${TEMP}`, "h1 { color: blue; }\n");
  const files = changedFiles(root, () => {
    rmSync(path.join(root, `src/app/app.css${TEMP}`));
    rmSync(path.join(root, "src/app/app.css"));
  });
  assert.deepEqual(files, ["src/app/app.css"]);
});
