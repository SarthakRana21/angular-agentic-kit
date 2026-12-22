// Tests for plugins/angular-kit/lib/component-tree.mjs: the component_tree checks, the
// rendered component map, the presentational components' ui tickets and the
// presentational-injection check of the built code (nothing injected at all).
// Run: node --test tests/component-tree.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkComponentTree, presentationalInjections, presentationalOwnership } from "../plugins/angular-kit/lib/component-tree.mjs";

function makeProject(files = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "angular-kit-tree-"));
  for (const [file, text] of Object.entries({ "src/app/app.ts": "export class App {}\n", ...files })) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}
const ROOT = makeProject();

// The approved example: a task manager.
const component = (name, inputs = [], outputs = [], uses = []) => ({
  name,
  file: `src/app/tasks/${name.replace(/(?<=.)([A-Z])/g, "-$1").toLowerCase()}.ts`,
  selector: `app-${name.toLowerCase()}`,
  inputs,
  outputs,
  uses,
});
const architecture = () => ({
  evidence: [{ claim: "the root component", source: "src/app/app.ts:1", quote: "export class App {}" }],
  shared_contract: {
    models: [{ name: "Task", file: "src/app/models/task.ts", definition: "export interface Task { readonly id: string }" }],
    state: [
      {
        name: "TaskStore",
        file: "src/app/tasks/task-store.ts",
        provided_in: "root",
        members: [{ signature: "readonly visibleTasks: Signal<readonly Task[]>" }, { signature: "readonly filter: Signal<TaskFilter>" }],
      },
    ],
    functions: [
      { signature: "TaskStore.add(title: string): void" },
      { signature: "TaskStore.toggle(id: string): void" },
      { signature: "TaskStore.remove(id: string): void" },
      { signature: "TaskStore.setFilter(filter: TaskFilter): void" },
      { signature: "formatDue(due: Date): string" },
    ],
    components: [
      component("TaskPage", [], [], ["TaskStore.visibleTasks", "TaskStore.filter", "TaskStore.add()", "TaskStore.toggle()", "TaskStore.remove()", "TaskStore.setFilter()"]),
      component("TaskForm", [], ["added: OutputEmitterRef<string>"]),
      component("TaskFilter", ["filter: InputSignal<TaskFilter>"], ["filterChange: OutputEmitterRef<TaskFilter>"], ["TaskFilter"]),
      component("TaskList", ["tasks: InputSignal<readonly Task[]>"], ["toggled: OutputEmitterRef<string>", "removed: OutputEmitterRef<string>"], ["Task"]),
      component("TaskItem", ["task: InputSignal<Task>"], ["toggled: OutputEmitterRef<string>", "removed: OutputEmitterRef<string>"], ["Task"]),
    ],
  },
  component_tree: [
    { name: "App", kind: "smart", existing: true, file: "src/app/app.ts", children: [{ name: "TaskPage", via: "route /tasks" }] },
    {
      name: "TaskPage",
      kind: "smart",
      parent: "App",
      injects: ["TaskStore"],
      children: [{ name: "TaskForm" }, { name: "TaskFilter" }, { name: "TaskList" }],
    },
    { name: "TaskForm", kind: "presentational", parent: "TaskPage", events_out: [{ output: "added", handled_by: "TaskPage → TaskStore.add(title)" }] },
    {
      name: "TaskFilter",
      kind: "presentational",
      parent: "TaskPage",
      data_in: [{ input: "filter", from: "TaskPage ← TaskStore.filter" }],
      events_out: [{ output: "filterChange", handled_by: "TaskPage → TaskStore.setFilter(filter)" }],
    },
    {
      name: "TaskList",
      kind: "presentational",
      parent: "TaskPage",
      children: [{ name: "TaskItem", repeat: "@for task of tasks()" }],
      data_in: [{ input: "tasks", from: "TaskPage ← TaskStore.visibleTasks" }],
      events_out: [
        { output: "toggled", handled_by: "TaskPage → TaskStore.toggle(id)" },
        { output: "removed", handled_by: "TaskPage → TaskStore.remove(id)" },
      ],
    },
    {
      name: "TaskItem",
      kind: "presentational",
      parent: "TaskList",
      data_in: [{ input: "task", from: "TaskList ← @for over tasks()" }],
      events_out: [
        { output: "toggled", handled_by: "TaskList re-emits toggled" },
        { output: "removed", handled_by: "TaskList re-emits removed" },
      ],
    },
  ],
  tickets: [
    { id: "T-1", implements: ["Task", "TaskStore"] },
    { id: "T-2", implements: ["TaskList", "TaskItem"] },
    { id: "T-3", implements: ["TaskForm", "TaskFilter"] },
    { id: "T-4", implements: ["TaskPage"] },
  ],
});

