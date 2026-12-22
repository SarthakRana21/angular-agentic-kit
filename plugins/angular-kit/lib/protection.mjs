// Protection checks shared by the hooks: workspace config files that need the
// human's approval before an edit, and shell commands that delete files, so the
// human is asked first.

// ---------- protected config files ----------

const ENV_PROD = /^(?:projects\/[^/]+\/)?src\/environments\/environment\.prod\.ts$/i;

// True for workspace config files that need the human's explicit approval to edit:
// angular.json and any tsconfig*.json in any folder, and the production environment
// file of the root app or of a projects/<name> app. Case is ignored because Windows
// and macOS file systems are case-insensitive.
export function isProtectedConfig(projectPath = "") {
  const file = projectPath.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  const base = file.split("/").pop();
  return /^angular\.json$/i.test(base) || /^tsconfig[^/]*\.json$/i.test(base) || ENV_PROD.test(file);
}

// ---------- shell command parsing ----------

const ESCAPE = { bash: "\\", powershell: "`", cmd: "^" };

// Skips the bodies of the here-documents opened on the line that just ended.
// `i` is the index after the newline. Returns the index after the last body.
function skipHeredocs(src, i, heredocs) {
  for (const { delim, strip } of heredocs) {
    while (i < src.length) {
      const nl = src.indexOf("\n", i);
      const lineEnd = nl < 0 ? src.length : nl;
      let line = src.slice(i, lineEnd).replace(/\r$/, "");
      if (strip) line = line.replace(/^\t+/, "");
      i = lineEnd + 1;
      if (line === delim) break;
    }
  }
  heredocs.length = 0;
  return Math.min(i, src.length);
}

// Reads a here-document delimiter after `<<` or `<<-`. Returns null when the text
// isn't one (a `1<<2` shift, for instance).
function heredocDelimiter(src, i) {
  let j = i;
  const strip = src[j] === "-";
  if (strip) j++;
  while (src[j] === " " || src[j] === "\t") j++;
  let delim = "";
  while (j < src.length && !/[\s;|&()<>]/.test(src[j])) {
    const c = src[j];
    if (c === "'" || c === '"') {
      const close = src.indexOf(c, j + 1);
      const stop = close < 0 ? src.length : close;
      delim += src.slice(j + 1, stop);
      j = stop + 1;
    } else if (c === "\\") {
      delim += src[j + 1] ?? "";
      j += 2;
    } else {
      delim += c;
      j++;
    }
  }
  return /^[A-Za-z_][\w-]*$/.test(delim) ? { delim, strip, end: j } : null;
}

