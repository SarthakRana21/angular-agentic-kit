// Tests for plugins/angular-kit/lib/check-commands.mjs: the plain check commands the
// build team may run without a permission prompt. Run: node --test tests/check-commands.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { isCheckCommand, npxBinary } from "../plugins/angular-kit/lib/check-commands.mjs";

const accepts = (commands) => {
  for (const command of commands) assert.equal(isCheckCommand(command), true, JSON.stringify(command));
};
const refuses = (commands) => {
  for (const command of commands) assert.equal(isCheckCommand(command), false, JSON.stringify(command));
};

test("accepts the type-check", () => {
  accepts([
    "npx tsc --noEmit",
    "npx tsc --noEmit -p tsconfig.app.json",
    "npx tsc -p tsconfig.app.json --noEmit",
    "npx tsc --noEmit --project tsconfig.spec.json",
    "npx tsc --project tsconfig.json --noEmit",
    "npx tsc --noEmit -p projects/shop/tsconfig.lib.json",
    "npx tsc --noEmit -p ./tsconfig.app.json",
    "npx tsc --noEmit -p projects\\shop\\tsconfig.app.json",
    "  npx tsc --noEmit -p tsconfig.app.json  ",
    "\tnpx\ttsc  --noEmit\t",
  ]);
});

test("accepts ng test, ng build and ng lint, with and without npx", () => {
  accepts([
    "npx ng test",
    "npx ng test --watch=false --browsers=ChromeHeadless",
    "ng test --browsers=ChromeHeadless --include src/app/foo.spec.ts",
    "ng test",
    "npx ng test --watch=false",
    "ng test --no-watch",
    "npx ng test --watch=false --include src/app/foo.spec.ts",
    "npx ng test --include=src/app/foo.spec.ts --include src/app/bar --no-watch",
    "ng test --include src\\app\\foo.spec.ts --watch=false",
    "npx ng build",
    "ng build",
    "npx ng build -c production",
    "ng build --configuration development",
    "npx ng build --configuration=production",
    "npx ng lint",
    "ng lint",
  ]);
});

test("accepts the build, test and lint scripts of npm, pnpm, yarn and bun", () => {
  for (const pm of ["npm", "pnpm", "yarn", "bun"]) {
    accepts([
      `${pm} run build`,
      `${pm} run test`,
      `${pm} test`,
      `${pm} test --`,
      `${pm} test -- --watch=false`,
      `${pm} run test -- --no-watch --include src/app/foo.spec.ts`,
      `${pm} test -- --include=src/app/foo.spec.ts`,
      `${pm} run build -- -c production`,
      `${pm} run build -- --configuration=production`,
      `${pm} test -- --watch=false --browsers=ChromeHeadless`,
      `${pm} run lint`,
    ]);
  }
});

test("accepts git status and git diff with read-only flags", () => {
  accepts([
    "git status",
    "git status --short",
    "git status -s",
    "git status --porcelain --untracked-files=all",
    "git status -u",
    "git diff",
    "git diff --stat",
    "git diff --name-only",
    "git diff --name-status --cached",
    "git diff --staged --no-color",
    "git diff --stat -- src/app/foo.ts src/app/bar.ts",
    "git diff -- src/app",
    "git diff --",
  ]);
});

test("accepts PowerShell-style commands, which use the same grammar", () => {
  accepts([
    "npx tsc --noEmit -p tsconfig.app.json",
    "npx ng test --watch=false --include src\\app\\items\\items.spec.ts",
    "git diff --stat -- src\\app\\app.ts",
    "npm test -- --watch=false\t",
  ]);
});

test("refuses chained, piped and redirected commands", () => {
  refuses([
    "npx ng test; echo x",
    'npx ng test --watch=false; "exit=$LASTEXITCODE"',
    "cd x && npx tsc --noEmit",
    "npx tsc --noEmit && git status",
    "npx tsc --noEmit || true",
    "npx tsc --noEmit & calc",
    "npx tsc --noEmit | tee out.txt",
    "npx tsc --noEmit > out.txt",
    "npx tsc --noEmit 2>&1",
    "npx tsc --noEmit < input.txt",
    "git status\nrm -rf src",
    "git status\r\nrm -rf src",
    "git status\rrm -rf src",
    "git status\n",
    "npx ng build `whoami`",
    "npx ng build -c $(whoami)",
    "npx ng build -c $env:CONFIG",
    "npx ng build -c ${CONFIG}",
    "npx ng test --include %TEMP%",
    "npx ng build -c (Get-Item x)",
    "git status { }",
  ]);
});

test("refuses quotes, globs and other shell syntax", () => {
  refuses([
    'npx tsc --noEmit -p "tsconfig.app.json"',
    "npx tsc --noEmit -p 'tsconfig.app.json'",
    "npx ng test --include src/**/*.spec.ts",
    "npx ng test --include src/app/foo?.spec.ts",
    "npx ng test --include src/[ab].spec.ts",
    "npx ng test --include ~/x.spec.ts",
    "git status # comment",
    "git status !!",
    "npx ng test --include @args",
    "npx ng test --include a,b",
    "npx tsc --noEmit -p tsconfig.app.json\\",
    "npx tsc --noEmit -p a\\ tsconfig.json",
    "npx\u00a0tsc --noEmit",
    "npx tsc --noEmit\u2028",
    "",
    "   ",
  ]);
});

