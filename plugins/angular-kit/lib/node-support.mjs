// Checks whether the Node.js that runs the plugin can run the project's Angular CLI.
// Each Angular CLI release supports only some Node.js versions (its "engines" field)
// and exits at start-up on any other, which made the Angular CLI MCP server fail
// with no explanation the user could see.

import path from "node:path";
import { projectDir, projectPackage, readJson, satisfies } from "./project-versions.mjs";

// Returns a message explaining the mismatch, or null when there is none or when
// the project has no installed Angular CLI to check.
export function cliNodeProblem(dir = projectDir(), nodeVersion = process.versions.node) {
  const cli = projectPackage("@angular/cli", dir);
  if (!cli?.installed) return null;
  const range = readJson(path.join(cli.dir, "package.json"))?.engines?.node;
  if (!range || satisfies(nodeVersion, range)) return null;
  return (
    `Angular CLI ${cli.version} needs Node.js ${range}, but the \`node\` Claude Code runs is v${nodeVersion}, ` +
    "so the Angular CLI MCP server can't start. Install a supported Node.js version " +
    "(for example with nvm: `nvm install 24` then `nvm use 24`), make it the `node` on your PATH, and restart Claude Code."
  );
}
