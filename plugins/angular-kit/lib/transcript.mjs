// Reads a JSONL transcript: a subagent's (SubagentStop's agent_transcript_path) for its
// report, and the session's (transcript_path) for whether a tool call is over.
// Subagents deliver their final report by calling the SubagentHandback tool, so the
// report is in a tool_use block rather than in last_assistant_message.
// Lines that don't parse (a line still being written, say) are skipped.

import { readFileSync } from "node:fs";

// The parsed transcript entries, last first. A missing or unreadable file has none.
function entriesNewestFirst(transcriptPath) {
  let text;
  try {
    text = readFileSync(transcriptPath, "utf8");
  } catch {
    return [];
  }
  const entries = [];
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === "object") entries.push(entry);
    } catch {
      continue;
    }
  }
  return entries;
}

const blocks = (entry) => (Array.isArray(entry?.message?.content) ? entry.message.content : []);

// The `message` of the last SubagentHandback tool_use, or null.
export function lastHandback(transcriptPath) {
  for (const entry of entriesNewestFirst(transcriptPath)) {
    const calls = blocks(entry).filter(
      (b) => b?.type === "tool_use" && b.name === "SubagentHandback" && typeof b.input?.message === "string",
    );
    if (calls.length) return calls.at(-1).input.message;
  }
  return null;
}

function assistantText(entry) {
  if (entry?.type !== "assistant") return "";
  const content = entry.message?.content;
  if (typeof content === "string") return content;
  return blocks(entry)
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

// The text of the last assistant message that has text, or null. Claude Code writes
// each content block of one message as its own line with the same message id, so the
// text of all lines sharing the last message's id is joined in order.
export function lastAssistantText(transcriptPath) {
  const entries = entriesNewestFirst(transcriptPath);
  const last = entries.find((entry) => assistantText(entry).trim() !== "");
  if (!last) return null;
  const id = last.message?.id;
  if (!id) return assistantText(last);
  return entries
    .filter((entry) => entry.message?.id === id)
    .map(assistantText)
    .filter((text) => text.trim() !== "")
    .reverse()
    .join("\n");
}

// True when the transcript holds a tool_result for the tool call toolUseId: the call is
// over. A refused permission prompt ends a call this way too: Claude Code (2.1.337) writes
// a user entry whose tool_result has that tool_use_id, is_error: true and "The user doesn't
// want to proceed with this tool use". A missing or unreadable transcript holds none.
export function toolCallEnded(transcriptPath, toolUseId) {
  if (!transcriptPath || !toolUseId) return false;
  return entriesNewestFirst(transcriptPath).some((entry) =>
    blocks(entry).some((b) => b?.type === "tool_result" && b.tool_use_id === String(toolUseId)),
  );
}