// Splits `src` from `pos` into simple commands and appends them to `out`, each as
// { tokens: [{ text, quotedStart }], called, text }. Command and process
// substitutions, subshells and script blocks are parsed into `out` as commands of
// their own. Stops at `closer` (")", "}" or "`") and returns its index, or the
// length of `src` when there is none.
function parse(src, pos, shell, closer, out) {
  const esc = ESCAPE[shell];
  const heredocs = [];
  let tokens = [];
  let word = null;
  let quotedStart = false;
  let braces = 0;
  let start = -1;
  let called = false;

  const flush = () => {
    if (word !== null) tokens.push({ text: word, quotedStart });
    word = null;
    quotedStart = false;
    braces = 0;
  };
  const end = (at) => {
    flush();
    if (tokens.length > 0) out.push({ tokens, called, text: src.slice(start, at).trim() });
    tokens = [];
    start = -1;
    called = false;
  };
  const begin = (at, quoted = false) => {
    if (start < 0) start = at;
    if (word === null) {
      word = "";
      quotedStart = quoted;
    }
  };

  let i = pos;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];

    if (closer && c === closer && !(closer === "}" && braces > 0)) {
      end(i);
      return i;
    }
    if (c === "\n") {
      end(i);
      i = skipHeredocs(src, i + 1, heredocs);
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      flush();
      i++;
      continue;
    }
    if (c === esc) {
      if (next === "\n") i += 2;
      else if (next === "\r" && src[i + 2] === "\n") i += 3;
      else {
        begin(i);
        word += next ?? "";
        i += 2;
      }
      continue;
    }
    if (c === "#" && word === null && shell !== "cmd") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "<" && next === "#" && word === null && shell === "powershell") {
      const close = src.indexOf("#>", i + 2);
      i = close < 0 ? src.length : close + 2;
      continue;
    }
    if (c === "<" && next === "<" && src[i + 2] !== "<" && shell === "bash") {
      const doc = heredocDelimiter(src, i + 2);
      if (doc) {
        flush();
        heredocs.push(doc);
        i = doc.end;
        continue;
      }
    }

    if (c === "'" && shell !== "cmd") {
      begin(i, word === null);
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === "'" && shell === "powershell" && src[j + 1] === "'") {
          word += "'";
          j += 2;
        } else if (src[j] === "'") break;
        else word += src[j++];
      }
      i = j + 1;
      continue;
    }

    if (c === '"') {
      begin(i, word === null);
      let j = i + 1;
      while (j < src.length) {
        const d = src[j];
        if (d === '"' && shell === "powershell" && src[j + 1] === '"') {
          word += '"';
          j += 2;
        } else if (d === '"') break;
        else if (d === esc && shell === "bash") {
          const e = src[j + 1] ?? "";
          if ("$`\"\\".includes(e)) word += e;
          else if (e !== "\n") word += d + e;
          j += 2;
        } else if (d === esc && shell === "powershell") {
          word += src[j + 1] ?? "";
          j += 2;
        } else if (d === "$" && src[j + 1] === "(" && shell !== "cmd") {
          const k = parse(src, j + 2, shell, ")", out);
          word += src.slice(j, k + 1);
          j = k + 1;
        } else if (d === "`" && shell === "bash") {
          const k = parse(src, j + 1, shell, "`", out);
          word += src.slice(j, k + 1);
          j = k + 1;
        } else word += src[j++];
      }
      i = j + 1;
      continue;
    }

    if (c === "$" && next === "(" && shell !== "cmd") {
      begin(i);
      const k = parse(src, i + 2, shell, ")", out);
      word += src.slice(i, k + 1);
      i = k + 1;
      continue;
    }
    if (c === "`" && shell === "bash") {
      begin(i);
      const k = parse(src, i + 1, shell, "`", out);
      word += src.slice(i, k + 1);
      i = k + 1;
      continue;
    }
    if (c === "(") {
      if (word === null) {
        end(i);
        i = parse(src, i + 1, shell, ")", out) + 1;
      } else {
        const k = parse(src, i + 1, shell, ")", out);
        word += src.slice(i, k + 1);
        i = k + 1;
      }
      continue;
    }
    if (c === ")") {
      end(i);
      i++;
      continue;
    }
    if (c === "{") {
      if (word !== null) {
        braces++;
        word += c;
        i++;
      } else if (next === "}") {
        begin(i);
        word += "{}";
        i += 2;
      } else if (shell === "bash" && /^\{[^\s;|&(){}]*(?:,|\.\.)[^\s;|&(){}]*\}/.test(src.slice(i))) {
        // Brace expansion such as `{a,b}.txt` or `{1..3}` is part of a word.
        begin(i);
        braces++;
        word += c;
        i++;
      } else {
        end(i);
        i = parse(src, i + 1, shell, "}", out) + 1;
      }
      continue;
    }
    if (c === "}") {
      if (braces > 0) {
        braces--;
        word += c;
      } else end(i);
      i++;
      continue;
    }
    if (c === ";") {
      end(i);
      i++;
      continue;
    }
    if (c === "|") {
      end(i);
      i += next === "|" ? 2 : 1;
      continue;
    }
    if (c === "&") {
      // `2>&1` and `&>file` are redirections, not separators.
      if ((word !== null && /[<>]$/.test(word)) || next === ">") {
        begin(i);
        word += c;
        i++;
        continue;
      }
      end(i);
      if (next === "&") i += 2;
      else {
        i++;
        // A single `&` in PowerShell is the call operator: `& "C:\tools\rm.exe" x`.
        if (shell === "powershell") called = true;
      }
      continue;
    }

    begin(i);
    word += c;
    i++;
  }
  end(src.length);
  return src.length;
}

// ---------- deleting commands ----------

