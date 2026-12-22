// Plain check commands that angular-agentic-kit's build team may run without a permission
// prompt: a type-check, the Angular test, build and lint commands, the project's build,
// test and lint scripts, and git status and diff. hooks/guardrails.mjs allows them once its
// other checks have passed. Also security-agent's dependency audits (isAuditCommand, below).
//
// A hook's "allow" skips the human's permission prompt, so only one command in a fixed
// grammar is accepted, with a fixed list of flags. Anything else returns false and goes
// through the normal prompt. The grammar is the same for Bash and PowerShell.

// Letters, digits and _ . / \ = -, with spaces or tabs between words. Every character
// either shell gives a meaning is left out: chaining (; & |), redirection (< >), quotes,
// substitution and variables ($ ` ( ) { } %), globs (* ? [ ]), home (~), comments (#),
// history (!), PowerShell splatting (@) and arrays (,), and line breaks.
const PLAIN = /^[\w./\\=\- \t]+$/;
// In bash a backslash before a space or tab joins two words into one.
const JOINING_BACKSLASH = /\\(?=[ \t]|$)/;

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const GIT_STATUS_FLAGS = new Set(["--short", "-s", "--porcelain", "--untracked-files=all", "-u"]);
const GIT_DIFF_FLAGS = new Set(["--stat", "--name-only", "--name-status", "--cached", "--staged", "--no-color"]);
const CONFIGURATION_NAME = /^\w[\w-]*$/;
// Each segment starts with a letter, digit or underscore, so a value can't become a flag
// (bash turns `\-` into `-`), a dot folder or file (.env, .git), or `..`.
const PATH_SEGMENT = /^\w[\w.-]*$/;
const TSCONFIG = /^tsconfig[\w.-]*\.json$/;

// A relative path inside the project: no root, drive or UNC prefix, no `..`.
function isProjectPath(value) {
  const segments = value.split(/[\\/]/);
  if (segments[0] === "") return false;
  return segments.every((segment, i) => segment === "." || PATH_SEGMENT.test(segment) || (segment === "" && i > 0));
}

// tsc reads the -p file; a tsconfig name keeps it from echoing other files' contents.
const isTsconfigPath = (value) => isProjectPath(value) && TSCONFIG.test(value.split(/[\\/]/).pop());

// `npx tsc --noEmit`, with `-p <tsconfig>` or `--project <tsconfig>`, in any order.
// --noEmit is required: without it tsc writes files. -b/--build and the rest are refused.
function isTypeCheck(args) {
  let noEmit = 0;
  let project = 0;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--noEmit") noEmit++;
    else if ((args[i] === "-p" || args[i] === "--project") && isTsconfigPath(args[i + 1] ?? "")) {
      project++;
      i++;
    } else return false;
  }
  return noEmit === 1 && project <= 1;
}

// ng test flags: --watch=false, --no-watch, --browsers=ChromeHeadless (for Karma),
// --include <path>, --include=<path>.
const TEST_SWITCHES = new Set(["--watch=false", "--no-watch", "--browsers=ChromeHeadless"]);
function isTestFlags(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (TEST_SWITCHES.has(arg)) continue;
    if (arg === "--include" && isProjectPath(args[i + 1] ?? "")) i++;
    else if (!(arg.startsWith("--include=") && isProjectPath(arg.slice("--include=".length)))) return false;
  }
  return true;
}

// ng build flags: one of -c <name>, --configuration <name>, --configuration=<name>.
function isBuildFlags(args) {
  if (args.length === 0) return true;
  if (args.length === 2 && (args[0] === "-c" || args[0] === "--configuration")) return CONFIGURATION_NAME.test(args[1]);
  return args.length === 1 && args[0].startsWith("--configuration=") && CONFIGURATION_NAME.test(args[0].slice("--configuration=".length));
}

function isNg([command, ...flags]) {
  if (command === "test") return isTestFlags(flags);
  if (command === "build") return isBuildFlags(flags);
  // No flags at all, so no --fix.
  if (command === "lint") return flags.length === 0;
  return false;
}

