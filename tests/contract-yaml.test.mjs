// Tests for plugins/angular-kit/lib/contract-yaml.mjs. Run: bun run test
import assert from "node:assert/strict";
import { test } from "node:test";
import { contractYaml, parseYaml, YamlError } from "../plugins/angular-kit/lib/contract-yaml.mjs";

const yaml = (lines) => lines.join("\n");

function throwsAt(text, line, reason) {
  assert.throws(
    () => parseYaml(text),
    (error) => {
      assert.ok(error instanceof YamlError, `expected a YamlError, got ${error}`);
      assert.equal(error.line, line);
      if (reason) assert.match(error.message, reason);
      return true;
    },
  );
}

test("block mappings and sequences at any consistent indentation", () => {
  assert.deepEqual(parseYaml(yaml(["a: 1", "b:", "    c: x", "    d:", "      - p", "      - q"])), {
    a: 1,
    b: { c: "x", d: ["p", "q"] },
  });
  assert.deepEqual(parseYaml(yaml(["- a", "- b"])), ["a", "b"]);
  assert.deepEqual(parseYaml(yaml(["list:", "- a", "- b", "next: 1"])), { list: ["a", "b"], next: 1 });
});

test("list items holding mappings, nested lists and nested keys", () => {
  const text = yaml([
    "items:",
    "  - id: T-1",
    "    nested:",
    "      deep: true",
    "    list:",
    "    - x",
    "    - y",
    "  - id: T-2",
    "  -",
    "    late: value",
    "  - - inner1",
    "    - inner2",
  ]);
  assert.deepEqual(parseYaml(text), {
    items: [
      { id: "T-1", nested: { deep: true }, list: ["x", "y"] },
      { id: "T-2" },
      { late: "value" },
      ["inner1", "inner2"],
    ],
  });
});

test("flow sequences and mappings, nested and empty", () => {
  assert.deepEqual(parseYaml(`a: [a, "b", 'c', 1, true, null]`), { a: ["a", "b", "c", 1, true, null] });
  assert.deepEqual(parseYaml(`m: {k: v, k2: 'x', n: {deep: [1, {e: []}]}, empty:}`), {
    m: { k: "v", k2: "x", n: { deep: [1, { e: [] }] }, empty: null },
  });
  assert.deepEqual(parseYaml("a: []\nb: {}\nc: [ ]\nd: { }"), { a: [], b: {}, c: [], d: {} });
  assert.deepEqual(parseYaml(`j: {"x":1, "y": [2,3],}`), { j: { x: 1, y: [2, 3] } });
  assert.deepEqual(parseYaml("a: [one, two,\n  three]  # wrapped\nb: 2"), { a: ["one", "two", "three"], b: 2 });
  assert.deepEqual(parseYaml("a: [x, # first\n  y]"), { a: ["x", "y"] });
  assert.deepEqual(parseYaml("a: [plain words here, http://x.dev/a]"), { a: ["plain words here", "http://x.dev/a"] });
  assert.deepEqual(parseYaml("[1, 2]"), [1, 2]);
});

test("single-quoted and double-quoted scalars", () => {
  assert.deepEqual(parseYaml(`a: 'it''s'\nb: ''`), { a: "it's", b: "" });
  assert.deepEqual(parseYaml(String.raw`a: "say \"hi\" \\ done\nnext\ttab \u00e9 \x41"`), {
    a: 'say "hi" \\ done\nnext\ttab \u00e9 A',
  });
  assert.deepEqual(parseYaml(`'quoted key': 1\n"other key": 2`), { "quoted key": 1, "other key": 2 });
  assert.deepEqual(parseYaml(`a: "line one\n  line two\n\n  para"`), { a: "line one line two\npara" });
  assert.deepEqual(parseYaml(`a: "joined \\\n  here"`), { a: "joined here" });
  assert.deepEqual(parseYaml(`a: '"@angular/core": "^19.2.0",'`), { a: '"@angular/core": "^19.2.0",' });
});

