// Tests for plugins/angular-kit/lib/tickets.mjs. Run: bun run test
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkAcceptanceCriteria, checkTickets, LAYER_ROLE, waves } from "../plugins/angular-kit/lib/tickets.mjs";

function makeProject(files = []) {
  const dir = mkdtempSync(path.join(tmpdir(), "angular-kit-tickets-"));
  for (const file of files) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), "export {};\n");
  }
  return dir;
}

const ticket = (id, fields = {}) => ({
  id,
  title: `Ticket ${id}`,
  layer: "logic",
  depends_on: [],
  covers: ["AC-1"],
  implements: [],
  uses: [],
  modify_files: [],
  create_files: [`src/app/${id.toLowerCase()}.ts`],
  acceptance: ["it works"],
  ...fields,
});

const arch = (tickets, extra = {}) => ({ shared_contract: { types: "export type X = 1;" }, tickets, ...extra });

const check = (tickets, { files = [], acIds = ["AC-1"], extra } = {}) =>
  checkTickets(arch(tickets, extra), { root: makeProject(files), acIds });

test("LAYER_ROLE maps layers to developer roles", () => {
  assert.deepEqual(LAYER_ROLE, { logic: "typescript-developer", ui: "ui-developer" });
});

test("checkAcceptanceCriteria accepts a valid list", () => {
  const plan = {
    acceptance_criteria: [
      { id: "AC-1", description: "Shows active todos", verify: "unit test" },
      { id: "AC-2", description: "Survives reload", verify: "browser" },
      { id: "AC-3", description: "Counts update", verify: "both" },
    ],
  };
  assert.deepEqual(checkAcceptanceCriteria(plan), { problems: [], acIds: ["AC-1", "AC-2", "AC-3"] });
});

test("checkAcceptanceCriteria reports a missing or empty list", () => {
  for (const plan of [{}, { acceptance_criteria: [] }, { acceptance_criteria: "AC-1" }, null]) {
    const { problems, acIds } = checkAcceptanceCriteria(plan);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /no `acceptance_criteria` list/);
    assert.deepEqual(acIds, []);
  }
});

test("checkAcceptanceCriteria reports bad ids, duplicates, empty descriptions and bad verify", () => {
  const { problems, acIds } = checkAcceptanceCriteria({
    acceptance_criteria: [
      { id: "AC-1", description: "ok", verify: "unit test" },
      { id: "AC1", description: "bad id", verify: "browser" },
      { id: "AC-1", description: "duplicate", verify: "both" },
      { id: "AC-2", description: "  ", verify: "both" },
      { id: "AC-3", description: "bad verify", verify: "manual" },
      { id: "AC-4", description: "no verify" },
      "AC-5",
    ],
  });
  assert.deepEqual(problems, [
    'acceptance_criteria entry 2: id must look like AC-1 (got "AC1")',
    "AC-1 is listed more than once",
    "AC-2 has no description",
    'AC-3: verify must be "unit test", "browser" or "both" (got "manual")',
    'AC-4: verify must be "unit test", "browser" or "both" (got nothing)',
    "acceptance_criteria entry 7 is not a mapping with id, description and verify",
  ]);
  assert.deepEqual(acIds, ["AC-1", "AC-2", "AC-3", "AC-4"]);
});

