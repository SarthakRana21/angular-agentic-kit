// Reads which versions of a package the user's project uses, so the plugin's
// servers can match them. Prefers the installed copy in node_modules, and falls
// back to the range declared in package.json when dependencies aren't installed.

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

export const projectDir = () => process.env.CLAUDE_PROJECT_DIR || process.cwd();

export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// { version: "19.2.4", dir: "<project>/node_modules/@angular/cli", installed: true }
// { version: "19.0.0", dir: null, installed: false }  (from a declared range like "^19.0.0")
// null when the project doesn't use the package.
export function projectPackage(name, dir = projectDir()) {
  const manifest = path.join(dir, "package.json");
  if (!existsSync(manifest)) return null;

  try {
    const pkgJsonPath = createRequire(manifest).resolve(`${name}/package.json`);
    const pkg = readJson(pkgJsonPath);
    if (pkg?.version) return { version: pkg.version, dir: path.dirname(pkgJsonPath), installed: true };
  } catch {
    // not installed; try the declared range below
  }

  const pkg = readJson(manifest) || {};
  const range = { ...pkg.devDependencies, ...pkg.dependencies }[name];
  const match = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(range || "");
  if (!match) return null;
  return { version: `${match[1]}.${match[2] || 0}.${match[3] || 0}`, dir: null, installed: false };
}

export function major(version) {
  return Number.parseInt(String(version).split(".")[0], 10);
}

// true when version >= minimum, comparing major.minor.patch numerically.
export function atLeast(version, minimum) {
  const a = String(version).split(/[.-]/).map(Number);
  const b = String(minimum).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

const parts = (version) => {
  const [maj, min, pat] = String(version).replace(/^v/, "").split(/[.-]/).map(Number);
  return [maj || 0, min || 0, pat || 0];
};
const compare = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

// true when version satisfies a package.json "engines"-style range such as
// "^22.22.3 || ^24.15.0 || >=26.0.0". Supports ||, space-separated AND, ^, ~,
// >=, >, <=, <, = and bare versions. Returns true for anything it can't parse,
// so an unexpected range never blocks a server from starting.
export function satisfies(version, range) {
  const comparators = { ">=": (c) => c >= 0, ">": (c) => c > 0, "<=": (c) => c <= 0, "<": (c) => c < 0, "=": (c) => c === 0 };
  const check = (part) => {
    const m = /^(\^|~|>=|>|<=|<|=)?\s*v?(\d+(?:\.\d+){0,2})$/.exec(part);
    if (!m) return null;
    const [op = "=", v] = [m[1], m[2]];
    if (op === "^" || op === "~") {
      const [maj, min] = parts(v);
      const upper = op === "~" ? `${maj}.${min + 1}.0` : maj > 0 ? `${maj + 1}.0.0` : `0.${min + 1}.0`;
      return compare(version, v) >= 0 && compare(version, upper) < 0;
    }
    // A bare or "=" partial version like "22" means any 22.x.
    if (op === "=" && v.split(".").length < 3) return parts(version).slice(0, v.split(".").length).join(".") === v;
    return comparators[op](compare(version, v));
  };
  return String(range)
    .split("||")
    .some((alternative) => {
      const tokens = alternative.replace(/(\^|~|>=|<=|>|<|=)\s+/g, "$1").trim().split(/\s+/).filter(Boolean);
      const results = tokens.map(check);
      return results.includes(null) || results.every(Boolean);
    });
}
