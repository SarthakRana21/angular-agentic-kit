// Starts Chrome DevTools MCP (chrome-devtools-mcp, pinned) with `node` from a copy installed
// once in the plugin's data folder, passing on the arguments .mcp.json gives it.
// visual-tester drives it; the guardrail checks every call (hooks/checks/browser.mjs). It
// uses the installed Google Chrome. The version is pinned, so its daily npm update check is
// switched off (CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS, utils/check-for-updates.js).
// stdout carries the MCP protocol, so messages go to stderr.

import { spawn } from "node:child_process";
import path from "node:path";
import { installPackage } from "../lib/npm-install.mjs";
import { readJson } from "../lib/project-versions.mjs";

const NAME = "chrome-devtools-mcp";
const VERSION = "1.16.0";
const BIN = "chrome-devtools-mcp";

const packageDir = installPackage(NAME, VERSION, path.join(NAME, VERSION));
const bin = readJson(path.join(packageDir, "package.json"))?.bin;
const entry = typeof bin === "string" ? bin : bin?.[BIN];

const child = spawn(process.execPath, [path.join(packageDir, entry), ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env, CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: "1" },
});
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
