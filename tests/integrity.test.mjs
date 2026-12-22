// Tests for plugins/angular-kit/lib/integrity.mjs: the plan and architecture fact checks and which edits are checked. Run: bun run test
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  checkArchitecture,
  checkPlan,
  contractBlock,
  editChange,
  isCheckedFile,
  isContentChecked,
  sectionText,
  squash,
  toProjectPath,
} from "../plugins/angular-kit/lib/integrity.mjs";

function makeProject() {
  const dir = mkdtempSync(path.join(tmpdir(), "angular-kit-integrity-"));
  const files = {
    // Line 4 is `    "@angular/core": "^19.2.0"`.
    "package.json": JSON.stringify({ name: "todo", dependencies: { "@angular/core": "^19.2.0" } }, null, 2),
    "src/app/todo.store.ts": 'import { signal } from "@angular/core";\n\nexport class TodoStore {\n  readonly todos = signal<string[]>([]);\n}\n',
    "src/app/app.routes.ts": "export const routes = [];\n",
    "src/app/todo-list/todo-list.component.html": "<ul></ul>\n",
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

const message = (prose, yamlLines) => [prose, "", "```yaml", ...yamlLines, "```", ""].join("\n");

const PLAN_YAML = [
  "status: VERIFIED_PLAN",
  "intent_confirmed_by_human: true",
  'summary_for_master: "Add a todo filter: all, active and done."',
  "angular_context:",
  '  version: "19.2.0"',
  "  architecture: standalone",
  "  state_pattern: signals",
  "evidence:",
  '  - claim: "the project uses Angular 19.2"',
  '    source: "package.json:4"',
  "    quote: '\"@angular/core\": \"^19.2.0\"'",
  "  - {claim: the store exists, source: 'src/app/todo.store.ts:3', quote: 'export class TodoStore {'}",
  "acceptance_criteria:",
  "  - id: AC-1",
  "    description: The list shows only active todos when Active is chosen.",
  "    verify: unit test",
  "  - id: AC-2",
  '    description: "The filter survives a reload: it lives in the URL."',
  "    verify: browser",
  "  - {id: AC-3, description: Counts update as todos change, verify: both}",
];

const PLAN = message("I checked the store and the routes. Here is the plan.", PLAN_YAML);

test("checkPlan passes a correct plan and returns its acceptance criteria", () => {
  const result = checkPlan(PLAN, makeProject());
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.acIds, ["AC-1", "AC-2", "AC-3"]);
  assert.equal(result.data.status, "VERIFIED_PLAN");
  assert.equal(result.data.acceptance_criteria[1].description, "The filter survives a reload: it lives in the URL.");
});

test("checkPlan reports wrong evidence, a wrong Angular version and bad acceptance criteria", () => {
  const yaml = PLAN_YAML.map((line) =>
    line
      .replace('version: "19.2.0"', 'version: "18.0"')
      .replace("package.json:4", "package.json:40")
      .replace("export class TodoStore {", "export class Store {")
      .replace("verify: browser", "verify: manually"),
  );
  yaml.splice(PLAN_YAML.indexOf("acceptance_criteria:"), 0, "  - {source: 'src/app/missing.ts:1', quote: 'x'}");
  const { problems, acIds } = checkPlan(message("Plan:", yaml), makeProject());
  assert.deepEqual(problems, [
    "evidence package.json:40: the file has only 6 lines",
    'evidence src/app/todo.store.ts:3: the quote "export class Store {" is not at that line (actual: "export class TodoStore {")',
    "evidence src/app/missing.ts:1: file not found in the project",
    "angular_context.version is 18.0, but the project's @angular/core is 19.2.0",
    'AC-2: verify must be "unit test", "browser" or "both" (got "manually")',
  ]);
  assert.deepEqual(acIds, ["AC-1", "AC-2", "AC-3"]);
});

test("checkPlan reads an unquoted version from the text, not as a number", () => {
  const yaml = PLAN_YAML.map((line) => line.replace('version: "19.2.0"', "version: 19.20"));
  assert.deepEqual(checkPlan(message("Plan:", yaml), makeProject()).problems, [
    "angular_context.version is 19.20, but the project's @angular/core is 19.2.0",
  ]);
  const matching = PLAN_YAML.map((line) => line.replace('version: "19.2.0"', "version: 19.2"));
  assert.deepEqual(checkPlan(message("Plan:", matching), makeProject()).problems, []);
});

test("checkPlan reports missing and malformed evidence and a missing criteria list", () => {
  const withoutEvidence = PLAN_YAML.slice(0, 7).concat(["evidence: []"]);
  assert.deepEqual(checkPlan(message("Plan:", withoutEvidence), makeProject()).problems, [
    "the plan has no `evidence` entries (source: \"path:line\", quote: '...') backing its claims",
    'the plan has no `acceptance_criteria` list (entries: id: AC-1, description, verify: "unit test" | "browser" | "both")',
  ]);
  const malformed = PLAN_YAML.slice(0, 7).concat(["evidence:", "  - {source: package.json, quote: x}", "acceptance_criteria: [{id: AC-1, description: d, verify: both}]"]);
  assert.deepEqual(checkPlan(message("Plan:", malformed), makeProject()).problems, [
    "evidence entry 1 needs source: \"path:line\" and quote: '<the exact text of that line>'",
  ]);
});

test("checkPlan reports a YAML block that doesn't parse, and still checks the evidence in the text", () => {
  const yaml = [...PLAN_YAML, "notes: this: breaks"];
  yaml[11] = "  - {claim: the store exists, source: 'src/app/todo.store.ts:3', quote: 'export class Wrong {'}";
  const result = checkPlan(message("Plan:", yaml), makeProject());
  assert.deepEqual(result.problems, [
    `the YAML block doesn't parse: line ${yaml.length}: a plain value can't contain ": " (quote the value, or check the indentation)`,
    'evidence src/app/todo.store.ts:3: the quote "export class Wrong {" is not at that line (actual: "export class TodoStore {")',
  ]);
  assert.deepEqual(result.acIds, []);
  assert.equal(result.data, null);
});

test("checkPlan reports a reply with no yaml block", () => {
  const result = checkPlan("I could not finish the plan.", makeProject());
  assert.deepEqual(result.problems, [
    "the YAML block doesn't parse: no ```yaml block",
    "the plan has no `evidence` entries (source: \"path:line\", quote: '...') backing its claims",
  ]);
});

const ARCH_YAML = [
  "status: COMPLETED",
  "design: |",
  "  FilterService holds the filter signal and syncs it with the router.",
  "shared_contract:",
  "  types: |",
  "    export type TodoFilter = 'all' | 'active' | 'done';",
  "  services:",
  "    - {name: FilterService, members: ['filter()', 'setFilter(f: TodoFilter)']}",
  "angular_context: {version: '19.2.0'}",
  "evidence:",
  "  - source: src/app/todo.store.ts:3",
  "    quote: 'export class TodoStore {'",
  "tickets:",
  "  - id: T-1",
  "    title: Filter type and service",
  "    layer: logic",
  "    depends_on: []",
  "    covers: [AC-1]",
  "    implements: [TodoFilter, FilterService]",
  "    uses: []",
  "    modify_files: []",
  "    create_files:",
  "      - src/app/filter.service.ts",
  "      - src/app/filter.service.spec.ts",
  "    acceptance:",
  "      - \"filteredTodos() returns only active todos for 'active'\"",
  "  - id: T-2",
  "    title: Sync the filter with the URL",
  "    layer: logic",
  "    depends_on:",
  "    - T-1",
  "    covers:",
  "    - AC-2",
  "    modify_files: [src/app/app.routes.ts]",
  "    acceptance: ['?filter=done selects done on load']",
  "  - id: T-3",
  "    title: Filter bar component",
  "    layer: ui",
  "    depends_on: [T-1]",
  "    covers: [AC-1, AC-3]",
  "    uses: [FilterService]",
  "    create_files: [src/app/filter-bar/filter-bar.component.ts, src/app/filter-bar/filter-bar.component.spec.ts]",
  "    acceptance:",
  "      - Clicking Active shows only active todos",
  "  - {id: T-4, title: Show counts, layer: ui, depends_on: [T-2, T-3], covers: [AC-3],",
  "     modify_files: [src/app/todo-list/todo-list.component.html], acceptance: [counts update]}",
];

const ARCHITECTURE = message("The design follows the approved plan.", ARCH_YAML);

test("checkArchitecture passes a correct architecture and returns its tickets and files", () => {
  const result = checkArchitecture(ARCHITECTURE, makeProject(), ["AC-1", "AC-2", "AC-3"]);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(
    result.tickets.map((t) => [t.id, t.role, t.dependsOn]),
    [
      ["T-1", "typescript-developer", []],
      ["T-2", "typescript-developer", ["T-1"]],
      ["T-3", "ui-developer", ["T-1"]],
      ["T-4", "ui-developer", ["T-2", "T-3"]],
    ],
  );
  assert.deepEqual(result.tickets[2].testFiles, ["src/app/filter-bar/filter-bar.component.spec.ts"]);
  assert.deepEqual(result.files, {
    "typescript-developer": ["src/app/filter.service.ts", "src/app/filter.service.spec.ts", "src/app/app.routes.ts"],
    "ui-developer": [
      "src/app/filter-bar/filter-bar.component.ts",
      "src/app/filter-bar/filter-bar.component.spec.ts",
      "src/app/todo-list/todo-list.component.html",
    ],
  });
  assert.match(result.data.shared_contract.types, /TodoFilter/);
});

test("checkArchitecture reports ticket problems and uncovered acceptance criteria", () => {
  const yaml = ARCH_YAML.map((line) =>
    line
      .replace("modify_files: [src/app/app.routes.ts]", "modify_files: [src/app/app.routing.ts]")
      .replace("depends_on: [T-1]", "depends_on: [T-4]")
      .replace("src/app/todo-list/todo-list.component.html", "src/app/filter.service.ts"),
  );
  const { problems, tickets } = checkArchitecture(message("Architecture:", yaml), makeProject(), ["AC-1", "AC-2", "AC-3", "AC-4"]);
  assert.deepEqual(problems, [
    "T-2: modify_files lists src/app/app.routing.ts, which does not exist in the project",
    "T-4: modify_files lists src/app/filter.service.ts, which does not exist in the project",
    "dependency cycle: T-3 -> T-4 -> T-3",
    "AC-4 is not covered by any ticket",
  ]);
  assert.equal(tickets.length, 4);
});

test("checkArchitecture reports files owned by both layers", () => {
  const yaml = ARCH_YAML.map((line) => line.replace("src/app/filter-bar/filter-bar.component.ts", "src/app/filter.service.ts"));
  assert.deepEqual(checkArchitecture(message("Architecture:", yaml), makeProject(), ["AC-1", "AC-2", "AC-3"]).problems, [
    "src/app/filter.service.ts is in T-1 (logic) and T-3 (ui)",
  ]);
});

test("checkArchitecture reports a missing shared contract and an unparseable block", () => {
  const noContract = ARCH_YAML.filter((_, i) => i < 3 || i > 7);
  assert.deepEqual(checkArchitecture(message("Architecture:", noContract), makeProject(), ["AC-1", "AC-2", "AC-3"]).problems, [
    "the architecture has no `shared_contract` section",
  ]);

  const broken = [...ARCH_YAML.slice(0, 13), "  - id: T-1", "   title: misindented"];
  const result = checkArchitecture(message("Architecture:", broken), makeProject(), ["AC-1"]);
  assert.deepEqual(result.problems, ["the YAML block doesn't parse: line 15: unexpected indentation"]);
  assert.deepEqual(result.tickets, []);
  assert.deepEqual(result.files, { "typescript-developer": [], "ui-developer": [] });
  assert.equal(result.data, null);
});

// ARCH_YAML with a component: the filter bar, fed by FilterService through an existing App.
const withComponents = (tree) =>
  ARCH_YAML.flatMap((line) =>
    line === "  services:"
      ? [
          "  state:",
          "    - name: FilterService",
          "      members: [{signature: 'readonly filter: Signal<TodoFilter>'}]",
          "  components:",
          "    - name: FilterBar",
          "      file: src/app/filter-bar/filter-bar.component.ts",
          "      inputs: ['filter: InputSignal<TodoFilter>']",
          "      outputs: ['changed: OutputEmitterRef<TodoFilter>']",
          "      uses: [TodoFilter]",
          line,
        ]
      : line === "tickets:"
        ? [...tree, line]
        : [line.replace("uses: [FilterService]", "uses: [FilterService]\n    implements: [FilterBar]")],
  );
const TREE = [
  "component_tree:",
  "  - {name: TodoStoreHost, kind: smart, existing: true, file: src/app/todo.store.ts, injects: [FilterService, TodoStore], children: [{name: FilterBar}]}",
  "  - name: FilterBar",
  "    kind: presentational",
  "    parent: TodoStoreHost",
  "    data_in: [{input: filter, from: 'TodoStoreHost ← FilterService.filter'}]",
  "    events_out: [{output: changed, handled_by: 'TodoStoreHost → FilterService.setFilter(f)'}]",
];

test("checkArchitecture needs a component_tree when the contract has components, and returns its map", () => {
  const missing = checkArchitecture(message("Architecture:", withComponents([])), makeProject(), ["AC-1", "AC-2", "AC-3"]);
  assert.deepEqual(missing.problems, [
    "the architecture has components but no `component_tree` (one node per component: name, kind, parent, children, injects, data_in, events_out)",
  ]);
  assert.equal(missing.componentMap, null);
  assert.deepEqual(missing.presentational, []);

  // TodoStore is an existing class: its `class TodoStore` line is quoted in evidence.
  const result = checkArchitecture(message("Architecture:", withComponents(TREE)), makeProject(), ["AC-1", "AC-2", "AC-3"]);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.presentational, [{ name: "FilterBar", file: "src/app/filter-bar/filter-bar.component.ts" }]);
  assert.equal(
    result.componentMap.split("\n").slice(0, 5).join("\n"),
    [
      "COMPONENT MAP                                                         ticket",
      "TodoStoreHost  [smart · existing]  injects FilterService, TodoStore   src/app/todo.store.ts",
      "└─ FilterBar  [dumb]                                                  T-3",
      "     ↓ filter   ← TodoStoreHost ← FilterService.filter",
      "     ↑ changed  → TodoStoreHost → FilterService.setFilter(f)",
    ].join("\n"),
  );

  const injecting = TREE.map((line) => line.replace("kind: presentational", "kind: presentational\n    injects: [FilterService]"));
  assert.deepEqual(checkArchitecture(message("Architecture:", withComponents(injecting)), makeProject(), ["AC-1", "AC-2", "AC-3"]).problems, [
    "FilterBar is presentational, so it may not inject anything (injects: FilterService); only smart components inject state",
  ]);

  const unparsed = checkArchitecture(message("Architecture:", ["status: [broken"]), makeProject(), ["AC-1"]);
  assert.deepEqual([unparsed.componentMap, unparsed.presentational], [null, []]);
});

