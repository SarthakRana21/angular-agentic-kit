// The lead agents' reports carry each of their runs' final reports verbatim: developer-agent
// its developers' (development.mjs), testing-agent its testers' (testing.mjs). A report's
// text is compared with its spacing squashed, so indentation and line breaks don't count.

import { squash } from "../../../lib/integrity.mjs";

// A report's lines, each with its spacing squashed, so indentation doesn't count.
// Top-level YAML keys (`status: BLOCKED` at column 0) are the lead agent's own report,
// not an embedded run report, which sits indented under developer_reports or tester_reports.
const reportLines = (text, { skipTopLevel = false } = {}) =>
  new Set(
    text
      .split("\n")
      .filter((line) => !(skipTopLevel && /^[\w-]+:/.test(line)))
      .map(squash)
      .filter(Boolean),
  );

// The saved reports (run id -> text) the message doesn't carry verbatim, each named by the
// role it states (fallbackRole when it states none) and its run id, split in two:
//   absent   the report isn't in the message at all, so the lead agent may not have
//            received it yet (its task notification still on the way): the message names
//            neither the run id nor any line of the report that no other saved report has;
//   changed  the rest. A report with no line of its own (all its lines are in other
//            reports) counts as changed: everything it says is in the message.
export function missingReports(message, reports, fallbackRole) {
  const inMessage = reportLines(message, { skipTopLevel: true });
  const absent = [];
  const changed = [];
  for (const [run, text] of Object.entries(reports)) {
    if (squash(message).includes(squash(text))) continue;
    const others = new Set(Object.entries(reports).flatMap(([other, t]) => (other === run ? [] : [...reportLines(t)])));
    const own = [...reportLines(text)].filter((line) => !others.has(line));
    const name = `${/^role:\s*["']?([\w-]+)/m.exec(text)?.[1] || fallbackRole} (run ${run})`;
    const recognised = message.includes(run) || own.length === 0 || own.some((line) => inMessage.has(line));
    (recognised ? changed : absent).push(name);
  }
  return { absent, changed };
}