test("refuses tsc that may write files or read other files", () => {
  refuses([
    "npx tsc",
    "tsc --noEmit",
    "npx tsc -p tsconfig.app.json",
    "npx tsc --noEmit -b",
    "npx tsc --noEmit --build",
    "npx tsc -b tsconfig.json",
    "npx tsc --noEmit --noEmit",
    "npx tsc --noemit",
    "npx tsc --noEmit=false",
    "npx tsc --noEmit --outDir dist",
    "npx tsc --noEmit --watch",
    "npx tsc --noEmit -p",
    "npx tsc --noEmit -p tsconfig.app.json -p tsconfig.spec.json",
    "npx tsc --noEmit -p .env",
    "npx tsc --noEmit -p src",
    "npx tsc --noEmit -p secrets.json",
    "npx tsc --noEmit -p ../other/tsconfig.json",
    "npx tsc --noEmit -p /etc/tsconfig.json",
    "npx tsc --noEmit -p \\\\server\\share\\tsconfig.json",
    "npx tsc --noEmit -p //server/share/tsconfig.json",
    "npx tsc --noEmit -p C:/repo/tsconfig.json",
    "npx tsc --noEmit -p \\-b/tsconfig.json",
    "npx tsc --noEmit src/app/app.ts",
    "npx --yes tsc --noEmit",
    "npx -p typescript tsc --noEmit",
    "NPX tsc --noEmit",
  ]);
});

test("refuses other ng commands and flags", () => {
  refuses([
    "npx ng serve",
    "ng serve",
    "npx ng deploy",
    "npx ng add @angular/material",
    "npx ng update",
    "npx ng generate component x",
    "npx ng e2e",
    "npx ng test --watch",
    "npx ng test --watch=true",
    "npx ng test --browsers=Chrome",
    "npx ng test --browsers ChromeHeadless",
    "npx ng test --browsers=chromeheadless",
    "npx ng test --browsers=ChromeHeadless,Firefox",
    "npx ng lint --fix",
    "ng lint --fix=true",
    "npx ng lint my-project",
    "npx ng lint --format json",
    "npx ng lint --output-file lint.txt",
    "npx ng test my-project",
    "npx ng test --include",
    "npx ng test --include=",
    "npx ng test --include --watch=true",
    "npx ng test --include ../outside.spec.ts",
    "npx ng test --include .env",
    "npx ng test --include=src/.git/x.spec.ts",
    "npx ng test --include \\-\\-watch=true",
    "npx ng test --karma-config karma.conf.js",
    "npx ng test --code-coverage",
    "npx ng build --watch",
    "npx ng build -c",
    "npx ng build -c production -c development",
    "npx ng build --configuration=",
    "npx ng build -c -prod",
    "npx ng build --output-path ../outside",
    "npx ng build --base-href x",
    "npx ng build production",
    "Ng test",
    "ng Test",
  ]);
});

test("refuses other package manager commands and script tails", () => {
  refuses([
    "npm run deploy",
    "npm run start",
    "npm run lint --fix",
    "npm run lint -- --fix",
    "npm run lint --",
    "npm lint",
    "npm test -- --browsers=Firefox",
    "npm install",
    "npm i",
    "npm ci",
    "npm publish",
    "npm exec tsc",
    "npm run",
    "npm",
    "npm run build -- --watch=false",
    "npm run build -- --output-path dist",
    "npm run build extra",
    "npm test --watch=false",
    "npm test -- --code-coverage",
    "npm test -- -- --watch=false",
    "npm run test -- --include ../x.spec.ts",
    "yarn",
    "yarn add left-pad",
    "pnpm dlx tsc",
    "bunx tsc --noEmit",
    "bun run deploy",
    "npm --prefix ../other run build",
  ]);
});

test("refuses git commands and flags outside the read-only list", () => {
  refuses([
    "git diff --ext-diff",
    "git diff --textconv",
    "git diff --output=x.txt",
    "git diff --output x.txt",
    "git -c x=y status",
    "git -c core.fsmonitor=evil status",
    "git -C .. status",
    "git --no-pager diff",
    "git diff HEAD",
    "git diff main..feature",
    "git diff src/app/app.ts",
    "git diff -- ../outside",
    "git diff -- .env",
    "git diff -- /etc/passwd",
    "git status --ignored",
    "git status -uall",
    "git status src",
    "git log",
    "git add .",
    "git commit -m x",
    "git checkout -- src",
    "git stash",
    "git reset --hard",
    "git clean -fd",
    "git",
    "Git status",
  ]);
});

test("refuses other programs and non-string input", () => {
  refuses(["rm -rf src", "node -e x", "ls", "Get-ChildItem src", "echo npx tsc --noEmit", "sudo npx tsc --noEmit"]);
  for (const value of [undefined, null, 42, ["git", "status"], { command: "git status" }]) {
    assert.equal(isCheckCommand(value), false, String(value));
  }
});

test("npxBinary names the local binary an accepted npx command runs", () => {
  const cases = [
    ["npx tsc --noEmit -p tsconfig.app.json", "tsc"],
    ["  npx\tng test --watch=false", "ng"],
    ["npx ng build -c production", "ng"],
    ["npx ng lint", "ng"],
    ["ng test", null],
    ["npm test", null],
    ["git status", null],
    ["npx tsc", null],
    ["npx ng serve", null],
    ["npx cowsay hi", null],
    ["npx tsc --noEmit; echo x", null],
    [undefined, null],
  ];
  for (const [command, expected] of cases) assert.equal(npxBinary(command), expected, JSON.stringify(command));
});