test("contractBlock, sectionText, squash and toProjectPath", () => {
  assert.equal(contractBlock(ARCHITECTURE).split("\n")[0], "status: COMPLETED");
  assert.equal(contractBlock("no fence"), "no fence");
  assert.match(sectionText(contractBlock(ARCHITECTURE), "design"), /FilterService holds/);
  assert.equal(sectionText("a: 1", "b"), null);
  assert.equal(squash("  a \n  b  "), "a b");
  const root = makeProject();
  assert.equal(toProjectPath(root, "./src/app/../app/x.ts"), "src/app/x.ts");
  assert.equal(toProjectPath(root, path.join(root, "src", "y.ts")), "src/y.ts");
});

test("editChange covers code, templates, styles and config files, and isCheckedFile only the first three", () => {
  const project = makeProject();
  for (const file of ["src/app/a.ts", "src/app/a.html", "src/styles.scss", "src/assets/config.json", "deploy/app.yml", ".env", ".env.local", "app.properties", "setup.ini", "netlify.toml", ".npmrc"]) {
    assert.deepEqual(editChange("Edit", { file_path: file, old_string: "a", new_string: "b" }), { file, before: "a", after: "b" }, file);
    assert.ok(isContentChecked(file), file);
  }
  for (const file of ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "README.md", "Dockerfile"]) {
    assert.equal(editChange("Edit", { file_path: file, old_string: "a", new_string: "b" }), null, file);
    assert.ok(!isContentChecked(file), file);
  }
  assert.ok(isCheckedFile("src/app/a.ts") && isCheckedFile("src/styles.css"));
  assert.ok(!isCheckedFile("src/assets/config.json") && !isCheckedFile(".env"), "config files get the secret checks only");
  assert.deepEqual(editChange("Write", { file_path: "package.json", content: "{}\n" }, project), {
    file: "package.json",
    before: readFileSync(path.join(project, "package.json"), "utf8"),
    after: "{}\n",
  });
});
