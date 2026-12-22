// Starts Playwright MCP (@playwright/mcp, pinned) with `node` from a copy installed once in
// the plugin's data folder, passing on the arguments .mcp.json gives it. e2e-tester drives
// it; the guardrail checks every call (hooks/checks/browser.mjs). It uses the installed
// Google Chrome. stdout carries the MCP protocol, so messages go to stderr.

import { spawn } from "node:child_process";
import path from "node:path";
import { installPackage } from "../lib/npm-install.mjs";
import { readJson } from "../lib/project-versions.mjs";

const NAME = "@playwright/mcp";
const VERSION = "0.0.87";
const BIN = "playwright-mcp";

const packageDir = installPackage(NAME, VERSION, path.join("playwright-mcp", VERSION));
const bin = readJson(path.join(packageDir, "package.json"))?.bin;
const entry = typeof bin === "string" ? bin : bin?.[BIN];

const child = spawn(process.execPath, [path.join(packageDir, entry), ...process.argv.slice(2)], { stdio: "inherit" });
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
