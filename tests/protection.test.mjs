// Tests for plugins/angular-kit/lib/protection.mjs: protected config paths and
// deleting shell commands. Run: node --test tests/protection.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { deletionCommands, isProtectedConfig } from "../plugins/angular-kit/lib/protection.mjs";

test("isProtectedConfig flags workspace config files", () => {
  const cases = [
    ["angular.json", true],
    ["tsconfig.json", true],
    ["tsconfig.app.json", true],
    ["tsconfig.spec.json", true],
    ["src/tsconfig.app.json", true],
    ["projects/lib/tsconfig.lib.json", true],
    ["projects/lib/tsconfig.lib.prod.json", true],
    ["apps/shop/angular.json", true],
    ["./angular.json", true],
    ["src\\tsconfig.app.json", true],
    ["Angular.JSON", true],
    ["src/environments/environment.prod.ts", true],
    ["projects/admin/src/environments/environment.prod.ts", true],
    ["src/environments/environment.ts", false],
    ["src/environments/environment.development.ts", false],
    ["angular.json.bak", false],
    ["my-angular.json", false],
    ["tsconfig.json.orig", false],
    ["src/app/tsconfig.ts", false],
    ["package.json", false],
    ["src/app/app.ts", false],
    ["lib/src/environments/environment.prod.ts", false],
    ["", false],
  ];
  for (const [file, expected] of cases) assert.equal(isProtectedConfig(file), expected, file);
});

test("deletionCommands finds deleting commands in bash", () => {
  const cases = [
    ["rm -rf dist", ["rm -rf dist"]],
    ["npm run build && rm -rf dist", ["rm -rf dist"]],
    ["ls; rm a.txt || echo failed", ["rm a.txt"]],
    ["sudo rm -rf /var/cache/app", ["sudo rm -rf /var/cache/app"]],
    ["sudo -u root rm x", ["sudo -u root rm x"]],
    ["find . -name '*.log' | xargs rm", ["xargs rm"]],
    ["find . -name '*.log' -print0 | xargs -0 -n 1 rm -f", ["xargs -0 -n 1 rm -f"]],
    ["FOO=1 BAR=2 rm x", ["FOO=1 BAR=2 rm x"]],
    ["env FOO=1 rm x", ["env FOO=1 rm x"]],
    ["command rm x", ["command rm x"]],
    ["nohup rm -rf big &", ["nohup rm -rf big"]],
    ["time rm -rf node_modules", ["time rm -rf node_modules"]],
    ["/bin/rm x", ["/bin/rm x"]],
    ["rm.exe x", ["rm.exe x"]],
    ["\\rm x", ["\\rm x"]],
    ["rmdir empty", ["rmdir empty"]],
    ["unlink link", ["unlink link"]],
    ["shred -u secret", ["shred -u secret"]],
    ["git rm src/a.ts", ["git rm src/a.ts"]],
    ["git -C x rm --cached f", ["git -C x rm --cached f"]],
    ["git clean -fdx", ["git clean -fdx"]],
    ["find . -name '*.tmp' -delete", ["find . -name '*.tmp' -delete"]],
    ["find dist -type f -exec rm {} \\;", ["find dist -type f -exec rm {} \\;"]],
    ["find dist -exec rm -f {} +", ["find dist -exec rm -f {} +"]],
    ["cmd /c del foo", ["cmd /c del foo"]],
    ['cmd.exe /C "del /q foo"', ['cmd.exe /C "del /q foo"']],
    ["bash -c 'rm -rf out'", ["bash -c 'rm -rf out'"]],
    ['pwsh -Command "Remove-Item foo"', ['pwsh -Command "Remove-Item foo"']],
    ["echo $(rm x)", ["rm x"]],
    ['echo "$(rm x)"', ["rm x"]],
    ["echo `rm x`", ["rm x"]],
    ["(cd dist && rm -rf assets)", ["rm -rf assets"]],
    ["if [ -d out ]; then rm -r out; fi", ["then rm -r out"]],
    ["for f in *.bak; do rm \"$f\"; done", ['do rm "$f"']],
    ["npm test\nrm -f coverage.json", ["rm -f coverage.json"]],
    ["ls && \\\nrm x", ["rm x"]],
    ["rm x 2>&1 | tee log", ["rm x 2>&1"]],
    ["rm {a,b}.txt", ["rm {a,b}.txt"]],
    ['"rm" x', ['"rm" x']],
    ["{ rm x; }", ["rm x"]],
  ];
  for (const [command, expected] of cases) assert.deepEqual(deletionCommands(command, "bash"), expected, command);
});