const node = (arch, name) => arch.component_tree.find((n) => n.name === name);
const contract = (arch, name) => arch.shared_contract.components.find((c) => c.name === name);
const problemsOf = (arch, root = ROOT) => checkComponentTree(arch, root).problems;

const EXAMPLE_MAP = [
  "COMPONENT MAP                                              ticket",
  "App  [smart · existing]                                    src/app/app.ts",
  "└─ route /tasks",
  "   └─ TaskPage  [SMART]  injects TaskStore                 T-4",
  "      ├─ TaskForm  [dumb]                                  T-3",
  "      │    ↑ added  → TaskPage → TaskStore.add(title)",
  "      ├─ TaskFilter  [dumb]                                T-3",
  "      │    ↓ filter        ← TaskPage ← TaskStore.filter",
  "      │    ↑ filterChange  → TaskPage → TaskStore.setFilter(filter)",
  "      └─ TaskList  [dumb]                                  T-2",
  "         │ ↓ tasks    ← TaskPage ← TaskStore.visibleTasks",
  "         │ ↑ toggled  → TaskPage → TaskStore.toggle(id)",
  "         │ ↑ removed  → TaskPage → TaskStore.remove(id)",
  "         └─ TaskItem  [dumb]  × n (@for task of tasks())   T-2",
  "              ↓ task     ← TaskList ← @for over tasks()",
  "              ↑ toggled  → TaskList re-emits toggled",
  "              ↑ removed  → TaskList re-emits removed",
  "DATA FLOW",
  "  down:  TaskStore ─signals─▶ TaskPage ─inputs─▶ TaskFilter",
  "         TaskStore ─signals─▶ TaskPage ─inputs─▶ TaskList ─inputs─▶ TaskItem",
  "  up:    TaskForm ─outputs─▶ TaskPage ─calls─▶ TaskStore",
  "         TaskFilter ─outputs─▶ TaskPage ─calls─▶ TaskStore",
  "         TaskItem ─outputs─▶ TaskList ─outputs─▶ TaskPage ─calls─▶ TaskStore",
  "CHECKS  5 components in tree · 1 smart, 4 dumb (+1 existing) · every input fed · every output handled · no dumb component injects a service · no cycles",
].join("\n");

test("a valid tree passes, renders the map exactly and lists the presentational components", () => {
  const result = checkComponentTree(architecture(), ROOT);
  assert.deepEqual(result.problems, []);
  assert.equal(result.map, EXAMPLE_MAP);
  assert.deepEqual(result.presentational, [
    { name: "TaskForm", file: "src/app/tasks/task-form.ts" },
    { name: "TaskFilter", file: "src/app/tasks/task-filter.ts" },
    { name: "TaskList", file: "src/app/tasks/task-list.ts" },
    { name: "TaskItem", file: "src/app/tasks/task-item.ts" },
  ]);
});

