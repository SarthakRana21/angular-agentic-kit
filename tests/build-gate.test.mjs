// Tests for plugins/angular-kit/lib/build-gate.mjs. Run: node --test tests/build-gate.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { buildRecord, detectPackageManager, duplicateInterfaces, runBuild } from "../plugins/angular-kit/lib/build-gate.mjs";

const tempDir = () => mkdtempSync(path.join(tmpdir(), "angular-kit-build-gate-"));

function project(files = {}) {
  const root = tempDir();
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
}

const git = (root, ...args) => execFileSync("git", args, { cwd: root, stdio: ["ignore", "pipe", "ignore"] });

function repo(files) {
  const root = project(files);
  git(root, "init", "-q");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "Test");
  git(root, "config", "core.autocrlf", "false");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "initial");
  return root;
}

// ---------- detectPackageManager ----------

test("detectPackageManager: each lockfile picks its manager", () => {
  const cases = {
    "bun.lock": "bun",
    "bun.lockb": "bun",
    "pnpm-lock.yaml": "pnpm",
    "yarn.lock": "yarn",
    "package-lock.json": "npm",
    "npm-shrinkwrap.json": "npm",
  };
  for (const [lockfile, manager] of Object.entries(cases)) {
    assert.equal(detectPackageManager(project({ "package.json": {}, [lockfile]: "" })), manager, lockfile);
  }
});

test("detectPackageManager: the packageManager field wins over a lockfile", () => {
  const root = project({ "package.json": { packageManager: "pnpm@9.1.0" }, "yarn.lock": "", "package-lock.json": "" });
  assert.equal(detectPackageManager(root), "pnpm");
});

test("detectPackageManager: an unknown packageManager value falls back to the lockfile", () => {
  assert.equal(detectPackageManager(project({ "package.json": { packageManager: "deno@2" }, "yarn.lock": "" })), "yarn");
});

test("detectPackageManager: npm by default, also without package.json", () => {
  assert.equal(detectPackageManager(project({ "package.json": {} })), "npm");
  assert.equal(detectPackageManager(tempDir()), "npm");
});

// ---------- runBuild ----------

const withBuild = (build) => project({ "package.json": { name: "fixture", private: true, scripts: { build } } });

test("runBuild: a passing build script", () => {
  const result = runBuild(withBuild('node -e "console.log(\'built ok\'); process.exit(0)"'));
  assert.equal(result.skipped, false);
  assert.equal(result.command, "npm run build");
  assert.equal(result.ok, true, result.output);
  assert.equal(result.exitCode, 0);
  assert.match(result.output, /built ok/);
});

test("runBuild: a failing build script reports its exit code and stderr", () => {
  const result = runBuild(withBuild("node -e \"console.error('boom'); process.exit(3)\""));
  assert.equal(result.skipped, false);
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 3);
  assert.equal(result.timedOut, false, "a failure is not a timeout");
  assert.match(result.output, /boom/);
});

test("runBuild: keeps only the last 80 lines of output", () => {
  const result = runBuild(withBuild('node -e "for (let i = 1; i <= 300; i++) console.log(\'line \' + i)"'));
  assert.equal(result.ok, true, result.output);
  const lines = result.output.split("\n");
  assert.equal(lines.length, 80);
  assert.equal(lines.at(-1), "line 300");
});

test("runBuild: skipped without a build script or package.json", () => {
  const noScript = runBuild(project({ "package.json": { name: "fixture", scripts: { test: "node -v" } } }));
  assert.equal(noScript.skipped, true);
  assert.match(noScript.reason, /build/);
  assert.equal(runBuild(tempDir()).skipped, true);
});

// True while a process with this pid exists (EPERM: it exists, but isn't ours to signal).
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// The build's node process records its pid in pid.txt, then would run for BUILD_MS and
// write late.txt. BUILD_MS is far longer than any delay a loaded machine adds to starting
// npm or stopping the process tree, which can take seconds, so no assertion here depends
// on how fast the machine is:
//   - runBuild didn't wait for the build: late.txt isn't there when it returns, and it
//     returned within RETURN_BOUND_MS, well before BUILD_MS and before runBuild's own guard
//     ends a hanging runner (the timeout plus 60 s);
//   - the build was stopped: its node process is gone. The operating system may take a
//     moment to finish ending it after the runner sees its output close, so that is waited
//     for, up to GONE_WITHIN_MS.
test("runBuild: a timeout stops the build and everything it started", async () => {
  const TIMEOUT_MS = 5000;
  const BUILD_MS = 60_000;
  const RETURN_BOUND_MS = TIMEOUT_MS + 30_000;
  const GONE_WITHIN_MS = 10_000;
  const root = withBuild(
    `node -e "require('fs').writeFileSync('pid.txt', String(process.pid)); setTimeout(() => require('fs').writeFileSync('late.txt', ''), ${BUILD_MS})"`,
  );
  const started = Date.now();
  const result = runBuild(root, { timeoutMs: TIMEOUT_MS });
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= TIMEOUT_MS, `runBuild let the build run for the configured ${TIMEOUT_MS} ms (returned after ${elapsed} ms)`);
  assert.ok(elapsed < RETURN_BOUND_MS, `runBuild returned within ${RETURN_BOUND_MS} ms (took ${elapsed} ms)`);
  assert.equal(existsSync(path.join(root, "late.txt")), false, "runBuild returned without waiting for the build to finish");
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, null);
  assert.equal(result.timedOut, true);
  assert.match(result.output, new RegExp(`the build timed out after ${Math.round(TIMEOUT_MS / 1000)} s and was stopped\\.$`));
  assert.deepEqual(buildRecord(result), { command: "npm run build", result: "timed out", exitCode: null });

  const pidFile = path.join(root, "pid.txt");
  assert.ok(existsSync(pidFile), `the build's node process started within the ${TIMEOUT_MS} ms timeout`);
  const pid = Number(readFileSync(pidFile, "utf8"));
  const deadline = Date.now() + GONE_WITHIN_MS;
  while (isRunning(pid) && Date.now() < deadline) await sleep(50);
  const survived = isRunning(pid);
  if (survived) process.kill(pid);
  assert.equal(survived, false, "the build's node process was stopped");
});

