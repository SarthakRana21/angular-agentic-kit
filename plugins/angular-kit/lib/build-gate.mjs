// Checks run when developer-agent finishes: the project's build still passes, and
// the change doesn't declare an interface whose name another file already declares.
//
// runBuild is synchronous, but a plain spawnSync timeout only kills the shell it
// started, and the build's own processes keep running. So the build runs in a small
// runner process (this file, started with RUNNER_FLAG) that can stop the whole
// process tree when the time is up, and runBuild waits for that runner.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readJson } from "./project-versions.mjs";
import { parseDiff } from "./shell-changes.mjs";

const THIS_FILE = fileURLToPath(import.meta.url);
const RUNNER_FLAG = "--angular-kit-build-runner";
const OUTPUT_LINES = 80;
// Characters of build output the runner keeps while the build runs; plenty for 80 lines.
const KEPT_CHARS = 256 * 1024;

// ---------- package manager ----------

const MANAGERS = ["npm", "pnpm", "yarn", "bun"];
const LOCKFILES = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
];

// "pnpm@9.1.0" in package.json's packageManager field wins; then the lockfile; then npm.
export function detectPackageManager(root) {
  const declared = String(readJson(path.join(root, "package.json"))?.packageManager ?? "").split("@")[0].trim();
  if (MANAGERS.includes(declared)) return declared;
  for (const [file, manager] of LOCKFILES) {
    if (existsSync(path.join(root, file))) return manager;
  }
  return "npm";
}

// ---------- build ----------

// The last `count` lines of build output, without color codes and with progress
// lines (redrawn with a bare \r) reduced to their final state.
function lastLines(text, count) {
  const lines = text
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .split(/\r?\n/)
    .map((line) => line.slice(line.lastIndexOf("\r") + 1));
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  return lines.slice(-count).join("\n");
}

// Stops the build and every process it started.
function killTree(child) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // the process group has already exited
  }
}

// Runs "<manager> run build" in root and prints { exitCode, timedOut, output } as JSON.
function runnerMain(root, manager, timeoutMs) {
  const stdio = ["ignore", "pipe", "pipe"];
  // On Windows npm, pnpm and yarn are .cmd shims, which need a shell. The manager
  // name comes from the fixed MANAGERS list, so the command line needs no quoting,
  // and passing one string avoids Node's DEP0190 warning about args with `shell: true`.
  // Elsewhere the build gets its own process group, so killTree can stop all of it.
  const child =
    process.platform === "win32"
      ? spawn(`${manager} run build`, { cwd: root, shell: true, stdio, windowsHide: true })
      : spawn(manager, ["run", "build"], { cwd: root, stdio, detached: true });

  let output = "";
  const add = (chunk) => {
    output += chunk;
    if (output.length > KEPT_CHARS) output = output.slice(-KEPT_CHARS / 2);
  };
  child.stdout.setEncoding("utf8").on("data", add);
  child.stderr.setEncoding("utf8").on("data", add);

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(child);
  }, timeoutMs);

  let finished = false;
  const finish = (exitCode, extra) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (extra) output += `\n${extra}\n`;
    if (timedOut) output += `\nangular-agentic-kit: the build timed out after ${Math.round(timeoutMs / 1000)} s and was stopped.\n`;
    process.stdout.write(JSON.stringify({ exitCode: timedOut ? null : exitCode, timedOut, output: lastLines(output, OUTPUT_LINES) }));
  };
  child.on("error", (err) => finish(null, `angular-agentic-kit: could not start ${manager}: ${err.message}`));
  child.on("close", (code) => finish(code));
}

// Runs the project's "build" script with its package manager.
// { skipped: true, reason } when there is no package.json or no "build" script;
// otherwise { skipped: false, command, ok, exitCode, timedOut, output }, output being the
// last 80 lines of combined stdout and stderr. A timeout gives ok: false, exitCode: null,
// timedOut: true; a runner that couldn't start the build gives exitCode: null, timedOut: false.
export function runBuild(root, { timeoutMs = 300000 } = {}) {
  const pkg = readJson(path.join(root, "package.json"));
  if (!pkg) return { skipped: true, reason: "the project has no readable package.json" };
  const script = pkg.scripts?.build;
  if (typeof script !== "string" || script.trim() === "") return { skipped: true, reason: 'package.json has no "build" script' };

  const manager = detectPackageManager(root);
  const command = `${manager} run build`;
  const runner = spawnSync(process.execPath, [THIS_FILE, RUNNER_FLAG, root, manager, String(timeoutMs)], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // The runner stops the build itself at timeoutMs; this only guards against the runner hanging.
    timeout: timeoutMs + 60000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });

  let result;
  try {
    result = JSON.parse(runner.stdout);
  } catch {
    const why = runner.error?.message || runner.stderr?.trim() || `exit code ${runner.status}`;
    result = { exitCode: null, output: `angular-agentic-kit: the build runner failed (${why}).` };
  }
  return {
    skipped: false,
    command,
    ok: result.exitCode === 0,
    exitCode: result.exitCode,
    timedOut: result.timedOut === true,
    output: result.output,
  };
}