test("no components needs no tree; components need one; a tree must be a list", () => {
  const plain = { shared_contract: { state: [{ name: "S" }] } };
  assert.deepEqual(checkComponentTree(plain, ROOT), { problems: [], map: null, presentational: [] });

  const arch = architecture();
  delete arch.component_tree;
  assert.deepEqual(problemsOf(arch), [
    "the architecture has components but no `component_tree` (one node per component: name, kind, parent, children, injects, data_in, events_out)",
  ]);
  arch.component_tree = [];
  assert.equal(problemsOf(arch).length, 1);
  arch.component_tree = { name: "TaskPage" };
  assert.deepEqual(problemsOf(arch), ["`component_tree` must be a list of nodes (name, kind, parent, children, injects, data_in, events_out)"]);
});

test("every contract component is in the tree, and every other node is an existing one with its file", () => {
  const arch = architecture();
  arch.component_tree = arch.component_tree.filter((n) => n.name !== "TaskForm");
  node(arch, "TaskPage").children = node(arch, "TaskPage").children.filter((c) => c.name !== "TaskForm");
  arch.component_tree.push({ name: "Footer", kind: "presentational", parent: "App" });
  node(arch, "App").children.push({ name: "Footer" });
  assert.deepEqual(problemsOf(arch), [
    "TaskForm is in shared_contract.components but not in component_tree",
    "Footer is in component_tree but not in shared_contract.components; if it is already in the project, mark it `existing: true` with its file",
  ]);

  const existing = architecture();
  node(existing, "TaskList").existing = true;
  delete node(existing, "App").file;
  existing.component_tree.push({ name: "Header", kind: "presentational", existing: true, file: "src/app/header.ts", parent: "App" });
  node(existing, "App").children.push({ name: "Header" });
  node(existing, "TaskItem").file = "src/app/task-item.ts";
  assert.deepEqual(problemsOf(existing), [
    "App is marked existing, so it needs `file`",
    "TaskList is marked existing, but it is in shared_contract.components; drop `existing`",
    "TaskItem: file src/app/task-item.ts differs from its shared_contract file src/app/tasks/task-item.ts",
    "Header: file src/app/header.ts does not exist in the project",
  ]);
});

test("kinds must be smart or presentational, and names unique", () => {
  const arch = architecture();
  node(arch, "TaskForm").kind = "container";
  arch.component_tree.push({ ...node(arch, "TaskItem") }, "TaskList", { kind: "smart" });
  assert.deepEqual(problemsOf(arch), [
    'TaskForm: kind must be "smart" or "presentational" (got "container")',
    "component_tree lists TaskItem more than once",
    "component_tree entry 8 is not a mapping with name, kind, parent and children",
    "component_tree entry 9 has no name",
  ]);
});

test("malformed components, injects and parents are refused, not dropped", () => {
  const strings = architecture();
  strings.shared_contract.components = ["TaskPage", { class: "TaskForm", file: "src/app/tasks/task-form.ts" }, ...strings.shared_contract.components, contract(strings, "TaskList")];
  delete strings.component_tree;
  assert.deepEqual(problemsOf(strings), [
    'shared_contract.components entry 1 must be a mapping with name, file, inputs, outputs and uses (got "TaskPage")',
    "shared_contract.components entry 2 has no name (it has `class`: write the component's class name under `name`)",
    "shared_contract.components lists TaskList more than once",
    "the architecture has components but no `component_tree` (one node per component: name, kind, parent, children, injects, data_in, events_out)",
  ]);

  const mapped = architecture();
  mapped.shared_contract.components = { TaskPage: { file: "src/app/tasks/task-page.ts" } };
  delete mapped.component_tree;
  assert.deepEqual(problemsOf(mapped), [
    'shared_contract.components must be a list of components, each a mapping with name, file, inputs, outputs and uses (got {"TaskPage":{"file":"src/app/tasks/task-page.ts"}})',
  ]);

  const shapes = architecture();
  node(shapes, "TaskPage").injects = { TaskStore: true };
  node(shapes, "TaskList").injects = "TaskStore";
  node(shapes, "TaskForm").parent = { name: "TaskPage" };
  node(shapes, "TaskFilter").parent = ["TaskPage", { name: "X" }];
  node(shapes, "TaskItem").children = { name: "Badge" };
  node(shapes, "TaskItem").data_in = { input: "task", from: "TaskList" };
  contract(shapes, "TaskItem").file = "";
  const problems = problemsOf(shapes);
  for (const expected of [
    'TaskPage: injects must be a list of names, such as [TaskStore] (got {"TaskStore":true})',
    'TaskList: injects must be a list of names, such as [TaskStore] (got "TaskStore")',
    'TaskForm: parent must be a name or a list of names, such as TaskPage (got {"name":"TaskPage"})',
    'TaskFilter: parent entry 2 must be a name, such as TaskPage (got {"name":"X"})',
    'TaskItem: children must be a list (got {"name":"Badge"})',
    'TaskItem: data_in must be a list (got {"input":"task","from":"TaskList"})',
    "TaskItem is presentational, so its shared_contract entry needs `file`: the final checks read that file for injections",
  ]) {
    assert.ok(problems.includes(expected), `${expected}\n in:\n${problems.join("\n")}`);
  }
});