// Optionally `--` and flags the script passes on to ng.
const isScriptTail = (tail, isFlags) => tail.length === 0 || (tail[0] === "--" && isFlags(tail.slice(1)));

// `<pm> run build [-- <ng build flags>]`, `<pm> run test` or `<pm> test` [-- <ng test flags>],
// and `<pm> run lint` with nothing after it.
function isScript(args) {
  if (args[0] === "run" && args[1] === "lint") return args.length === 2;
  if (args[0] === "run" && args[1] === "build") return isScriptTail(args.slice(2), isBuildFlags);
  if (args[0] === "run" && args[1] === "test") return isScriptTail(args.slice(2), isTestFlags);
  if (args[0] === "test") return isScriptTail(args.slice(1), isTestFlags);
  return false;
}

// `git status` and `git diff` with read-only flags; git diff takes paths only after `--`.
function isGit([command, ...args]) {
  if (command === "status") return args.every((arg) => GIT_STATUS_FLAGS.has(arg));
  if (command !== "diff") return false;
  const end = args.indexOf("--");
  const flags = end < 0 ? args : args.slice(0, end);
  const paths = end < 0 ? [] : args.slice(end + 1);
  return flags.every((arg) => GIT_DIFF_FLAGS.has(arg)) && paths.every(isProjectPath);
}

// True only for one plain check command in the grammar above. Case-sensitive.
export function isCheckCommand(command) {
  if (typeof command !== "string" || !PLAIN.test(command) || JOINING_BACKSLASH.test(command)) return false;
  const [program, ...args] = command.trim().split(/[ \t]+/);
  if (program === "npx" && args[0] === "tsc") return isTypeCheck(args.slice(1));
  if (program === "npx" && args[0] === "ng") return isNg(args.slice(1));
  if (program === "ng") return isNg(args);
  if (PACKAGE_MANAGERS.has(program)) return isScript(args);
  if (program === "git") return isGit(args);
  return false;
}

// The local binary an accepted `npx` check command runs (tsc or ng), or null. npx
// downloads a package that isn't installed locally without asking when it has no
// terminal, so the hook allows these only when the project has the binary.
export function npxBinary(command) {
  if (!isCheckCommand(command)) return null;
  const [program, binary] = command.trim().split(/[ \t]+/);
  return program === "npx" ? binary : null;
}

// ---------- dependency audits ----------
// security-agent may run one dependency audit, with the package manager's read-only
// flags: JSON output, production dependencies only and a minimum severity. Nothing that
// changes files (npm audit fix, pnpm audit --fix or --ignore, -i), installs, forces or
// talks to other subcommands. Same plain grammar as the check commands; each flag at most
// once. Flags as each tool documents them (npm 10 and bun 1.3 `--help`, the pnpm, yarn
// classic and yarn berry CLI pages):
//   npm audit       --json, --omit=dev | --omit dev, --audit-level=<l> | --audit-level <l>
//   pnpm audit      --json, --prod | -P, --audit-level <l> | --audit-level=<l>
//   yarn audit      --json, --groups dependencies, --level <l>            (yarn classic)
//   yarn npm audit  --json, --environment production, --severity <l>, -A | --all, -R | --recursive
//   bun audit       --json, --audit-level=<l>
export const AUDIT_LEVELS = ["low", "moderate", "high", "critical"];
const isLevel = (value) => AUDIT_LEVELS.includes(value);
const isDev = (value) => value === "dev";

