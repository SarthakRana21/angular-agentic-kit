// Parses the YAML subset agents write in their output contracts: block mappings and
// sequences, flow collections, quoted and plain scalars, block scalars and comments.
// Anchors, aliases, tags, complex keys and multiple documents are rejected.

export class YamlError extends Error {
  constructor(reason, line) {
    super(`line ${line}: ${reason}`);
    this.name = "YamlError";
    this.reason = reason;
    this.line = line;
  }
}

const NULLS = new Set(["", "~", "null", "Null", "NULL"]);
const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

// A plain scalar's value: null, a boolean, a number or the text itself.
function plainValue(text) {
  if (NULLS.has(text)) return null;
  if (/^(?:true|True|TRUE)$/.test(text)) return true;
  if (/^(?:false|False|FALSE)$/.test(text)) return false;
  if (NUMBER.test(text)) return Number(text);
  return text;
}

// Sets a key without letting "__proto__" or similar touch the prototype.
function setKey(map, key, value, line) {
  if (Object.hasOwn(map, key)) throw new YamlError(`duplicate key "${key}"`, line);
  Object.defineProperty(map, key, { value, enumerable: true, writable: true, configurable: true });
}

const isItem = (content) => /^-(?:[ \t]|$)/.test(content);
const cutComment = (text) => text.replace(/[ \t]+#.*$/, "").trimEnd();
const QUOTED_KEY = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]*:(?=[ \t]|$)/;

const ESCAPES = {
  0: "\0",
  a: "\x07",
  b: "\b",
  t: "\t",
  "\t": "\t",
  n: "\n",
  v: "\v",
  f: "\f",
  r: "\r",
  e: "\x1b",
  " ": " ",
  '"': '"',
  "/": "/",
  "\\": "\\",
  N: "\u0085",
  _: " ",
  L: " ",
  P: " ",
};
const HEX_ESCAPES = { x: 2, u: 4, U: 8 };

// Reads flow collections and quoted scalars, which may continue onto later lines.
// Row 0 is `first` (the rest of the line the value starts on); row r is lines[start + r - 1].
class FlowReader {
  constructor(first, firstLine, lines = [], start = 0) {
    this.first = first;
    this.firstLine = firstLine;
    this.lines = lines;
    this.start = start;
    this.row = 0;
    this.col = 0;
  }

  text(row = this.row) {
    return row === 0 ? this.first : this.lines[this.start + row - 1].raw;
  }

  hasRow(row) {
    return row === 0 || this.start + row - 1 < this.lines.length;
  }

  line() {
    return this.row === 0 ? this.firstLine : this.lines[this.start + this.row - 1].num;
  }

  // The character `ahead` places from the cursor: "\n" between rows, "" at the end.
  peek(ahead = 0) {
    let { row, col } = this;
    for (;;) {
      const text = this.text(row);
      if (col + ahead < text.length) return text[col + ahead];
      if (col + ahead === text.length) return this.hasRow(row + 1) ? "\n" : "";
      if (!this.hasRow(row + 1)) return "";
      ahead -= text.length - col + 1;
      row += 1;
      col = 0;
    }
  }

  next() {
    if (this.col < this.text().length) this.col += 1;
    else if (this.hasRow(this.row + 1)) {
      this.row += 1;
      this.col = 0;
    }
  }

  rest() {
    return this.text().slice(this.col);
  }

  skipSpace() {
    for (;;) {
      const c = this.peek();
      if (c === " " || c === "\t" || c === "\n") this.next();
      else if (c === "#" && (this.col === 0 || /[ \t]/.test(this.text()[this.col - 1]))) this.col = this.text().length;
      else return;
    }
  }

