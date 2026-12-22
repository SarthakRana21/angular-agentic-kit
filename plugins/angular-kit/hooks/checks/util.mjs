// Small pure helpers shared by the guardrail's checks: the project root, list
// formatting for reasons, short content ids, and value tests for parsed YAML.

import { createHash } from "node:crypto";

export const projectRoot = (input) => process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();

export const listLines = (items) => items.map((item) => `\n  - ${item}`).join("");
export const shortId = (text) => createHash("sha256").update(text).digest("hex").slice(0, 12);

export const hasText = (value) => (Array.isArray(value) ? value.some(hasText) : typeof value === "string" && value.trim() !== "");
export const asArray = (value) => (Array.isArray(value) ? value : []);