// Per tool: switches (aliases share a name), and valued options with their value test
// and the forms the tool takes ("=" for --name=value, " " for --name value).
const AUDIT_GRAMMAR = {
  npm: {
    switches: { "--json": "json" },
    values: { "--omit": { test: isDev, forms: ["=", " "] }, "--audit-level": { test: isLevel, forms: ["=", " "] } },
  },
  pnpm: {
    switches: { "--json": "json", "--prod": "prod", "-P": "prod" },
    values: { "--audit-level": { test: isLevel, forms: ["=", " "] } },
  },
  yarn: {
    switches: { "--json": "json" },
    values: { "--groups": { test: (v) => v === "dependencies", forms: [" "] }, "--level": { test: isLevel, forms: [" "] } },
  },
  "yarn npm": {
    switches: { "--json": "json", "-A": "all", "--all": "all", "-R": "recursive", "--recursive": "recursive" },
    values: { "--environment": { test: (v) => v === "production", forms: [" "] }, "--severity": { test: isLevel, forms: [" "] } },
  },
  bun: {
    switches: { "--json": "json" },
    values: { "--audit-level": { test: isLevel, forms: ["="] } },
  },
};

function isAuditFlags(grammar, args) {
  const seen = new Set();
  const once = (name) => !seen.has(name) && seen.add(name);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (Object.hasOwn(grammar.switches, arg)) {
      if (!once(grammar.switches[arg])) return false;
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq < 0 ? arg : arg.slice(0, eq);
    const option = Object.hasOwn(grammar.values, name) ? grammar.values[name] : null;
    if (!option || !once(name)) return false;
    if (eq >= 0) {
      if (!option.forms.includes("=") || !option.test(arg.slice(eq + 1))) return false;
    } else {
      if (!option.forms.includes(" ") || !option.test(args[i + 1] ?? "")) return false;
      i++;
    }
  }
  return true;
}

// True only for one dependency audit in the grammar above. Case-sensitive.
export function isAuditCommand(command) {
  if (typeof command !== "string" || !PLAIN.test(command) || JOINING_BACKSLASH.test(command)) return false;
  const words = command.trim().split(/[ \t]+/);
  if (words[0] === "yarn" && words[1] === "npm" && words[2] === "audit") return isAuditFlags(AUDIT_GRAMMAR["yarn npm"], words.slice(3));
  if (!Object.hasOwn(AUDIT_GRAMMAR, words[0]) || words[1] !== "audit") return false;
  return isAuditFlags(AUDIT_GRAMMAR[words[0]], words.slice(2));
}

// An audit command in one spelling (single spaces), for comparing what security-agent
// ran with the command its report names.
export const auditCommandKey = (command) => String(command ?? "").trim().split(/[ \t]+/).join(" ");

// ---------- test server ----------
// testing-agent starts the app for the browser testers with one `ng serve` in the
// background, reachable only on this machine. Same plain grammar as the check commands;
// each flag at most once, --port required so the record names the server's port:
//   npx ng serve | ng serve
//     --port <n> | --port=<n>                                       1 to 65535, required
//     --host localhost | --host 127.0.0.1 | --host=<the same>       loopback only
//     --no-open | --open=false                                      no browser window
//     --configuration development | --configuration=development | -c development
// Nothing else: no other host (0.0.0.0 would serve the app to the network), no
// --ssl-key/--proxy-config files, no --allowed-hosts, no chaining.
const SERVE_HOSTS = new Set(["localhost", "127.0.0.1"]);
const PORT = /^[1-9]\d{0,4}$/;
const isPort = (value) => PORT.test(value) && Number(value) <= 65535;
const SERVE_GRAMMAR = {
  switches: { "--no-open": "open", "--open=false": "open" },
  values: {
    "--port": { name: "port", test: isPort },
    "--host": { name: "host", test: (v) => SERVE_HOSTS.has(v) },
    "--configuration": { name: "configuration", test: (v) => v === "development" },
    "-c": { name: "configuration", test: (v) => v === "development", spaceOnly: true },
  },
};

