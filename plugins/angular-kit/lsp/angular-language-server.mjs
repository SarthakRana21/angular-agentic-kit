// Starts the Angular language server (template diagnostics), matching the
// project's Angular major version.
//
// The server only finds @angular/language-service and typescript in the folders
// passed as probe locations, and most projects don't install the language service.
// So on first start for each Angular major this installs @angular/language-server
// for that major into the plugin's data folder, then probes the project first and
// that install second. Falls back to the latest server when the project's major
// can't be determined or has no matching release.
// stdout carries the LSP protocol, so everything else goes to stderr.

import { spawn } from "node:child_process";
import path from "node:path";
import { installPackage } from "../lib/npm-install.mjs";
import { major, projectDir, projectPackage } from "../lib/project-versions.mjs";

const OLDEST_SERVER_MAJOR = 11; // first @angular/language-server release line

const project = projectDir();
const core = projectPackage("@angular/core", project);
const coreMajor = core ? major(core.version) : NaN;

const install = (label, spec) =>
  installPackage("@angular/language-server", spec, path.join("angular-language-server", label));

let serverDir;
if (coreMajor >= OLDEST_SERVER_MAJOR) {
  try {
    // "19" as an npm range means the newest 19.x release.
    serverDir = install(`v${coreMajor}`, String(coreMajor));
    console.error(`angular-agentic-kit: Angular ${core.version} in project, using language server ${coreMajor}.x`);
  } catch {
    console.error(`angular-agentic-kit: no language server for Angular ${coreMajor}, falling back to latest`);
  }
}
serverDir ??= install("latest", "latest");

const probes = `${project},${serverDir}`;
const server = spawn(
  process.execPath,
  [path.join(serverDir, "index.js"), "--stdio", "--tsProbeLocations", probes, "--ngProbeLocations", probes],
  { stdio: "inherit" },
);
server.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.kill(sig));
