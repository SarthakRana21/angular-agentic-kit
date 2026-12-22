// Tests for plugins/angular-kit/lib/settings.mjs. Run: node --test tests/
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { parallelLimit, PARALLEL_LIMIT_OPTION_ENV, projectSettings } from "../plugins/angular-kit/lib/settings.mjs";

let project;
const writeProjectSettings = (text) => {
  mkdirSync(path.join(project, ".angular-kit"), { recursive: true });
  writeFileSync(path.join(project, ".angular-kit", "settings.json"), text);
};
const setOption = (value) => {
  process.env[PARALLEL_LIMIT_OPTION_ENV] = value;
};

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "angular-kit-settings-"));
  process.env.CLAUDE_PROJECT_DIR = project;
  delete process.env[PARALLEL_LIMIT_OPTION_ENV];
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  delete process.env.CLAUDE_PROJECT_DIR;
  delete process.env[PARALLEL_LIMIT_OPTION_ENV];
});

test("the plugin manifest declares the option the code reads", () => {
  const manifest = JSON.parse(readFileSync("plugins/angular-kit/.claude-plugin/plugin.json", "utf8"));
  const option = manifest.userConfig.maxParallelDevelopers;
  assert.equal(option.type, "number");
  assert.equal(option.min, 1);
  assert.equal(option.max, 10);
  assert.equal(PARALLEL_LIMIT_OPTION_ENV, `CLAUDE_PLUGIN_OPTION_${"maxParallelDevelopers".toUpperCase()}`);
});

test("defaults to 3 without the plugin option or a project file", () => {
  assert.equal(parallelLimit(), 3);
  assert.deepEqual(projectSettings(), {});
});

test("reads the project file", () => {
  writeProjectSettings('{ "maxParallelDevelopers": 5 }');
  assert.equal(parallelLimit(), 5);
  writeProjectSettings('{ "maxParallelDevelopers": "7" }');
  assert.equal(parallelLimit(), 7);
});

test("uses the current directory when CLAUDE_PROJECT_DIR is not set", () => {
  delete process.env.CLAUDE_PROJECT_DIR;
  const cwd = process.cwd();
  process.chdir(project);
  try {
    writeProjectSettings('{ "maxParallelDevelopers": 4 }');
    assert.equal(parallelLimit(), 4);
  } finally {
    process.chdir(cwd);
  }
});

test("the plugin option wins over the project file", () => {
  writeProjectSettings('{ "maxParallelDevelopers": 5 }');
  setOption("2");
  assert.equal(parallelLimit(), 2);
  setOption("10");
  assert.equal(parallelLimit(), 10);
});

test("an empty or invalid plugin option counts as not set", () => {
  writeProjectSettings('{ "maxParallelDevelopers": 5 }');
  for (const value of ["", "  ", "0", "11", "-1", "2.5", "three"]) {
    setOption(value);
    assert.equal(parallelLimit(), 5, `option ${JSON.stringify(value)}`);
  }
  rmSync(path.join(project, ".angular-kit"), { recursive: true });
  setOption("11");
  assert.equal(parallelLimit(), 3);
});

test("invalid project values fall back to the default", () => {
  for (const text of [
    '{ "maxParallelDevelopers": 0 }',
    '{ "maxParallelDevelopers": 11 }',
    '{ "maxParallelDevelopers": 1.5 }',
    '{ "maxParallelDevelopers": "" }',
    '{ "maxParallelDevelopers": true }',
    '{ "maxParallelDevelopers": [4] }',
    '{ "maxParallelDevelopers": null }',
    "{}",
    "[4]",
    "not json",
  ]) {
    writeProjectSettings(text);
    assert.equal(parallelLimit(), 3, text);
  }
  writeProjectSettings('{ "maxParallelDevelopers": 1 }');
  assert.equal(parallelLimit(), 1);
});
