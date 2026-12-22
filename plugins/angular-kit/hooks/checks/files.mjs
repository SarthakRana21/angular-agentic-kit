// What angular-agentic-kit's agents may do with the file tools and the Angular CLI MCP tools
// (PreToolUse): plan-agent and architect-agent are read-only, master-agent and
// developer-agent edit nothing, the developers write only their layer's files of the
// approved architecture; nobody reads secrets or files outside the project (except the
// skills folder and this session's own files, read-gate.mjs), nor lists them with a Glob
// pattern; only the listed Angular CLI tools are used. For every agent and normal
// sessions: edits to protected workspace configuration and the Angular CLI deploy target
// ask the human.

import path from "node:path";
import { toProjectPath } from "../../lib/integrity.mjs";
import { isInsidePath } from "../../lib/paths.mjs";
import { isProtectedConfig } from "../../lib/protection.mjs";
import { isSkillPath, SKILLS_DIR } from "../../lib/skills.mjs";
import { approvedArchitecture, DEVELOPERS, loadState } from "../../lib/workflow-state.mjs";
import { DEVELOPER_SET, FILE_WRITE_TOOLS, GUARDED, OPERATORS, READ_ONLY, READ_TOOLS, SHELL_TOOLS } from "./constants.mjs";
import { deny } from "./output.mjs";
import { isReadableOutside } from "./read-gate.mjs";
import { projectRoot } from "./util.mjs";

// Angular CLI MCP tools look like mcp__plugin_angular-agentic-kit_angular-cli__run_target
// (or mcp__angular-cli__run_target when the user registers the server themselves).
const ANGULAR_MCP_TOOL = /^mcp__.*angular-cli__(\w+)$/;
const ANGULAR_MCP_READ_ONLY = ["list_projects", "get_best_practices", "search_documentation", "find_examples"];
const angularMcpAllowed = (agent) => new Set(OPERATORS.has(agent) ? [...ANGULAR_MCP_READ_ONLY, "run_target"] : ANGULAR_MCP_READ_ONLY);

const SECRET_FILE =
  /(^|[\\/])(\.env(\.[\w.-]+)?|[^\\/]*\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)|\.npmrc|\.yarnrc\.yml|\.netrc|\.git-credentials|credentials(\.json)?|secrets?\.(json|ya?ml))$/i;