const DELETERS = new Set(["rm", "rmdir", "unlink", "shred", "del", "erase", "rd", "remove-item"]);
// `ri` is Ruby's documentation tool outside PowerShell.
const POWERSHELL_DELETERS = new Set(["ri"]);
const DOTNET_DELETE = /^(?:\[\w+\])*\[(?:System\.)?IO\.(?:File|Directory)\]::Delete\s*\(/i;
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const POWERSHELLS = new Set(["powershell", "pwsh"]);

// Programs that run the rest of the command, with their options that take a value.
const WRAPPERS = {
  sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-D", "-U", "-r", "-t", "-T", "-R"]),
  command: new Set(),
  env: new Set(["-u", "-C"]),
  xargs: new Set(["-I", "-L", "-n", "-P", "-s", "-d", "-E", "-a"]),
  time: new Set(["-f", "-o"]),
  nohup: new Set(),
  exec: new Set(["-a"]),
};
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"]);

// "C:\Program Files\Git\usr\bin\rm.exe" -> "rm". Lowercase, because Windows and
// macOS file systems find `RM` as `rm`.
const programName = (text) => text.split(/[\\/]/).pop().replace(/\.exe$/i, "").toLowerCase();

// Index of the first token after `from` that isn't an option of a wrapper program.
function skipOptions(tokens, from, valued) {
  let i = from;
  while (i < tokens.length && tokens[i].text.startsWith("-")) {
    if (tokens[i].text === "--") return i + 1;
    i += valued.has(tokens[i].text) ? 2 : 1;
  }
  return i;
}

function gitDeletes(args) {
  let k = 0;
  while (k < args.length && args[k].text.startsWith("-")) k += GIT_VALUE_OPTIONS.has(args[k].text) ? 2 : 1;
  const sub = args[k]?.text.toLowerCase();
  if (sub === "rm") return true;
  if (sub !== "clean") return false;
  // `git clean -n` only lists what it would delete.
  return !args.slice(k + 1).some((a) => a.text === "--dry-run" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(a.text));
}

function findDeletes(args, shell) {
  if (args.some((a) => a.text === "-delete")) return true;
  return args.some((a, k) => {
    if (!/^-(?:exec|execdir|ok|okdir)$/.test(a.text)) return false;
    const rest = args.slice(k + 1);
    const stop = rest.findIndex((t) => t.text === ";" || t.text === "+");
    return deletes(stop < 0 ? rest : rest.slice(0, stop), shell, false);
  });
}

const joined = (tokens) => tokens.map((t) => t.text).join(" ");

// True when the simple command's tokens run a program that deletes files.
function deletes(tokens, shell, called) {
  let i = 0;
  while (i < tokens.length) {
    const text = tokens[i].text;
    const name = programName(text);
    if (ASSIGNMENT.test(text) || KEYWORDS.has(name)) i++;
    else if (shell === "powershell" && /^\$[\w:]+$/.test(text) && tokens[i + 1]?.text === "=") i += 2;
    else if (Object.hasOwn(WRAPPERS, name)) {
      if (name === "command" && /^-[a-zA-Z]*[vV]/.test(tokens[i + 1]?.text ?? "")) return false;
      i = skipOptions(tokens, i + 1, WRAPPERS[name]);
    } else break;
  }
  const program = tokens[i];
  if (!program) return false;
  // In PowerShell a quoted string at the start of a statement is a value, not a call.
  if (program.quotedStart && shell === "powershell" && !called) return false;
  if (DOTNET_DELETE.test(program.text)) return true;

  const name = programName(program.text);
  const args = tokens.slice(i + 1);
  if (DELETERS.has(name) || (shell === "powershell" && POWERSHELL_DELETERS.has(name))) return true;
  if (name === "git") return gitDeletes(args);
  if (name === "find") return findDeletes(args, shell);
  if (name === "cmd") {
    const k = args.findIndex((a) => /^\/[ck]$/i.test(a.text));
    return k >= 0 && deletionCommands(joined(args.slice(k + 1)), "cmd").length > 0;
  }
  if (SHELLS.has(name)) {
    const k = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a.text));
    return k >= 0 && k + 1 < args.length && deletionCommands(args[k + 1].text, "bash").length > 0;
  }
  if (POWERSHELLS.has(name)) {
    const k = args.findIndex((a) => /^-c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/i.test(a.text));
    return k >= 0 && deletionCommands(joined(args.slice(k + 1)), "powershell").length > 0;
  }
  return false;
}

// The parts of a shell command that delete files, for asking the human first.
// `shell` is "bash" (POSIX shells, Git Bash on Windows) or "powershell". Returns
// each deleting simple command, trimmed; empty when nothing deletes.
export function deletionCommands(command = "", shell = "bash") {
  const mode = ESCAPE[shell] ? shell : "bash";
  const commands = [];
  parse(command, 0, mode, null, commands);
  return commands.filter((c) => deletes(c.tokens, mode, c.called)).map((c) => c.text);
}
