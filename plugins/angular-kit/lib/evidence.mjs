// The testing team's evidence folder in the project: screenshots, audit JSON and the
// browser servers' own output. Nothing in it is ever committed.
//
// <project>/.angular-kit/.gitignore                    "*" and "!settings.json": git ignores
//                                                      everything in .angular-kit/ except the
//                                                      project settings file (lib/settings.mjs)
// <project>/.angular-kit/evidence/                     the evidence folder (EVIDENCE_DIR)
//   <feature>/<run>/AC-<n>_<step>.png                  a screenshot a tester took for acceptance
//                                                      criterion AC-<n> at <step>
//   <feature>/<run>/S-<n>_visual-<width>.json          visual-tester's page collection of scenario
//                                                      S-<n> at one viewport width, for the
//                                                      visual audit (S-<n>_<state>_visual-<width>.json
//                                                      for a second page state; ISS-<n>_visual-<width>.json
//                                                      when it re-tests issue ISS-<n>)
//   _raw/playwright/                                   Playwright MCP's automatically named files
//                                                      (its --output-dir: a screenshot taken
//                                                      without a filename, for example)
//
// Chrome DevTools MCP has no such folder: without a filePath it returns its output in the
// response. Its --workspace is the whole evidence folder, the only folder it may write, so
// a filePath anywhere in <feature>/<run>/ passes its own check as well as the guardrail's.
//
// <feature> is the id of the approved architecture the testers test (the guardrail's
// 12-character architecture id), so each build of a feature has its own folder and a new
// architecture never mixes its evidence with an older one's. <run> is the tester run's
// agent id, so parallel and repeated runs never write each other's files. Both are made
// safe as one path segment (letters, digits, _ and -).
//
// The guardrail's SubagentStart hook calls ensureIgnore when testing-agent or a tester
// starts: it creates .angular-kit/.gitignore when missing, and the evidence folder,
// because chrome-devtools-mcp skips a --workspace folder that doesn't exist (McpContext
// validatePath), and then refuses a filePath in it unless the client's own roots cover it. Those are the only things the hooks write into the project.

import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { canonicalPath, isInsidePath } from "./paths.mjs";
import { writeWhole } from "./write-whole.mjs";

export const ANGULAR_KIT_DIR = ".angular-kit";
export const EVIDENCE_DIR = `${ANGULAR_KIT_DIR}/evidence`;
export const RAW_DIR = "_raw";
export const RAW_SERVERS = { playwright: "playwright" };
// settings.json holds the project's angular-agentic-kit settings, which a team may commit.
export const IGNORE_TEXT = "*\n!settings.json\n";

const STEP = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const AC = /^AC-([1-9]\d*)$/;
const EXTENSIONS = new Set(["png", "jpeg", "jpg", "webp", "json"]);

export const safeSegment = (value) => String(value || "unknown").replace(/[^\w-]/g, "_");

export const evidenceRoot = (projectRoot) => path.join(projectRoot, ...EVIDENCE_DIR.split("/"));

// The folder a browser server writes its automatically named files to.
export function rawDir(projectRoot, server) {
  if (!Object.hasOwn(RAW_SERVERS, server)) throw new Error(`angular-agentic-kit: no evidence folder for the browser server ${server}`);
  return path.join(evidenceRoot(projectRoot), RAW_DIR, RAW_SERVERS[server]);
}

// <evidence>/<feature>/<run>
export function evidenceRunDir(projectRoot, feature, run) {
  const parts = [safeSegment(feature), safeSegment(run)];
  if (parts[0] === RAW_DIR) throw new Error(`angular-agentic-kit: ${RAW_DIR} is the browser servers' folder, not a feature`);
  return path.join(evidenceRoot(projectRoot), ...parts);
}

// "AC-<n>_<step>.<ext>": ac is "AC-3" or 3, step a lowercase slug such as "after-submit".
export function evidenceFileName({ ac, step, ext = "png" }) {
  const id = typeof ac === "number" ? `AC-${ac}` : String(ac ?? "");
  if (!AC.test(id)) throw new Error(`angular-agentic-kit: evidence needs an acceptance criterion such as AC-3, got ${JSON.stringify(ac)}`);
  if (!STEP.test(String(step ?? ""))) throw new Error(`angular-agentic-kit: an evidence step is a lowercase slug such as after-submit, got ${JSON.stringify(step)}`);
  if (!EXTENSIONS.has(ext)) throw new Error(`angular-agentic-kit: evidence files are ${[...EXTENSIONS].join(", ")}, got ${JSON.stringify(ext)}`);
  return `${id}_${step}.${ext}`;
}

// <evidence>/<feature>/<run>/AC-<n>_<step>.<ext>
export const evidencePath = (projectRoot, { feature, run, ac, step, ext }) =>
  path.join(evidenceRunDir(projectRoot, feature, run), evidenceFileName({ ac, step, ext }));

// True when file is strictly inside the project's evidence folder. Both sides are
// compared in canonical form (lib/paths.mjs), so `..`, either slash, letter case on
// Windows and links that lead out of the folder are all resolved first.
export function isInsideEvidence(projectRoot, file) {
  if (typeof file !== "string" || file === "") return false;
  const root = evidenceRoot(projectRoot);
  const target = path.resolve(projectRoot, file);
  return isInsidePath(root, target) && canonicalPath(target) !== canonicalPath(root);
}

// Creates .angular-kit/.gitignore when it is missing, and the evidence folder. An existing
// .gitignore is left as it is. Refuses when .angular-kit resolves outside the project (a
// link), so the hook never writes elsewhere. Returns { created, file }.
export function ensureIgnore(projectRoot) {
  const dir = path.join(projectRoot, ANGULAR_KIT_DIR);
  mkdirSync(dir, { recursive: true });
  if (!isInsidePath(projectRoot, dir) || canonicalPath(dir) === canonicalPath(projectRoot)) {
    throw new Error(`angular-agentic-kit: ${dir} leads outside the project ${projectRoot}, so nothing is written there`);
  }
  const file = path.join(dir, ".gitignore");
  let created = false;
  if (!existsSync(file)) {
    try {
      writeWhole(file, IGNORE_TEXT, { overwrite: false });
      created = true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  mkdirSync(evidenceRoot(projectRoot), { recursive: true });
  return { created, file };
}