test("parent and child links must agree both ways, and point at nodes in the tree", () => {
  const arch = architecture();
  node(arch, "TaskForm").parent = "TaskList"; // TaskList doesn't list it; TaskPage still does
  node(arch, "TaskFilter").parent = "Sidebar";
  node(arch, "TaskList").children.push({ name: "TaskBadge" });
  assert.deepEqual(problemsOf(arch), [
    "TaskPage lists TaskForm as a child, but TaskForm's parent is TaskList; set TaskForm's parent to TaskPage",
    "TaskPage lists TaskFilter as a child, but TaskFilter's parent is Sidebar; set TaskFilter's parent to TaskPage",
    "TaskForm names TaskList as its parent, but TaskList's children don't list TaskForm",
    "TaskFilter: parent Sidebar is not in component_tree",
    "TaskList: child TaskBadge is not in component_tree",
  ]);

  const orphan = architecture();
  delete node(orphan, "TaskItem").parent;
  node(orphan, "TaskPage").children.push({ name: "TaskForm" });
  assert.deepEqual(problemsOf(orphan), [
    "TaskPage lists the child TaskForm more than once",
    "TaskList lists TaskItem as a child, but TaskItem's parent is not set; set TaskItem's parent to TaskList",
  ]);
});

test("cycles are reported once", () => {
  const arch = architecture();
  node(arch, "TaskItem").children = [{ name: "TaskList" }];
  node(arch, "TaskList").parent = ["TaskPage", "TaskItem"];
  assert.deepEqual(problemsOf(arch), ["component_tree cycle: TaskList -> TaskItem -> TaskList"]);
});

test("a component used in two places lists both parents, and the map shows it once", () => {
  const arch = architecture();
  arch.shared_contract.components.push(component("DueBadge", ["due: InputSignal<Date>"], [], ["formatDue()"]));
  arch.shared_contract.components.at(-1).uses = [];
  arch.component_tree.push({
    name: "DueBadge",
    kind: "presentational",
    parent: ["TaskItem", "TaskForm"],
    data_in: [{ input: "due", from: "parent ← task.due" }],
  });
  node(arch, "TaskItem").children = [{ name: "DueBadge" }];
  node(arch, "TaskForm").children = [{ name: "DueBadge" }];
  arch.tickets[1].implements.push("DueBadge");
  const { problems, map } = checkComponentTree(arch, ROOT);
  assert.deepEqual(problems, []);
  const lines = map.split("\n");
  assert.equal(lines.filter((l) => l.includes("DueBadge  [dumb]")).length, 1, map);
  // Shown in full under TaskForm, which comes first in the tree, and named under TaskItem.
  assert.ok(lines.some((l) => /^ {6}│ {2}└─ DueBadge {2}\[dumb\] +T-2$/.test(l)), map);
  assert.ok(lines.includes("            └─ DueBadge  (shown above)"), map);
});