test("quotes keep # and : as text", () => {
  assert.deepEqual(parseYaml(`a: 'x # not a comment: really' # a comment`), { a: "x # not a comment: really" });
  assert.deepEqual(parseYaml(`a: "key: value # still text"`), { a: "key: value # still text" });
  assert.deepEqual(parseYaml(`a: [ "b: c", 'd # e' ]  # end`), { a: ["b: c", "d # e"] });
  assert.deepEqual(parseYaml(`- "x: y"\n- {q: 'a: b', r: "#1"}`), ["x: y", { q: "a: b", r: "#1" }]);
});

test("plain scalars are strings unless they are booleans, null or numbers", () => {
  const text = yaml([
    "s: hello world",
    "t: true",
    "f: False",
    "n: null",
    "tilde: ~",
    "empty:",
    "int: 42",
    "neg: -7",
    "dec: 3.25",
    "exp: 1e3",
    "version: 19.2.0",
    "id: T-1",
    "url: http://example.com/a",
    "csharp: C# rules",
    "hash: a#b",
  ]);
  assert.deepEqual(parseYaml(text), {
    s: "hello world",
    t: true,
    f: false,
    n: null,
    tilde: null,
    empty: null,
    int: 42,
    neg: -7,
    dec: 3.25,
    exp: 1000,
    version: "19.2.0",
    id: "T-1",
    url: "http://example.com/a",
    csharp: "C# rules",
    hash: "a#b",
  });
});

test("plain scalars continue on deeper-indented lines", () => {
  assert.deepEqual(parseYaml("a: first\n  second\n\n  third\nb: 1"), { a: "first second\nthird", b: 1 });
  assert.deepEqual(parseYaml("- one\n  two\n- three"), ["one two", "three"]);
});

test("literal and folded block scalars with chomping", () => {
  const text = yaml([
    "lit: |",
    "  line 1",
    "    indented",
    "",
    "  line 3",
    "",
    "fold: >",
    "  one",
    "  two",
    "",
    "  para",
    "    kept",
    "  end",
    "strip: |-",
    "  no newline",
    "",
    "keep: |+",
    "  keep",
    "",
    "",
    "foldstrip: >-",
    "  a",
    "  b",
    "explicit: |2",
    "    two spaces kept",
    "empty: |",
    "after: 1",
  ]);
  assert.deepEqual(parseYaml(text), {
    lit: "line 1\n  indented\n\nline 3\n",
    fold: "one two\npara\n  kept\nend\n",
    strip: "no newline",
    keep: "keep\n\n\n",
    foldstrip: "a b",
    explicit: "  two spaces kept\n",
    empty: "",
    after: 1,
  });
  assert.deepEqual(parseYaml("- |\n  item text\n  # not a comment\n- next"), ["item text\n# not a comment\n", "next"]);
});

test("comments, blank lines and a leading document marker are skipped", () => {
  const text = yaml(["---", "# heading", "a: 1 # trailing", "", "   # indented comment", "b:", "  # inside", "  - x # item"]);
  assert.deepEqual(parseYaml(text), { a: 1, b: ["x"] });
  assert.equal(parseYaml(""), null);
  assert.equal(parseYaml("# only a comment\n"), null);
});

test("CRLF line endings", () => {
  assert.deepEqual(parseYaml("a: 1\r\nb:\r\n  - x\r\nc: |\r\n  t\r\n"), { a: 1, b: ["x"], c: "t\n" });
});

test("a __proto__ key is an own key", () => {
  const data = parseYaml("__proto__: x\nok: 1");
  assert.equal(Object.hasOwn(data, "__proto__"), true);
  assert.equal(Object.getPrototypeOf(data), Object.prototype);
});

