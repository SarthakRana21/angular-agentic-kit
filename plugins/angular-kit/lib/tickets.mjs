// Checks a plan's acceptance criteria and an architecture's tickets, and orders the
// tickets into waves: groups of tickets whose dependencies are all done.

import { existsSync } from "node:fs";
import path from "node:path";
import { toProjectPath } from "./integrity.mjs";

export const LAYER_ROLE = { logic: "typescript-developer", ui: "ui-developer" };

const AC_ID = /^AC-\d+$/;
const TICKET_ID = /^T-\d+$/;
const VERIFY = ["unit test", "browser", "both"];
const TEST_FILE = /\.(spec|test)\.[cm]?[jt]sx?$/;

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const show = (value) => (value === undefined ? "nothing" : JSON.stringify(value));
const unique = (items) => [...new Set(items)];
const isEmpty = (value) =>
  value === undefined || value === null || value === "" || (typeof value === "object" && Object.keys(value).length === 0);

// A list field as trimmed strings. A single scalar counts as a one-item list.
function strings(value, label, key, problems) {
  if (value === undefined || value === null) return [];
  const items = Array.isArray(value) ? value : [value];
  const out = [];
  for (const item of items) {
    if (item !== null && typeof item === "object") problems.push(`${label}: ${key} has an entry that isn't a plain value: ${show(item)}`);
    else if (text(item) !== "") out.push(text(item));
  }
  return out;
}

// plan.acceptance_criteria: [{ id: "AC-1", description, verify: "unit test" | "browser" | "both" }].
// Returns the problems found and the valid, distinct ids.
export function checkAcceptanceCriteria(plan) {
  const problems = [];
  const acIds = [];
  const list = isMap(plan) ? plan.acceptance_criteria : undefined;
  if (!Array.isArray(list) || list.length === 0) {
    problems.push('the plan has no `acceptance_criteria` list (entries: id: AC-1, description, verify: "unit test" | "browser" | "both")');
    return { problems, acIds };
  }
  list.forEach((ac, i) => {
    if (!isMap(ac)) {
      problems.push(`acceptance_criteria entry ${i + 1} is not a mapping with id, description and verify`);
      return;
    }
    const id = text(ac.id);
    const label = AC_ID.test(id) ? id : `acceptance_criteria entry ${i + 1}`;
    if (!AC_ID.test(id)) problems.push(`${label}: id must look like AC-1 (got ${show(ac.id)})`);
    else if (acIds.includes(id)) problems.push(`${id} is listed more than once`);
    else acIds.push(id);
    if (!text(ac.description)) problems.push(`${label} has no description`);
    if (!VERIFY.includes(text(ac.verify))) {
      problems.push(`${label}: verify must be "unit test", "browser" or "both" (got ${show(ac.verify)})`);
    }
  });
  return { problems, acIds };
}

const outsideProject = (rel) => rel === "" || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel);

// One ticket, normalized, with the problems that need only the ticket itself.
function readTicket(raw, i, root, problems) {
  if (!isMap(raw)) problems.push(`tickets entry ${i + 1} is not a mapping`);
  const t = isMap(raw) ? raw : {};
  const id = text(t.id);
  const label = TICKET_ID.test(id) ? id : `tickets entry ${i + 1}`;
  const list = (key) => strings(t[key], label, key, problems);

  if (!TICKET_ID.test(id)) problems.push(`${label}: id must look like T-1 (got ${show(t.id)})`);
  const title = text(t.title);
  if (!title) problems.push(`${label} has no title`);
  const layer = text(t.layer);
  const role = Object.hasOwn(LAYER_ROLE, layer) ? LAYER_ROLE[layer] : null;
  if (!role) problems.push(`${label}: layer must be "logic" or "ui" (got ${show(t.layer)})`);
  if (list("acceptance").length === 0) problems.push(`${label} has no acceptance checks`);

  const listed = { modify_files: list("modify_files"), create_files: list("create_files") };
  const files = (key) => {
    const out = [];
    for (const file of listed[key]) {
      const rel = toProjectPath(root, file);
      if (outsideProject(rel)) problems.push(`${label}: ${key} lists ${file}, which is outside the project`);
      else if (key === "modify_files" && !existsSync(path.resolve(root, rel))) {
        problems.push(`${label}: modify_files lists ${rel}, which does not exist in the project`);
      } else out.push(rel);
    }
    return unique(out);
  };
  const modifyFiles = files("modify_files");
  const createFiles = files("create_files");
  const all = unique([...modifyFiles, ...createFiles]);
  if (listed.modify_files.length + listed.create_files.length === 0) problems.push(`${label} lists no modify_files or create_files`);

  return {
    label,
    ticket: {
      id,
      title,
      layer,
      role,
      dependsOn: unique(list("depends_on")),
      covers: unique(list("covers")),
      modifyFiles,
      createFiles,
      files: all,
      testFiles: all.filter((f) => TEST_FILE.test(f)),
    },
  };
}

