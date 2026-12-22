// architect-agent's component map: the `component_tree` section of its Output Contract.
// Checks the tree against the shared contract (every component placed once, parent and
// child links that agree, no cycles, smart and presentational kinds kept apart, every
// input fed and every output handled), renders the map master-agent shows the human at
// gate 2, and finds presentational components that inject something in the built code.
//
// A node: { name, kind: smart | presentational, file?, existing?, parent?, children?,
//           injects?, data_in?, events_out? }
//   file      required for `existing: true` nodes (components already in the project);
//             new nodes take theirs from shared_contract.components
//   parent    a name, or a list of names for a component used in several places;
//             omitted only for roots
//   children  [{ name, via?, repeat? }]: via e.g. "route /tasks", repeat e.g. "@for task of tasks()"
//   injects   [StateName, ...]: a list of class names, smart nodes only; each a
//             shared_contract.state item, or an existing class whose `class <Name>` line is
//             quoted in `evidence`. A presentational node injects nothing at all.
//   data_in   [{ input, from }]: one per input() of the contract component
//   events_out [{ output, handled_by }]: one per output() of the contract component

import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { tsCodeOnly } from "./angular-rules.mjs";

const KINDS = ["smart", "presentational"];
// An injection helper by Angular's naming convention: injectStore(), injectQuery().
const INJECT_HELPER = /^inject[A-Z_$][\w$]*$/;
const IDENT = /^\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)/;

const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const show = (value) => (value === undefined ? "nothing" : JSON.stringify(value));
const list = (value) => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);
const joinNames = (items) => items.join(", ");
const isName = (value) => typeof value === "string" || typeof value === "number";

// A field that holds one name or a list of names (parent), or a list of names (injects).
// Anything else (a mapping, a list entry that isn't a name) is a problem, not dropped.
function nameList(raw, { node, key, single, example }, problems) {
  if (raw === undefined || raw === null) return [];
  if (single && isName(raw)) return text(raw) ? [text(raw)] : [];
  if (!Array.isArray(raw)) {
    problems.push(`${node}: ${key} must be ${single ? "a name or a list of names" : "a list of names"}, such as ${example} (got ${show(raw)})`);
    return [];
  }
  const out = [];
  raw.forEach((entry, i) => {
    if (isName(entry) && text(entry)) out.push(text(entry));
    else problems.push(`${node}: ${key} entry ${i + 1} must be a name, such as ${example.replace(/^\[|\]$/g, "")} (got ${show(entry)})`);
  });
  return out;
}
// A field that holds a list (children, data_in, events_out).
function listField(raw, { node, key }, problems) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    problems.push(`${node}: ${key} must be a list (got ${show(raw)})`);
    return [];
  }
  return raw;
}

// The member name of a contract input or output: "tasks: InputSignal<Task[]>" -> "tasks";
// an entry written as a mapping gives its `name`.
const memberName = (entry) => (isMap(entry) ? text(entry.name) : IDENT.exec(text(entry))?.[1] ?? "");

// "TaskStore.toggle(id: string): void" -> "TaskStore.toggle"; "formatDate(d: Date): string" -> "formatDate".
const functionName = (signature) =>
  /^\s*(?:export\s+)?(?:function\s+)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s*[(<]/.exec(text(signature))?.[1] ?? "";

// The contract facts the tree is checked against. A shared_contract.components entry
// that isn't a mapping with a name is a problem: dropping it would also drop the tree
// the component needs.
function contractFacts(data, problems) {
  const contract = isMap(data?.shared_contract) ? data.shared_contract : {};
  const components = new Map();
  const rawComponents = contract.components;
  if (rawComponents !== undefined && rawComponents !== null && !Array.isArray(rawComponents)) {
    problems.push(`shared_contract.components must be a list of components, each a mapping with name, file, inputs, outputs and uses (got ${show(rawComponents)})`);
  }
  for (const [i, c] of (Array.isArray(rawComponents) ? rawComponents : []).entries()) {
    const label = `shared_contract.components entry ${i + 1}`;
    if (!isMap(c)) {
      problems.push(`${label} must be a mapping with name, file, inputs, outputs and uses (got ${show(c)})`);
      continue;
    }
    const name = text(c.name);
    if (!name) {
      problems.push(`${label} has no name${c.class !== undefined ? " (it has `class`: write the component's class name under `name`)" : ""}`);
      continue;
    }
    if (components.has(name)) {
      problems.push(`shared_contract.components lists ${name} more than once`);
      continue;
    }
    components.set(name, {
      name,
      file: text(c.file),
      inputs: list(c.inputs).map(memberName).filter(Boolean),
      outputs: list(c.outputs).map(memberName).filter(Boolean),
      uses: list(c.uses).map(text).filter(Boolean),
    });
  }
  const states = new Set(list(contract.state).map((s) => (isMap(s) ? text(s.name) : "")).filter(Boolean));
  const functions = new Set(list(contract.functions).map((f) => functionName(isMap(f) ? f.signature : f)).filter(Boolean));
  // Existing classes the architect cited: the hook checks each evidence quote against
  // its file, so a `class <Name>` in a quote is a class that exists in the project.
  const citedClasses = new Set();
  for (const e of list(data?.evidence)) {
    for (const m of text(isMap(e) ? e.quote : "").matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)) citedClasses.add(m[1]);
  }
  const ticketsFor = new Map();
  for (const t of list(data?.tickets)) {
    if (!isMap(t) || !text(t.id)) continue;
    for (const name of list(t.implements).map(text)) ticketsFor.set(name, [...(ticketsFor.get(name) || []), text(t.id)]);
  }
  return { components, states, functions, citedClasses, ticketsFor };
}