  node() {
    this.skipSpace();
    const c = this.peek();
    if (c === "[") return this.sequence();
    if (c === "{") return this.mapping();
    if (c === '"' || c === "'") return this.quoted();
    if (c === "") throw new YamlError("the value ends early", this.line());
    if (/[&*!]/.test(c)) throw new YamlError("anchors, aliases and tags aren't supported", this.line());
    if (/[\]},]/.test(c)) throw new YamlError(`unexpected "${c}"`, this.line());
    return plainValue(this.plain());
  }

  sequence() {
    const open = this.line();
    const list = [];
    this.next();
    for (;;) {
      this.skipSpace();
      if (this.peek() === "]") {
        this.next();
        return list;
      }
      if (this.peek() === ",") throw new YamlError("empty entry in [ ]", this.line());
      if (this.peek() === "") throw new YamlError("unclosed [", open);
      list.push(this.node());
      this.skipSpace();
      const c = this.peek();
      if (c === ",") this.next();
      else if (c === "]") {
        this.next();
        return list;
      } else if (c === "") throw new YamlError("unclosed [", open);
      else if (c === ":") {
        throw new YamlError(`":" inside [ ]: close the [ opened on line ${open}, or put { } around a key: value pair`, this.line());
      }
      else throw new YamlError(`expected "," or "]", found "${c}"`, this.line());
    }
  }

  mapping() {
    const open = this.line();
    const map = {};
    this.next();
    for (;;) {
      this.skipSpace();
      const c = this.peek();
      if (c === "}") {
        this.next();
        return map;
      }
      if (c === ",") throw new YamlError("empty entry in { }", this.line());
      if (c === "") throw new YamlError("unclosed {", open);
      if (c === "[" || c === "{") throw new YamlError("a key must be a plain or quoted string", this.line());
      const at = this.line();
      const key = c === '"' || c === "'" ? this.quoted() : this.plain();
      this.skipSpace();
      let value = null;
      if (this.peek() === ":") {
        this.next();
        this.skipSpace();
        if (this.peek() !== "," && this.peek() !== "}") value = this.node();
      }
      setKey(map, key, value, at);
      this.skipSpace();
      const d = this.peek();
      if (d === ",") this.next();
      else if (d === "}") {
        this.next();
        return map;
      } else if (d === "") throw new YamlError("unclosed {", open);
      else throw new YamlError(`expected "," or "}", found "${d}"`, this.line());
    }
  }

  // A plain scalar inside a flow collection: it ends at , [ ] { }, at ": " and at " #".
  plain() {
    const at = this.line();
    let out = "";
    for (;;) {
      const c = this.peek();
      if (c === "" || /[,[\]{}]/.test(c)) break;
      if (c === ":" && /^(?:|[\s,[\]{}])$/.test(this.peek(1))) break;
      if (c === "#" && /\s$/.test(out)) break;
      out += c;
      this.next();
    }
    const text = out
      .replace(/[ \t]*\n[ \t]*/g, "\n")
      .replace(/\n+/g, (breaks) => (breaks.length === 1 ? " " : "\n".repeat(breaks.length - 1)))
      .trim();
    if (text === "") throw new YamlError("empty value", at);
    return text;
  }

  // A quoted scalar: '' escapes a single quote; double quotes take backslash escapes.
  // Line breaks fold to a space, and each blank line to "\n".
  quoted() {
    const quote = this.peek();
    const open = this.line();
    let out = "";
    this.next();
    for (;;) {
      const c = this.peek();
      if (c === "") throw new YamlError(`unclosed ${quote === '"' ? "double" : "single"} quote`, open);
      if (c === quote) {
        this.next();
        if (quote === "'" && this.peek() === "'") {
          out += "'";
          this.next();
          continue;
        }
        return out;
      }
      if (c === "\\" && quote === '"') {
        this.next();
        out += this.escape();
      } else if (c === "\n") {
        out = out.replace(/[ \t]+$/, "") + this.fold();
      } else {
        out += c;
        this.next();
      }
    }
  }

  // At a line break inside a quoted scalar: skips it and the next lines' indentation.
  fold() {
    let blank = 0;
    this.next();
    for (;;) {
      while (this.peek() === " " || this.peek() === "\t") this.next();
      if (this.peek() !== "\n") break;
      blank += 1;
      this.next();
    }
    return blank === 0 ? " " : "\n".repeat(blank);
  }

  escape() {
    const at = this.line();
    const c = this.peek();
    if (c === "\n") {
      this.next();
      while (this.peek() === " " || this.peek() === "\t") this.next();
      return "";
    }
    if (Object.hasOwn(ESCAPES, c)) {
      this.next();
      return ESCAPES[c];
    }
    if (Object.hasOwn(HEX_ESCAPES, c)) {
      this.next();
      let hex = "";
      for (let k = 0; k < HEX_ESCAPES[c]; k++) {
        hex += this.peek();
        this.next();
      }
      if (!/^[0-9a-fA-F]+$/.test(hex)) throw new YamlError(`bad escape "\\${c}${hex}"`, at);
      return String.fromCodePoint(Number.parseInt(hex, 16));
    }
    throw new YamlError(`unknown escape "\\${c}"`, at);
  }
}