// Every dependency cycle once, as "T-1 -> T-3 -> T-1".
function cycles(ids, deps) {
  const found = [];
  const seen = new Set();
  const state = new Map();
  const stack = [];
  const visit = (id) => {
    state.set(id, "open");
    stack.push(id);
    for (const dep of deps(id)) {
      if (state.get(dep) === "open") {
        const cycle = [...stack.slice(stack.indexOf(dep)), dep];
        const key = [...new Set(cycle)].sort().join(",");
        if (!seen.has(key)) {
          seen.add(key);
          found.push(cycle.join(" -> "));
        }
      } else if (!state.has(dep)) visit(dep);
    }
    stack.pop();
    state.set(id, "done");
  };
  for (const id of ids) if (!state.has(id)) visit(id);
  return found;
}

// Checks arch.tickets against the project and the plan's acceptance criteria.
// Returns the problems, the tickets in input order and each developer role's files.
export function checkTickets(arch, { root, acIds = [] } = {}) {
  const problems = [];
  const files = Object.fromEntries(Object.values(LAYER_ROLE).map((role) => [role, []]));
  const data = isMap(arch) ? arch : {};
  if (isEmpty(data.shared_contract)) problems.push("the architecture has no `shared_contract` section");
  if (!Array.isArray(data.tickets) || data.tickets.length === 0) {
    problems.push("the architecture has no `tickets` list");
    return { problems, tickets: [], files };
  }

  const entries = data.tickets.map((raw, i) => readTicket(raw, i, root, problems));
  const tickets = entries.map((e) => e.ticket);
  const byId = new Map();
  for (const { label, ticket } of entries) {
    if (!TICKET_ID.test(ticket.id)) continue;
    if (byId.has(ticket.id)) problems.push(`${label} is listed more than once`);
    else byId.set(ticket.id, ticket);
  }

  for (const { label, ticket } of entries) {
    for (const dep of ticket.dependsOn) {
      if (!byId.has(dep)) problems.push(`${label} depends on ${dep}, which is not a ticket in this architecture`);
    }
    if (ticket.covers.length === 0) problems.push(`${label} covers no acceptance criteria`);
    for (const ac of ticket.covers) {
      if (!acIds.includes(ac)) problems.push(`${label} covers ${ac}, which is not an acceptance criterion of the approved plan`);
    }
  }

  const deps = (id) => byId.get(id).dependsOn.filter((dep) => byId.has(dep));
  for (const cycle of cycles(byId.keys(), deps)) problems.push(`dependency cycle: ${cycle}`);

  const covered = new Set(tickets.flatMap((t) => t.covers));
  for (const ac of acIds) if (!covered.has(ac)) problems.push(`${ac} is not covered by any ticket`);

  const reaches = (from, to) => {
    const queue = deps(from);
    const seen = new Set();
    while (queue.length > 0) {
      const id = queue.pop();
      if (id === to) return true;
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(...deps(id));
      }
    }
    return false;
  };

  const owners = new Map();
  for (const entry of entries) {
    if (!entry.ticket.role) continue;
    for (const file of entry.ticket.files) owners.set(file, [...(owners.get(file) || []), entry]);
  }
  for (const [file, owning] of owners) {
    const logic = owning.find((e) => e.ticket.layer === "logic");
    const ui = owning.find((e) => e.ticket.layer === "ui");
    if (logic && ui) problems.push(`${file} is in ${logic.label} (logic) and ${ui.label} (ui)`);
    for (const layer of Object.keys(LAYER_ROLE)) {
      const same = owning.filter((e) => e.ticket.layer === layer && byId.get(e.ticket.id) === e.ticket);
      for (let a = 0; a < same.length; a++) {
        for (let b = a + 1; b < same.length; b++) {
          const [x, y] = [same[a].ticket.id, same[b].ticket.id];
          if (!reaches(x, y) && !reaches(y, x)) {
            problems.push(`${file} is in ${x} and ${y} (both ${layer}), and neither depends on the other; order them with depends_on`);
          }
        }
      }
    }
  }

  for (const ticket of tickets) if (ticket.role) files[ticket.role] = unique([...files[ticket.role], ...ticket.files]);
  return { problems, tickets, files };
}

// Topological waves of the tickets not yet done: wave 1 holds the remaining tickets
// whose remaining dependencies are all done, wave 2 those unblocked by wave 1, and so on.
// Dependencies on unknown ids count as done.
export function waves(tickets, doneIds = []) {
  const known = new Set(tickets.map((t) => t.id));
  const done = new Set(doneIds);
  let remaining = tickets.filter((t) => !done.has(t.id));
  const result = [];
  while (remaining.length > 0) {
    const wave = remaining.filter((t) => (t.dependsOn || []).every((dep) => done.has(dep) || !known.has(dep)));
    if (wave.length === 0) break;
    result.push(unique(wave.map((t) => t.id)));
    for (const t of wave) done.add(t.id);
    remaining = remaining.filter((t) => !done.has(t.id));
  }
  return result;
}