// The state item or function a contract `uses` entry names, or null for anything else
// (a model, a child component). "TaskStore.visibleTasks" -> state TaskStore. A function
// named inject... (injectStore) is an injection helper.
function usedLogic(entry, facts) {
  const lead = IDENT.exec(entry)?.[1];
  if (lead && facts.states.has(lead)) return { kind: "state", name: lead };
  const called = /^\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)/.exec(entry)?.[1];
  if (called && facts.functions.has(called)) return { kind: INJECT_HELPER.test(called.split(".").pop()) ? "injector" : "function", name: called };
  return null;
}

// One node, normalized, with the problems that need only the node itself.
function readNode(raw, i, problems) {
  if (!isMap(raw)) {
    problems.push(`component_tree entry ${i + 1} is not a mapping with name, kind, parent and children`);
    return null;
  }
  const name = text(raw.name);
  if (!name) {
    problems.push(`component_tree entry ${i + 1} has no name${raw.class !== undefined ? " (it has `class`: write the component's class name under `name`)" : ""}`);
    return null;
  }
  const kind = text(raw.kind);
  if (!KINDS.includes(kind)) problems.push(`${name}: kind must be "smart" or "presentational" (got ${show(raw.kind)})`);

  const children = [];
  for (const child of listField(raw.children, { node: name, key: "children" }, problems)) {
    const childName = isMap(child) ? text(child.name) : text(child);
    if (!childName) problems.push(`${name}: a children entry has no name: ${show(child)}`);
    else children.push({ name: childName, via: isMap(child) ? text(child.via) : "", repeat: isMap(child) ? text(child.repeat) : "" });
  }

  const pairs = (key, field) =>
    listField(raw[key], { node: name, key }, problems).flatMap((entry) => {
      if (!isMap(entry)) {
        problems.push(`${name}: ${key} has an entry that isn't a mapping with ${field[0]} and ${field[1]}: ${show(entry)}`);
        return [];
      }
      return [{ member: text(entry[field[0]]), source: text(entry[field[1]]) }];
    });

  return {
    name,
    kind,
    existing: raw.existing === true,
    file: text(raw.file),
    parents: nameList(raw.parent, { node: name, key: "parent", single: true, example: "TaskPage" }, problems),
    children,
    injects: nameList(raw.injects, { node: name, key: "injects", single: false, example: "[TaskStore]" }, problems),
    dataIn: pairs("data_in", ["input", "from"]),
    eventsOut: pairs("events_out", ["output", "handled_by"]),
  };
}

// Every cycle of child links once, as "A -> B -> A".
function cycles(nodes) {
  const found = [];
  const seen = new Set();
  const state = new Map();
  const stack = [];
  const visit = (name) => {
    state.set(name, "open");
    stack.push(name);
    for (const { name: child } of nodes.get(name).children) {
      if (!nodes.has(child)) continue;
      if (state.get(child) === "open") {
        const cycle = [...stack.slice(stack.indexOf(child)), child];
        const key = [...new Set(cycle)].sort().join(",");
        if (!seen.has(key)) {
          seen.add(key);
          found.push(cycle.join(" -> "));
        }
      } else if (!state.has(child)) visit(child);
    }
    stack.pop();
    state.set(name, "done");
  };
  for (const name of nodes.keys()) if (!state.has(name)) visit(name);
  return found;
}