const SAFE_ENV_TEMPLATE = /(^|[\\/])\.env\.(example|sample|template|defaults)$/i;
// Looser match for Glob patterns and Grep globs such as ".env*" or "**/*.{pem,key}".
const SECRET_GLOB =
  /(^|[\\/{,*])\.env|\.(pem|key|p12|pfx|jks|keystore)\b|[{,](pem|key|p12|pfx|jks|keystore)\b|id_(rsa|dsa|ecdsa|ed25519)|\.npmrc|\.yarnrc|\.netrc|\.git-credentials|credentials|secrets?\./i;

// The plugin's skills folder is readable. A Glob pattern or Grep glob starting there
// is resolved against it, so one containing `..` could match files outside it.
const PARENT_SEGMENT = /(^|[\\/])\.\.([\\/]|$)/;
function isSkillRead(tool, args, abs) {
  const pattern = tool === "Glob" ? args.pattern : tool === "Grep" ? args.glob : "";
  return isSkillPath(abs) && !PARENT_SEGMENT.test(pattern || "");
}

// A Glob pattern segment with a wildcard, class, brace or extglob. The segments before
// the first one name a fixed folder: the pattern can match nothing above it, except
// through a `..` in or after a wildcard, whose level is unknown (`**` can be zero folders).
const GLOB_MAGIC = /[*?[\]{}]|[@!+]\(/;
// `..` as a whole segment, or as one alternative of a brace {a,..} or extglob @(a|..).
const PARENT_TOKEN = /(^|[{,(|])\.\.(?=[,})|]|$)/;

// The highest folder a Glob can list: its pattern's fixed folder, resolved against its
// path (or cwd), so `../x/**` and absolute patterns are where they point. null when a
// `..` in or after a wildcard leaves no upper bound. Both slashes separate segments, as on
// Windows.
function globReach(input) {
  const args = input.tool_input ?? {};
  const segments = String(args.pattern ?? "").split(/[\\/]/);
  const magic = segments.findIndex((segment) => GLOB_MAGIC.test(segment));
  const fixed = magic === -1 ? segments : segments.slice(0, magic);
  if (magic !== -1 && segments.slice(magic).some((segment) => PARENT_TOKEN.test(segment))) return null;
  const cwd = input.cwd || process.cwd();
  return path.resolve(args.path ? path.resolve(cwd, args.path) : cwd, fixed.join("/"));
}

// A Read, Glob or Grep of the skills folder by one of angular-agentic-kit's agents. Called only
// after checkRead and every other check have passed, so the read is allowed without
// asking the human each time. A Glob counts where its pattern reaches, so an absolute
// pattern into the skills folder counts too.
export function isAllowedSkillRead(ctx) {
  const { input, agent } = ctx;
  const { tool_name: tool, tool_input: args = {} } = input;
  if (!GUARDED.has(agent) || !READ_TOOLS.has(tool)) return false;
  if (tool === "Glob") {
    const reach = globReach(input);
    return Boolean(reach) && isSkillRead(tool, args, reach);
  }
  const target = tool === "Read" ? args.file_path : args.path;
  return Boolean(target) && isSkillRead(tool, args, path.resolve(input.cwd || process.cwd(), target));
}

function checkRead(input, agent) {
  const { tool_name: tool, tool_input: args = {} } = input;
  const cwd = input.cwd || process.cwd();
  const root = projectRoot(input);

  const target = tool === "Read" ? args.file_path : args.path;
  if (tool === "Read" && target && isReadableOutside(path.resolve(cwd, target), input)) return;
  if (target) {
    const abs = path.resolve(cwd, target);
    if (!isInsidePath(root, abs) && !isSkillRead(tool, args, abs)) {
      deny(`${agent} may only read inside the project (${root}) or angular-agentic-kit's skills (${SKILLS_DIR}); blocked ${abs}`);
    }
    if (SECRET_FILE.test(abs) && !SAFE_ENV_TEMPLATE.test(abs)) deny(`${agent} may not read secret files; blocked ${abs}`);
  }
  // A Glob pattern can lead out of its folder (`../x/**`, an absolute pattern) and can
  // find secret files by name, so check where it reaches and what it names.
  if (tool === "Glob") {
    const pattern = String(args.pattern ?? "");
    const reach = globReach(input);
    if (!reach) {
      deny(`${agent} may only read inside the project (${root}); blocked Glob pattern ${pattern}: a \`..\` in or after a wildcard can lead outside it`);
    }
    if (!isInsidePath(root, reach) && !isSkillRead(tool, args, reach)) {
      deny(`${agent} may only read inside the project (${root}) or angular-agentic-kit's skills (${SKILLS_DIR}); blocked Glob pattern ${pattern}, which reaches ${reach}`);
    }
    if (SECRET_GLOB.test(pattern) && !SAFE_ENV_TEMPLATE.test(pattern)) deny(`${agent} may not list secret files; blocked pattern ${pattern}`);
  }
  // Grep can search file contents through a glob, so check that too.
  if (tool === "Grep" && args.glob && SECRET_GLOB.test(args.glob) && !SAFE_ENV_TEMPLATE.test(args.glob)) {
    deny(`${agent} may not search secret files; blocked glob ${args.glob}`);
  }
}

function checkDeveloperWrite(input, agent) {
  const architecture = approvedArchitecture(loadState(input.session_id));
  if (!architecture) deny(`${agent} changes code only under an approved architecture, and this session has none`);
  const root = projectRoot(input);
  const target = input.tool_input?.file_path || input.tool_input?.notebook_path || "";
  const file = toProjectPath(root, path.resolve(input.cwd || root, target));
  const own = architecture.files?.[agent] || [];
  if (own.includes(file)) return;
  const other = DEVELOPERS.find((role) => role !== agent && architecture.files?.[role]?.includes(file));
  deny(
    other
      ? `${file} belongs to ${other} in the approved architecture, so ${agent} may not change it. ` +
          "If you need it changed, return status: BLOCKED and say what the other side must provide."
      : `${file} is not one of ${agent}'s files in the approved architecture. ` +
          "Return status: BLOCKED and report why it is needed, so the architecture can be revised.",
  );
}

export function onGuardedPreToolUse(ctx) {
  const { input, agent } = ctx;
  const tool = input.tool_name;
  if (READ_ONLY.has(agent) && (FILE_WRITE_TOOLS.has(tool) || SHELL_TOOLS.has(tool))) deny(`${agent} is read-only; ${tool} is not allowed`);
  if (agent === "developer-agent" && FILE_WRITE_TOOLS.has(tool)) {
    deny("developer-agent doesn't edit files; give the change to typescript-developer or ui-developer instead");
  }
  if (agent === "master-agent" && FILE_WRITE_TOOLS.has(tool)) {
    deny("master-agent doesn't edit files; code changes go through plan-agent, architect-agent and developer-agent");
  }
  if (DEVELOPER_SET.has(agent) && FILE_WRITE_TOOLS.has(tool)) checkDeveloperWrite(input, agent);
  if (READ_TOOLS.has(tool)) checkRead(input, agent);

  const mcpTool = ANGULAR_MCP_TOOL.exec(tool)?.[1];
  const allowed = angularMcpAllowed(agent);
  if (mcpTool && !allowed.has(mcpTool)) deny(`${agent} may only use these Angular CLI tools: ${[...allowed].join(", ")}; blocked ${mcpTool}`);
}

// Applies to every agent and to normal sessions.
export function checkDeploy(ctx) {
  const { input } = ctx;
  if (ANGULAR_MCP_TOOL.exec(input.tool_name || "")?.[1] !== "run_target") return;
  if (/\bdeploy\b/i.test(JSON.stringify(input.tool_input ?? {}))) {
    ctx.asks.push("this runs the deploy target through the Angular CLI. Approve only if you mean to deploy.");
  }
}

// Applies to every agent and to normal sessions.
export function checkProtectedConfig(ctx) {
  const { input } = ctx;
  if (!FILE_WRITE_TOOLS.has(input.tool_name)) return;
  const root = projectRoot(input);
  const target = input.tool_input?.file_path || input.tool_input?.notebook_path || "";
  const file = toProjectPath(root, path.resolve(input.cwd || root, target));
  if (isProtectedConfig(file)) ctx.asks.push(`${file} is workspace configuration. Approve only if you explicitly want it changed.`);
}
