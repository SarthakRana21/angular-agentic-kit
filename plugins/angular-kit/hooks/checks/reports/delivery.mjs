// Report delivery. A run's report is checked when it is handed back (SubagentHandback),
// so an invalid one is refused before it reaches the caller. Reports given as the final
// message are checked at SubagentStop; there the report is read from the agent's
// transcript when the last message doesn't hold it. Each agent's report goes to its
// own check (plan.mjs, architect.mjs, developer.mjs, development.mjs, security.mjs,
// testing.mjs, tester.mjs).

import { contractYaml } from "../../../lib/contract-yaml.mjs";
import { lastHandback } from "../../../lib/transcript.mjs";
import { DEVELOPERS, markReportChecked, markStopped, reportChecked, runningDevelopers } from "../../../lib/workflow-state.mjs";
import { DEVELOPER_SET, SECURITY_AGENT, TESTER_SET, TESTERS, TESTING_AGENT } from "../constants.mjs";
import { handbackReject, stopBlock } from "../output.mjs";
import { checkArchitectReport } from "./architect.mjs";
import { checkDeveloperReport } from "./developer.mjs";
import { checkDevelopmentReport, developmentStatus } from "./development.mjs";
import { checkPlanReport } from "./plan.mjs";
import { checkSecurityReport } from "./security.mjs";
import { checkTesterReport } from "./tester.mjs";
import { checkTestingReport, testingStatus } from "./testing.mjs";
import { testersActive } from "../testing.mjs";

// The agents whose report is checked against their output contract.
export const CONTRACT_AGENTS = new Set(["plan-agent", "architect-agent", "developer-agent", ...DEVELOPERS, SECURITY_AGENT, TESTING_AGENT, ...TESTERS]);

function checkReport(input, agent, message, reject) {
  if (agent === "plan-agent") checkPlanReport(input, message, reject);
  if (agent === "architect-agent") checkArchitectReport(input, message, reject);
  if (DEVELOPER_SET.has(agent)) checkDeveloperReport(input, agent, message, reject);
  if (agent === "developer-agent") checkDevelopmentReport(input, message, reject);
  if (agent === SECURITY_AGENT) checkSecurityReport(input, message, reject);
  if (agent === TESTING_AGENT) checkTestingReport(input, message, reject);
  if (TESTER_SET.has(agent)) checkTesterReport(input, agent, message, reject);
}

const hasContract = (message) => Boolean(contractYaml(message).data) || /```ya?ml/.test(message);

export function onHandback(ctx) {
  const { input, agent } = ctx;
  checkReport(input, agent, String(input.tool_input?.message ?? ""), handbackReject);
  markReportChecked(input.session_id, input.agent_id || "main");
}

export function onSubagentStop(ctx) {
  const { input, agent } = ctx;
  if (reportChecked(input.session_id, input.agent_id || "main")) {
    if (DEVELOPER_SET.has(agent)) markStopped(input.session_id, input.agent_id);
    return;
  }
  const last = input.last_assistant_message || "";
  const message = hasContract(last) ? last : lastHandback(input.agent_transcript_path) || last;
  // developer-agent's developers may run in the background, so it stops while waiting
  // for them. A STOPPED report is final even then: a developer stopped from /tasks
  // stays on record as running until developer-agent ends.
  if (agent === "developer-agent" && runningDevelopers(input.session_id).length > 0 && developmentStatus(message) !== "STOPPED") return;
  // testing-agent may stop to wait for testers it started in the background. A reply with
  // its report is checked even then, so a tester run left on record never lets one through.
  if (agent === TESTING_AGENT && testersActive(input.session_id) && !testingStatus(message)) return;
  checkReport(input, agent, message, stopBlock);
}
