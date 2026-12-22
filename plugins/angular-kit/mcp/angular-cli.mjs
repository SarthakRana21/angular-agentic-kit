// Starts the Angular CLI MCP server, matching the project's own Angular CLI.
//
// - Project has @angular/cli 20.1.0 or later installed: runs that CLI's `ng mcp`,
//   so best practices and docs match the project's Angular version.
// - Otherwise (older CLI, not installed, not an Angular project): runs the latest
//   CLI through npx, because `ng mcp` only exists from 20.1.0.
// If the running Node.js can't run the project's CLI, it exits with an explanation
// (the SessionStart hook shows the same message to the user).
// stdout carries the MCP protocol, so messages go to stderr.

import { spawn } from "node:child_process";
import path from "node:path";
import { cliNodeProblem } from "../lib/node-support.mjs";
import { atLeast, projectDir, projectPackage } from "../lib/project-versions.mjs";

const MCP_MIN_CLI = "20.1.0";
const cwd = projectDir();
const cli = projectPackage("@angular/cli", cwd);
const env = { ...process.env, NG_CLI_ANALYTICS: "false" };

let child;
if (cli?.installed && atLeast(cli.version, MCP_MIN_CLI)) {
  const problem = cliNodeProblem(cwd);
  if (problem) {
    console.error(`angular-agentic-kit: ${problem}`);
    process.exit(1);
  }
  console.error(`angular-agentic-kit: using the project's Angular CLI ${cli.version} for MCP`);
  child = spawn(process.execPath, [path.join(cli.dir, "bin", "ng.js"), "mcp"], { cwd, env, stdio: "inherit" });
} else {
  const reason = cli ? `project CLI ${cli.version}${cli.installed ? "" : " (not installed)"} has no MCP server` : "no Angular CLI in the project";
  console.error(`angular-agentic-kit: ${reason}; using @angular/cli@latest for MCP`);
  child = spawn("npx", ["-y", "@angular/cli@latest", "mcp"], {
    cwd,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
