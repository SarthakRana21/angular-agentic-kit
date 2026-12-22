// Stopped runs. Only master-agent may use TaskStop, and its stop of a build-team run asks
// the human (PreToolUse). SubagentStop doesn't fire for a run that was stopped instead of
// finishing, so its records are cleared at TaskStop (PostToolUse) and, for runs the human
// stopped from /tasks, when the main session stops (Stop, from background_tasks).
// Stopping a run also stops the developers it started in the foreground; developers it
// started in the background keep running. (Both checked with Claude Code 2.1.337.)
// A tester's slot (lib/browser-slots.mjs, lib/logic-slots.mjs) is freed the same ways.

import { releaseBrowserSlot, releaseBrowserSlotsExcept } from "../../lib/browser-slots.mjs";
import { releaseLogicSlot, releaseLogicSlotsExcept } from "../../lib/logic-slots.mjs";
import { runningTestServer } from "../../lib/test-servers.mjs";
import {
  agentName,
  developerRuns,
  endFixBatch,
  hasDeveloperRecords,
  loadState,
  recordStopped,
  saveState,
  stopDeveloperRun,
  stopDeveloperRunsExcept,
  stoppedRuns,
} from "../../lib/workflow-state.mjs";
import { GUARDED, TESTING_AGENT } from "./constants.mjs";
import { ask, deny } from "./output.mjs";

// PostToolUse of TaskStop, which only follows a successful stop.
export function onTaskStop(ctx) {
  const { input } = ctx;
  const id = String(input.tool_input?.task_id ?? "");
  const stoppedId = input.tool_response?.task_id;
  if (!id || (stoppedId !== undefined && String(stoppedId) !== id)) return;
  if (releaseBrowserSlot(input.session_id, id) || releaseLogicSlot(input.session_id, id)) return;
  const state = loadState(input.session_id);
  if (state.developerAgentRun?.agentId === id) {
    // Its foreground developers stopped with it. A background one that is still
    // running is cleared too: nothing is left to collect its report.
    recordStopped(input.session_id, id, "developer-agent", "TaskStop");
    stopDeveloperRunsExcept(input.session_id, new Set(), "TaskStop of developer-agent");
    // Its fix round ends without a report, so it doesn't count as completed; the
    // issues still fixing go back to open, so the next round can take them.
    if (state.fixBatch && !state.fixBatch.endedAt && String(state.fixBatch.leadRunId) === id) {
      endFixBatch(input.session_id, state, { by: "TaskStop", why: "developer-agent was stopped before it reported" });
      saveState(input.session_id, state);
    }
    return;
  }
  stopDeveloperRun(input.session_id, id, "TaskStop");
}

// PreToolUse of TaskStop. Of angular-agentic-kit's agents only master-agent stops runs. Its stop
// of a build-team run on record asks the human, so a run is stopped only when the human
// wants it. Stopping what remains after developer-agent's stop is cleanup, not asked again.
// testing-agent may stop only a test server its own run started (checks/test-server.mjs).
export function checkTaskStop(ctx) {
  const { input, agent } = ctx;
  if (!GUARDED.has(agent)) return;
  if (agent === TESTING_AGENT) {
    const server = runningTestServer(input.session_id, String(input.tool_input?.task_id ?? ""));
    if (server && input.agent_id && server.run === String(input.agent_id)) return;
    deny("testing-agent may stop only a test server its own run started. Its testers finish on their own; master-agent stops runs when the human asks.");
  }
  if (agent !== "master-agent") deny(`${agent} may not stop runs. Only master-agent stops work, when the human asks for it.`);
  const id = String(input.tool_input?.task_id ?? "");
  const lead = loadState(input.session_id).developerAgentRun?.agentId;
  if (id && id === lead && !stoppedRuns(input.session_id).some((r) => r.agentId === id)) {
    ask(`master-agent wants to stop developer-agent (run ${id}) and the developer runs it started. Allow this only if you asked to stop the build.`);
  }
  const run = developerRuns(input.session_id).running.find((r) => r.agentId === id.replace(/[^\w-]/g, "_"));
  if (run) {
    ask(`master-agent wants to stop the ${run.role} run ${id} while developer-agent continues; developer-agent will then report STOPPED. Allow this only if you asked for it.`);
  }
}

const ENDED_TASK = new Set(["completed", "failed", "killed", "stopped", "cancelled", "canceled"]);

// Stop of the main session: catches runs the human stopped from /tasks, which no tool
// call reports, developer runs and browser testers alike. background_tasks lists the
// session's background agents, including those other agents started, but not foreground
// ones. So while developer-agent runs in the background its developers can't be judged,
// and nothing of theirs is cleared.
export function reconcileRuns(ctx) {
  const { input } = ctx;
  const tasks = input.background_tasks;
  if (!Array.isArray(tasks)) return;
  const live = tasks.filter((t) => t && !ENDED_TASK.has(String(t.status).toLowerCase()));
  // Testers run under testing-agent, which master-agent starts: while either runs in the
  // background, a tester may be running in its foreground, unlisted.
  if (!live.some((t) => ["master-agent", TESTING_AGENT].includes(agentName(t.agent_type)))) {
    const keep = new Set(live.map((t) => String(t.id)));
    releaseBrowserSlotsExcept(input.session_id, keep);
    releaseLogicSlotsExcept(input.session_id, keep);
  }
  if (!hasDeveloperRecords(input.session_id)) return;
  if (live.some((t) => agentName(t.agent_type) === "developer-agent")) return;
  stopDeveloperRunsExcept(input.session_id, new Set(live.map((t) => String(t.id))), "not running when the main session stopped");
}
