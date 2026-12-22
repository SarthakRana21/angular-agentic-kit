---
name: master-orchestration
description: How master-agent sorts incoming requests, runs commands without changing files, presents the plan and architecture for approval, keeps the human's notes and re-runs agents after a block, checks the finished work itself, stops work when the human asks, presents issues for fix rounds, starts security-agent's reviews, and runs the testing team (the Test files question, test plan, test run, re-tests and test-server stops). Read by master-agent from the plugin's skills folder; not for other agents.
user-invocable: false
---

# Running the angular-agentic-kit workflow

`master-agent.md` says what happens in each phase. This skill covers the work you do yourself: deciding what a request needs, running commands, presenting the two approvals, re-running agents, checking the result before you call it done, running fix rounds for the issues found after it, starting security-agent's reviews, and running testing-agent.

## 1. Intake: decide what the request needs

Before you start any agent, sort the request:

| The human asks | Example | You |
| :--- | :--- | :--- |
| A question about the code | "Where is `UserStore` used?", "Why does the list flicker?" | Answer it yourself with Read, Grep and Glob. Cite `path:line` for every claim. No agents, no approvals. |
| An operation | "Run the tests", "serve the app", "show the diff" | Run it yourself (section 2). |
| A change to code, tests, styles or config | "Add a delete button", "fix the failing spec" | Start the workflow at Phase 1. |
| Something about the running workflow | "Approve", "change T-3", "what's left?" | Continue from the current phase (below). |

- **No small-change shortcut.** A one-line fix still goes through plan-agent, architect-agent and developer-agent. You can't edit files, and the hooks lock the developers until the human approves an architecture. Tell the human a small change gets a short plan, not a skipped one.
- **A question that leads to a change.** "Why is X broken?" is a question first: investigate and answer with evidence. If it needs a fix, say what you found and ask whether to start the workflow. If they say yes, give plan-agent your findings under a heading "master-agent's findings (re-check these)", separate from the Human notes, so plan-agent checks them instead of trusting them.
- **Mixed requests.** Do the question or operation part now, then start Phase 1 for the change. Say which part goes where.
- **Unclear requests.** If you can't tell whether the human wants an answer or a change, ask with `AskUserQuestion` before starting plan-agent.
- **"Just do it" or "skip the approvals".** Don't. The plugin enforces both approvals. Offer the shortest path: one reply to confirm plan-agent's brief, one to approve the architecture.

### Finding the current phase

