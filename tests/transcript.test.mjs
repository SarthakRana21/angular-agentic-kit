// Tests for plugins/angular-kit/lib/transcript.mjs. Run: node --test tests/
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const DATA = mkdtempSync(path.join(tmpdir(), "angular-kit-transcript-"));
process.env.CLAUDE_PLUGIN_DATA = DATA;
const LIB = path.resolve("plugins/angular-kit/lib/transcript.mjs");
const { lastAssistantText, lastHandback } = await import(pathToFileURL(LIB).href);

let fileCounter = 0;
function transcript(lines, eol = "\n") {
  const file = path.join(DATA, `t${++fileCounter}.jsonl`);
  writeFileSync(file, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join(eol) + eol);
  return file;
}

const assistant = (content, id) => ({ type: "assistant", message: { role: "assistant", ...(id && { id }), content } });
const text = (t) => ({ type: "text", text: t });
const handback = (message) => ({ type: "tool_use", id: "tu", name: "SubagentHandback", input: { message } });
const user = (content) => ({ type: "user", message: { role: "user", content } });

const MIXED = [
  { type: "summary", summary: "x" },
  user("do the task"),
  assistant([text("Starting."), { type: "tool_use", name: "Read", input: { file_path: "a" } }], "m1"),
  user([{ type: "tool_result", tool_use_id: "tu", content: "file" }]),
  assistant([handback("first report")], "m2"),
  '{"type":"assistant","message":{"content":[{"type":"text","text":"cut off',
  user([{ type: "tool_result", content: "sent back" }]),
  assistant([text("Fixing the review.")], "m3"),
  assistant([handback("second report")], "m3"),
  "not json at all",
  user([{ type: "tool_result", content: "ok" }]),
];

test("lastHandback returns the message of the last SubagentHandback call", () => {
  assert.equal(lastHandback(transcript(MIXED)), "second report");
  assert.equal(lastHandback(transcript(MIXED, "\r\n")), "second report");
});

test("lastHandback takes the last of several calls in one message", () => {
  assert.equal(lastHandback(transcript([assistant([handback("a"), handback("b")])])), "b");
});

test("lastHandback is null without a handback or without the file", () => {
  assert.equal(lastHandback(transcript([user("hi"), assistant([text("no tools")]), "{bad"])), null);
  assert.equal(lastHandback(transcript([assistant([{ type: "tool_use", name: "SubagentHandback", input: {} }])])), null);
  assert.equal(lastHandback(path.join(DATA, "missing.jsonl")), null);
});

test("lastAssistantText returns the last assistant text, joining one message's lines", () => {
  assert.equal(lastAssistantText(transcript(MIXED)), "Fixing the review.");
  const split = transcript([
    assistant([text("Older.")], "m1"),
    assistant([text("Part one.")], "m2"),
    assistant([{ type: "tool_use", name: "Bash", input: {} }], "m2"),
    assistant([text("Part two.")], "m2"),
    user([{ type: "tool_result", content: "x" }]),
  ]);
  assert.equal(lastAssistantText(split), "Part one.\nPart two.");
  assert.equal(lastAssistantText(transcript([assistant("plain string content")])), "plain string content");
});

test("lastAssistantText is null without assistant text or without the file", () => {
  assert.equal(lastAssistantText(transcript([user("hi"), assistant([handback("r")]), assistant([text("  ")])])), null);
  assert.equal(lastAssistantText(path.join(DATA, "missing.jsonl")), null);
});