// data_in / events_out against the contract component's inputs / outputs.
function checkMembers(node, declared, entries, { key, member, source, what }, problems) {
  const listed = new Map();
  for (const entry of entries) {
    if (!entry.member) {
      problems.push(`${node.name}: a ${key} entry has no ${member}`);
      continue;
    }
    if (listed.has(entry.member)) problems.push(`${node.name}: ${key} lists \`${entry.member}\` more than once`);
    listed.set(entry.member, entry);
    if (declared && !declared.includes(entry.member)) {
      problems.push(`${node.name}: ${key} names \`${entry.member}\`, which is not an ${what} in its shared_contract entry`);
    } else if (!entry.source) {
      problems.push(`${node.name}: ${key} for \`${entry.member}\` has no \`${source}\``);
    }
  }
  for (const name of declared || []) {
    if (!listed.has(name)) {
      problems.push(
        what === "input"
          ? `${node.name}: input \`${name}\` has no data_in entry saying where its value comes from`
          : `${node.name}: output \`${name}\` has no events_out entry saying who handles it`,
      );
    }
  }
}

// Checks data.component_tree against the shared contract. root: the project folder, for
// existing nodes' files. Returns the problems, the map (null unless the tree checks out
// and has nodes) and the presentational contract components as [{ name, file }].
export function checkComponentTree(data, root) {
  const problems = [];
  const facts = contractFacts(data, problems);
  const raw = isMap(data) ? data.component_tree : undefined;
  const none = { problems, map: null, presentational: [] };
  if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) {
    if (facts.components.size > 0) {
      problems.push(
        "the architecture has components but no `component_tree` (one node per component: name, kind, parent, children, injects, data_in, events_out)",
      );
    }
    return none;
  }
  if (!Array.isArray(raw)) {
    problems.push("`component_tree` must be a list of nodes (name, kind, parent, children, injects, data_in, events_out)");
    return none;
  }

  const nodes = new Map();
  raw.forEach((entry, i) => {
    const node = readNode(entry, i, problems);
    if (!node) return;
    if (nodes.has(node.name)) problems.push(`component_tree lists ${node.name} more than once`);
    else nodes.set(node.name, node);
  });

  // Every contract component is in the tree, and every other node already exists.
  for (const name of facts.components.keys()) {
    if (!nodes.has(name)) problems.push(`${name} is in shared_contract.components but not in component_tree`);
  }
  for (const node of nodes.values()) {
    const component = facts.components.get(node.name);
    if (component && node.existing) {
      problems.push(`${node.name} is marked existing, but it is in shared_contract.components; drop \`existing\``);
    } else if (!component && !node.existing) {
      problems.push(
        `${node.name} is in component_tree but not in shared_contract.components; if it is already in the project, mark it \`existing: true\` with its file`,
      );
    } else if (node.existing) {
      if (!node.file) problems.push(`${node.name} is marked existing, so it needs \`file\``);
      else if (!existsSync(path.resolve(root, node.file))) problems.push(`${node.name}: file ${node.file} does not exist in the project`);
    } else if (node.file && path.normalize(node.file) !== path.normalize(component.file)) {
      problems.push(`${node.name}: file ${node.file} differs from its shared_contract file ${component.file || "(none)"}`);
    }
  }

  // Parent and child links agree both ways.
  for (const node of nodes.values()) {
    if (new Set(node.parents).size !== node.parents.length) problems.push(`${node.name} names a parent more than once`);
    for (const parent of new Set(node.parents)) {
      if (parent === node.name) problems.push(`${node.name} names itself as its parent`);
      else if (!nodes.has(parent)) problems.push(`${node.name}: parent ${parent} is not in component_tree`);
      else if (!nodes.get(parent).children.some((c) => c.name === node.name)) {
        problems.push(`${node.name} names ${parent} as its parent, but ${parent}'s children don't list ${node.name}`);
      }
    }
    const seen = new Set();
    for (const { name: child } of node.children) {
      if (seen.has(child)) problems.push(`${node.name} lists the child ${child} more than once`);
      seen.add(child);
      if (!nodes.has(child)) problems.push(`${node.name}: child ${child} is not in component_tree`);
      else if (child !== node.name && !nodes.get(child).parents.includes(node.name)) {
        const actual = nodes.get(child).parents;
        problems.push(
          `${node.name} lists ${child} as a child, but ${child}'s parent is ${actual.length ? joinNames(actual) : "not set"}; set ${child}'s parent to ${node.name}`,
        );
      }
    }
  }
  for (const cycle of cycles(nodes)) problems.push(`component_tree cycle: ${cycle}`);

  // Smart and presentational kinds, what each injects and uses.
  for (const node of nodes.values()) {
    const component = facts.components.get(node.name);
    if (node.kind === "presentational" && node.injects.length > 0) {
      problems.push(
        `${node.name} is presentational, so it may not inject anything (injects: ${joinNames(node.injects)}); only smart components inject state`,
      );
    }
    if (node.kind === "presentational" && component && !component.file) {
      problems.push(`${node.name} is presentational, so its shared_contract entry needs \`file\`: the final checks read that file for injections`);
    }
    for (const name of node.injects) {
      if (!facts.states.has(name) && !facts.citedClasses.has(name)) {
        problems.push(
          `${node.name} injects ${name}, which is neither a shared_contract.state item nor an existing class cited in evidence (quote its \`class ${name}\` line)`,
        );
      }
    }
    for (const entry of component?.uses || []) {
      const logic = usedLogic(entry, facts);
      if (!logic) continue;
      // A presentational component may call standalone functions (formatDue()); state and
      // injection helpers reach for injected services.
      if (node.kind === "presentational" && logic.kind !== "function") {
        problems.push(
          `${node.name} is presentational, but its contract uses names ${entry}; a presentational component gets data only through input() and reports only through output()`,
        );
      } else if (node.kind === "smart" && logic.kind === "state" && !node.injects.includes(logic.name)) {
        problems.push(`${node.name}'s contract uses names ${entry}, so its component_tree node must list ${logic.name} under injects`);
      }
    }
    checkMembers(node, component?.inputs ?? null, node.dataIn, { key: "data_in", member: "input", source: "from", what: "input" }, problems);
    checkMembers(node, component?.outputs ?? null, node.eventsOut, { key: "events_out", member: "output", source: "handled_by", what: "output" }, problems);
  }

  if (problems.length > 0 || nodes.size === 0) return none;
  const presentational = [...nodes.values()]
    .filter((n) => n.kind === "presentational" && facts.components.has(n.name))
    .map((n) => ({ name: n.name, file: facts.components.get(n.name).file }));
  return { problems, map: renderComponentMap(nodes, facts), presentational };
}