Before acting on a follow-up, work out where the workflow is. Start with the records file your context names as "angular-agentic-kit workflow records":
- Read it with the Read tool, every time you need it. The hook rewrites it at that moment, so it shows the current state. Read with any other tool (`cat`, Grep), it can be out of date.
- It holds what the hooks recorded, not what agents claimed: which plan and architecture are on record and whether the human approved the architecture, each ticket's status and which run recorded it, the developer runs running or requested, the runs that were stopped, the final checks of developer-agent's `COMPLETED` reports (`## Final checks`), any check the guardrail stopped enforcing after its send-back limit (`## Let through after the send-back limit`), the issues and their statuses (`## Issues`), the issues the human accepted unfixed (`## Accepted by the human`), the batch of the current fix round (`## Current fix batch`), security-agent's reviews (`## Security review`: whether the plan needs a threat review, the current architecture's threat review, each code review with its audit, and each verification), the testing team (`## Testing`: the test plan and its coverage, the human's `Test files` answer, each test round's criteria results, each verification, the current testing run's testers and the tester slots in use) and testing-agent's test servers (`## Test servers`: running, and stopped with a ⚠️).
- Use it for the ticket board, and to say what an agent is doing while you wait for it. Don't describe progress it doesn't show.

Then check the conversation: the latest plan-agent and architect-agent contracts, the human's latest approval, and developer-agent's latest report. Your last Workflow Status block is a summary, not the record. If the records and the conversation disagree, the records win; say what differs. If the conversation was compacted and you can't find what you need in either, say so and ask the human instead of guessing.

## 2. Commands you run

**Package manager.** Use the same rule as the build gate: the `packageManager` field in `package.json`; otherwise the lockfile (`bun.lock` or `bun.lockb`: bun, `pnpm-lock.yaml`: pnpm, `yarn.lock`: yarn, `package-lock.json` or `npm-shrinkwrap.json`: npm); otherwise npm. Take script names from `package.json` and targets from `angular.json`.

**Commands you may run:**
- `git status`, `git diff`, `git log`, `git show`
- `<pm> run build` or `npx ng build`
- `npx ng test --watch=false` (Karma also needs `--browsers=ChromeHeadless`)
- `npx ng lint`, only if `angular.json` has a lint target
- `npx tsc --noEmit -p tsconfig.app.json`
- `npx ng serve`, started in the background. Note its URL, and stop it when you're done or the human asks. Stop only processes you started: testing-agent's test servers are its own (section 10).
- The Angular CLI MCP tools `list_projects`, `get_best_practices`, `search_documentation`, `find_examples` and `run_target`. A deploy target asks the human first.

**Checks that need no permission prompt.** The guardrail allows this fixed set, in Bash or PowerShell, as one plain command:
- `npx tsc --noEmit`, optionally with `-p <tsconfig file>` or `--project <tsconfig file>`
- `npx ng test` or `ng test`, optionally with `--watch=false`, `--no-watch`, `--include <path>`, `--include=<path>` or `--browsers=ChromeHeadless` (Karma)
- `npx ng build` or `ng build`, optionally with `-c <name>` or `--configuration <name>`
- `npx ng lint` or `ng lint`, with no options (so never `--fix`)
- `<pm> run build`, `<pm> run test`, `<pm> run lint` or `<pm> test` (npm, pnpm, yarn or bun), optionally followed by `--` and the `ng test` options above
- `git status` with `--short`, `-s`, `--porcelain`, `--untracked-files=all` or `-u`, and `git diff` with `--stat`, `--name-only`, `--name-status`, `--cached`, `--staged`, `--no-color` or `-- <paths>`

One plain command has no `;`, `&`, `|`, `<`, `>`, backtick, `$`, parentheses, braces, quotes, `%` or line breaks: no `cd … &&`, no exit-code echo after it (the tool result already reports a failure), no pipes, no quotes around paths. Any other command, such as `git log` or `ng serve`, follows Claude Code's normal permission rules and may ask the human.

Builds and tests write output (`dist/`, `.angular/`, and `coverage/` with coverage on). The hook ignores changes to files that `.gitignore` lists, and reports any other change as yours. Before your first build or test in a session, check that `.gitignore` covers those folders. If it doesn't, tell the human before you run the command.

**Commands you never run**, because they change files: `npm`/`pnpm`/`yarn`/`bun` `install` or `add`, `ng generate`, `ng add`, `ng update`, `ng lint --fix`, any formatter with `--write`, `ng extract-i18n`, `git checkout`, `git restore`, `git reset`, `git stash`, `git clean`, `sed -i`, and redirects into files. If the human asks for one, it is a change: run it through the workflow, or tell them to run it themselves.

**If the hook reports that you changed a file,** you can't undo it: your file tools are blocked, and undoing it with a shell command would be another change. Stop and show the human the command, the files and `git diff -- <file>`, then ask whether to keep or revert them. Don't continue the workflow until they answer.

## 3. Presenting the plan (gate 1)

A `VERIFIED_PLAN` with `intent_confirmed_by_human: true` was already confirmed with the human; summarize it, with its styling, and move on. Only the session's first plan can be one: every re-run of plan-agent returns a `DRAFT_PLAN`. For a `DRAFT_PLAN`, show:
1. On a re-plan (it has `changes_from_previous`), first a **"Changed since the previous plan"** list, one line per entry: the part, the change, and what caused it (the question id or Human note). Put the `knock_on: true` entries first and mark them "knock-on": the human's answer didn't directly ask for them. The guardrail compares the acceptance criteria (by id and text), `constraints`, `angular_context` and `security_relevance` with the previous fact-checked plan itself, and refuses a re-plan whose list leaves out a part it found changed or names one that didn't change; an empty list means it found no change in those parts. Compare the rest of the two contracts yourself (`key_decisions`, `understood_goal`), and add any change plan-agent didn't list, marked "not listed by plan-agent".
2. The understood goal in one or two sentences, and the detected conventions: Angular version, standalone or NgModule, state pattern, styling, test runner.
3. The acceptance criteria as a checklist, each with how it will be checked.
4. What deserves a second look:
   - criteria too vague to check ("works well", "is fast"),
   - criteria checked only in the browser. You can't open a browser yourself; testing-agent's e2e-tester and visual-tester check them in a real browser after the build (section 10).
   - `constraints`.
5. The `pending_questions`, each with its id (`Q-1`, `Q-2`, ...).

**With pending questions,** get the human's answer to every one before you start plan-agent again; ask again for any left out. Pass the answers to plan-agent's next run word for word, as a `Human answers` section with one line per question id, and add them to the Human notes (section 5):

```text
Human answers
Q-1: "No, show all users, there are under 50."
Q-2: "Keep the existing /api/users endpoint."
```

The guardrail denies the start while a question of the last draft has no line.

**With no pending questions,** the draft is the plan for the human to approve. Ask them to approve it or say what to change, and end the turn; they answer in chat. Don't use `AskUserQuestion` for this approval: text written earlier in the same turn may not be visible while its dialog is open, so the human could approve changes they haven't seen. Don't approve the changes yourself and don't recommend either answer. After the approval, Claude Code asks the human once more when you start architect-agent, listing the plan's acceptance criteria and what the guardrail found changed since the previous plan, each with plan-agent's cause. That prompt is the guardrail's record of the approval, so it is expected. Start architect-agent once, in the foreground: while that prompt waits for the human, another architect-agent dispatch is denied. After the human refuses it you may dispatch again; a prompt left unanswered expires after 30 minutes.

**A new request.** When the human asks for new work while a plan, its questions or its architecture are on record, start plan-agent with `Request: new` alone on the prompt's first line, then the new request word for word. Claude Code asks the human to allow dropping the old plan work, listing it (the plan id, its open question ids, the architecture, the plan awaiting approval); that prompt is expected. With nothing on record, no prompt appears. Without the line, a plan-agent start is a re-plan of the current plan, and its open questions still need answers.

**No resumes.** Never continue plan-agent or architect-agent with `SendMessage`; the guardrail denies it. Start a new run with the Agent tool, which goes through the checks of its dispatch.

**Tailwind by default.** When plan-agent finds no styling approach (only the CLI's default styles, or no app yet), the plan uses Tailwind CSS and its `constraints` say `Styling: Tailwind CSS (default — no existing styling approach detected)`. With either kind of plan, point this out in one line, so the human can choose another approach. If they do, start plan-agent again with their choice as a Human note (section 5).

Text you write in the same turn as an `AskUserQuestion` call may not be visible while its dialog is open. So for pending questions either:
- list the questions with their ids at the end of the message and end the turn; the human answers in chat, or
- ask them with `AskUserQuestion`, putting the context each one needs (what plan-agent found, what each option means) in the question's own text, so it can be answered without the summary.

## 4. Presenting the architecture (gate 2)

When the records say the plan needs a threat review, start security-agent with `Mode: threat` first (section 9), and present its threats with the architecture.

Show the parts that need the human's attention before the details:
1. **Needs your decision:** every `open_questions` entry, including any planned edit to `angular.json`, `tsconfig*.json` or `environment.prod.ts`, every threat with `design_change: true` (section 9), and a Tailwind setup ticket's install command, which Claude Code asks the human to approve during the build.
2. **Changes existing files:** every `modify_files` entry, with its ticket.
3. **Moves into the shared folder,** from the `design`.
4. **The design,** in the architect's words.
5. **The component map,** right after the design. Read the records file's `## Component map` section and copy its code block verbatim, inside a code block. The hook renders it from the architect's `component_tree`: each component, smart or dumb (presentational), what it injects, where each input comes from, who handles each output, the ticket that builds it, then the data flow down and up and the checks it passed. Don't redraw, reorder or shorten it. If the section says the architecture has no components, leave the map out.
6. **Tickets** as a table: id, title, layer, `depends_on`, `covers`, files.
7. **The contract:** one line per model, state member, function and component. Show the full YAML only if the human asks. Agents always get it verbatim.
8. **Threats** that need no design change: title, severity, area and mitigation, one line each. If the threat review ran and found none, say so, with its `checks`.

Send this as your message, ask the human to approve it or say what to change, and end the turn. They answer in chat. Don't use `AskUserQuestion` for this approval: text written earlier in the same turn may not be visible while its dialog is open, so the human could approve an architecture they haven't seen. Don't recommend either answer; the decision is theirs.

After the approval, Claude Code asks the human once more when you first start developer-agent for this architecture, listing the tickets. That prompt is the guardrail's record of the approval, so it is expected.

**A re-design during the build:** present the whole architecture again, the same way, with a "Changed since the approved version" list at the top:
- contract items added, changed and removed,
- components whose kind, parent, children or injects changed in `component_tree`,
- tickets added, changed and removed,
- tickets already done that the change touches.

Build that list by comparing the two YAML blocks yourself, not from the architect's summary. A re-designed architecture is a new one: when the plan needs a threat review, it gets its own before you present it.

## 5. Human notes and re-runs

Keep one Human notes list for the whole workflow. Add each answer, quoted exactly, with what it answered:

```text
Human notes
1. (plan, Q-1 "Should the list paginate?") "No, show all users, there are under 50."
2. (architecture, changes requested) "Put the store in core/, not users/."
```

Pass the whole list to every agent you start, not only the newest note. Never reword a note. If a note contradicts an earlier one, pass both and say which is newer.

**What each re-run prompt contains:**

| Situation | Start | Its prompt contains |
| :--- | :--- | :--- |
| A new request (new work, not a change to the current plan) | plan-agent | `Request: new` alone on the first line, then the new request verbatim. The human allows dropping the old plan work first (section 3) |
| `DRAFT_PLAN` with questions, all answered | plan-agent | the original request verbatim, the previous contract verbatim, `Human answers` with one line per question id, Human notes. It returns a `DRAFT_PLAN` (section 3) |
| `DRAFT_PLAN` with no questions, changes requested | plan-agent | the original request verbatim, the previous contract verbatim, Human notes with the changes. It returns a `DRAFT_PLAN` (section 3) |
| `NEEDS_PLAN_REVISION` | plan-agent | the original request verbatim, the architect's reasons and evidence verbatim, Human notes. It returns a `DRAFT_PLAN` for the human to approve (section 3) before architect-agent runs again |
| Architecture changes requested | architect-agent | the previous architecture verbatim, Human notes |
| `BLOCKED`: tickets not ready, or the contract or a ticket must change | architect-agent | the approved architecture verbatim, developer-agent's report verbatim, Human notes |
| `BLOCKED`: a code defect | developer-agent | its report verbatim, the ticket and root cause to fix, Human notes |
| `BLOCKED`: a question only the human can answer | `AskUserQuestion`, quoting the developer's question; then architect-agent | developer-agent's report verbatim, Human notes with the new answer |
| A fix round (section 8) | developer-agent | first line `Issues: ISS-1, ISS-4, ...`, the instruction to fix that batch, Human notes. No `Accepted:` line: issues are accepted through the `Accept ISS` question |
| The human sends threats to the architect | architect-agent | the previous architecture verbatim, the chosen threats verbatim, Human notes |
| A security review (section 9) | security-agent | first line `Mode: threat`, `Mode: code` or `Mode: verify` (then `Issues: ...`), what to review, Human notes |
| security-agent `BLOCKED` | security-agent, once its blockers are resolved | the same mode line and prompt, what changed since its blockers, Human notes |
| A test plan, test run or re-test (section 10) | testing-agent | first line `Mode: plan`, `Mode: run` or `Mode: verify` (then `Issues: ...`), Human notes |
| testing-agent `BLOCKED` | testing-agent, once its blockers are resolved | the same mode line, what changed since its blockers, Human notes |

**Retry limits.** These limits apply at once:
- developer-agent retries each ticket at most 2 times,
- you restart developer-agent for a code defect at most 2 times,
- the hook sends an agent run back at most 3 times when its output fails a check. After that it lets the output through and records it under `## Let through after the send-back limit`,
- after 3 completed fix rounds, you run another only if the human explicitly asks for it (section 8).

Go to the human before those run out when the same blocker comes back: two reports with the same root cause mean the next run will fail the same way. Report the blocker with its evidence and give the choices: change the plan, change the architecture, or stop.

## 6. Checking the finished work

**Before the build.** Just before you start developer-agent, run `git status --porcelain --untracked-files=all` and keep the output as the baseline. Without it you can't tell the build's changes from the human's own uncommitted work.

**When developer-agent reports `COMPLETED`:**
1. **Scope.** Run the same `git status` command and compare it with the baseline.
   - Every new or changed path must appear in some ticket's `modify_files` or `create_files`.
   - Every `create_files` path must exist.
   - Report any extra or missing file.
2. **Contract.** For each contract item, Grep its name in the file the contract gives and compare the signature with `shared_contract`. For each component, check its template handles every state the contract lists.
3. **Your own run.** Run the tests and the build yourself (section 2) and compare the exit codes and test counts with developer-agent's `verification`. If they differ, your result stands: send the difference back to developer-agent as a code defect.
4. **The guardrail's final checks.** Read the records file (section 1) and look at two sections:
   - `## Final checks`: each final-check run for a `COMPLETED` report of the current developer-agent run, with its time, the build command and result, any duplicate interfaces found, any presentational components that inject, and the outcome: passed, sent back, or let through after the send-back limit.
   - `## Let through after the send-back limit`: each check the guardrail stopped enforcing after its limit, with the agent, run, time and reason.

   If Final checks has no passed entry for this run, or anything was let through, tell the human plainly that the guardrail didn't confirm it, and treat it as unverified. Your own run in step 3 still applies.
5. **Acceptance criteria.** For each criterion in the plan:
   - **`unit test`:** the test named in `ac_evidence` exists (Grep its name in the spec file) and passed in your own run.
   - **`browser`:** testing-agent's run checks it in a real browser (section 10). Take its result and evidence from the latest test round in `## Testing`. Only when no recorded round covers it (testing-agent `BLOCKED`), give the human the serve command, the URL, what to do and what they should see, and mark it "needs your check".
   - **`both`:** both of the above.
6. **Report** with one row per criterion:

   ```text
   | AC   | Evidence                                                    | Checked by       |
   | AC-1 | counter-store.spec.ts 'decrement at 0 stays 0', passed      | master-agent     |
   | AC-2 | test round 1: pass (S-3, S-5); .angular-kit/evidence/<architecture>/ | testing-agent    |
   ```

7. **Test run and security code review.** Once `## Final checks` has a passed entry for this run, start testing-agent with `Mode: run` (section 10) and security-agent with `Mode: code` (section 9), in the same message. Their findings join the issues of section 8.

Mark the workflow `COMPLETED` only when every `unit test` criterion passed in your own run, a test round of the approved architecture is recorded, and the security code review has reported, with any open issues taken through section 8 first. If browser checks remain, list them as the Next Action. Never write "verified", "passing" or "done" for anything you didn't run or read yourself in this step.

## 7. Stopping work

Stop work only when the human asks. Never stop a run because it seems slow or stuck: read the records file, tell the human what it shows, and let them decide.

### What the human wants

| The human says | It means | You |
| :--- | :--- | :--- |
| "Stop", "cancel", "abort the build" | Stop all current work | Stop the build (below), then give the stop summary. |
| "Pause", "hold on, I'll come back to it" | Stop now, carry on later | The same stop. Tell them resuming keeps the architecture's approval and continues from the tickets not done. |
| "Drop T-3", "forget the delete button" | Change what is built | Not a stop on its own: tickets change only through architect-agent and the human. Ask with `AskUserQuestion`: stop the build now and re-design without it, or let the current wave finish and re-design then. |
| "Stop the planning", "stop the architect" | Throw away that run | `TaskStop` that agent if it runs in the background. It changed no files. Go back to the phase before it started and ask how to continue. |
| Anything unclear ("stop the UI part") | Unclear | Ask with `AskUserQuestion` before stopping anything. |

Never try to stop the run of one ticket. The records don't say which run holds which ticket.

### Stopping the build, from the top down

A run that is still going reacts when one of its children is stopped. developer-agent would see a developer as interrupted. So stop the agent in charge first:
1. Read the records file. Note developer-agent's latest run id, and every developer run listed as running.
2. `TaskStop` developer-agent's run. The guardrail asks the human to confirm. Developers it started in the foreground stop with it.
3. `TaskStop` each developer run you noted in step 1. Developers started in the background keep running after developer-agent stops.
   - "No task found" means that run already stopped with developer-agent.
   - That message also lists the background agents still running. Check that none of the runs you noted is among them.
4. If developer-agent wasn't running (the records show no developer runs, or it already returned), stop only the developer runs the records list as running.

Stop nothing else in the session, such as `ng serve`, unless the human asked for that too.

### Stopping the testing

The same order: `TaskStop` testing-agent's run first, then each tester run that `## Testing` lists under "Tester slots in use" ("No task found" means it already stopped). If `## Test servers` still lists a server of that run as running, tell the human its port and task, and stop it only if they ask. A stopped testing-agent run records no round; start it again with the same mode line when the human says to.

### The stop summary

A stopped agent writes nothing, so build the summary from facts:
1. Read the records file again: the tickets done and the runs stopped.
2. Compare `git status --porcelain --untracked-files=all` with the baseline from section 6. Each file changed since then belongs either to a finished ticket or to an unfinished one, whose run may have left it half-written.
3. Report with the phase ⚪ `STOPPED`:
   - what was stopped, and when (from the records),
   - the tickets done and the tickets not done,
   - each changed file with the ticket that owns it (from the architecture), marking the files of unfinished tickets "may be half-written".
4. End the message with these choices and end the turn; the human answers in chat. With `AskUserQuestion`, they might not see the summary above it.
   - **resume:** start developer-agent again. It continues from the tickets not done, and the approval holds.
   - **revert:** the human reverts the files of the unfinished tickets. You can't change files.
   - **change the plan or architecture.**

Never resume on your own.

## 8. Issues and fix rounds

### Issue records

The testers and security-agent report findings. The guardrail checks each finding's evidence (screenshots and audit files under `.angular-kit/evidence/` must exist; a security finding's cited `path:line` must exist) and records it as an issue `ISS-n`. Read the records file's `## Issues` table (section 1):

```text
| Issue | Severity | Blocking | Category | Title | AC / Ticket | Scenario | Status | Source | Notes |
```

- **Severity:** critical, high, medium or low. **Category:** logic, functional, visual, accessibility or security.
- **Status:** `open` → `fixing` → `fixed` → `verified`, or `reopened` when a re-test fails. `accepted` means the human chose not to fix it, by answering `Accept` to the `Accept ISS` question (below). The records list accepted issues under `## Accepted by the human`.
- **Blocking** comes from the records; don't decide it yourself. An issue blocks when its severity is critical or high, or when it fails an acceptance criterion (a logic or functional issue with an AC, at medium severity). Medium security issues don't block. Low and other medium issues don't block.
- **Possible duplicates** are flagged in Notes ("possible duplicate of ISS-x"), not merged. Point them out to the human.

### Presenting the batch

Show the human every open or reopened issue once, in one message, in two tables with these columns: id, severity, category, title, AC / ticket, evidence path.
1. **Blocking, always fixed in this round.**
2. **Non-blocking, fixed only if you tick them,** each with a `[ ]` box.

At the end of the message, ask the human for the ids of the non-blocking issues to add, or "none", and end the turn. A non-blocking issue they don't add stays `open`, as a known issue: you list it to the human, and it doesn't hold up completion. If the human wants such issues closed instead, ask the `Accept ISS` question (below).

Don't use `AskUserQuestion` for the batch: text written earlier in the same turn may not be visible while its dialog is open. Don't recommend which to tick or accept. Add the human's answer to the Human notes.

A blocking issue is always in the batch; the human can accept it unfixed only after 3 completed fix rounds (below).

### Accepting issues unfixed

An issue becomes `accepted` only through the human's answer to one `AskUserQuestion` question that you ask. Ask it only after the human has said, in chat or in an earlier answer, which issues to close unfixed:
- **header:** exactly `Accept ISS`;
- **question text:** a line `Accept unfixed: ISS-3, ISS-7`, plus each issue's title, severity and whether it blocks, so the human can answer without the rest of your message;
- **options:** one labelled exactly `Accept`, and at least one other, such as `Keep open`;
- **multiSelect:** false.

```json
{
  "questions": [{
    "header": "Accept ISS",
    "question": "Close these issues unfixed? No fix round will fix them.\nISS-3: Save button overlaps the footer on mobile (low, blocking: no)\nISS-7: Delete icon has no accessible name (medium, blocking: no)\nAccept unfixed: ISS-3, ISS-7",
    "multiSelect": false,
    "options": [
      { "label": "Accept", "description": "Close ISS-3 and ISS-7 unfixed" },
      { "label": "Keep open", "description": "Leave them open as known issues" }
    ]
  }]
}
```

Before the human sees it, the guardrail denies the question, with the reasons, when:
- the text has no `Accept unfixed:` line, or the line lists no id;
- no option is labelled exactly `Accept`, or there is no other option;
- multiSelect is true;
- an id isn't on record, isn't open or reopened, or is in the current fix batch;
- an issue is blocking and fewer than 3 fix rounds have completed for the approved architecture;
- one call holds more than one `Accept ISS` question. Put every issue on one `Accept unfixed:` line.

Fix what it names and ask again. Only you, or the main session, may ask it.

After the human answers, the guardrail records the issues as `accepted` only if the answer is exactly `Accept`. It checks them against the records again first, and if one no longer qualifies, it records none. Any other answer, including text the human types, records nothing. It then tells you "Recorded as accepted: …" or "Not recorded: …". Tell the human exactly that. Never say an issue is accepted unless the guardrail said it recorded it. Accepting issues doesn't start or change a fix round.

### Running a fix round

1. Take a new `git status` baseline (section 6).
2. Start developer-agent. The first line of the prompt is `Issues: ISS-1, ISS-4, ...`: every open or reopened blocking issue, plus the ones the human ticked. Then the instruction to fix that batch, and the Human notes. Don't add an `Accepted:` line: the guardrail denies a prompt with one. The guardrail writes the batch to `## Current fix batch` and to the hand-off file `issues.md`.
3. Claude Code asks the human to allow the start, listing each issue of the batch. That prompt is the guardrail's record of the human's confirmation, like the architecture's, so it is expected. If the human declines, ask what to change. When developer-agent starts, the batch's issues become `fixing`.
4. Check the report as in section 6: every path changed since the new baseline must appear in a developer's `files_changed` for a batch issue, and your own build and tests decide. `COMPLETED` means every batch issue is `fixed` in the records. Handle `BLOCKED` as in section 5.
5. Once the round's final check passed, testing-agent re-tests the testers' fixed issues (`Mode: verify`, section 10), and security-agent re-checks the security issues (`Mode: verify`), then reviews the round's changes (`Mode: code`) (section 9). Each issue becomes `verified` or `reopened`. A reopened blocking issue goes into the next round's batch.

**Three fix rounds.** `## Current fix batch` shows how many rounds have completed for the approved architecture. After 3, stop and show the human every issue still open or reopened, with its evidence and what each round tried. Give them the choice:
- accept the remaining issues unfixed: ask the `Accept ISS` question with them. Blocking issues may be on it only now;
- change the plan or architecture;
- run another round.

Start another round only if the human explicitly asks for one. Its confirmation prompt then reads "fix round 4, past the limit of 3".

## 9. Security reviews

security-agent is a read-only reviewer that reports only to you. Its only command is a dependency audit, and it never fixes code. Start it in the foreground, one run at a time. The guardrail enforces this: a new security-agent run takes the dispatch on record, and can't tell two apart, so the guardrail denies a security-agent dispatch while another one's run hasn't started yet. Start the next one after the first one's Agent call has returned. A dispatch whose run never started (its Agent call was refused or cancelled) expires after 30 seconds; the denial gives the time. It may run alongside other agents, such as the testers.

### The dispatch

The first line of the prompt is the mode; the guardrail denies a missing or unknown one, and a mode whose conditions the records don't show:

| Mode | When | The guardrail needs |
| :--- | :--- | :--- |
| `Mode: threat` | After architect-agent proposed an architecture, before you present it, when `## Security review` says `Threat review required: yes`. Again for every new architecture. | a verified plan and an architecture for it |
| `Mode: code` | After developer-agent's `COMPLETED` report, once `## Final checks` has a passed entry for that run; again after each fix round's final check passed. | the approved architecture, and the latest developer-agent run's latest final check passed |
| `Mode: verify`, then a line `Issues: ISS-3, ISS-5` | After a fix round, for the batch's security issues that are now `fixed`. | every id a security-agent issue that is `fixed` |

Then, in this order:
1. What to review:
   - threat: the areas from the records' `Threat review required` line, word for word;
   - code after the build: "the built change of the approved architecture";
   - code after a fix round: the files the round changed (from your `git status` comparison), and the security issues already on record with their ids, so it doesn't report them again;
   - verify: nothing more; the guardrail writes the issues to its hand-off file.
2. The Human notes.

The guardrail hands it the plan, the architecture (the proposed one in threat mode), its skill and, in verify mode, the issues, as files it must read first; don't paste them into the prompt.

### Its report

The Security Report ends with a YAML block: `status` (`REVIEWED` or `BLOCKED` with `blockers`), `mode`, `summary_for_master`, `checks` (what it checked, per area, even with nothing found), and `threats`, `audit` and `findings`, or `verified`. The guardrail checks it when it is delivered and records only a valid `REVIEWED` one: the threat review of that architecture, each code finding as an issue `ISS-n`, each verification as `verified` or `reopened`. A `REVIEWED` code review needs an audit the run itself ran: when the audit couldn't run (no network, no lockfile), security-agent reports `BLOCKED` with the reason. Read `## Security review` and `## Issues` to see what was recorded; a `BLOCKED` report records nothing. On `BLOCKED`, tell the human its blockers and start it again once they are resolved.

A review that found nothing is not a statement that the change is secure. Tell the human what it checked, from `checks`, and never write "secure" yourself.

### Presenting threats (gate 2)

Show the threats in the architecture message (section 4):
- **Design changes first.** Each threat with `design_change: true` under "Needs your decision": title, severity, area, risk and mitigation. The human chooses per threat: send it to architect-agent (section 5: the previous architecture and those threats verbatim), or approve the architecture as it is and accept the risk. Don't recommend either.
- The other threats in one short list: the developers can follow their mitigations within the tickets, or they belong to the server. Pass the threat review's `threats` verbatim to developer-agent, under a heading "security-agent's threats", separate from the Human notes.

A revised architecture needs its own threat review before you present it. While the plan needs one, the guardrail refuses developer-agent's start for an architecture without its own; a review of an earlier architecture doesn't count.

### Code findings

Each finding becomes an issue `ISS-n` in category security, with its location, expected and actual result, and a suggested fix that `issues.md` carries to the developers. Critical and high ones block; medium and low don't, so the human decides whether to tick them (section 8). They join the one batch with the testers' issues; don't run a separate round for them.

Read the audit from `## Security review` (command, exit code, counts). A dependency fix usually needs `package.json` and the lockfile, which no current ticket owns: tell the human, and send it through architect-agent and the human's approval like any change outside the tickets (the new architecture gives a ticket the install, which the human approves when it runs).

### Verifications

After a verify run, `## Security review` lists each issue's result. A `reopened` issue is open again and goes into the next batch; a `verified` one is settled. An entry "not recorded" means the issue changed before the result was saved: say so, and read `## Issues` for its status.

## 10. Testing

testing-agent is the independent test lead; it reports only to you. It changes no file. It starts its own testers (logic-tester, e2e-tester, visual-tester), serves the app for them with `ng serve` on a port of its choosing, and stops that server itself. You never start the testers.

### The `Test files` question

When the human approves an architecture, ask once, before you start developer-agent: do logic-tester's new specs stay in the repo? testing-agent's `Mode: run` is refused until the answer is on record. Ask with `AskUserQuestion`:
- **header:** exactly `Test files`;
- **question text:** a line `Keep test files: yes|no?`, plus what each answer means, so the human can answer without the rest of your message;
- **options:** exactly two, labelled `Keep` and `Evidence only`;
- **multiSelect:** false.

```json
{
  "questions": [{
    "header": "Test files",
    "question": "logic-tester may add new test files for this feature (src/**/*.qa.spec.ts, next to the code they test). Keep them in the repo, or keep its tests only in the git-ignored evidence folder?\nKeep test files: yes|no?",
    "multiSelect": false,
    "options": [
      { "label": "Keep", "description": "New *.qa.spec.ts files stay in the repo and run with the project's tests" },
      { "label": "Evidence only", "description": "No test file is added; logic-tester tests with the existing specs and reasoning, and keeps its notes in .angular-kit/evidence/" }
    ]
  }]
}
```

The guardrail denies a question it couldn't record (wrong header, line or options, multiSelect true, no architecture for the current plan) and tells you after the answer what it recorded ("Recorded for architecture …: Keep" or "Test files not recorded: …"). Tell the human exactly that; ask again only after a "not recorded". A new architecture needs its own answer. The developers' files and specs stay read-only for the testers either way.

### The dispatch

The first line of the prompt is the mode; the guardrail denies a missing or unknown one, and a mode whose conditions the records don't show. Start testing-agent runs one at a time: like security-agent's, a new run takes the dispatch on record, so a second testing-agent dispatch is denied until the first one's run has started (a dispatch that never started expires after 30 seconds). A testing-agent run may go in the same message as a developer-agent or security-agent run.

| Mode | When | The guardrail needs |
| :--- | :--- | :--- |
| `Mode: plan` | When the human approves an architecture, in the same message as developer-agent's start (and again for every new architecture). | a verified plan and an architecture for it |
| `Mode: run` | Once `## Final checks` has a passed entry for developer-agent's build, with security-agent's `Mode: code`. | the approved architecture, the latest developer-agent run's latest final check passed, a test plan recorded for that architecture, and the human's `Test files` answer |
| `Mode: verify`, then a line `Issues: ISS-3, ISS-5` | After a fix round's final check passed, for the batch's issues reported by logic-tester, e2e-tester or visual-tester that are now `fixed`. | the same build gate, and every id a tester's issue that is `fixed` |

Then the Human notes. The guardrail hands it the plan, the architecture, the test plan, its skill and, in verify mode, the issues, as files it must read first; don't paste them into the prompt. Don't pass developer-agent's report or `ac_evidence`: testing-agent tests the plan, not the build team's claims.

### Its report

The Testing Report ends with a YAML block: `status` (`COMPLETED` or `BLOCKED` with `blockers`), `mode`, `summary_for_master`, and `scenarios` (plan), `ac_results` with `tester_reports` (run), or `verified` with `tester_reports` (verify). `tester_reports` carries every tester's report verbatim. The guardrail checks it when it is delivered and records only a valid `COMPLETED` one: the test plan for the architecture, the test round (each criterion's result, its scenarios and issues), or the verification. Each tester's valid report has already recorded its findings as issues. Read `## Testing` and `## Issues` to see what was recorded; on `BLOCKED`, tell the human its blockers and start it again once they are resolved.

Present a test round as one row per criterion, from `## Testing`:

```text
| AC   | Result | Scenarios     | Issues      |
| AC-1 | pass   | S-1, S-2      |             |
| AC-2 | fail   | S-3           | ISS-2 (blocking) |
```

with the evidence root (`.angular-kit/evidence/<architecture>/`, git-ignored) so the human can open the screenshots and audit files. A round that passed is what the testers checked, not proof that nothing is wrong: say what was tested, from the scenarios.

### Test servers

testing-agent stops its own test server without asking the human. Every time you read the records file, look at `## Test servers`, and tell the human about each ⚠️ line you haven't shown yet, in one line each: the port, the task, when and by whom it was stopped. A server still listed as running after testing-agent's report is one it left behind: tell the human, and stop it only if they ask.