test("only smart components inject, and only contract state or cited existing classes", () => {
  const arch = architecture();
  node(arch, "TaskList").injects = ["TaskStore"];
  node(arch, "TaskPage").injects = ["TaskStore", "HttpClient", "App"];
  assert.deepEqual(problemsOf(arch), [
    "TaskPage injects HttpClient, which is neither a shared_contract.state item nor an existing class cited in evidence (quote its `class HttpClient` line)",
    "TaskList is presentational, so it may not inject anything (injects: TaskStore); only smart components inject state",
  ]);
});

test("a presentational component's contract uses no state or injection helper, but may use standalone functions; a smart one injects the state it uses", () => {
  const arch = architecture();
  arch.shared_contract.functions.push({ signature: "injectTasks(): TaskStore" });
  contract(arch, "TaskList").uses = ["Task", "TaskStore.visibleTasks", "formatDue()", "injectTasks()"];
  node(arch, "TaskPage").injects = [];
  assert.deepEqual(problemsOf(arch), [
    "TaskPage's contract uses names TaskStore.visibleTasks, so its component_tree node must list TaskStore under injects",
    "TaskPage's contract uses names TaskStore.filter, so its component_tree node must list TaskStore under injects",
    "TaskPage's contract uses names TaskStore.add(), so its component_tree node must list TaskStore under injects",
    "TaskPage's contract uses names TaskStore.toggle(), so its component_tree node must list TaskStore under injects",
    "TaskPage's contract uses names TaskStore.remove(), so its component_tree node must list TaskStore under injects",
    "TaskPage's contract uses names TaskStore.setFilter(), so its component_tree node must list TaskStore under injects",
    "TaskList is presentational, but its contract uses names TaskStore.visibleTasks; a presentational component gets data only through input() and reports only through output()",
    "TaskList is presentational, but its contract uses names injectTasks(); a presentational component gets data only through input() and reports only through output()",
  ]);
  const pure = architecture();
  contract(pure, "TaskItem").uses = ["Task", "formatDue()"];
  assert.deepEqual(problemsOf(pure), [], "a standalone pure function is no injection");
});

test("every input has a data_in entry with a source, every output an events_out entry with a handler, and nothing else", () => {
  const arch = architecture();
  node(arch, "TaskList").data_in = [{ input: "tasks", from: "" }, { input: "loading", from: "TaskPage ← TaskStore.status" }];
  node(arch, "TaskList").events_out = [{ output: "toggled", handled_by: " " }, { output: "toggled", handled_by: "TaskPage" }];
  delete node(arch, "TaskItem").data_in;
  node(arch, "TaskForm").events_out = ["added"];
  assert.deepEqual(problemsOf(arch), [
    "TaskForm: events_out has an entry that isn't a mapping with output and handled_by: \"added\"",
    "TaskForm: output `added` has no events_out entry saying who handles it",
    "TaskList: data_in for `tasks` has no `from`",
    "TaskList: data_in names `loading`, which is not an input in its shared_contract entry",
    "TaskList: events_out for `toggled` has no `handled_by`",
    "TaskList: events_out lists `toggled` more than once",
    "TaskList: output `removed` has no events_out entry saying who handles it",
    "TaskItem: input `task` has no data_in entry saying where its value comes from",
  ]);
});