test("deletionCommands finds deleting commands in PowerShell", () => {
  const cases = [
    ["Remove-Item -Recurse foo", ["Remove-Item -Recurse foo"]],
    ["remove-item foo -Force", ["remove-item foo -Force"]],
    ["ri foo", ["ri foo"]],
    ["rm foo", ["rm foo"]],
    ["RMDIR foo", ["RMDIR foo"]],
    ["del foo", ["del foo"]],
    ["erase foo", ["erase foo"]],
    ["rd /s /q foo", ["rd /s /q foo"]],
    ["Get-ChildItem *.log | Remove-Item", ["Remove-Item"]],
    ["npm run build; Remove-Item dist -Recurse", ["Remove-Item dist -Recurse"]],
    ["Get-ChildItem | ForEach-Object { Remove-Item $_.FullName }", ["Remove-Item $_.FullName"]],
    ["if (Test-Path out) { Remove-Item out -Recurse }", ["Remove-Item out -Recurse"]],
    ["Microsoft.PowerShell.Management\\Remove-Item x", ["Microsoft.PowerShell.Management\\Remove-Item x"]],
    ['[System.IO.File]::Delete("a.txt")', ['[System.IO.File]::Delete("a.txt")']],
    ["[System.IO.Directory]::Delete('out', $true)", ["[System.IO.Directory]::Delete('out', $true)"]],
    ['[IO.File]::Delete("a.txt")', ['[IO.File]::Delete("a.txt")']],
    ['$null = [System.IO.File]::Delete("a.txt")', ['$null = [System.IO.File]::Delete("a.txt")']],
    ["cmd /c del foo", ["cmd /c del foo"]],
    ['& "C:\\Program Files\\Git\\usr\\bin\\rm.exe" x', ['"C:\\Program Files\\Git\\usr\\bin\\rm.exe" x']],
    ["git rm -r old", ["git rm -r old"]],
    ["Write-Output $(Remove-Item x)", ["Remove-Item x"]],
  ];
  for (const [command, expected] of cases) assert.deepEqual(deletionCommands(command, "powershell"), expected, command);
});

test("deletionCommands ignores commands that don't delete files", () => {
  const bash = [
    "npm rm lodash",
    "npm uninstall lodash",
    "bun remove lodash",
    "pnpm remove lodash",
    "yarn remove lodash",
    'echo "rm -rf /"',
    "echo 'rm -rf /'",
    'echo "git rm x"',
    'git commit -m "git rm the old files"',
    "docker rm c1",
    "grep rm file",
    "git status",
    "git rmdir x",
    "git clean -n",
    "git clean --dry-run -d",
    "npx ng build",
    "ls -la",
    "form x",
    "perform x",
    "rmx file",
    "./rm-old.sh",
    "ri Array",
    "command -v rm",
    "# rm -rf dist",
    "cat file.txt # rm it later",
    "echo hi > rm",
    "echo $((1<<2)) && ls",
    "",
    "git commit -F - <<'EOF'\nRemove the build\nrm -rf dist\nEOF",
    'git commit -m "$(cat <<\'EOF\'\nCleanup (part 1)\nrm stale files\nEOF\n)"',
    "find . -name '*.ts' -exec grep -l rm {} \\;",
    "bash -c 'npm test'",
  ];
  for (const command of bash) assert.deepEqual(deletionCommands(command, "bash"), [], command);

  const powershell = [
    "npm rm lodash",
    'Write-Host "Remove-Item foo"',
    "Write-Host 'rm -rf /'",
    'Write-Host("rm")',
    '"rm"',
    "Get-ChildItem -Recurse",
    "Clear-Content log.txt",
    "Remove-ItemProperty -Path HKCU:\\x -Name y",
    "docker rm c1",
    "git status",
    "# Remove-Item foo",
    "<# Remove-Item foo #> Get-Date",
    "npx ng build",
  ];
  for (const command of powershell) assert.deepEqual(deletionCommands(command, "powershell"), [], command);
});

test("deletionCommands checks Windows and PowerShell names case-insensitively", () => {
  assert.deepEqual(deletionCommands("CMD /C DEL foo", "powershell"), ["CMD /C DEL foo"]);
  assert.deepEqual(deletionCommands("REMOVE-ITEM foo", "powershell"), ["REMOVE-ITEM foo"]);
  assert.deepEqual(deletionCommands("RI foo", "powershell"), ["RI foo"]);
});

test("deletionCommands treats an unknown shell as bash", () => {
  assert.deepEqual(deletionCommands("rm x", "zsh"), ["rm x"]);
  assert.deepEqual(deletionCommands("rm x"), ["rm x"]);
});
