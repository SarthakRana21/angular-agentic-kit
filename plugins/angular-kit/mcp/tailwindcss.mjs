// Starts the Tailwind CSS MCP server with `node` from a copy installed once in the
// plugin's data folder, so a start doesn't wait on npx resolving the package
// (timings in benchmark.md).
// stdout carries the MCP protocol, so messages go to stderr.

import { spawn } from "node:child_process";
import path from "node:path";
import { installPackage } from "../lib/npm-install.mjs";
import { readJson } from "../lib/project-versions.mjs";

const NAME = "tailwindcss-mcp-server";
const VERSION = "0.1.1";

const packageDir = installPackage(NAME, VERSION, path.join(NAME, VERSION));
const bin = readJson(path.join(packageDir, "package.json"))?.bin;
const entry = typeof bin === "string" ? bin : bin?.["tailwindcss-server"];

const child = spawn(process.execPath, [path.join(packageDir, entry)], { stdio: "inherit" });
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