test("buildRecord: passed, failed, skipped, and a runner that couldn't start the build", () => {
  assert.deepEqual(buildRecord(runBuild(withBuild('node -e "process.exit(0)"'))), { command: "npm run build", result: "passed", exitCode: 0 });
  assert.deepEqual(buildRecord(runBuild(withBuild('node -e "process.exit(3)"'))), { command: "npm run build", result: "failed", exitCode: 3 });
  assert.deepEqual(buildRecord(runBuild(tempDir())), { result: "skipped", reason: "the project has no readable package.json" });
  // What runBuild returns when its runner fails: exitCode null without a timeout.
  const failedRunner = { skipped: false, command: "pnpm run build", ok: false, exitCode: null, timedOut: false, output: "\nangular-agentic-kit: could not start pnpm: spawn pnpm ENOENT\n" };
  assert.deepEqual(buildRecord(failedRunner), {
    command: "pnpm run build",
    result: "did not finish",
    exitCode: null,
    reason: "angular-agentic-kit: could not start pnpm: spawn pnpm ENOENT",
  });
});

// ---------- duplicateInterfaces ----------

test("duplicateInterfaces: an untracked file redeclaring a committed interface", () => {
  const root = repo({ "src/a.ts": "export interface User {}\n" });
  writeFileSync(path.join(root, "src", "b.ts"), "export interface User {\n  id: string;\n}\n");
  assert.deepEqual(duplicateInterfaces(root), ["interface `User` is declared in src/a.ts and src/b.ts"]);
});

test("duplicateInterfaces: an edit to a tracked file redeclaring an interface", () => {
  const root = repo({ "src/a.ts": "export interface User {}\n", "src/b.ts": "export const x = 1;\n" });
  writeFileSync(path.join(root, "src", "b.ts"), "export const x = 1;\ndeclare interface User { id: string }\n");
  assert.deepEqual(duplicateInterfaces(root), ["interface `User` is declared in src/a.ts and src/b.ts"]);
});

test("duplicateInterfaces: a brand-new unique interface is fine", () => {
  const root = repo({ "src/a.ts": "export interface User {}\n" });
  writeFileSync(path.join(root, "src", "a.ts"), "export interface User {}\n\nexport interface Order {}\n");
  assert.deepEqual(duplicateInterfaces(root), []);
});

test("duplicateInterfaces: duplicates already in HEAD and untouched are not reported", () => {
  const root = repo({ "src/a.ts": "export interface User {}\n", "src/b.ts": "export interface User {}\n" });
  writeFileSync(path.join(root, "src", "a.ts"), "export interface User {}\nexport const touched = true;\n");
  assert.deepEqual(duplicateInterfaces(root), []);
});

test("duplicateInterfaces: editing an existing declaration line is not a new declaration", () => {
  const root = repo({ "src/a.ts": "export interface User {}\n", "src/b.ts": "export interface User {}\n" });
  writeFileSync(path.join(root, "src", "a.ts"), "export interface User { id: string }\n");
  assert.deepEqual(duplicateInterfaces(root), []);
});

test("duplicateInterfaces: ignored folders and augmentations inside declare blocks don't count", () => {
  const root = repo({
    ".gitignore": "dist/\n",
    "src/a.ts": "export interface User {}\n",
    "dist/out.ts": "export interface Order {}\n",
  });
  writeFileSync(path.join(root, "src", "order.ts"), "export interface Order {}\n");
  writeFileSync(path.join(root, "src", "global.ts"), "declare global {\n  interface User {}\n}\nexport {};\n");
  assert.deepEqual(duplicateInterfaces(root), []);
});

test("duplicateInterfaces: with no commits, any name declared in two files", () => {
  const root = project({ "src/a.ts": "export interface User {}\n", "src/b.ts": "interface User {}\n", "src/c.ts": "interface Solo {}\n" });
  git(root, "init", "-q");
  assert.deepEqual(duplicateInterfaces(root), ["interface `User` is declared in src/a.ts and src/b.ts"]);
});

test("duplicateInterfaces: a folder outside git gives []", () => {
  const root = project({ "src/a.ts": "export interface User {}\n", "src/b.ts": "export interface User {}\n" });
  assert.deepEqual(duplicateInterfaces(root), []);
});