// ---------- the map ----------

// The map master-agent shows the human verbatim: the tree (kind, what each node
// injects, where each input comes from and who handles each output, the ticket that
// builds it or an existing node's file), the data flow down and up, and the checks
// passed. Only for a tree that checks out (checkComponentTree).
export function renderComponentMap(nodes, facts) {
  const rows = [];
  const add = (left, right = "") => rows.push({ left, right });
  const shown = new Set();
  const label = (node) => {
    const kind = node.kind === "smart" ? (node.existing ? "smart · existing" : "SMART") : node.existing ? "dumb · existing" : "dumb";
    return `${node.name}  [${kind}]${node.injects.length ? `  injects ${joinNames(node.injects)}` : ""}`;
  };
  const right = (node) => (node.existing ? node.file : joinNames(facts.ticketsFor.get(node.name) || ["-"]));

  // prefix: the bars of the ancestors; connector: "├─ ", "└─ ", or "" for a root.
  const walk = (node, prefix, connector, repeat, childPrefix) => {
    const times = repeat ? `  × n (${repeat})` : "";
    if (shown.has(node.name)) {
      add(`${prefix}${connector}${node.name}  (shown above)${times}`);
      return;
    }
    shown.add(node.name);
    add(`${prefix}${connector}${label(node)}${times}`, right(node));
    const children = node.children.map((c) => ({ ...c, node: nodes.get(c.name) }));
    const bar = children.length > 0 ? "│" : " ";
    const memberWidth = Math.max(0, ...[...node.dataIn, ...node.eventsOut].map((m) => m.member.length));
    for (const d of node.dataIn) add(`${childPrefix}${bar} ↓ ${d.member.padEnd(memberWidth)}  ← ${d.source}`);
    for (const e of node.eventsOut) add(`${childPrefix}${bar} ↑ ${e.member.padEnd(memberWidth)}  → ${e.source}`);
    children.forEach((child, i) => {
      const last = i === children.length - 1;
      const branch = last ? "└─ " : "├─ ";
      const below = childPrefix + (last ? "   " : "│  ");
      if (child.via) {
        add(`${childPrefix}${branch}${child.via}`);
        walk(child.node, below, "└─ ", child.repeat, `${below}   `);
      } else {
        walk(child.node, childPrefix, branch, child.repeat, below);
      }
    });
  };
  for (const node of nodes.values()) if (node.parents.length === 0) walk(node, "", "", "", "");

  // The ticket column lines up after the longest node line; data lines have no ticket.
  const width = Math.max("COMPONENT MAP".length, ...rows.filter((r) => r.right).map((r) => r.left.length)) + 3;
  const pad = (left, rightText) => (rightText ? `${left.padEnd(width)}${rightText}` : left);
  const out = [pad("COMPONENT MAP", "ticket"), ...rows.map((r) => pad(r.left, r.right))];

  // Data flow: from each smart node down through children fed by inputs, and up through
  // children that emit outputs. A chain stops at a smart child, which starts its own.
  const chains = (start, has) => {
    const found = [];
    const go = (node, path) => {
      const next = node.children.map((c) => nodes.get(c.name)).filter((c) => has(c) && !path.includes(c));
      if (next.length === 0 && path.length > 1) found.push(path);
      for (const child of next) {
        if (child.kind === "smart") found.push([...path, child]);
        else go(child, [...path, child]);
      }
    };
    go(start, [start]);
    return found;
  };
  const down = [];
  const up = [];
  for (const node of nodes.values()) {
    if (node.kind !== "smart") continue;
    const state = node.injects.length ? `${joinNames(node.injects)} ─signals─▶ ` : "";
    const calls = node.injects.length ? ` ─calls─▶ ${joinNames(node.injects)}` : "";
    for (const chain of chains(node, (n) => n.dataIn.length > 0)) down.push(state + chain.map((n) => n.name).join(" ─inputs─▶ "));
    for (const chain of chains(node, (n) => n.eventsOut.length > 0)) up.push([...chain].reverse().map((n) => n.name).join(" ─outputs─▶ ") + calls);
  }
  const flow = (title, lines) => (lines.length ? lines.map((line, i) => `${i === 0 ? title : " ".repeat(title.length)}${line}`) : [`${title}none`]);
  out.push("DATA FLOW", ...flow("  down:  ", down), ...flow("  up:    ", up));

  const all = [...nodes.values()];
  const fresh = all.filter((n) => !n.existing);
  const existing = all.length - fresh.length;
  const smart = fresh.filter((n) => n.kind === "smart").length;
  out.push(
    `CHECKS  ${fresh.length} component${fresh.length === 1 ? "" : "s"} in tree · ${smart} smart, ${fresh.length - smart} dumb` +
      `${existing ? ` (+${existing} existing)` : ""} · every input fed · every output handled · no dumb component injects a service · no cycles`,
  );
  return out.join("\n");
}