test("presentationalInjections finds inject() calls and constructor parameters, with file:line", () => {
  const root = makeProject({
    "src/app/tasks/task-list.ts": [
      "import { Component, inject, input } from '@angular/core';",
      "import { TaskStore } from './task-store';",
      "@Component({ selector: 'app-task-list', template: 'inject(Nothing)' })",
      "export class TaskList {",
      "  // private readonly old = inject(OldStore);",
      "  private readonly store = inject(TaskStore);",
      "  readonly tasks = input.required<readonly Task[]>();",
      "  constructor(",
      "    private readonly http: HttpClient,",
      "    @Inject(TOKEN) private readonly token: Map<string, number>,",
      "  ) {}",
      "}",
    ].join("\n"),
    "src/app/tasks/task-item.ts": [
      "export class TaskItem {",
      "  readonly task = input.required<Task>();",
      "  readonly toggled = output<string>();",
      "  constructor() {}",
      "}",
    ].join("\n"),
  });
  const presentational = [
    { name: "TaskList", file: "src/app/tasks/task-list.ts" },
    { name: "TaskItem", file: "src/app/tasks/task-item.ts" },
  ];
  assert.deepEqual(presentationalInjections(root, presentational), [
    `src/app/tasks/task-list.ts:6: TaskList is presentational in the approved component tree, but it injects TaskStore (\`inject(TaskStore)\`)${TAIL}`,
    `src/app/tasks/task-list.ts:9: TaskList is presentational in the approved component tree, but it has the constructor parameter \`private readonly http: HttpClient\` (constructor injection)${TAIL}`,
    `src/app/tasks/task-list.ts:10: TaskList is presentational in the approved component tree, but it has the constructor parameter \`@Inject(TOKEN) private readonly token: Map<string, number>\` (constructor injection)${TAIL}`,
  ]);
  assert.deepEqual(presentationalInjections(root, presentational.slice(1)), [], "inputs and outputs only: nothing found");
  assert.deepEqual(presentationalInjections(root, []), []);
});

const TAIL = "; take the data through input() and report events through output(), and let its smart parent inject the state";
const UI_TICKETS = [{ id: "T-2", layer: "ui", files: ["src/app/tasks/task-list.ts", "src/app/tasks/task-item.ts", "src/app/tasks/task-form.ts"] }];
const found = (root, name, file, tickets = null) => presentationalInjections(root, [{ name, file }], tickets);

test("a presentational component's file must exist and belong to a ui ticket; a missing one is refused, not skipped", () => {
  const root = makeProject({ "src/app/tasks/task-item.ts": "export class TaskItem {}\n", "src/app/tasks/task-store.ts": "export class TaskStore {}\n" });
  assert.deepEqual(found(root, "TaskForm", "src/app/tasks/task-form.ts", UI_TICKETS), [
    `src/app/tasks/task-form.ts: TaskForm is presentational in the approved component tree, but src/app/tasks/task-form.ts does not exist or can't be read; its ui ticket builds it there${TAIL}`,
  ]);
  assert.deepEqual(found(root, "TaskStore", "src/app/tasks/task-store.ts", [{ id: "T-1", layer: "logic", files: ["src/app/tasks/task-store.ts"] }, ...UI_TICKETS]), [
    `src/app/tasks/task-store.ts: TaskStore is presentational in the approved component tree, but src/app/tasks/task-store.ts is in no ui ticket of the approved architecture, so the hook can't hold it to the tree${TAIL}`,
  ]);
  assert.deepEqual(found(root, "TaskItem", "", UI_TICKETS), [
    `TaskItem is presentational in the approved component tree, but the approved architecture gives it no file, so the hook can't check it${TAIL}`,
  ]);
  assert.deepEqual(found(root, "TaskItem", "./src/app/tasks/task-item.ts", UI_TICKETS), [], "the path is compared project-relative");
  assert.deepEqual(found(root, "TaskItem", "src/app", UI_TICKETS.map((t) => ({ ...t, files: ["src/app"] }))).length, 1, "a folder is no file");

  assert.deepEqual(presentationalOwnership(root, [{ name: "TaskForm", file: "src/app/tasks/task-form.ts" }, { name: "TaskItem", file: "src/app/tasks/task-item.ts" }], UI_TICKETS), []);
  assert.deepEqual(presentationalOwnership(root, [{ name: "TaskItem", file: "src/app/tasks/task-item.ts" }, { name: "Bare", file: "" }], [{ id: "T-1", layer: "logic", files: ["src/app/tasks/task-item.ts"] }]), [
    "TaskItem is presentational, but its file src/app/tasks/task-item.ts is in no ui ticket's create_files or modify_files; list it in the ui ticket that builds it",
    "Bare is presentational, but its shared_contract entry has no file",
  ]);
});