test("checkTickets normalizes a valid architecture", () => {
  const root = makeProject(["src/app/app.routes.ts", "src/app/todo-list/todo-list.component.html"]);
  const result = checkTickets(
    arch([
      ticket("T-1", { covers: ["AC-1"], create_files: ["./src/app/filter.service.ts", "src\\app\\filter.service.spec.ts"] }),
      ticket("T-2", { depends_on: ["T-1"], covers: ["AC-2"], modify_files: ["src/app/app.routes.ts"], create_files: [] }),
      ticket("T-3", { layer: "ui", depends_on: ["T-1"], covers: ["AC-1", "AC-3"], create_files: ["src/app/bar.component.ts"] }),
      ticket("T-4", {
        layer: "ui",
        depends_on: ["T-2", "T-3"],
        covers: ["AC-3"],
        modify_files: [path.join(root, "src/app/todo-list/todo-list.component.html")],
        create_files: ["src/app/todo-list/todo-list.component.test.tsx"],
      }),
    ]),
    { root, acIds: ["AC-1", "AC-2", "AC-3"] },
  );
  const backslash = path.sep === "\\";
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.tickets[0], {
    id: "T-1",
    title: "Ticket T-1",
    layer: "logic",
    role: "typescript-developer",
    dependsOn: [],
    covers: ["AC-1"],
    modifyFiles: [],
    createFiles: ["src/app/filter.service.ts", backslash ? "src/app/filter.service.spec.ts" : "src\\app\\filter.service.spec.ts"],
    files: ["src/app/filter.service.ts", backslash ? "src/app/filter.service.spec.ts" : "src\\app\\filter.service.spec.ts"],
    testFiles: backslash ? ["src/app/filter.service.spec.ts"] : ["src\\app\\filter.service.spec.ts"],
  });
  assert.deepEqual(result.tickets[3].files, ["src/app/todo-list/todo-list.component.html", "src/app/todo-list/todo-list.component.test.tsx"]);
  assert.deepEqual(result.tickets[3].testFiles, ["src/app/todo-list/todo-list.component.test.tsx"]);
  assert.deepEqual(
    result.tickets.map((t) => [t.id, t.role]),
    [
      ["T-1", "typescript-developer"],
      ["T-2", "typescript-developer"],
      ["T-3", "ui-developer"],
      ["T-4", "ui-developer"],
    ],
  );
  assert.deepEqual(result.files, {
    "typescript-developer": [...result.tickets[0].files, "src/app/app.routes.ts"],
    "ui-developer": ["src/app/bar.component.ts", ...result.tickets[3].files],
  });
});

test("checkTickets reports a missing shared_contract and missing or empty tickets", () => {
  const root = makeProject();
  assert.deepEqual(checkTickets({ tickets: [] }, { root, acIds: [] }), {
    problems: ["the architecture has no `shared_contract` section", "the architecture has no `tickets` list"],
    tickets: [],
    files: { "typescript-developer": [], "ui-developer": [] },
  });
  assert.deepEqual(checkTickets({ shared_contract: "", tickets: "T-1" }, { root, acIds: [] }).problems, [
    "the architecture has no `shared_contract` section",
    "the architecture has no `tickets` list",
  ]);
  assert.deepEqual(checkTickets(null, { root }).problems.length, 2);
});

test("checkTickets reports bad and duplicate ids, bad layers, empty titles and empty acceptance", () => {
  const { problems } = check([
    ticket("T-1"),
    ticket("ticket-2", { create_files: ["src/b.ts"] }),
    ticket("T-1", { create_files: ["src/c.ts"] }),
    ticket("T-4", { layer: "backend" }),
    ticket("T-5", { title: " " }),
    ticket("T-6", { acceptance: [] }),
    ticket("T-7", { acceptance: undefined }),
    "T-8",
  ]);
  assert.deepEqual(problems, [
    'tickets entry 2: id must look like T-1 (got "ticket-2")',
    'T-4: layer must be "logic" or "ui" (got "backend")',
    "T-5 has no title",
    "T-6 has no acceptance checks",
    "T-7 has no acceptance checks",
    "tickets entry 8 is not a mapping",
    'tickets entry 8: id must look like T-1 (got nothing)',
    "tickets entry 8 has no title",
    'tickets entry 8: layer must be "logic" or "ui" (got nothing)',
    "tickets entry 8 has no acceptance checks",
    "tickets entry 8 lists no modify_files or create_files",
    "T-1 is listed more than once",
    "tickets entry 8 covers no acceptance criteria",
  ]);
});

test("checkTickets reports unknown dependencies and cycles with their path", () => {
  const { problems } = check([
    ticket("T-1", { depends_on: ["T-3"] }),
    ticket("T-2", { depends_on: ["T-9"] }),
    ticket("T-3", { depends_on: ["T-1"] }),
    ticket("T-4", { depends_on: ["T-4"] }),
  ]);
  assert.deepEqual(problems, [
    "T-2 depends on T-9, which is not a ticket in this architecture",
    "dependency cycle: T-1 -> T-3 -> T-1",
    "dependency cycle: T-4 -> T-4",
  ]);
});

test("checkTickets reports empty or unknown covers and uncovered criteria", () => {
  const { problems } = check([ticket("T-1", { covers: [] }), ticket("T-2", { covers: ["AC-1", "AC-9"] })], {
    acIds: ["AC-1", "AC-2", "AC-3"],
  });
  assert.deepEqual(problems, [
    "T-1 covers no acceptance criteria",
    "T-2 covers AC-9, which is not an acceptance criterion of the approved plan",
    "AC-2 is not covered by any ticket",
    "AC-3 is not covered by any ticket",
  ]);
});

