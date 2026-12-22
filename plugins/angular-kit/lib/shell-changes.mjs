// Finds the file changes a shell command made, so the shortcut and plan-scope checks
// also cover edits made with sed, echo, PowerShell and the like, not only the
// Write/Edit tools.
//
// Before the command, the project's files (minus .gitignore'd ones) are staged into
// a separate git index file, so the user's index, HEAD and branches are never
// touched. After the command, new files are added to that index as intent-to-add
// and `git diff` lists everything the command changed, created or deleted. Each
// command gets its own copy of a per-session index, so parallel commands don't
// share one and git only re-hashes files whose timestamps changed. Projects that
// aren't in a git repository are not checked.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { renameWhole } from "./write-whole.mjs";

function git(root, indexFile, args) {
  return execFileSync("git", args, {
    cwd: root,
    env: { ...process.env, GIT_INDEX_FILE: indexFile },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

// Snapshots of commands that never finished (denied, interrupted) are left behind;
// remove those older than an hour.
function removeStale(dir) {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const name of readdirSync(dir)) {
    if (name === "base.index" || !name.endsWith(".index")) continue;
    const file = path.join(dir, name);
    if (statSync(file).mtimeMs < cutoff) rmSync(file, { force: true });
  }
}

const indexPaths = (dir, key) => ({ base: path.join(dir, "base.index"), index: path.join(dir, `${key}.index`) });

// Records the project's state before a shell command. Returns false when the
// project isn't in a git repository.
export function snapshotBefore(root, dir, key) {
  mkdirSync(dir, { recursive: true });
  removeStale(dir);
  const p = indexPaths(dir, key);
  if (existsSync(p.base)) copyFileSync(p.base, p.index);
  try {
    git(root, p.index, ["add", "-A", "--", "."]);
  } catch {
    rmSync(p.index, { force: true });
    if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
    return false;
  }
  // Keep the freshest index as the base for the next command (rename is atomic). On
  // Windows a rename onto a file another process holds open (a virus scanner, the search
  // indexer) can fail for a moment, so it is retried (lib/write-whole.mjs).
  const next = `${p.base}.${key}`;
  copyFileSync(p.index, next);
  renameWhole(next, p.base);
  return true;
}

// Per-file text the command removed and added, keyed by project-relative path:
// { "src/app/a.ts": { before: "<removed lines>", after: "<added lines>" } }.
// Returns null when there is no snapshot for this command.
export function changesSince(root, dir, key) {
  const { index } = indexPaths(dir, key);
  if (!existsSync(index)) return null;
  try {
    git(root, index, ["add", "--intent-to-add", "--ignore-removal", "--", "."]);
    const changes = parseDiff(git(root, index, ["diff", "--no-color", "--no-renames", "--no-ext-diff", "--relative", "--unified=0"]));
    return withoutAtomicWriteTemps(root, changes);
  } finally {
    rmSync(index, { force: true });
  }
}

// Claude Code saves a file by writing `<file>.tmp.<pid>.<6 random bytes as hex>` next to
// it and renaming that over the file. When another agent saves a file while this command
// runs, its temp file can be caught by the snapshot (then reported as deleted) or by the
// scan after the command (then reported as new), though this command never touched it.
// Such a name is skipped only when <file> is a real file: on disk, or changed by this
// command, and not itself a temp name. A lookalike without its original is still
// reported, so the pattern can't be used to hide arbitrary new files.
const ATOMIC_WRITE_TEMP = /^(.+)\.tmp\.[1-9]\d*\.[0-9a-f]{12}$/;

function withoutAtomicWriteTemps(root, changes) {
  const isRealFile = (file) =>
    !ATOMIC_WRITE_TEMP.test(file) &&
    (Object.hasOwn(changes, file) || statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile() === true);
  return Object.fromEntries(
    Object.entries(changes).filter(([file]) => {
      const original = ATOMIC_WRITE_TEMP.exec(file)?.[1];
      return original === undefined || !isRealFile(original);
    }),
  );
}

export function parseDiff(diff) {
  const files = {};
  let current = null;
  for (const line of diff.split("\n")) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (header) {
      current = files[header[2]] = { before: [], after: [] };
      continue;
    }
    if (!current || line.startsWith("+++ ") || line.startsWith("--- ")) continue;
    if (line.startsWith("+")) current.after.push(line.slice(1));
    else if (line.startsWith("-")) current.before.push(line.slice(1));
  }
  return Object.fromEntries(
    Object.entries(files).map(([file, { before, after }]) => [file, { before: before.join("\n"), after: after.join("\n") }]),
  );
}