test("inject imported under another name, through a namespace, with nested type arguments, and inject*() helpers are injections", () => {
  const root = makeProject({
    "src/app/tasks/task-list.ts": [
      "import { Component, inject as di, ElementRef } from '@angular/core';",
      "import * as core from '@angular/core';",
      "import { injectTasks } from './inject-tasks';",
      "@Component({ selector: 'app-task-list', template: '' })",
      "export class TaskList {",
      "  private readonly el = di(ElementRef);",
      "  private readonly map = inject<Map<string, Array<Task>>>(TASK_MAP);",
      "  private readonly cdr = core.inject(ChangeDetectorRef);",
      "  private readonly tasks = injectTasks();",
      "  private readonly typed = injectTasks<Task>();",
      "  injectNothing(): void {}",
      "  readonly label = formatDue(new Date());",
      "}",
      "function injectLocal() { return 1; }",
    ].join("\n"),
  });
  assert.deepEqual(found(root, "TaskList", "src/app/tasks/task-list.ts"), [
    `src/app/tasks/task-list.ts:6: TaskList is presentational in the approved component tree, but it injects ElementRef (\`di(ElementRef)\`)${TAIL}`,
    `src/app/tasks/task-list.ts:7: TaskList is presentational in the approved component tree, but it injects TASK_MAP (\`inject(TASK_MAP)\`)${TAIL}`,
    `src/app/tasks/task-list.ts:8: TaskList is presentational in the approved component tree, but it injects ChangeDetectorRef (\`core.inject(ChangeDetectorRef)\`)${TAIL}`,
    `src/app/tasks/task-list.ts:9: TaskList is presentational in the approved component tree, but it calls the injection helper \`injectTasks()\`${TAIL}`,
    `src/app/tasks/task-list.ts:10: TaskList is presentational in the approved component tree, but it calls the injection helper \`injectTasks()\`${TAIL}`,
  ]);
});

test("Angular's own tokens count, only the component class's constructor is checked, and pure functions pass", () => {
  const root = makeProject({
    "src/app/tasks/task-item.ts": [
      "import { Component, input } from '@angular/core';",
      "export class Point {",
      "  constructor(readonly x: number, readonly y: number) {}",
      "}",
      "export function formatDue(due: Date): string { return due.toISOString(); }",
      "@Component({ selector: 'app-task-item', template: '' })",
      "export class TaskItemComponent {",
      "  readonly task = input.required<Task>();",
      "  readonly origin = new Point(0, 0);",
      "  readonly due = formatDue(new Date());",
      "  constructor(private readonly renderer: Renderer2, destroyRef: DestroyRef) {",
      "    const inner = class { constructor(private readonly http: HttpClient) {} };",
      "  }",
      "}",
    ].join("\n"),
  });
  assert.deepEqual(found(root, "TaskItem", "src/app/tasks/task-item.ts"), [
    `src/app/tasks/task-item.ts:11: TaskItem is presentational in the approved component tree, but it has the constructor parameter \`private readonly renderer: Renderer2\` (constructor injection)${TAIL}`,
    `src/app/tasks/task-item.ts:11: TaskItem is presentational in the approved component tree, but it has the constructor parameter \`destroyRef: DestroyRef\` (constructor injection)${TAIL}`,
  ], "the @Component class, found without the name; Point's and the nested class's constructors aren't the component's");
  const noClass = makeProject({ "src/app/tasks/task-item.ts": "export const x = 1;\n" });
  assert.deepEqual(found(noClass, "TaskItem", "src/app/tasks/task-item.ts"), [
    `src/app/tasks/task-item.ts: TaskItem is presentational in the approved component tree, but src/app/tasks/task-item.ts has no class TaskItem and no @Component class, so the hook can't check its constructor${TAIL}`,
  ]);
});

