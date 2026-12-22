// Writing a record file whole, so readers never see half of it: the text goes to a
// temporary name next to the file, then takes the file's name in one step. The
// temporary name is the file's name plus the pid, a random part and ".partial", which
// no reader's file pattern matches, and which no later write reuses.
//
// On Windows a virus scanner or the search indexer can hold a just-written file open for
// a moment, and a rename, link or delete touching it then fails with EPERM, EACCES or
// EBUSY (about 2 in 3,600 renames under load). Each such step is retried.

import { randomBytes } from "node:crypto";
import { linkSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";

// Each step is tried at most WRITE_RETRIES times, WRITE_RETRY_MS apart: about 500 ms.
// lib/issues.mjs writes while holding its session's issue lock, which another process
// takes over once the lock is LOCK_ABANDONED_MS (2000 ms) old, and refreshes the lock
// after each issue it writes. A new issue takes two retried steps (link, then removing
// the temporary name), so even a write that waits out both stays near 1 s, and a holder
// waiting out a busy file is never taken for dead.
export const WRITE_RETRIES = 20;
export const WRITE_RETRY_MS = 25;
const TRANSIENT = new Set(["EPERM", "EACCES", "EBUSY"]);

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function retried(step) {
  for (let attempt = 1; ; attempt++) {
    try {
      return step();
    } catch (error) {
      if (attempt >= WRITE_RETRIES || !TRANSIENT.has(error.code)) throw error;
      sleep(WRITE_RETRY_MS);
    }
  }
}

// Renames the temporary file `from` onto `to`, replacing `to`. On a final failure `from`
// is removed and the error rethrown, so no temporary file is left behind.
export function renameWhole(from, to) {
  try {
    retried(() => renameSync(from, to));
  } catch (error) {
    rmSync(from, { force: true });
    throw error;
  }
}

// Writes text to file whole. With overwrite: false the file must not exist yet: it is
// created by a hard link, which fails when the name is taken, so an existing file is
// never replaced, even by a writer racing this one; that failure throws an error with
// code EEXIST. Any other failure removes the temporary file and rethrows.
export function writeWhole(file, text, { overwrite = true } = {}) {
  const partial = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.partial`;
  try {
    writeFileSync(partial, text);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  if (overwrite) {
    renameWhole(partial, file);
    return;
  }
  try {
    retried(() => linkSync(partial, file));
  } catch (error) {
    rmSync(partial, { force: true });
    if (error.code !== "EEXIST") throw error;
    throw Object.assign(new Error(`angular-agentic-kit: ${file} already exists, so it was not overwritten`, { cause: error }), { code: "EEXIST" });
  }
  retried(() => unlinkSync(partial));
}