test("errors carry 1-based line numbers", () => {
  throwsAt("a: 1\nb: c: d", 2, /": "/);
  throwsAt("a:\n  b: 1\n c: 2", 3, /indentation/);
  throwsAt("a:\n  - x\n  y: 1", 3, /indentation/);
  throwsAt("a:\n  b: 1\n  - x", 3, /list item where a `key:` was expected/);
  throwsAt("a: 1\na: 2", 2, /duplicate key "a"/);
  throwsAt("a: [1, 2\nb: 3", 2, /opened on line 1/);
  throwsAt("x: 1\na: [1, 2", 2, /unclosed \[/);
  throwsAt("x: 1\na: {k: v", 2, /unclosed \{/);
  throwsAt("x: 1\n\na: 'open\nmore", 3, /unclosed single quote/);
  throwsAt(String.raw`a: "bad \q"`, 1, /unknown escape/);
  throwsAt("a: &anchor x", 1, /anchors/);
  throwsAt("a: *alias", 1, /anchors/);
  throwsAt("a: !tag x", 1, /tags/);
  throwsAt("a: 1\n---\nb: 2", 2, /multiple documents/);
  throwsAt("a:\n\t- x", 2, /tabs/);
  throwsAt("a: - x", 1, /list/);
  throwsAt("a: [x] trailing", 1, /after the value/);
  throwsAt("a: [x,, y]", 1, /empty entry/);
  throwsAt("a: |x\n  t", 1, /block scalar header/);
  throwsAt("a: @x", 1, /quote it/);
  throwsAt("just text\nkey: value", 2, /": "/);
  throwsAt("- a\nkey: b", 2, /after the document/);
  throwsAt("a: 1\n  # c\n  b: 2", 3, /indentation/);
});

test("YamlError carries the reason and the line", () => {
  const error = new YamlError("bad thing", 7);
  assert.equal(error.line, 7);
  assert.equal(error.reason, "bad thing");
  assert.equal(error.message, "line 7: bad thing");
  assert.ok(error instanceof Error);
});

const PLAN = yaml([
  "status: VERIFIED_PLAN # DRAFT_PLAN while questions are open",
  "intent_confirmed_by_human: true",
  'summary_for_master: "Add a todo filter: all, active, done. Verified against the store."',
  "angular_context:",
  '  version: "19.2.0"',
  "  architecture: standalone",
  "  state_pattern: signals",
  "  styling: scss",
  "  test_runner: jasmine",
  "  ssr_enabled: false",
  "verification_brief:",
  "  understood_goal: >-",
  "    Users can filter the todo list",
  "    by status.",
  "  key_decisions:",
  '    - "Keep the filter in the URL: ?filter=active"',
  "    - Reuse TodoStore # existing signal store",
  "  pending_questions: []",
  "evidence:",
  '  - claim: "the project uses Angular 19.2"',
  '    source: "package.json:14"',
  "    quote: '\"@angular/core\": \"^19.2.0\",'",
  "  - {claim: store exists, source: 'src/app/todo.store.ts:3', quote: 'export class TodoStore {'}",
  "acceptance_criteria:",
  "  - id: AC-1",
  "    description: The list shows only active todos when the Active filter is chosen.",
  "    verify: unit test",
  "  - id: AC-2",
  '    description: "The filter survives a reload (it is in the URL: ?filter=...)"',
  "    verify: browser",
  "  - {id: AC-3, description: 'Counts update as todos change', verify: both}",
]);

test("parses a realistic plan contract", () => {
  const data = parseYaml(PLAN);
  assert.equal(data.status, "VERIFIED_PLAN");
  assert.equal(data.intent_confirmed_by_human, true);
  assert.equal(data.summary_for_master, "Add a todo filter: all, active, done. Verified against the store.");
  assert.deepEqual(data.angular_context, {
    version: "19.2.0",
    architecture: "standalone",
    state_pattern: "signals",
    styling: "scss",
    test_runner: "jasmine",
    ssr_enabled: false,
  });
  assert.deepEqual(data.verification_brief, {
    understood_goal: "Users can filter the todo list by status.",
    key_decisions: ["Keep the filter in the URL: ?filter=active", "Reuse TodoStore"],
    pending_questions: [],
  });
  assert.deepEqual(data.evidence, [
    { claim: "the project uses Angular 19.2", source: "package.json:14", quote: '"@angular/core": "^19.2.0",' },
    { claim: "store exists", source: "src/app/todo.store.ts:3", quote: "export class TodoStore {" },
  ]);
  assert.deepEqual(data.acceptance_criteria, [
    { id: "AC-1", description: "The list shows only active todos when the Active filter is chosen.", verify: "unit test" },
    { id: "AC-2", description: "The filter survives a reload (it is in the URL: ?filter=...)", verify: "browser" },
    { id: "AC-3", description: "Counts update as todos change", verify: "both" },
  ]);
});

const ARCHITECTURE = yaml([
  "status: COMPLETED",
  "design: |",
  "  A FilterService holds the filter signal and syncs it with the router.",
  "  TodoListComponent reads filteredTodos().",
  "shared_contract:",
  "  types: |",
  "    export type TodoFilter = 'all' | 'active' | 'done';",
  "    export interface FilterState { filter: TodoFilter; }",
  "  services:",
  "    - name: FilterService",
  "      file: src/app/filter.service.ts",
  "      members: [filter(), 'setFilter(f: TodoFilter)', \"filteredTodos()\"]",
  "evidence:",
  "  - {source: 'src/app/todo.store.ts:3', quote: 'export class TodoStore {'}",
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
  "      - filteredTodos() returns only active todos for 'active'",
  "  - id: T-2",
  "    title: Sync the filter with the URL",
  "    layer: logic",
  "    depends_on:",
  "    - T-1",
  "    covers:",
  "    - AC-2",
  "    modify_files: [src/app/app.routes.ts]",
  "    create_files: []",
  "    acceptance: ['?filter=done selects done: on load']",
  "  - id: T-3",
  "    title: Filter bar component",
  "    layer: ui",
  "    depends_on: [T-1]",
  "    covers: [AC-1, AC-3]",
  "    uses: [FilterService]",
  "    create_files: [src/app/filter-bar/filter-bar.component.ts, src/app/filter-bar/filter-bar.component.html]",
  "    acceptance:",
  "      - >-",
  "        Clicking Active shows",
  "        only active todos",
  "  - {id: T-4, title: Show counts, layer: ui, depends_on: [T-2, T-3], covers: [AC-3],",
  "     modify_files: [src/app/todo-list/todo-list.component.html], acceptance: [counts update]}",
]);

test("parses a realistic architecture with four tickets in block and flow style", () => {
  const data = parseYaml(ARCHITECTURE);
  assert.match(data.design, /^A FilterService holds the filter signal and syncs it with the router\.\nTodoListComponent/);
  assert.equal(data.shared_contract.types.split("\n")[0], "export type TodoFilter = 'all' | 'active' | 'done';");
  assert.deepEqual(data.shared_contract.services[0].members, ["filter()", "setFilter(f: TodoFilter)", "filteredTodos()"]);
  assert.deepEqual(
    data.tickets.map((t) => t.id),
    ["T-1", "T-2", "T-3", "T-4"],
  );
  assert.deepEqual(data.tickets[0].create_files, ["src/app/filter.service.ts", "src/app/filter.service.spec.ts"]);
  assert.deepEqual(data.tickets[0].modify_files, []);
  assert.deepEqual(data.tickets[1].depends_on, ["T-1"]);
  assert.deepEqual(data.tickets[1].covers, ["AC-2"]);
  assert.deepEqual(data.tickets[1].acceptance, ["?filter=done selects done: on load"]);
  assert.deepEqual(data.tickets[2].acceptance, ["Clicking Active shows only active todos"]);
  assert.deepEqual(data.tickets[3], {
    id: "T-4",
    title: "Show counts",
    layer: "ui",
    depends_on: ["T-2", "T-3"],
    covers: ["AC-3"],
    modify_files: ["src/app/todo-list/todo-list.component.html"],
    acceptance: ["counts update"],
  });
});

test("contractYaml parses the last yaml fence of a message", () => {
  const message = [
    "Here is an example:",
    "```yaml",
    "old: 1",
    "```",
    "And the contract:",
    "",
    "```yml",
    "status: COMPLETED",
    "notes: 'has ``` inside a quote'",
    "```",
    "",
  ].join("\n");
  assert.deepEqual(contractYaml(message), { data: { status: "COMPLETED", notes: "has ``` inside a quote" }, error: null });
});

test("contractYaml reports parse errors with the line inside the fence", () => {
  assert.deepEqual(contractYaml("Prose\n\n```yaml\na: 1\nb: c: d\n```\n"), {
    data: null,
    error: 'line 2: a plain value can\'t contain ": " (quote the value, or check the indentation)',
  });
  assert.deepEqual(contractYaml("no contract here"), { data: null, error: "no ```yaml block" });
  assert.deepEqual(contractYaml("```yaml\n```"), { data: null, error: "line 1: the block is empty" });
  assert.equal(contractYaml("```yaml\n- a\n```").error, "line 1: the block must be a mapping of keys to values");
});