// The test server an `ng serve` command starts, as { npx, port, host }, or null when the
// command isn't one in the grammar above. Case-sensitive.
export function serveCommand(command) {
  if (typeof command !== "string" || !PLAIN.test(command) || JOINING_BACKSLASH.test(command)) return null;
  const words = command.trim().split(/[ \t]+/);
  const npx = words[0] === "npx";
  const [ng, serve, ...args] = npx ? words.slice(1) : words;
  if (ng !== "ng" || serve !== "serve") return null;
  const found = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (Object.hasOwn(SERVE_GRAMMAR.switches, arg)) {
      const name = SERVE_GRAMMAR.switches[arg];
      if (Object.hasOwn(found, name)) return null;
      found[name] = true;
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq < 0 ? arg : arg.slice(0, eq);
    const option = Object.hasOwn(SERVE_GRAMMAR.values, flag) ? SERVE_GRAMMAR.values[flag] : null;
    if (!option || Object.hasOwn(found, option.name)) return null;
    let value;
    if (eq >= 0) {
      if (option.spaceOnly) return null;
      value = arg.slice(eq + 1);
    } else {
      value = args[i + 1] ?? "";
      i++;
    }
    if (!option.test(value)) return null;
    found[option.name] = value;
  }
  if (!found.port) return null;
  return { npx, port: Number(found.port), host: found.host ?? "localhost" };
}

// True when the command names `ng serve` (or its alias `ng s`) anywhere, in any form, so
// a test server started any other way than the grammar above can be refused by name.
export const mentionsServe = (command) => typeof command === "string" && /(?<![\w.-])ng(?:\.cmd|\.ps1)?["']?\s+(?:serve|s)(?![\w-])/.test(command);

// ---------- visual audit ----------
// visual-tester analyses the audit collections it saved with the plugin's own analyser:
//   node <script> <file.json>... [--json]
// Each word is bare (letters, digits and _ . / : -, and in PowerShell \ too; after the
// first character also ~, as in a Windows short name C:/Users/SARTHA~1: neither shell expands
// a ~ inside a word), or quoted whole: '...' with no ' or line break (literal in bash and
// PowerShell), or "..." with no ", $, `, ! or line break, and in bash no \ (literal in
// PowerShell). A quoted word must
// end at a space, so nothing is glued to it. No other character of either shell is
// accepted: nothing chained, redirected, substituted or expanded. `--json` at most once.
// The hook checks the paths: the script must be the plugin's lib/visual-audit.mjs and
// every file a JSON file inside the evidence folder.
// Returns { script, files, json } or null.
const AUDIT_BARE = { bash: /^[\w./:-][\w./:~-]*$/, powershell: /^[\w./\\:-][\w./\\:~-]*$/ };
const AUDIT_DOUBLE = { bash: /^[^"$`!\\\r\n]*$/, powershell: /^[^"$`!\r\n]*$/ };

function auditWords(command, shell) {
  const words = [];
  let i = 0;
  while (i < command.length) {
    const ch = command[i];
    if (ch === " " || ch === "\t") {
      i++;
      continue;
    }
    let word;
    let end;
    if (ch === "'" || ch === '"') {
      end = command.indexOf(ch, i + 1);
      if (end < 0) return null;
      word = command.slice(i + 1, end);
      if (ch === "'" ? /[\r\n]/.test(word) : !AUDIT_DOUBLE[shell].test(word)) return null;
      end += 1;
      if (end < command.length && command[end] !== " " && command[end] !== "\t") return null;
    } else {
      end = i;
      while (end < command.length && command[end] !== " " && command[end] !== "\t") end++;
      word = command.slice(i, end);
      if (!AUDIT_BARE[shell].test(word)) return null;
    }
    if (word === "") return null;
    words.push(word);
    i = end;
  }
  return words;
}

export function visualAuditCommand(command, shell = "bash") {
  if (typeof command !== "string" || !Object.hasOwn(AUDIT_BARE, shell)) return null;
  // The program is the bare word node: PowerShell reads a quoted first word as a string.
  if (!/^[ \t]*node[ \t]/.test(command)) return null;
  const words = auditWords(command, shell);
  if (!words || words[0] !== "node" || words.length < 3) return null;
  const [, script, ...rest] = words;
  const json = rest.filter((word) => word === "--json").length;
  const files = rest.filter((word) => word !== "--json");
  if (json > 1 || files.length === 0 || files.some((file) => file.startsWith("-"))) return null;
  return { script, files, json: json === 1 };
}