test("a base class that injects counts, followed through relative imports and the same file, with a cycle guard", () => {
  const root = makeProject({
    "src/app/tasks/task-list.ts": [
      "import { Component } from '@angular/core';",
      "import { ListBase } from './list-base';",
      "@Component({ selector: 'app-task-list', template: '' })",
      "export class TaskList extends ListBase<Task> {}",
    ].join("\n"),
    "src/app/tasks/list-base.ts": [
      "import { inject as di } from '@angular/core';",
      "import Root from '../shared/root.js';",
      "export const helper = inject(Unrelated);",
      "export abstract class ListBase<T> extends Root {",
      "  protected readonly store = di(TaskStore);",
      "}",
    ].join("\n"),
    "src/app/shared/root.ts": [
      "import { Cycle } from './cycle';",
      "export default class Root extends Cycle {",
      "  constructor(protected readonly zone: NgZone) {}",
      "}",
    ].join("\n"),
    "src/app/shared/cycle.ts": ["import Root from './root';", "export class Cycle extends Root {}"].join("\n"),
    "src/app/tasks/task-item.ts": [
      "import { Base } from '@acme/ui';",
      "class Local { constructor(private readonly http: HttpClient) {} }",
      "export class TaskItem extends Local {}",
      "export class TaskForm extends Base {}",
    ].join("\n"),
  });
  assert.deepEqual(found(root, "TaskList", "src/app/tasks/task-list.ts"), [
    `src/app/tasks/list-base.ts:5: TaskList is presentational in the approved component tree, but its base class ListBase injects TaskStore (\`di(TaskStore)\`)${TAIL}`,
    `src/app/shared/root.ts:3: TaskList is presentational in the approved component tree, but its base class Root has the constructor parameter \`protected readonly zone: NgZone\` (constructor injection)${TAIL}`,
  ], "only the base class bodies count, and the Root -> Cycle -> Root loop ends");
  assert.deepEqual(found(root, "TaskItem", "src/app/tasks/task-item.ts"), [
    `src/app/tasks/task-item.ts:2: TaskItem is presentational in the approved component tree, but its base class Local has the constructor parameter \`private readonly http: HttpClient\` (constructor injection)${TAIL}`,
  ]);
  assert.deepEqual(found(root, "TaskForm", "src/app/tasks/task-item.ts"), [
    `src/app/tasks/task-item.ts:4: TaskForm is presentational in the approved component tree, but it extends Base from "@acme/ui", a package the hook doesn't read, so it can't check that the base class injects nothing${TAIL}`,
  ]);
});

test("malformed trees never throw, and the map renders the same every time", () => {
  const odd = [null, 7, "tree", [], {}, { shared_contract: "x" }, { shared_contract: { components: [null, 3, { name: {} }] }, component_tree: [null, { name: [] }, { name: "A", children: 5, parent: 9 }] }];
  for (const data of odd) assert.doesNotThrow(() => checkComponentTree(data, ROOT), JSON.stringify(data));
  const first = checkComponentTree(architecture(), ROOT).map;
  for (let i = 0; i < 3; i++) assert.equal(checkComponentTree(architecture(), ROOT).map, first);
  assert.equal(first, EXAMPLE_MAP);
  const garbage = makeProject({ "src/app/x.ts": "class { constructor( ( < inject<<( \n `unterminated" });
  assert.doesNotThrow(() => found(garbage, "X", "src/app/x.ts"));
});