// Folds the lines of a ">" block scalar: a single line break becomes a space, blank
// lines become "\n", and breaks next to more-indented lines are kept.
function fold(lines) {
  let out = lines[0];
  let last = lines[0];
  let afterBlank = false;
  for (const line of lines.slice(1)) {
    if (line === "") {
      out += "\n";
      afterBlank = true;
      continue;
    }
    if (/^[ \t]/.test(line) || /^[ \t]/.test(last)) out += `\n${line}`;
    else out += afterBlank ? line : ` ${line}`;
    last = line;
    afterBlank = false;
  }
  return out;
}

class Parser {
  constructor(text) {
    const source = String(text).replace(/^﻿/, "").replace(/\r?\n$/, "");
    this.lines = source.split(/\r\n|\r|\n/).map((raw, i) => {
      const lead = /^[ \t]*/.exec(raw)[0];
      return { raw, num: i + 1, indent: lead.length, tab: lead.includes("\t"), content: raw.slice(lead.length).trimEnd() };
    });
    this.i = 0;
    const first = this.lines.find((line) => line.content !== "" && !line.content.startsWith("#"));
    if (first && first.indent === 0 && /^---(?:\s*(?:#.*)?)$/.test(first.content)) first.content = "";
  }

  // The next line with content, skipping blank and comment lines; null at the end.
  peek() {
    for (; this.i < this.lines.length; this.i++) {
      const line = this.lines[this.i];
      if (line.content === "" || line.content.startsWith("#")) continue;
      if (line.tab) throw new YamlError("tabs can't be used for indentation", line.num);
      if (line.indent === 0 && /^(?:---|\.\.\.)(?:\s|$)/.test(line.content)) {
        throw new YamlError("multiple documents aren't supported", line.num);
      }
      return line;
    }
    return null;
  }

  parse() {
    const line = this.peek();
    if (!line) return null;
    const value = this.block(line.indent, -1);
    const extra = this.peek();
    if (extra) throw new YamlError(extra.indent > line.indent ? "unexpected indentation" : "unexpected content after the document", extra.num);
    return value;
  }

  // The node whose first line is the next line, at column `indent`, inside a parent at `parent`.
  block(indent, parent) {
    const line = this.peek();
    if (isItem(line.content)) return this.sequence(indent);
    if (keyOf(line)) return this.mapping(indent);
    this.i++;
    return this.value(line.content, line, parent, false);
  }

  mapping(indent) {
    const map = {};
    for (let line = this.peek(); line && line.indent >= indent; line = this.peek()) {
      if (line.indent > indent) throw new YamlError("unexpected indentation", line.num);
      if (isItem(line.content)) throw new YamlError("a list item where a `key:` was expected", line.num);
      const entry = keyOf(line);
      if (!entry) throw new YamlError("expected `key: value`", line.num);
      this.i++;
      setKey(map, entry.key, this.value(entry.rest, line, indent, true), line.num);
    }
    return map;
  }

  sequence(indent) {
    const list = [];
    for (let line = this.peek(); line && line.indent >= indent; line = this.peek()) {
      if (line.indent > indent) throw new YamlError("unexpected indentation", line.num);
      if (!isItem(line.content)) break;
      const body = line.content.slice(1).replace(/^[ \t]+/, "");
      if (body === "" || body.startsWith("#")) {
        this.i++;
        list.push(this.value("", line, indent, false));
      } else {
        // "- key: v" or "- - x": the rest of the line is a node at the column it starts at.
        const column = indent + line.content.length - body.length;
        this.lines[this.i] = { ...line, indent: column, content: body };
        list.push(this.block(column, indent));
      }
    }
    return list;
  }

  // The value after "key:" or "- ", given the rest of its line. `parent` is the
  // column of the key or dash; `compact` lets a list at that same column be the value.
  value(text, line, parent, compact) {
    const value = text.trim();
    if (value === "" || value.startsWith("#")) {
      const next = this.peek();
      if (next && next.indent > parent) return this.block(next.indent, parent);
      if (compact && next && next.indent === parent && isItem(next.content)) return this.sequence(parent);
      return null;
    }
    if (value[0] === "|" || value[0] === ">") return this.blockScalar(value, line, parent);
    if (/^[[{"']/.test(value)) return this.flow(value, line);
    if (/^[&*!]/.test(value)) throw new YamlError("anchors, aliases and tags aren't supported", line.num);
    if (isItem(value)) throw new YamlError("a list can't start on the same line as its key", line.num);
    if (/^[@`%\]},]/.test(value)) throw new YamlError(`a plain value can't start with "${value[0]}"; quote it`, line.num);
    return this.plain(value, line, parent);
  }

  flow(value, line) {
    const reader = new FlowReader(value, line.num, this.lines, this.i);
    const result = reader.node();
    if (!/^\s*(?:#.*)?$/.test(reader.rest())) throw new YamlError("unexpected text after the value", reader.line());
    this.i += reader.row;
    return result;
  }

  // A plain scalar, continued by following lines indented deeper than `parent`.
  plain(value, line, parent) {
    const parts = [checkPlain(cutComment(value), line.num)];
    let blank = 0;
    for (let j = this.i; j < this.lines.length; j++) {
      const next = this.lines[j];
      if (next.content === "") {
        blank += 1;
        continue;
      }
      if (next.indent <= parent || next.tab || next.content.startsWith("#")) break;
      parts.push(blank === 0 ? " " : "\n".repeat(blank), checkPlain(cutComment(next.content), next.num));
      blank = 0;
      this.i = j + 1;
    }
    return parts.length === 1 ? plainValue(parts[0]) : parts.join("");
  }

  blockScalar(header, line, parent) {
    const m = /^([|>])(?:([1-9])([+-]?)|([+-])([1-9]?))?[ \t]*(?:#.*)?$/.exec(header);
    if (!m) throw new YamlError(`bad block scalar header "${header}"`, line.num);
    const explicit = m[2] || m[5];
    const chomp = m[3] || m[4] || "";
    let indent = explicit ? Math.max(parent, 0) + Number(explicit) : null;
    const lines = [];
    let blank = 0;
    let j = this.i;
    for (; j < this.lines.length; j++) {
      const { raw } = this.lines[j];
      if (raw.trim() === "") {
        blank += 1;
        continue;
      }
      const lead = /^ */.exec(raw)[0].length;
      if (indent === null) {
        if (lead <= parent) break;
        indent = lead;
      }
      if (lead < indent) break;
      for (; blank > 0; blank--) lines.push("");
      lines.push(raw.slice(indent));
    }
    this.i = j;
    if (lines.length === 0) return "";
    const body = m[1] === "|" ? lines.join("\n") : fold(lines);
    if (chomp === "-") return body;
    if (chomp === "+") return `${body}\n${"\n".repeat(blank)}`;
    return `${body}\n`;
  }
}

function checkPlain(text, num) {
  if (/:[ \t]/.test(text) || text.endsWith(":")) {
    throw new YamlError('a plain value can\'t contain ": " (quote the value, or check the indentation)', num);
  }
  return text;
}

// "key: rest" -> { key, rest }; null when the line isn't a mapping entry.
function keyOf(line) {
  const { content } = line;
  if (content[0] === '"' || content[0] === "'") {
    const m = QUOTED_KEY.exec(content);
    if (!m) return null;
    return { key: new FlowReader(content, line.num).quoted(), rest: content.slice(m[0].length) };
  }
  if (/^[[{]/.test(content) || isItem(content)) return null;
  for (let k = 0; k < content.length; k++) {
    if (content[k] === "#" && k > 0 && /[ \t]/.test(content[k - 1])) return null;
    if (content[k] === ":" && (k + 1 === content.length || /[ \t]/.test(content[k + 1]))) {
      const key = content.slice(0, k).trimEnd();
      return key ? { key, rest: content.slice(k + 1) } : null;
    }
  }
  return null;
}

// Parses YAML text. Throws YamlError, with a 1-based .line, on anything outside the subset.
export function parseYaml(text) {
  return new Parser(text).parse();
}

// The agent's output contract: the last ```yaml (or ```yml) fenced block of its reply,
// parsed. { data, error }: error is null or "line N: <reason>", with N counted from
// the first line inside the fence.
export function contractYaml(message = "") {
  const blocks = [...String(message).matchAll(/^[ \t]*```ya?ml[^\S\r\n]*\r?\n([\s\S]*?)^[ \t]*```/gm)];
  if (blocks.length === 0) return { data: null, error: "no ```yaml block" };
  let data;
  try {
    data = parseYaml(blocks[blocks.length - 1][1]);
  } catch (error) {
    if (error instanceof YamlError) return { data: null, error: error.message };
    throw error;
  }
  if (data === null) return { data: null, error: "line 1: the block is empty" };
  if (typeof data !== "object" || Array.isArray(data)) return { data: null, error: "line 1: the block must be a mapping of keys to values" };
  return { data, error: null };
}
