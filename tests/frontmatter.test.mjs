// Every agent, skill and command in the marketplace's plugins must have frontmatter
// that a strict YAML parser accepts. Claude Code refuses to load a file whose
// frontmatter doesn't parse, and `claude plugin validate` doesn't catch it.
// Run: node --test tests/
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const PLUGINS = path.resolve("plugins");
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

// [file, kind, expected name] for every agent, skill and command of every plugin.
function definitionFiles() {
  const files = [];
  for (const plugin of readdirSync(PLUGINS, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    const root = path.join(PLUGINS, plugin.name);
    for (const kind of ["agents", "commands"]) {
      const dir = path.join(root, kind);
      if (!existsSync(dir)) continue;
      for (const rel of readdirSync(dir, { recursive: true })) {
        if (rel.endsWith(".md")) files.push([path.join(dir, rel), kind, path.basename(rel, ".md")]);
      }
    }
    const skills = path.join(root, "skills");
    if (existsSync(skills)) {
      for (const skill of readdirSync(skills, { withFileTypes: true }).filter((d) => d.isDirectory())) {
        files.push([path.join(skills, skill.name, "SKILL.md"), "skills", skill.name]);
      }
    }
  }
  return files;
}

function frontmatter(file) {
  const match = FRONTMATTER.exec(readFileSync(file, "utf8"));
  assert.ok(match, `${file} must start with a --- frontmatter block`);
  return parse(match[1], { uniqueKeys: true });
}

test("the parser rejects a plain value that contains ': '", () => {
  assert.throws(() => parse("description: leads the planning side: runs plan-agent"), /Nested mappings are not allowed/);
});

test("finds the plugin's agents and skills", () => {
  const files = definitionFiles().map(([file]) => path.relative(PLUGINS, file).split(path.sep).join("/"));
  assert.ok(files.includes("angular-kit/agents/master-agent.md"), files.join(", "));
  assert.ok(files.includes("angular-kit/agents/developer-agent/ui-developer.md"), files.join(", "));
  assert.ok(files.includes("angular-kit/skills/master-orchestration/SKILL.md"), files.join(", "));
});

for (const [file, kind, expectedName] of definitionFiles()) {
  const label = path.relative(PLUGINS, file).split(path.sep).join("/");
  test(`${label} has valid frontmatter`, () => {
    assert.ok(existsSync(file), `${label} is missing`);
    const data = frontmatter(file);
    assert.equal(typeof data, "object", `${label}: frontmatter must be a mapping`);
    if (kind !== "commands") assert.equal(data.name, expectedName, `${label}: name must match the ${kind === "skills" ? "folder" : "file"} name`);
    assert.equal(typeof data.description, "string", `${label}: description must be text`);
    assert.ok(data.description.trim().length > 0, `${label}: description must not be empty`);
  });
}
