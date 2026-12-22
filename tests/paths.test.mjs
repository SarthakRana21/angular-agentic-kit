// Tests for plugins/angular-kit/lib/paths.mjs. Run: node --test tests/
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-paths-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;
const LIB = path.resolve("plugins/angular-kit/lib/paths.mjs");
const { canonicalPath, comparablePath, isInsidePath, isOwnHookContext, isSessionTaskOutput } = await import(
  pathToFileURL(LIB).href
);

const WINDOWS = process.platform === "win32";
const SESSION = "30b52cec-16ad-44dd-ae0f-38a26c9026cf";
const OTHER = "11111111-2222-3333-4444-555555555555";

test("canonicalPath resolves the existing part and keeps the missing remainder", () => {
  const root = mkdtempSync(path.join(DATA, "root-"));
  const real = realpathSync.native(root);
  assert.equal(canonicalPath(root), real);
  assert.equal(canonicalPath(path.join(root, "a", "b", "c.txt")), path.join(real, "a", "b", "c.txt"));
  assert.equal(canonicalPath(path.join(root, "a", "..", "x.txt")), path.join(real, "x.txt"));
});

test("isInsidePath accepts the root and children, and rejects siblings sharing a prefix", () => {
  const root = mkdtempSync(path.join(DATA, "inside-"));
  mkdirSync(path.join(root, "sub"));
  writeFileSync(path.join(root, "sub", "file.txt"), "x");
  assert.equal(isInsidePath(root, root), true);
  assert.equal(isInsidePath(root, path.join(root, "sub", "file.txt")), true);
  assert.equal(isInsidePath(root, path.join(root, "not", "yet", "there.txt")), true);
  assert.equal(isInsidePath(root, `${root}-other`), false);
  assert.equal(isInsidePath(root, path.dirname(root)), false);
  assert.equal(isInsidePath(root, path.join(root, "..", "elsewhere")), false);
});

test("isInsidePath ignores letter case and slash direction on win32", { skip: !WINDOWS && "win32 only" }, () => {
  const root = mkdtempSync(path.join(DATA, "Case-"));
  const target = `${root.toUpperCase().replace(/\\/g, "/")}/Sub/File.TXT`;
  assert.equal(isInsidePath(root, target), true);
  assert.equal(isInsidePath(root.toLowerCase(), root.toUpperCase()), true);
  assert.equal(comparablePath(root.toUpperCase()), comparablePath(root.replace(/\\/g, "/")));
});

test("8.3 short names and long names compare equal", (t) => {
  const short = tmpdir();
  const long = realpathSync.native(short);
  if (short === long) {
    t.skip("this machine's temp folder has no separate short form");
    return;
  }
  assert.equal(canonicalPath(short), canonicalPath(long));
  assert.equal(canonicalPath(path.join(short, "missing", "f.txt")), path.join(long, "missing", "f.txt"));
  assert.equal(isInsidePath(short, path.join(long, "child")), true);
  assert.equal(isInsidePath(long, path.join(short, "child")), true);
});

test("isOwnHookContext accepts this session's saved SubagentStart context only", () => {
  const projects = path.join(DATA, ".claude", "projects", "c--Users-me-Desktop-app");
  const file = (session, name = "hook-abc123-SubagentStart-0-additionalContext.txt") =>
    path.join(projects, session, "tool-results", name);
  assert.equal(isOwnHookContext(file(SESSION), SESSION), true);
  assert.equal(isOwnHookContext(file(SESSION).replace(/\\/g, "/"), SESSION), true);
  assert.equal(isOwnHookContext(file(OTHER), SESSION), false);
  assert.equal(isOwnHookContext(file(SESSION, "hook-abc-PreToolUse-0-additionalContext.txt"), SESSION), false);
  assert.equal(isOwnHookContext(file(SESSION, "notes.txt"), SESSION), false);
  assert.equal(isOwnHookContext(path.join(projects, SESSION, "tool-results", "x", "hook-a-SubagentStart-b-additionalContext.txt"), SESSION), false);
  assert.equal(isOwnHookContext(path.join(DATA, "elsewhere", SESSION, "tool-results", "hook-a-SubagentStart-b-additionalContext.txt"), SESSION), false);
  assert.equal(isOwnHookContext(file(SESSION), ""), false);
});

test("isSessionTaskOutput accepts this session's task output in short or long form", () => {
  const short = path.join(tmpdir(), "claude", "e5cc526385ba0f83", SESSION, "tasks", "b3y148p6t.output");
  const long = path.join(realpathSync.native(tmpdir()), "claude", "e5cc526385ba0f83", SESSION, "tasks", "b3y148p6t.output");
  assert.equal(isSessionTaskOutput(short, SESSION), true);
  assert.equal(isSessionTaskOutput(long, SESSION), true);
  assert.equal(isSessionTaskOutput(long.replace(/\\/g, "/"), SESSION), true);
  if (WINDOWS) assert.equal(isSessionTaskOutput(long.toUpperCase(), SESSION), true);
});

test("isSessionTaskOutput rejects other sessions and other shapes", () => {
  const base = path.join(tmpdir(), "claude", "e5cc526385ba0f83");
  assert.equal(isSessionTaskOutput(path.join(base, OTHER, "tasks", "b3y148p6t.output"), SESSION), false);
  assert.equal(isSessionTaskOutput(path.join(base, SESSION, "tasks", "b3y148p6t.txt"), SESSION), false);
  assert.equal(isSessionTaskOutput(path.join(base, SESSION, "tasks", "x", "b3y148p6t.output"), SESSION), false);
  assert.equal(isSessionTaskOutput(path.join(tmpdir(), "claude", SESSION, "tasks", "b3y148p6t.output"), SESSION), false);
  assert.equal(isSessionTaskOutput(path.join(base, SESSION, "other", "b3y148p6t.output"), SESSION), false);
  assert.equal(isSessionTaskOutput(path.join(DATA, "claude", "h", SESSION, "tasks", "b.output"), SESSION), false);
  assert.equal(isSessionTaskOutput(path.join(base, SESSION, "tasks", "b3y148p6t.output"), ""), false);
});