// ---------- the built code ----------
// A presentational component injects nothing at all: no inject() call, no inject*()
// helper, no constructor parameter, Angular's own tokens (ElementRef, Renderer2,
// DestroyRef, ChangeDetectorRef) included, and no base class that does any of these.

const asArray = (value) => (Array.isArray(value) ? value : []);
const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Project-relative path with forward slashes, like lib/integrity.mjs toProjectPath (which
// imports this module, so it can't be imported here).
const projectPath = (root, file) => path.relative(root, path.resolve(root, file)).split(path.sep).join("/");
const lineOf = (code, index) => code.slice(0, index).split("\n").length;
const skipSpace = (code, i) => {
  while (i < code.length && /\s/.test(code[i])) i++;
  return i;
};
// The index after the bracket that closes the one at code[i].
function matching(code, i, open, close) {
  let depth = 0;
  for (let j = i; j < code.length; j++) {
    if (code[j] === open) depth++;
    else if (code[j] === close && --depth === 0) return j + 1;
  }
  return code.length;
}
// The index after a type argument list that starts at code[i] === "<", nested ones
// included (inject<Map<string, Task>>); an arrow's ">" closes nothing. -1 when it doesn't close.
function skipTypeArgs(code, i) {
  let depth = 0;
  for (let j = i; j < code.length; j++) {
    const ch = code[j];
    if (ch === "<") depth++;
    else if (ch === ">" && code[j - 1] !== "=" && --depth === 0) return j + 1;
    else if (ch === ";") return -1;
  }
  return -1;
}

// Each presentational component's file must be in a ui ticket's files: the ticket that
// lets ui-developer write it, and the file the final checks read. Returns the problems.
// tickets: the architecture's tickets, whose files are project-relative.
export function presentationalOwnership(root, presentational = [], tickets = []) {
  const uiFiles = new Set(asArray(tickets).filter((t) => t?.layer === "ui").flatMap((t) => asArray(t.files)));
  const problems = [];
  for (const { name, file } of presentational) {
    if (!file) {
      problems.push(`${name} is presentational, but its shared_contract entry has no file`);
      continue;
    }
    const rel = projectPath(root, file);
    if (!uiFiles.has(rel)) {
      problems.push(`${name} is presentational, but its file ${rel} is in no ui ticket's create_files or modify_files; list it in the ui ticket that builds it`);
    }
  }
  return problems;
}

// A file's imports: local name -> { from, imported }, imported being the exported name,
// "default" or "*". code has no comments or literals (tsCodeOnly), at the same positions
// as source, which still has the module names.
function importsOf(code, source) {
  const imports = new Map();
  for (const m of code.matchAll(/(?<![\w$.])import\s+(?:type\s+)?([^;]*?)\bfrom\b/g)) {
    const from = /^\s*(['"])([^'"]*)\1/.exec(source.slice(m.index + m[0].length))?.[2];
    if (from === undefined) continue;
    const clause = m[1];
    const ns = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(clause);
    if (ns) imports.set(ns[1], { from, imported: "*" });
    const named = /\{([^}]*)\}/.exec(clause);
    for (const part of named ? named[1].split(",") : []) {
      const p = /^\s*(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/.exec(part);
      if (p) imports.set(p[2] || p[1], { from, imported: p[1] });
    }
    const def = /^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause);
    if (def) imports.set(def[1], { from, imported: "default" });
  }
  return imports;
}

// The injections in code[from, to): calls of inject (or a local name it is imported as
// from @angular/core, `inject as di`), of `ns.inject` for `import * as ns from
// "@angular/core"`, and of injection helpers (injectStore()), each with optional type
// arguments. A helper's own declaration (`function injectStore(`, a method
// `injectStore() {`) is no call. Returns [{ index, what }].
function injectionCalls(code, imports, from = 0, to = code.length) {
  const direct = new Set(["inject"]);
  const spaces = new Set();
  for (const [local, { from: mod, imported }] of imports) {
    if (mod !== "@angular/core") continue;
    if (imported === "inject") direct.add(local);
    if (imported === "*") spaces.add(local);
  }
  const found = [];
  const re = /(?<![\w$.])([A-Za-z_$][\w$]*)(?:\s*\.\s*(inject)(?![\w$]))?/g;
  re.lastIndex = from;
  for (let m = re.exec(code); m && m.index < to; m = re.exec(code)) {
    const [whole, name, member] = m;
    const kind = member ? (spaces.has(name) ? "call" : null) : direct.has(name) ? "call" : INJECT_HELPER.test(name) ? "helper" : null;
    if (!kind) continue;
    let i = skipSpace(code, m.index + whole.length);
    if (code[i] === "<") {
      i = skipTypeArgs(code, i);
      if (i < 0) continue;
      i = skipSpace(code, i);
    }
    if (code[i] !== "(") continue;
    if (/\bfunction\s*\*?\s*$/.test(code.slice(Math.max(0, m.index - 24), m.index))) continue;
    const close = matching(code, i, "(", ")");
    const next = code[skipSpace(code, close)];
    if (kind === "helper" && (next === "{" || next === ":")) continue;
    const callee = member ? `${name}.inject` : name;
    if (kind === "helper") {
      found.push({ index: m.index, what: `calls the injection helper \`${name}()\`` });
      continue;
    }
    const arg = /^\s*([A-Za-z_$][\w$.]*)/.exec(code.slice(i + 1, close - 1))?.[1];
    found.push({ index: m.index, what: arg ? `injects ${arg} (\`${callee}(${arg})\`)` : `injects a dependency (\`${callee}(...)\`)` });
  }
  return found;
}

// The class whose `class` keyword is at code[index]: { name, index, open, end, base }.
// open: its body's "{"; end: the index after its "}"; base: { name, member, call } of its
// `extends` clause (extends ns.Base gives member Base, extends Mixin(Base) call true), or null.
function classAt(code, index) {
  let i = skipSpace(code, index + "class".length);
  const name = /^[A-Za-z_$][\w$]*/.exec(code.slice(i))?.[0] ?? null;
  if (name) i += name.length;
  // The heritage clause runs to the body's "{", past type arguments and calls.
  let open = i;
  while (open < code.length && code[open] !== "{") {
    if (code[open] === "<") {
      const after = skipTypeArgs(code, open);
      open = after < 0 ? open + 1 : after;
    } else if (code[open] === "(") open = matching(code, open, "(", ")");
    else open++;
  }
  const ext = /\bextends\s+([A-Za-z_$][\w$]*)(?:\s*\.\s*([A-Za-z_$][\w$]*))?\s*(\()?/.exec(code.slice(i, open));
  const base = ext ? { name: ext[1], member: ext[2] ?? null, call: Boolean(ext[3]) } : null;
  return { name, index, open, end: matching(code, open, "{", "}"), base };
}

// The class `name` declared in code ("default": the `export default class`), or null.
function namedClass(code, name) {
  if (name === "default") {
    const m = /\bexport\s+default\s+(?:abstract\s+)?class\b/.exec(code);
    return m ? classAt(code, m.index + m[0].length - "class".length) : null;
  }
  const m = new RegExp(`(?<![\\w$.])class\\s+${escapeRe(name)}(?![\\w$])`).exec(code);
  return m ? classAt(code, m.index) : null;
}

// A component's class: the class with the component's name, else the first class after
// an @Component decorator, or null.
function componentClass(code, name) {
  const named = namedClass(code, name);
  if (named) return named;
  const deco = /@Component\s*\(/.exec(code);
  if (!deco) return null;
  const cls = /(?<![\w$.])class\b/g;
  cls.lastIndex = matching(code, deco.index + deco[0].length - 1, "(", ")");
  const m = cls.exec(code);
  return m ? classAt(code, m.index) : null;
}

// The parameters of the class's own constructor (in its body, not in a nested class or
// function), as [{ index, text }].
function constructorParams(code, cls) {
  let depth = 0;
  for (let j = cls.open + 1; j < cls.end - 1; j++) {
    const ch = code[j];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (depth === 0 && code.startsWith("constructor", j) && !/[\w$.]/.test(code[j - 1]) && !/[\w$]/.test(code[j + 11] ?? "")) {
      const open = skipSpace(code, j + "constructor".length);
      if (code[open] !== "(") continue;
      const close = matching(code, open, "(", ")") - 1;
      const params = [];
      let start = open + 1;
      let nesting = 0;
      for (let k = open + 1; k <= close; k++) {
        const c = code[k];
        if ("(<[{".includes(c)) nesting++;
        else if (")]}".includes(c) || (c === ">" && code[k - 1] !== "=")) nesting--;
        if (k === close || (c === "," && nesting === 0)) {
          const param = code.slice(start, k);
          if (param.trim() !== "") params.push({ index: start + (param.length - param.trimStart().length), text: param.replace(/\s+/g, " ").trim() });
          start = k + 1;
        }
      }
      return params;
    }
  }
  return [];
}

// A source file read for the check: { rel, abs, code, imports }, or null when it can't be read.
function readUnit(root, abs) {
  let source;
  try {
    if (!statSync(abs).isFile()) return null;
    source = readFileSync(abs, "utf8");
  } catch {
    return null;
  }
  const code = tsCodeOnly(source);
  return { rel: projectPath(root, abs), abs, code, imports: importsOf(code, source) };
}

// The file a relative module name points at from the folder dir: the name itself, with
// .ts or .mts, its .js spelled .ts, or its index.ts.
function resolveModule(root, dir, spec) {
  const base = path.resolve(dir, spec);
  const candidates = [base, `${base}.ts`, `${base}.mts`, base.replace(/\.m?js$/, (ext) => (ext === ".mjs" ? ".mts" : ".ts")), path.join(base, "index.ts")];
  for (const abs of candidates) {
    const unit = readUnit(root, abs);
    if (unit) return unit;
  }
  return null;
}

// The class a class extends: { unit, cls }, or { problem } when the hook can't read it.
function baseClass(root, unit, base) {
  const label = base.member ? `${base.name}.${base.member}` : base.name;
  if (base.call) return { problem: `extends ${label}(...), a class built by a call, which the hook can't check` };
  const imported = unit.imports.get(base.name);
  if (!imported) {
    const local = base.member ? null : namedClass(unit.code, base.name);
    return local ? { unit, cls: local } : { problem: `extends ${label}, which is neither a class of ${unit.rel} nor imported` };
  }
  const exported = base.member ? (imported.imported === "*" ? base.member : null) : imported.imported;
  if (!exported) return { problem: `extends ${label}, which the hook can't follow` };
  if (!imported.from.startsWith(".")) {
    return { problem: `extends ${label} from "${imported.from}", a package the hook doesn't read, so it can't check that the base class injects nothing` };
  }
  const next = resolveModule(root, path.dirname(unit.abs), imported.from);
  if (!next) return { problem: `extends ${label} from "${imported.from}", which is no file the hook can read` };
  const cls = namedClass(next.code, exported);
  if (!cls) return { problem: `extends ${label}, but ${next.rel} has no class ${exported === "default" ? "exported as default" : exported}` };
  return { unit: next, cls };
}

// The injections of a presentational component's file: inject() and inject*() calls
// anywhere in the file, its component class's constructor parameters, and the same
// in each base class it extends through relative imports (or in the same file), followed
// until a class extends nothing or one already checked. A file that is missing, belongs to
// no ui ticket (when tickets are given), or has no component class, is a finding too: it
// can't be checked. Comments and string literals are ignored. Returns "file:line: ..."
// findings (just "file: ..." when there is no line).
export function presentationalInjections(root, presentational = [], tickets = null) {
  const findings = [];
  const tail = "; take the data through input() and report events through output(), and let its smart parent inject the state";
  const uiFiles = tickets ? new Set(asArray(tickets).filter((t) => t?.layer === "ui").flatMap((t) => asArray(t.files))) : null;
  for (const { name, file } of presentational) {
    const lead = `${name} is presentational in the approved component tree, but`;
    if (!file) {
      findings.push(`${lead} the approved architecture gives it no file, so the hook can't check it${tail}`);
      continue;
    }
    const rel = projectPath(root, file);
    if (uiFiles && !uiFiles.has(rel)) {
      findings.push(`${rel}: ${lead} ${rel} is in no ui ticket of the approved architecture, so the hook can't hold it to the tree${tail}`);
      continue;
    }
    const unit = readUnit(root, path.resolve(root, rel));
    if (!unit) {
      findings.push(`${rel}: ${lead} ${rel} does not exist or can't be read; its ui ticket builds it there${tail}`);
      continue;
    }
    const at = (u, index, what) => findings.push(`${u.rel}:${lineOf(u.code, index)}: ${lead} ${what}${tail}`);
    for (const call of injectionCalls(unit.code, unit.imports)) at(unit, call.index, `it ${call.what}`);
    const cls = componentClass(unit.code, name);
    if (!cls) {
      findings.push(`${rel}: ${lead} ${rel} has no class ${name} and no @Component class, so the hook can't check its constructor${tail}`);
      continue;
    }
    const seen = new Set();
    let current = { unit, cls };
    let subject = "it";
    while (current) {
      const key = `${current.unit.abs}#${current.cls.index}`;
      if (seen.has(key)) break;
      seen.add(key);
      const { unit: u, cls: c } = current;
      for (const p of constructorParams(u.code, c)) at(u, p.index, `${subject} has the constructor parameter \`${p.text}\` (constructor injection)`);
      // The component's own file was searched whole above.
      if (u.abs !== unit.abs) for (const call of injectionCalls(u.code, u.imports, c.open, c.end)) at(u, call.index, `${subject} ${call.what}`);
      if (!c.base) break;
      const next = baseClass(root, u, c.base);
      if (next.problem) {
        at(u, c.index, `${subject} ${next.problem}`);
        break;
      }
      current = next;
      subject = `its base class ${next.cls.name ?? "(default export)"}`;
    }
  }
  return findings;
}
