// Installs npm packages into the plugin's data folder once, so servers start with
// `node` directly instead of resolving the package through npx on every start.
// Progress goes to stderr, because stdout carries the MCP/LSP protocol.

import { execFileSync, execSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const dataDir = () => process.env.CLAUDE_PLUGIN_DATA || path.join(tmpdir(), "angular-kit");

// Installs name@spec into <data folder>/<folder> unless it is already there, and
// returns the installed package's folder.
export function installPackage(name, spec, folder) {
  const installDir = path.join(dataDir(), folder);
  const packageDir = path.join(installDir, "node_modules", ...name.split("/"));
  if (existsSync(path.join(packageDir, "package.json"))) return packageDir;

  console.error(`angular-agentic-kit: installing ${name}@${spec} (first start only)`);
  mkdirSync(installDir, { recursive: true });
  const args = ["install", "--prefix", installDir, "--no-audit", "--no-fund", "--loglevel=error", `${name}@${spec}`];
  const options = { stdio: ["ignore", process.stderr, process.stderr] };
  // On Windows npm is npm.cmd, which needs a shell. Passing one command line avoids
  // Node's DEP0190 warning about args with `shell: true`. Only the arguments are
  // quoted: a quoted "npm" makes npm.cmd look for its files in the wrong folder.
  if (process.platform === "win32") execSync(`npm ${args.map((a) => `"${a}"`).join(" ")}`, options);
  else execFileSync("npm", args, options);
  return packageDir;
}
