import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const MANIFEST = "plugins/angular-kit/.claude-plugin/plugin.json";
const VERSION_RE = /("version"\s*:\s*")(\d+\.\d+\.\d+)(")/;
const TYPES = ["major", "minor", "patch"];

const type = (process.argv[2] || "patch").toLowerCase();
if (!TYPES.includes(type)) {
  console.error(`version-control: expected one of ${TYPES.join(", ")}, got "${type}"`);
  process.exit(1);
}

function next(version) {
  let [major, minor, patch] = version.split(".").map(Number);
  if (type === "major") [major, minor, patch] = [major + 1, 0, 0];
  if (type === "minor") [minor, patch] = [minor + 1, 0];
  if (type === "patch") patch += 1;
  return `${major}.${minor}.${patch}`;
}

const manifestText = readFileSync(MANIFEST, "utf8");
const match = manifestText.match(VERSION_RE);
if (!match) {
  console.error(`version-control: no "version": "x.y.z" in ${MANIFEST}`);
  process.exit(1);
}
const newVersion = next(match[2]);

// Replace in place so the file's formatting is kept, and stage only this file.
writeFileSync(MANIFEST, manifestText.replace(VERSION_RE, `$1${newVersion}$3`));
execFileSync("git", ["add", "--", MANIFEST]);
console.log(newVersion);
