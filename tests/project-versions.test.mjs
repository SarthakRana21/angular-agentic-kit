// Tests for plugins/angular-kit/lib/project-versions.mjs. Run: bun run test
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { atLeast, major, projectPackage, satisfies } from "../plugins/angular-kit/lib/project-versions.mjs";

function makeProject({ declared = {}, installed = {} } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "angular-kit-versions-"));
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "p", devDependencies: declared }));
  for (const [name, version] of Object.entries(installed)) {
    const pkgDir = path.join(dir, "node_modules", ...name.split("/"));
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name, version }));
  }
  return dir;
}

test("prefers the installed version", () => {
  const dir = makeProject({ declared: { "@angular/cli": "^19.0.0" }, installed: { "@angular/cli": "19.2.4" } });
  const cli = projectPackage("@angular/cli", dir);
  assert.equal(cli.version, "19.2.4");
  assert.equal(cli.installed, true);
  assert.equal(cli.dir, path.join(dir, "node_modules", "@angular", "cli"));
});

test("falls back to the declared range when not installed", () => {
  const dir = makeProject({ declared: { "@angular/core": "~21.1.0" } });
  assert.deepEqual(projectPackage("@angular/core", dir), { version: "21.1.0", dir: null, installed: false });
  assert.equal(projectPackage("@angular/cli", makeProject({ declared: { "@angular/cli": "^20" } })).version, "20.0.0");
});

test("returns null when the project doesn't use the package or has no package.json", () => {
  assert.equal(projectPackage("@angular/core", makeProject()), null);
  assert.equal(projectPackage("@angular/core", mkdtempSync(path.join(tmpdir(), "angular-kit-empty-"))), null);
});

test("version helpers", () => {
  assert.equal(major("19.2.4"), 19);
  assert.equal(atLeast("20.1.0", "20.1.0"), true);
  assert.equal(atLeast("20.3.43", "20.1.0"), true);
  assert.equal(atLeast("21.0.0-next.3", "20.1.0"), true);
  assert.equal(atLeast("20.0.6", "20.1.0"), false);
  assert.equal(atLeast("19.2.27", "20.1.0"), false);
});

test("satisfies checks engines ranges like Angular CLI's", () => {
  const cli22 = "^22.22.3 || ^24.15.0 || >=26.0.0";
  assert.equal(satisfies("22.12.0", cli22), false);
  assert.equal(satisfies("22.22.3", cli22), true);
  assert.equal(satisfies("23.0.0", cli22), false);
  assert.equal(satisfies("24.14.9", cli22), false);
  assert.equal(satisfies("24.23.0", cli22), true);
  assert.equal(satisfies("26.1.0", cli22), true);
  assert.equal(satisfies("v24.23.0", cli22), true);
});

test("satisfies handles ~, AND, spaced operators and partial versions", () => {
  assert.equal(satisfies("18.19.1", "~18.19.0"), true);
  assert.equal(satisfies("18.20.0", "~18.19.0"), false);
  assert.equal(satisfies("20.5.0", ">=20.0.0 <21"), true);
  assert.equal(satisfies("21.0.0", ">=20.0.0 <21"), false);
  assert.equal(satisfies("1.22.0", ">= 1.13.0"), true);
  assert.equal(satisfies("20.3.1", "20"), true);
  assert.equal(satisfies("21.0.0", "20"), false);
  assert.equal(satisfies("0.3.5", "^0.3.1"), true);
  assert.equal(satisfies("0.4.0", "^0.3.1"), false);
});

test("satisfies never blocks on ranges it can't parse", () => {
  assert.equal(satisfies("10.0.0", "*"), true);
  assert.equal(satisfies("10.0.0", ""), true);
  assert.equal(satisfies("10.0.0", "1.2.3 - 2.3.4"), true);
});