test("checkTickets reports modify_files missing on disk or outside the project, and tickets with no files", () => {
  const { problems, tickets } = check(
    [
      ticket("T-1", { modify_files: ["src/exists.ts", "src/missing.ts", "../outside.ts"], create_files: ["../../escape.ts"] }),
      ticket("T-2", { modify_files: [], create_files: [] }),
      ticket("T-3", { modify_files: undefined, create_files: undefined }),
    ],
    { files: ["src/exists.ts"] },
  );
  assert.deepEqual(problems, [
    "T-1: modify_files lists src/missing.ts, which does not exist in the project",
    "T-1: modify_files lists ../outside.ts, which is outside the project",
    "T-1: create_files lists ../../escape.ts, which is outside the project",
    "T-2 lists no modify_files or create_files",
    "T-3 lists no modify_files or create_files",
  ]);
  assert.deepEqual(tickets[0].files, ["src/exists.ts"]);
});

test("checkTickets reports a file in tickets of both layers", () => {
  const { problems } = check([
    ticket("T-1", { create_files: ["src/x.ts"] }),
    ticket("T-4", { layer: "ui", depends_on: ["T-1"], create_files: ["./src/x.ts"] }),
  ]);
  assert.deepEqual(problems, ["src/x.ts is in T-1 (logic) and T-4 (ui)"]);
});

test("checkTickets reports a file shared by unordered tickets of the same layer", () => {
  const unordered = check([
    ticket("T-1"),
    ticket("T-2", { create_files: ["src/shared.ts"] }),
    ticket("T-3", { create_files: [], modify_files: ["src/shared.ts"] }),
  ], { files: ["src/shared.ts"] });
  assert.deepEqual(unordered.problems, [
    "src/shared.ts is in T-2 and T-3 (both logic), and neither depends on the other; order them with depends_on",
  ]);

  const ordered = check([
    ticket("T-1", { layer: "ui", create_files: ["src/a.component.ts"] }),
    ticket("T-2", { layer: "ui", depends_on: ["T-1"] }),
    ticket("T-3", { layer: "ui", depends_on: ["T-2"], modify_files: ["src/a.component.ts"], create_files: [] }),
  ], { files: ["src/a.component.ts"] });
  assert.deepEqual(ordered.problems, []);
});

test("checkTickets accepts a single scalar where a list is expected and rejects nested values", () => {
  const { problems, tickets } = check([ticket("T-1", { covers: "AC-1", depends_on: null, acceptance: [["nested"]] })]);
  assert.deepEqual(tickets[0].covers, ["AC-1"]);
  assert.deepEqual(problems, ['T-1: acceptance has an entry that isn\'t a plain value: ["nested"]', "T-1 has no acceptance checks"]);
});

test("waves orders the remaining tickets by their dependencies", () => {
  const tickets = [
    { id: "T-1", dependsOn: [] },
    { id: "T-2", dependsOn: ["T-1"] },
    { id: "T-3", dependsOn: ["T-1"] },
    { id: "T-4", dependsOn: ["T-2", "T-3"] },
    { id: "T-5", dependsOn: [] },
  ];
  assert.deepEqual(waves(tickets), [["T-1", "T-5"], ["T-2", "T-3"], ["T-4"]]);
  assert.deepEqual(waves(tickets, ["T-1"]), [["T-2", "T-3", "T-5"], ["T-4"]]);
  assert.deepEqual(waves(tickets, ["T-1", "T-2", "T-5"]), [["T-3"], ["T-4"]]);
  assert.deepEqual(waves(tickets, ["T-1", "T-2", "T-3", "T-4", "T-5"]), []);
  assert.deepEqual(waves([]), []);
});

test("waves ignores unknown ids", () => {
  const tickets = [
    { id: "T-1", dependsOn: ["T-99"] },
    { id: "T-2", dependsOn: ["T-1"] },
  ];
  assert.deepEqual(waves(tickets, ["T-42"]), [["T-1"], ["T-2"]]);
});

test("waves works on checkTickets output", () => {
  const { tickets } = check([
    ticket("T-1"),
    ticket("T-2", { depends_on: ["T-1"] }),
    ticket("T-3", { layer: "ui", depends_on: ["T-1"] }),
  ]);
  assert.deepEqual(waves(tickets), [["T-1"], ["T-2", "T-3"]]);
});