// A runBuild result as the final-check records keep it (lib/workflow-state.mjs
// recordFinalCheck), without the output. A runner that couldn't start the build gives
// "did not finish", with the runner's last output line, its own message, as the reason.
export function buildRecord(build) {
  if (build.skipped) return { result: "skipped", reason: build.reason };
  const { command } = build;
  if (build.ok) return { command, result: "passed", exitCode: 0 };
  if (build.timedOut) return { command, result: "timed out", exitCode: null };
  if (build.exitCode !== null) return { command, result: "failed", exitCode: build.exitCode };
  const lastLine = String(build.output ?? "").trim().split("\n").pop() || "no output";
  return { command, result: "did not finish", exitCode: null, reason: lastLine };
}

if (process.argv[2] === RUNNER_FLAG && process.argv[1] === THIS_FILE) {
  runnerMain(process.argv[3], process.argv[4], Number(process.argv[5]));
}

// ---------- duplicate interfaces ----------

function git(root, args) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

const SKIPPED_DIRS = new Set(["node_modules", "dist", ".angular"]);
const isSkipped = (file) => file.split("/").some((part) => SKIPPED_DIRS.has(part));

// Top-level declarations only: an indented `interface Window` inside `declare global`
// or `declare module` augments an existing interface on purpose.
const DECLARATION = /^(?:export\s+)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)/gm;
const declaredNames = (text) => [...text.matchAll(DECLARATION)].map((m) => m[1]);

// Names declared in `after` more often than in `before`, so a declaration line that
// was only edited isn't counted as new.
function addedNames(before, after) {
  const counts = new Map();
  for (const name of declaredNames(before)) counts.set(name, (counts.get(name) || 0) + 1);
  const added = [];
  for (const name of declaredNames(after)) {
    const left = counts.get(name) || 0;
    if (left > 0) counts.set(name, left - 1);
    else added.push(name);
  }
  return added;
}

const listFiles = (root, args) => git(root, ["ls-files", "-z", ...args]).split("\0").filter(Boolean);

function readText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

const joinAnd = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

// Interfaces the working tree adds (compared with HEAD) whose name another .ts file
// in the project also declares, one message per name. With no commits yet, every
// name declared in more than one file. [] outside a git repository.
export function duplicateInterfaces(root) {
  let tsFiles;
  try {
    tsFiles = listFiles(root, ["--cached", "--others", "--exclude-standard", "--", "*.ts"]);
  } catch {
    return [];
  }

  const declaredIn = new Map();
  for (const file of new Set(tsFiles.filter((f) => !isSkipped(f)))) {
    const text = readText(path.join(root, file));
    if (text === null) continue;
    for (const name of declaredNames(text)) {
      if (!declaredIn.has(name)) declaredIn.set(name, new Set());
      declaredIn.get(name).add(file);
    }
  }

  let added;
  let hasHead = true;
  try {
    git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  } catch {
    hasHead = false;
  }
  if (hasHead) {
    added = new Set();
    const diff = git(root, ["diff", "HEAD", "--no-color", "--no-renames", "--no-ext-diff", "--relative", "--unified=0", "--", "*.ts"]);
    for (const [file, { before, after }] of Object.entries(parseDiff(diff))) {
      if (!isSkipped(file)) for (const name of addedNames(before, after)) added.add(name);
    }
    for (const file of listFiles(root, ["--others", "--exclude-standard", "--", "*.ts"])) {
      if (isSkipped(file)) continue;
      for (const name of declaredNames(readText(path.join(root, file)) ?? "")) added.add(name);
    }
  } else {
    added = new Set(declaredIn.keys());
  }

  const findings = [];
  for (const name of [...added].sort()) {
    const files = [...(declaredIn.get(name) ?? [])].sort();
    if (files.length > 1) findings.push(`interface \`${name}\` is declared in ${joinAnd(files)}`);
  }
  return findings;
}
