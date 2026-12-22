# angular-agentic-kit guardrails

Guardrails for angular-agentic-kit's agents, wired up in `hooks.json` for PreToolUse,
PostToolUse, SubagentStop and Stop (and `subagent-start.mjs` for SubagentStart). The integrity rules they enforce are in
`rules/integrity.md`; the workflow state they keep is described in
`lib/workflow-state.mjs`.

`hooks/guardrails.mjs` is the entry point: it reads the hook input and calls the checks
in `hooks/checks/` in a fixed order (see [Code layout](#code-layout)).

## Workflow

```
master-agent -> plan-agent (human approves the plan: through plan-agent's own question on
               the first plan, or in chat and at architect-agent's start for a draft)
master-agent -> architect-agent
master-agent -> security-agent, Mode: threat (when the plan needs a threat review)
               (human approves the architecture, with the threats in view)
master-agent asks the human the "Test files" question (keep logic-tester's new specs?)
master-agent -> developer-agent -> typescript-developer + ui-developer, in parallel
               and, in the same message, testing-agent, Mode: plan (the test plan, while
               the developers build)
master-agent -> security-agent, Mode: code (after the build gate passed)
master-agent -> testing-agent, Mode: run (after the build gate passed)
               -> logic-tester (in parallel), e2e-tester, visual-tester
master-agent -> developer-agent for a fix round (human confirms the batch of issues)
master-agent -> security-agent, Mode: verify (re-checks the fixed security issues)
master-agent -> testing-agent, Mode: verify (re-tests the fixed tester issues) -> the testers
```

The testing team is described in [testing-agent and its testers](#testing-agent-and-its-testers);
its browser servers, evidence folder and test server in
[Testing team: browsers, evidence, test server](#testing-team-browsers-evidence-test-server).

## plan-agent, architect-agent

- Read-only: no Write, Edit, MultiEdit, NotebookEdit, Bash or PowerShell.

## plan-agent's runs and the plan approval

The state is described in `lib/plan-runs.mjs`; the checks are in `checks/reports/plan.mjs`,
`checks/reports/architect.mjs`, `checks/dispatch.mjs`, `checks/plan-gate.mjs` and
`subagent-start.mjs`.

- **Re-plan.** A plan-agent run is a re-plan when a plan-agent report (any report with a
  `status:` line, valid or not) was on record when it started. The start is recorded at
  every SubagentStart of plan-agent. A run whose start wasn't recorded is judged at its
  first report, against the latest report of an earlier run. Its start context says which
  it is. Each start drops the candidate plan and any approval asked for it (below): the
  run replaces them.
- **New request.** A plan-agent dispatch whose prompt's first non-empty line is
  `Request: new` starts new work. When the session holds plan work (a verified plan and
  its architecture, a candidate plan, open questions, plan-agent's last report, or an
  approval asked at architect-agent's dispatch), the dispatch asks the human, listing what
  will be dropped (plan ids, open question ids); with none, it goes through without a
  prompt and without the answer check. The dispatch is recorded before asking
  (`plan-reset-pending/<session>/<tool_use_id>.json`, with a key naming the plan work as it
  was); a second one while it is pending is denied. The next new plan-agent run takes it
  at SubagentStart and drops the plan work (verified plan, architecture, candidate,
  last report, compared parts, pending approvals, hand-off `plan.md` and
  `architecture.md`), so it is a first plan; when the plan work changed after the human was
  asked, nothing is dropped and the run's start context says so. A dispatch without the
  line keeps the re-plan rules.
- **Question ids.** `verification_brief.pending_questions` entries need an id `Q-n`, used
  once, and a question. A VERIFIED_PLAN has none. The ids of the latest report's questions
  are recorded, for a DRAFT_PLAN only.
- **Answers.** While the latest plan-agent report is a DRAFT_PLAN with questions, a
  plan-agent dispatch is denied unless its prompt has a `Human answers` section with a
  line `Q-n: <answer>` (optionally a list item) for every id. The section starts at a line
  `Human answers` (optionally a heading, in bold, or with a colon); indented lines continue
  an answer, blank lines are skipped, and the first other line ends it. This applies to
  every caller. A new request (above) skips it: its prompt drops the questions.
- **Confirm plan.** plan-agent confirms a first plan with one AskUserQuestion call
  holding one question headed exactly `Confirm plan`, whose text has a line
  `Acceptance criteria: AC-1, AC-2` listing the plan's criterion ids, with an option
  labelled exactly `Confirm Plan` and at least one other, and multiSelect false. A
  plan-agent question headed `Confirm plan` in another form, or asked with other questions,
  is denied at PreToolUse. Each answered AskUserQuestion of a plan-agent run is recorded at
  PostToolUse (`planasks/<session>/<agent_id>.json`: the answers, each question's header,
  and for a `Confirm plan` question its ids and answer).
- **VERIFIED_PLAN.** Recorded as the verified plan only when it is a first plan, says
  `intent_confirmed_by_human: true`, checks out, and the run's last answered question is a
  `Confirm plan` question answered `Confirm Plan` whose listed ids equal the report's
  criterion ids (in any order). A question answered after it, another answer, or other ids
  refuse the report. A VERIFIED_PLAN from a re-plan is refused.
- **changes_from_previous.** Empty or absent on a first plan. On a re-plan the hook compares
  the report with the last plan-agent report that checked out (its parts are recorded as
  `lastPlanParts`): each acceptance criterion by id (added, removed, `description` or
  `verify` changed), `constraints` as a set, each `angular_context` key, and
  `security_relevance`. The report is refused when `changes_from_previous` leaves out a
  part the hook found changed, or names one of those parts as changed when it isn't. A
  part covers the same part or one it holds (`angular_context` covers
  `angular_context.styling`), and `AC-3, AC-4` names both. Empty is right when nothing in
  those parts changed. Parts the hook doesn't compare (`key_decisions`) are taken as listed.
  Each entry has exactly `part`, `change`, `caused_by` and `knock_on`: `caused_by` is a
  question id of the report that was on record when the run started, or of a question the
  run asked the human itself (an AskUserQuestion question headed with that `Q-n`; a header
  reusing one of the previous draft's ids is denied), or `Human note <n>`; `knock_on` is
  true or false.
- **Candidate plan.** A DRAFT_PLAN that checks out and has no pending questions is recorded
  as the candidate plan, with the hook's comparison. A new plan-agent run or report
  replaces it, and a report clears the verified plan.
- **Approval.** master-agent's (or any caller's) start of architect-agent with no verified
  plan but a candidate asks the human, listing the candidate's acceptance criteria (id and
  description) and, for a re-plan, the hook's own comparison with the previous plan, each
  changed part with plan-agent's causes for it, knock-on changes first and marked, then
  the changes plan-agent lists in parts the hook doesn't compare. The dispatch is recorded
  before asking (`plan-approval-pending/<session>/<tool_use_id>.json`); a second
  architect-agent dispatch while it is pending is denied, like security-agent's. A pending
  approval or new request expires after 30 minutes (`PLAN_PROMPT_TTL_MS`), and is dropped
  sooner when the session transcript (`transcript_path`) holds a `tool_result` for its
  Agent call: a refused prompt ends the call that way. A new architect-agent run (an agent
  id with no start on record) takes the pending approval; when it was asked for the
  candidate on record, the candidate becomes the verified plan, with the time of the
  approval: the start means the human allowed the dispatch. Its hand-off `plan.md` says so
  above the plan, which still reads DRAFT_PLAN. A resume promotes nothing. SubagentStart's
  input has no `tool_use_id` (Claude Code's hooks reference lists `agent_id` and
  `agent_type` beside the common fields), so the start can't name its Agent call; one
  dispatch pending at a time, and skipping one whose call already ended, stand in for it.
- **The plan an architect-agent run started on.** Each new architect-agent run is stamped
  at SubagentStart with the verified plan it starts on (`architectPlans`); its start
  context says when it has none. Its ARCHITECTURE_PROPOSED is refused when no start of
  the run is on record, or when the verified plan changed since it started.
- **No resumes by message.** A SendMessage (any caller) to a plan-agent or architect-agent
  run of the session (by agent id, with or without `agent-`, or by name) is denied: a
  resume would skip its dispatch's checks. master-agent starts a new run instead.
- Report refusals for these rules go through the same send-back limit as other report
  checks; all of a report's reasons are given in one refusal.

## security-agent

Read-only reviewer for master-agent, in three modes; the hook's records are in
`lib/security-review.mjs`, its checks in `hooks/checks/security.mjs` and
`hooks/checks/reports/security.mjs`.

- No Write, Edit, MultiEdit or NotebookEdit. Its only shell command (Bash or
  PowerShell) is one dependency audit, run with the project as working folder, in the
  plain grammar of the check commands (`lib/check-commands.mjs` `isAuditCommand`; each
  flag at most once, nothing chained):
  - `npm audit` [`--json`] [`--omit=dev` | `--omit dev`] [`--audit-level=<level>` | `--audit-level <level>`]
  - `pnpm audit` [`--json`] [`--prod` | `-P`] [`--audit-level <level>` | `--audit-level=<level>`]
  - `yarn audit` [`--json`] [`--groups dependencies`] [`--level <level>`] (yarn classic)
  - `yarn npm audit` [`--json`] [`--all` | `-A`] [`--recursive` | `-R`] [`--environment production`] [`--severity <level>`] (yarn berry)
  - `bun audit` [`--json`] [`--audit-level=<level>`]

  `<level>` is low, moderate, high or critical. Nothing else: no `audit fix`, `--fix`,
  `--force`, `--ignore`, other subcommands or installs. An allowed audit runs without a
  permission prompt, once every other check has passed, and is recorded for the run
  (`lib/workflow-state.mjs` `recordAudit`), so its report can name it; any other shell
  command is denied. Files a command changes are reported and must be undone.
- Reads follow the rules of all angular-agentic-kit agents (below). Before its audit and its
  report it must read the files its start context lists, in every mode: the plan, the
  architecture (proposed in threat mode), its skill (`skills/security-agent/SKILL.md`),
  the integrity rules and, in verify mode, `security-issues-<agent id>.md` (the issues it
  re-checks, written from the records when the run starts).
- master-agent starts it with the mode on the first line of the prompt:
  - `Mode: threat`: needs a verified plan and an architecture for it (proposed, not
    necessarily approved).
  - `Mode: code`: needs the approved architecture, and the latest end-of-task check of
    the latest developer-agent run of that architecture recorded as passed. A fix round
    is a new developer-agent run, so after one its own final check must have passed.
  - `Mode: verify`, with a second line `Issues: ISS-3, ISS-5`: every listed id must be
    an issue reported by security-agent and now fixed.

  A missing or unknown mode line is denied, and so is any dispatch by another caller.
  Each allowed dispatch is recorded as pending (`security-pending/<session>/<tool use
  id>.json` in the plugin's data folder); the next new security-agent run takes it
  (SubagentStart), and its start context names its mode. SubagentStart doesn't see the
  prompt, so two pending dispatches could go to each other's runs: a dispatch is denied
  while another is pending and fresh, telling master-agent to start security-agent runs
  one at a time, after the first one's Agent call has returned. A pending dispatch
  expires after 30 seconds (an Agent call that was refused or cancelled after the
  guardrail let it through) and is then dropped: no run takes it and it blocks nothing.
  In a recorded session the SubagentStart hook had finished at most 2.3 s after the
  message holding the Agent call, so 30 s is 13 times the worst case seen. Each dispatch
  writes its own file before looking for others, so of two made at once at most one is
  let through; a run takes its dispatch by renaming the file, so only one run gets it.
- Threat review requirement. When plan-agent's plan is verified the hook records whether
  it needs a threat review: its optional `security_relevance: { touches: [...], reason }`
  declares any of auth, user-input, http, storage (validated when present: a mapping with
  only those two keys, touches a list of those values without repeats, reason non-empty
  text; a wrong one sends the plan back), or any string value of its contract (outside
  security_relevance) names a keyword, matched case-insensitively as a whole word or phrase:
  - auth: login, log in, logs in, logged in, logout, log out, logs out, logged out, sign in,
    signs in, signed in, sign-in, signin, sign up, sign-up, signup, password(s), auth,
    authentication, authenticate(d), authorization, authorize, token(s), session(s), jwt,
    oauth, credential(s)
  - user-input: user input, input field(s), text input, textarea, form(s), upload(s), file upload
  - http: http, https, httpclient, api(s), endpoint(s), fetch, request(s), websocket
  - storage: cookie(s), localstorage, sessionstorage, indexeddb

  A bare "input" isn't a keyword: Angular plans name the `input()` signal API everywhere.
  While the plan needs one, developer-agent's dispatch for an architecture is denied until a
  valid threat review of that architecture's id is recorded; each new architecture needs
  its own.
- Its Security Report is the YAML block at the end of its reply (SubagentHandback or final
  message), checked like the other contract agents' reports (send-back limit included):
  top-level keys `status` (REVIEWED, or BLOCKED with a non-empty `blockers` list),
  `mode` (the run's), `summary_for_master`, `checks` (non-empty list) and the mode's own
  keys only (threat: `threats`; code: `audit`, `findings`; verify: `verified`). A REVIEWED
  code report also needs a run that ran at least one allowed audit, and its
  `audit.command` must be one of them; an audit that couldn't run (no network, no
  lockfile) makes the report BLOCKED. A REVIEWED report records: threat, the threat review of the dispatched architecture; code, each
  finding as an open security issue (`lib/issues.mjs` `recordFindings`, the run as runId)
  and a code-review record; verify, each listed issue fixed -> verified or reopened (by the
  run, the evidence as note). A BLOCKED report, or one let through after the limit,
  records nothing.

## testing-agent and its testers

testing-agent (`agents/testing-agent/testing-agent.md`) leads logic-tester, e2e-tester and
visual-tester (`agents/testing-agent/<role>.md`). The records are in `lib/testing.mjs`, the
checks in `hooks/checks/testing.mjs`, `hooks/checks/test-files.mjs`,
`hooks/checks/reports/testing.mjs` and `hooks/checks/reports/tester.mjs`.

- **Modes.** master-agent starts testing-agent with the mode on the first line of the prompt:
  - `Mode: plan`: needs a verified plan and an architecture for it, proposed or approved.
    master-agent starts it once the human approved the architecture, in the same message as
    developer-agent; the hook allows it earlier too, for a proposed architecture. It writes
    the test plan from the acceptance criteria (while the developers build) and starts no
    tester.
  - `Mode: run`: needs the approved architecture, the latest end-of-task check of the latest
    developer-agent run of it recorded as passed (as security-agent's code mode), a test plan
    recorded for that architecture, and the human's test-files decision for it.
  - `Mode: verify`, with a second line `Issues: ISS-3, ISS-5`: the same build gate, and every
    listed id an issue a tester reported (logic-tester, e2e-tester or visual-tester) that is now
    fixed. This is the fix-round flow's re-test step (security issues go to security-agent's
    verify mode).

  A missing or unknown mode line is denied, and so is any dispatch by another caller. Like
  security-agent's, each allowed dispatch is pending (`testing-pending/<session>/<tool use
  id>.json`, `lib/pending-dispatch.mjs`, 30 seconds), one at a time, and the next new
  testing-agent run takes it at SubagentStart; a run in run or verify mode becomes the current
  testing run, whose dispatches the testers' reports are matched against. A verify run's
  issues are written to `testing-issues-<agent id>.md`.
- **Testers.** Only testing-agent starts them, only in run or verify mode, after its reads,
  for the architecture it was started for (still the approved one). The first line of the
  prompt is `Scenarios: S-1, S-4` in run mode: scenarios of the recorded test plan of the
  tester's kind (logic for logic-tester, e2e for e2e-tester, visual for visual-tester); in
  verify mode `Mode: verify` and then `Issues: ISS-3`: issues of testing-agent's run, reported
  by that tester role, still fixed. logic-tester runs in parallel up to `parallelLimit()`
  (`lib/logic-slots.mjs`, kept apart from the developers' slots), e2e-tester and visual-tester
  one each (their browser slots). The slot is reserved last, then the dispatch is recorded
  (`tester-dispatches/<session>/<testing run>/<tool use id>.json`). SubagentStart doesn't see
  the prompt, so a tester's dispatch is matched at its report: the report's scenarios (or
  issues) must be exactly those of one open dispatch of its role in the current testing run,
  which the report then takes (renamed `.claimed`), so parallel logic-testers can't swap.
- **Tools.** testing-agent: no file tools; its shell commands are the plain check commands
  (allowed without a prompt) and its test server; any other command is denied. It may stop
  only a test server its own run started. logic-tester: the plain check commands (allowed
  without a prompt, for example `npx ng test --watch=false --include src/app/cart.qa.spec.ts`),
  any other command denied; its file tools follow the test-files decision (below).
  e2e-tester and visual-tester: no file tools and no shell, except visual-tester's analysis
  `node <plugin>/lib/visual-audit.mjs <file.json>... [--json]` (audit, states and hover files,
  in any mix): the script is exactly the
  plugin's analyser and each file an absolute path to a `.json` file inside the evidence
  folder, each word bare (letters, digits, `_ . / : -`, and `\` in PowerShell) or quoted whole
  (`'...'`, or `"..."` without `$`, backtick, `!` and, in Bash, `\`), nothing chained; it is
  allowed without a prompt, last. A shell command's changes are reported for testing-agent,
  e2e-tester and visual-tester (any file), and for logic-tester any file but a qa spec a
  logic-tester created.
- **Browser calls without a prompt.** A tester's browser call that passes every browser rule
  (its server, its allow list, its run holds the browser, URLs and files) and the read gate is
  allowed without a prompt, last, so testers in the background never wait on one.
- **The page collector and the state probe.** At each visual-tester start under an approved
  architecture, the hook copies `lib/visual-audit-page.js` and `lib/visual-audit-states.js` into
  the run's evidence folder (Chrome DevTools reads an `evaluate_script` `sourcePath` only inside
  its workspace, the evidence folder) and names the copies and the analysis command in the
  start context. When either can't be copied, the run is told to report BLOCKED. The state
  probe is the only script that changes page state: it calls `focus()` and `blur()` and
  finishes running CSS transitions; it changes no DOM node. visual-tester's `evaluate_script`
  runs only these copies (see **visual-tester's measurements** under the browser servers).
- **Required reads.** testing-agent: the plan, the architecture, in run and verify mode
  `test-plan.md`, in verify mode its issues file, its skill (`skills/testing-agent/SKILL.md`)
  once it exists, and the integrity rules; before it starts testers and before its report. In
  run and verify mode its start context also names the records file, whose `## Testing`
  section lists this run's issues (not a required read: it is rewritten at each Read). The
  testers: the plan, the architecture, `test-plan.md`, the current testing run's issues file in
  verify mode, their skill (`skills/<role>/SKILL.md`) once it exists, and the integrity rules;
  before any browser call, shell command or file write, and before their report.
- **The test-files decision.** Per architecture the human decides whether logic-tester's new
  specs stay in the repo. master-agent (or the main session) asks with AskUserQuestion: one
  question headed exactly `Test files`, whose text has the line `Keep test files: yes|no?`,
  exactly two options labelled `Keep` and `Evidence only`, multiSelect false, while the session
  has an architecture for the current plan. PreToolUse denies a question that can't be
  recorded; PostToolUse records the answer (`Keep` or `Evidence only`; anything else isn't
  recorded) for the current architecture, a later answer replacing an earlier one. Until it is
  answered, `Mode: run` is denied. With `Keep`, logic-tester may Write or Edit new files
  matching `src/**/*.qa.spec.ts` (a Write of one that doesn't exist yet is recorded, after
  every other check, so its later edits pass) and the qa specs a logic-tester created for the
  architecture; with either answer, files inside its own evidence run folder; nothing else: the
  project's code and the developers' specs (an existing `*.qa.spec.ts` included) are
  read-only for the testers. With `Evidence only` its specs stay in the run folder, which the
  Angular test builder doesn't pick up (and the check grammar takes no `.angular-kit` path), so
  it reports from the existing specs and its own reasoning. No mutation testing edits src: mutation
  checks, when a tester makes them, work on copies in its run folder. Playwright test files
  (`@playwright/test`) are out of scope for now: e2e-tester drives the app through the
  Playwright MCP browser and writes no project file.
- **testing-agent's report** (YAML block at the end, SubagentHandback or final message):
  `status` (COMPLETED, or BLOCKED with non-empty `blockers`), `mode` (the run's),
  `summary_for_master`, and the mode's keys only:
  - plan: `scenarios: [{ id: S-<n>, ac: [AC-<n>, ...], kind: logic | e2e | visual, title,
    steps: [text, ...], expected }]`. COMPLETED needs the architecture still current, unique
    ids, known kinds and criteria, non-empty steps, and every acceptance criterion of the plan
    covered by at least one scenario. It records the test plan for the architecture and writes
    `test-plan.md` from it (rewritten from the records at each testing-team start, and removed
    while the current architecture has none).
  - run: `ac_results: [{ ac, result: pass | fail, scenarios: [S-<n>, ...], issues: [ISS-<n>,
    ...] }]` and `tester_reports`. COMPLETED needs a pass or fail result from a tester of this
    run for every scenario of the plan (the latest valid one counts); one entry per criterion,
    every criterion present; `scenarios` exactly the plan's scenarios covering it; `result`
    fail when any of them failed or a blocking issue of this run names the criterion, else
    pass; a fail naming at least one issue, and every issue one the testers of this run
    recorded. It records the test round: per architecture its number, the results, the issue
    ids, the tester runs and the evidence root `.angular-kit/evidence/<architecture>`.
  - verify: `verified: [{ id, result: verified | reopened }]` and `tester_reports`. COMPLETED
    needs every issue of the run once, each recorded verified or reopened by a tester of this
    run, as the entry says. It records the verification.

  In run and verify mode, `tester_reports` carries every tester report of the run verbatim
  (compared with spacing squashed, as developer-agent's developer reports): one not in the
  message at all may not have reached it yet and is sent back under the no-report allowance;
  a changed one counts against the report checks. This holds for BLOCKED too. While a tester
  run holds a slot, testing-agent's reply without a report is not checked at SubagentStop: it
  is waiting for its testers.
- **A tester's report**: `status` (DONE, or BLOCKED with non-empty `blockers`), `role` (its
  own), `findings` (a list, empty when none), and in run mode `scenarios: [{ id, result: pass |
  fail | blocked, evidence: [paths], note }]` or in verify mode `verified: [{ id, result:
  verified | reopened, evidence: [paths], note }]`; visual-tester also `audits: [{ files:
  [paths], states: [paths], hover: [paths], scenario }]`, `interactions: [{ group, selector,
  hover: [paths], focus: [paths], click: [paths], note, scenario }]` and `dismissed: [{ check
  | group, reason, scenario }]`. Paths are
  project-relative and inside the run's own folder `.angular-kit/evidence/<architecture>/<run>/`,
  and must exist. A DONE report's ids must be exactly one open dispatch's, each once; pass and
  fail need evidence, blocked a note; every failed scenario needs a finding naming it. A
  finding has the `lib/issues.mjs` shape (`title, severity, category, ac?, ticket?, files,
  location?, steps?, expected, actual, evidence`), checked by `validateFinding` with the role
  as source (evidence required), plus `scenario` (required in run mode, one of the run's,
  absent in verify mode) and, for visual-tester, `check` (an audit check id). Categories:
  logic-tester logic or functional (wrong results; wrong behaviour of a unit), e2e-tester
  functional or accessibility (wrong behaviour; what a keyboard or screen-reader user meets),
  visual-tester visual or accessibility, and a finding with `check` takes that check's own
  category, from the analysed result (`layout.interactive-overlap` is functional, and so is
  `visibility.occluded` when it fails; `visibility.occluded` that only warns is visual;
  `states.focus-visible` and the `states.*-contrast*` checks are accessibility). A valid DONE report takes its
  dispatch, records each finding as an open issue (with `scenario` and `check`), and in verify
  mode each issue fixed -> verified or reopened (by the run, its evidence as note). The
  report's text and results are kept (`tester-results/<session>/<run>.json`) for
  testing-agent's report and the records. A later report of the same run is accepted only
  unchanged. A BLOCKED report records no issue; one let through after the send-back limit
  records none either, but its text is kept, so testing-agent must still carry it.
- **visual-tester's audits.** The hook runs `analyseVisual` itself on each audit group's files
  (one page state: its audit collections, one per viewport, its states collections and its
  hover stores, each hover store with the screenshots next to it, `<hover file>.e<order>.png`;
  each file must be of the kind its key names, carry the width its name gives, and be in the
  run's measurement ledger with the same SHA-256: written by the plugin's script through
  `evaluate_script`, or by `take_screenshot`, and unchanged since; anything else is refused).
  Every check whose status is fail, and every
  warning whose suggested severity is high, must be covered by a finding (its `check` field,
  or the check id in its title, with the same scenario when both name one) or listed under
  `dismissed` with a reason. The checks in `PER_ELEMENT` (`states.hover-contrast`,
  `states.hover-pixels`, `states.focus-contrast`, the two predicted contrast checks,
  `a11y.keyboard`) are covered element by element: every failing element's selector must
  appear in the title, `location` or `actual` of a finding with that check. A finding for a flagged check must be at least as severe as the
  check's suggested severity unless that check is dismissed (the dismissal gives the reason
  for the lower severity); raising is always fine. A `check` that passed in every named audit,
  or a dismissal of one, is refused. A DONE run-mode report that ran a scenario must name at
  least one audit group. In verify mode the same holds, except that the checks of the issues
  the report enters as reopened (each issue's recorded `check`, for the run's own issues) are
  covered by those entries and need no finding or dismissal (for a `PER_ELEMENT` check, only
  the elements the issue's title, location or actual names); an issue entered as verified
  gives its check no such cover, so a check of it that still fails is refused, with a pointer
  to the issue, and an issue entered as verified whose check no named file measures is refused.
- **visual-tester's states and hover files.** In run mode every audits entry needs `states`:
  states collections at 375, 768 and 1280 px (`STATES_WIDTHS`), each collected after a real
  `Tab` (`primed.focusVisible`; a file with interactive elements, or whose audit has some,
  and no primed focus is refused). The states files of one width must hold every batch
  (`batch.from` continuing the last `batch.to`, the last with `batch.next` null; the probe
  takes 300 elements per run), name no selector twice (a selector is a path up to a unique id
  or `body`, so two elements never share one), and name the same visible interactive elements
  as the audit collection of that width and URL (its elements neither disabled nor hidden;
  with a scoped or capped audit, the audit's must be among them); a width with states files
  and no audit file is refused. With states files (any mode) the entry needs `hover` at each
  of their widths: hover stores that record every element of that width's states files,
  matched by selector (the probe's states run remembers each element's selector and order,
  so a hover that changes the page doesn't move it; `hoverGaps`), hovered, visible when
  recorded (a hidden native control through its stand-in, `proxy`; a control a `:hover` rule
  reveals after its `revealer`), recorded by its own uid or its stand-in's (not a child's),
  each with its screenshot; an element the audit collection at that width reports covered
  (`visibility.occluded`, interactive) may be recorded unhovered. A screenshot that can't be
  decoded, or whose size isn't the record's rect at its device pixel ratio, is refused. Hover
  stores of one width are joined. Hover files without states files of their width are
  refused. A predicted hover contrast is replaced by the real one where a hover store
  measured the element at that width. A dismissal of `states.hover-contrast`,
  `states.hover-pixels`, `states.focus-contrast` or `states.hover-contrast-predicted` is
  refused while that check's suggested severity is critical (a ratio below 1.5:1, or no
  distinguishable ink in the screenshot, `UNDISMISSABLE_CRITICAL`).
- **visual-tester's interactions.** Each `interactions` entry names a group of the states files
  and one of its member selectors, with at least one `.png`, `.jpg` or `.webp` screenshot under
  each of `hover`, `focus` and `click`, inside the run folder. In run mode every group of the
  report's states files needs an entry or a `dismissed` entry `{ group, reason }`.
- **Slots.** A tester's slot is freed at its SubagentStop once its report check let the run
  end (a report sent back keeps it), at a TaskStop of it, and at the main session's Stop when
  `background_tasks` no longer lists it (as the browser slots).

## master-agent

- No file tools. Shell commands are allowed to check and operate the project
  (build, test, serve, git status), but any file they change is reported and must be undone.

## Dispatch (who may start which agent)

- master-agent may start only plan-agent, architect-agent, developer-agent, security-agent
  and testing-agent.
- developer-agent may start only typescript-developer and ui-developer.
- testing-agent may start only logic-tester, e2e-tester and visual-tester.
- No other angular-agentic-kit agent may start agents.
- plan-agent needs a `Human answers` line for every question of the latest DRAFT_PLAN, or
  `Request: new` on its prompt's first line, which asks the human to drop the old plan
  work (see [plan-agent's runs](#plan-agents-runs-and-the-plan-approval)).
- architect-agent needs a verified plan. With only a candidate plan, its start asks the
  human, one such dispatch at a time, and the start records the approval.
- plan-agent and architect-agent runs can't be resumed with SendMessage.
- developer-agent needs an architecture for the current plan, and the human
  approves each new architecture when developer-agent is first started for it. When the
  verified plan needs a threat review, that architecture must have one first (see
  security-agent).
- security-agent: only master-agent, with a mode line whose preconditions hold (see security-agent).
- testing-agent: only master-agent, with a mode line whose preconditions hold; the testers:
  only testing-agent in run or verify mode (see [testing-agent and its testers](#testing-agent-and-its-testers)).
- typescript-developer and ui-developer need that approved architecture, and
  only developer-agent may start them, at most `parallelLimit()` active runs per
  layer (`lib/settings.mjs`). A slot is reserved at dispatch and claimed at start.
- logic-tester: at most `parallelLimit()` active runs; e2e-tester and visual-tester: one run
  of each at a time (see [Testing team](#testing-team-browsers-evidence-test-server)).

## Fix rounds

Issues are kept in `lib/issues.mjs`, the batch in `lib/workflow-state.mjs`.

- A developer-agent prompt whose first line is `Issues: ISS-1, ISS-4` starts a fix
  round. It needs the approved architecture, ids that are open or reopened, and every
  open or reopened blocking issue in Issues. A prompt with an `Accepted:` line is
  denied: acceptance is recorded from the human's own answer (below). Each try asks
  the human to confirm the batch, recorded as the pending batch until developer-agent
  starts (`hooks/subagent-start.mjs`); any other developer-agent dispatch drops the
  pending batch.
- In a fix round developer-agent gives each developer `Issues: ...` ids of the batch
  that are that developer's or unassigned; outside one, an `Issues:` prompt is denied.
- A developer's report lists its issues (fixed or blocked, with evidence or a reason,
  files of its layer only); each fixed one is recorded as fixed. developer-agent's
  COMPLETED needs every batch issue fixed instead of tickets and ac_evidence. When its
  report reaches master-agent the round is complete: counted, and issues still
  fixing go back to open. A TaskStop of developer-agent ends the round uncounted.
- After a fix round the fixed issues are re-checked by whoever reported them: security
  issues by security-agent (`Mode: verify`), the testers' issues by testing-agent
  (`Mode: verify`), which needs the fix round's end-of-task check passed.
- Every check made from the issue records is refused while an issue file can't be
  read (`lib/issues.mjs` `readIssues`), naming the files: a dispatch or question is denied,
  a report is sent back and, let through after the limit, records no issue as fixed.
- An issue whose file couldn't be read when its round ended stays fixing with no
  round to finish it. Before a fix-round dispatch or an "Accept ISS" question is
  checked, every issue fixing outside the active batch goes back to open
  (`lib/workflow-state.mjs` `returnStrandedIssues`).

## Accepting issues (the human chooses not to fix them)

- master-agent or the main session asks with AskUserQuestion: one question headed
  exactly `Accept ISS`, whose text has a line `Accept unfixed: ISS-3, ISS-7`, with
  an option labelled exactly `Accept` and at least one other, multiSelect false.
- PreToolUse denies such a question when it can't be recorded: a wrong form, an id
  that isn't open or reopened or is in the current fix batch, or a blocking issue
  before `MAX_FIX_ROUNDS` completed rounds of the approved architecture. Another caller
  may not ask it. Questions with other headers are untouched.
- PostToolUse reads the human's answer from the tool result. Only `Accept` records
  the issues as accepted (by: human), after the same checks against the records as
  they are then; Claude is told what was or wasn't recorded. The tool is never blocked.

## developer-agent

- No file tools. Shell commands are allowed for build, lint and test, but any
  file they change is reported and must be undone.

## typescript-developer, ui-developer

- The file tools may only write files of their layer's tickets (logic tickets for
  typescript-developer, ui tickets for ui-developer). The hook can't tell two runs
  of one layer apart, so which ticket a file belongs to is checked in the report.
- Shell commands are allowed. Runs work in parallel, so a shell command's file
  changes can't be attributed to one run: afterwards, only files outside every
  ticket are reported.

## plan-agent, architect-agent, the developers, developer-agent, security-agent and the testing team

- Their report is checked when they hand it back (SubagentHandback): an invalid one
  is refused before it reaches the caller. A report given as the final message is
  checked at SubagentStop, read from the agent's transcript if need be.
- architect-agent, developer-agent, the developers, security-agent, testing-agent and the
  testers must first read the hand-off files their start context lists (plan, architecture,
  issues.md in a fix round, the issues to verify or re-test, the test plan, skill, rules):
  until then the guardrail refuses developers' edits and commands, developer-agent's
  dispatches and commands, security-agent's audit, testing-agent's dispatches, the testers'
  browser calls, commands and writes, and architect-agent's, security-agent's, testing-agent's
  and the testers' report.
- Must end with their output contract, parsed as YAML (`lib/contract-yaml.mjs`).
  Plans need valid acceptance criteria; architectures need valid tickets
  (`lib/tickets.mjs`) and, when the contract has components, a valid `component_tree`
  (`lib/component-tree.mjs`, see [The component map](#the-component-map)); both are
  fact-checked against the project, and a failing one is sent back and unlocks nothing. An agent run is sent back at most `MAX_BLOCKS`
  times, so a check can't loop forever; each refusal let through after that is
  recorded (`lib/workflow-state.mjs`) and listed in the records file.
- A developer's report may only list tickets of its layer, and only those tickets'
  files; the reported ticket statuses are recorded, so developer-agent can resume.
- developer-agent isn't checked while developer runs are active or starting: it is
  only waiting for them. Once none are, a reply with no Development Report is sent
  back under its own `MAX_BLOCKS` allowance, so it can't use up the checks of the real
  report, and the reason names the runs that finished: their task notifications may
  not have reached developer-agent yet.
- A stopped run never reaches SubagentStop, so its records are cleared at TaskStop
  (PostToolUse) and, for runs the human stopped from /tasks, when the main session
  stops (Stop, from background_tasks). Each stopped run is noted (`lib/workflow-state.mjs`).
- Only master-agent may use TaskStop. Its stop of developer-agent, or of a developer
  run while developer-agent continues, asks the human first; stopping runs left
  after developer-agent's stop doesn't. The one exception: testing-agent may stop a test
  server its own run started, without the prompt (see the testing team).
- The records file (`lib/records.mjs`) is rewritten before every Read of it, so
  master-agent sees the hooks' current records; all angular-agentic-kit agents may read it. Its
  `## Component map` section shows the current plan's architecture's component map
  (proposed or approved), or says it has none. Its `## Final checks` lines name the
  presentational components found injecting. Its `## Security review` section, after every other, shows whether the plan needs a threat
  review (areas, declared and keyword hits), the current architecture's threat review
  (when, run, counts by severity, titles of the threats with design_change: true), each
  code review (when, run, architecture, issue ids by severity, the audit's command, exit
  code and counts) and each verification (when, run, each issue's result). Its `## Testing`
  section shows the current architecture's test plan (scenarios per kind, the scenarios
  covering each acceptance criterion), the human's test-files decision (and earlier answers)
  and the qa specs logic-tester created, each test round (number, when, run, criteria passed
  and failed with their issues, the issues recorded, the testers, the evidence root), each
  verification, the current testing run's testers (status, scenario results, issues; a report
  let through after the limit is marked), "This run's issues" (each issue the run's testers'
  valid reports recorded: id, scenario, check, severity, blocking, AC, tester run; the ids
  testing-agent's `ac_results` may name) and the tester slots in use. Its `## Issues` table
  has a Scenario column (the test plan scenario a tester found the issue in). Its last
  section, `## Test servers`, lists testing-agent's test servers: running (port, host,
  task id, when, which run, the command) and stopped, each stop marked ⚠️ with when, by
  whom and the port, for master-agent to tell the human.
- developer-agent's final report must contain each developer run's report verbatim.
  A report entirely absent from it may not have reached developer-agent yet, so when
  only such reports are missing it is sent back under the no-report allowance.
- developer-agent reports STOPPED when a developer run was stopped before it
  reported; stopped_runs must name each such run's tickets and what it saw. A
  STOPPED report is checked even while runs are still on record.
- When developer-agent reports COMPLETED, every ticket must be done, every
  acceptance criterion must map to a test, the project's build script must pass,
  the change must add no interface whose name is already declared in another file,
  and no component the approved `component_tree` marks presentational may inject
  anything (see [The component map](#the-component-map)). Each run of these final
  checks is recorded with its result, the duplicates and injections found, and its outcome.

### The component map

architect-agent's `component_tree` (`lib/component-tree.mjs`) places every component of
the shared contract: its kind (`smart` or `presentational`), its parent and children,
what it injects, where each input comes from (`data_in`) and who handles each output
(`events_out`).

- Required whenever `shared_contract.components` has an entry. Checked when the
  architecture is delivered; each problem is listed in the send-back:
  - every contract component is a node; every other node has `existing: true` and a
    `file` that exists in the project; a contract component isn't marked existing, and a
    `file` on it matches the contract;
  - `shared_contract.components` is a list of mappings, each with a `name` (an entry with
    `class` instead is refused, saying so), each name once; a malformed entry is refused,
    not dropped, so it can't drop the tree requirement;
  - node names are unique; `kind` is `smart` or `presentational`;
  - `parent` is a name or a list of names, `injects` a list of names, and `children`,
    `data_in` and `events_out` lists; another shape (a mapping, a non-name entry) is
    refused, not read as empty;
  - `parent` (a name, or a list for a component rendered in several places) and
    `children` agree both ways and name nodes of the tree; no cycles;
  - a presentational node has no `injects`; its contract `uses` names no
    `shared_contract.state` item (or member) and no `shared_contract.functions` function
    named `inject...`; standalone functions (`formatDue()`) are allowed; its contract entry
    has a `file`, and that file is in a `ui` ticket's `create_files` or `modify_files`;
  - `injects` names only `shared_contract.state` items, or existing classes whose
    `class <Name>` line an `evidence` quote holds (each quote is checked against its file);
    a smart node injects every state its contract `uses` names;
  - every contract input has a `data_in` entry with a non-empty `from`, every output an
    `events_out` entry with a non-empty `handled_by`, and neither names a member the
    contract entry doesn't declare.
- A valid tree is rendered as a fixed-format text map: the tree with each node's kind,
  injects, inputs and outputs, and the ticket whose `implements` holds it (an existing
  node's file instead); the data flow down (state to inputs) and up (outputs to state
  calls); and the checks passed. It is stored with the recorded architecture
  (`componentMap`), written into `architecture.md` under `## Component map`, and shown in
  the records file's `## Component map` section, which master-agent copies verbatim at
  gate 2.
- The recorded architecture also keeps its presentational contract components
  (`presentational: [{ name, file }]`). A presentational component injects nothing at all,
  Angular's own tokens (`ElementRef`, `Renderer2`, `DestroyRef`, `ChangeDetectorRef`)
  included. At developer-agent's final checks the hook refuses COMPLETED, reported as
  `file:line`, for:
  - a file that is missing (or a folder), has no file in the architecture, or is in no
    `ui` ticket of the approved architecture: it can't be checked, so it isn't skipped;
  - anywhere in the file, without comments and string literals: every call of `inject`,
    of a local name it is imported as from `@angular/core` (`inject as di`), of `ns.inject`
    for `import * as ns from '@angular/core'`, and of an injection helper
    (`inject[A-Z]...()`, such as `injectStore()`), each with any type arguments, nested
    ones included (`inject<Map<string, Task>>(...)`); a helper's own declaration is no call;
  - every constructor parameter of the component class (the class with the component's
    name, else the class after `@Component(`); other classes in the file, and classes
    nested in its members, aren't the component;
  - the same in each base class it `extends`, followed through relative imports
    (`./x`, `../x.js` read as `.ts`, `index.ts`) or in the same file, class by class, with a
    guard against cycles; there only the base class's body counts. A base class the hook
    can't read (from a package, a call such as `Mixin(Base)`, or a file that doesn't exist)
    is refused.
  Existing nodes aren't checked: no ticket builds them.

## master-agent, developer-agent and the developers

- A plain check command (`lib/check-commands.mjs`) runs without a permission prompt,
  once every other check has passed and the shell snapshot is taken; an npx one
  only when the project has the binary locally, so npx downloads nothing.

## All angular-agentic-kit agents

- No reading secrets (.env, keys, .npmrc, credentials) or files outside the project,
  except this session's saved SubagentStart context and background task output, the
  hand-off files, the records file, the integrity rules, and the plugin's own skills folder
  (`lib/skills.mjs`), so master-agent can read its skill. Reads of all of these run
  without a permission prompt, once every other check has passed.
- A Glob counts where its pattern reaches: the pattern's fixed folders (before the
  first wildcard), resolved against its path or the working directory. So `../x/**`
  and an absolute pattern outside the project are denied, an absolute pattern inside
  the project or the skills folder is fine, and a `..` in or after a wildcard
  (`src/**/../..`, `{..,src}/**`) is denied because nothing bounds it. A Glob pattern
  or Grep glob that names secret files (`**/.env*`, `**/*.pem`) is denied; `.env`
  templates such as `.env.example` are fine. Grep's own pattern is a content regex and
  its glob only filters files under its path, so neither is a path check.
- Normal sessions get none of these read checks: their reads are left to Claude
  Code's own permissions.
- Angular CLI MCP: only list_projects, get_best_practices, search_documentation and
  find_examples; master-agent and developer-agent may also use run_target.

## Testing team: browsers, evidence, test server

Infrastructure for testing-agent and its testers (their dispatch rules and contracts are in
[testing-agent and its testers](#testing-agent-and-its-testers)). They are guarded agents
(`checks/constants.mjs` `GUARDED`, `TESTING_TEAM`), and a guardrail error fails closed for them.

- **Browser servers** (`.mcp.json`, `mcp/playwright.mjs`, `mcp/chrome-devtools.mjs`):
  `@playwright/mcp` 0.0.87 with `--headless --isolated --allowed-origins
  "http://localhost:*;http://127.0.0.1:*" --output-dir <evidence>/_raw/playwright`, and
  `chrome-devtools-mcp` 1.16.0 with `--headless --isolated`, `--allowedUrlPattern` for
  `http://localhost:*/*` and `http://127.0.0.1:*/*`, `--workspace <evidence>`,
  `--no-file-navigations --no-usage-statistics --no-performance-crux` (and its update check
  off). Each is installed once into the plugin's data folder and run with `node`. Their
  tools are `mcp__plugin_angular-agentic-kit_playwright__<tool>` and
  `mcp__plugin_angular-agentic-kit_chrome-devtools__<tool>`. The origin flags don't stop redirects,
  so the hook checks every URL itself.
- **Owners** (`checks/browser.mjs`, PreToolUse of their tools): Playwright is
  e2e-tester's, Chrome DevTools visual-tester's. Every other angular-agentic-kit agent, the other
  tester included, is denied. The main session and agents outside the plugin may use
  them, with no allow list but under the URL and file rules.
- **Allow lists.** e2e-tester: `browser_navigate`, `browser_navigate_back`,
  `browser_tabs`, `browser_snapshot`, `browser_click`, `browser_type`,
  `browser_fill_form`, `browser_select_option`, `browser_press_key`, `browser_hover`,
  `browser_wait_for`, `browser_handle_dialog`, `browser_resize`,
  `browser_take_screenshot`, `browser_console_messages`, `browser_network_requests`,
  `browser_evaluate`, `browser_close`. visual-tester: `list_pages`, `select_page`,
  `new_page`, `navigate_page`, `close_page`, `resize_page`, `emulate`, `take_snapshot`,
  `click`, `hover`, `fill`, `fill_form`, `type_text`, `press_key`, `wait_for`,
  `handle_dialog`, `take_screenshot`, `list_console_messages`, `list_network_requests`,
  `evaluate_script`. Anything else is denied, naming the list: among others
  `browser_run_code_unsafe` (code in the server process), `browser_file_upload`,
  `browser_drop` and `upload_file` (local files), `lighthouse_audit`, traces, heap
  snapshots, screencasts, logpoints, extensions, network mocks, cookies and storage.
- **URLs.** `url` of `browser_navigate`, `browser_tabs`, `new_page` and `navigate_page`
  must be `http` or `https` with the host exactly `localhost`, `127.0.0.1` or `[::1]`
  (any case), an optional port 1-65535, then only a path, query or fragment, with no
  whitespace, control character or backslash, and no user info. So `file:`, `data:`,
  `javascript:`, `about:`, `ws:`, other hosts, `http://localhost@evil.com`,
  `http://localhost.evil.com`, `http://localhost./`, other IPv6 forms (`[::ffff:127.0.0.1]`,
  `[0:0:0:0:0:0:0:1]`, `[::]`) and numeric spellings (`127.1`, `0x7f000001`) are denied.
- **Files.** A file a call writes (`filename` of `browser_take_screenshot`,
  `browser_snapshot`, `browser_console_messages`, `browser_network_requests`,
  `browser_evaluate`; `filePath` of `take_screenshot`, `take_snapshot`,
  `evaluate_script`) must be an absolute path strictly inside the evidence folder,
  compared in canonical form (`lib/paths.mjs`): the servers resolve a relative name against
  their own working folder or workspace root, which the hook can't see. `evaluate_script`'s
  `sourcePath` must be an absolute local path inside the evidence folder or the plugin's
  folder, never a URL (the server would fetch it).
- **visual-tester's measurements** (`visualCallProblems`, `onBrowserToolDone`). visual-tester
  writes only its own run folder. `evaluate_script` runs only the page collector or the state
  probe, by `sourcePath` = the copy in its run folder, byte for byte the plugin's; an inline
  `function` is denied, with or without a `filePath` (it could change the page being measured
  or write a made-up measurement). Its `filePath` must end in `.json` and be named for the
  script: `<id>_visual-<width>.json` by the collector, `<id>_states-<width>[-b<k>].json` by the
  probe with no args, `<id>_hover-<width>[-<n>].json` by the probe with exactly one uid; any
  other name is denied. The probe with one uid (a hover record) is denied unless the last call
  that could move the pointer or the page was `hover` of that uid. `take_screenshot` to a hover
  screenshot name (`<hover file>.e<order>.png`) is denied unless it is a PNG of the same uid
  (not the full page) right after that hover record to that hover file, whose `target` is
  `<order>` and whose record was taken by the element's own uid or its stand-in's. Only
  `take_snapshot`, `list_pages`, `list_console_messages`, `list_network_requests` and page
  screenshots without a uid may come in between. A `take_snapshot` `filePath` may not be a
  `.json`, script or image file. At PostToolUse of each of visual-tester's Chrome DevTools
  calls the hook appends the call to the run's ledger (`visual-ledger/<session>/<run>.json`,
  `lib/visual-ledger.mjs`, the last 40 calls) and records the SHA-256 of the file it wrote, by
  kind (audit, states, hover, shot, screenshot); the report check accepts only ledger files
  with an unchanged hash.
- **One run per browser** (`lib/browser-slots.mjs`). Two agents on one browser server share
  its browser. testing-agent's dispatch of e2e-tester or visual-tester reserves the role's
  slot after every other dispatch check, and is denied while another run of the role holds
  it or its reservation is fresh (30 s, like security-agent's pending dispatch). The new run
  takes the slot at SubagentStart; a resume keeps it. The slot is freed at the run's
  SubagentStop once its report check let it end (a report sent back keeps it), at a TaskStop of it, and at the
  main session's Stop when `background_tasks` no longer lists it and neither master-agent
  nor testing-agent runs in the background (their foreground testers aren't listed); a run
  older than 2 hours no longer holds it. A tester's browser calls are denied unless its run
  holds the slot, so a run started without one (its reservation expired, or resumed after
  another run took the slot) is told so in its start context and can't use the browser.
- **Evidence** (`lib/evidence.mjs`): `<project>/.angular-kit/evidence/<feature>/<run>/`,
  screenshots `AC-<n>_<step>.png` and visual-tester's audit files `S-<n>_visual-<width>.json`
  (`S-<n>_<state>_visual-<width>.json` for a second page state, `ISS-<n>_visual-<width>.json`
  in verify mode), states files `S-<n>_states-<width>.json` (`-b<k>` for a later batch), hover
  files `S-<n>_hover-<width>.json` with a screenshot per element `S-<n>_hover-<width>.e<order>.png`,
  and interaction screenshots `S-<n>_<group>-hover-<width>.png` (`-focus-`, `-active-`); the
  measurement files' names are enforced (above), and every file must be inside the run's own folder; `<feature>` is the approved
  architecture's id, `<run>` the tester run's agent id, each one safe path segment;
  `_raw/playwright/` holds Playwright's automatically named files. At every SubagentStart of
  testing-agent or a tester, the hook creates `.angular-kit/.gitignore` containing `*` and
  `!settings.json` when it is missing (an existing one is left alone), and the evidence
  folder, because Chrome DevTools skips a `--workspace` folder that doesn't exist. These are
  the only things the hooks write into the project, and only when `.angular-kit` resolves
  inside it. `settings.json` stays committable: it holds the project's angular-agentic-kit
  settings (`lib/settings.mjs`). Each start context names the run's evidence folder.
- **Test server** (`checks/test-server.mjs`, `lib/test-servers.mjs`). testing-agent may
  start the app under test with one plain command, run with `run_in_background: true`
  inside the project (`lib/check-commands.mjs` `serveCommand`; each flag at most once):
  - `npx ng serve` | `ng serve` with `--port <n>` (required, 1-65535) or `--port=<n>`,
    optionally `--host localhost` | `--host 127.0.0.1` (or `=`), `--no-open` | `--open=false`,
    `--configuration development` | `--configuration=development` | `-c development`.

  `npx` only when the project has `node_modules/.bin/ng`. Such a call is allowed without a
  prompt, last, and recorded at PreToolUse (`{ toolUseId, run, agent, tool, command, port,
  host, at }`); its PostToolUse records the background task id from
  `tool_response.backgroundTaskId` (a background Bash call returns at once with
  `{ stdout: "", stderr: "", interrupted: false, isImage: false, noOutputExpected: false,
  backgroundTaskId, backgroundOutputPath }`). Any other testing-agent command naming
  `ng serve` or `ng s` (another host, no port, chained, foreground, outside the project) is
  denied with the allowed form; other agents' `ng serve` follows the normal rules.
- **Stopping it.** testing-agent's TaskStop of a test server its own run started, and not
  yet stopped, is allowed without the human's prompt. Every other TaskStop is checked
  exactly as before (`checks/runs.mjs`). The PostToolUse of any TaskStop that stopped a test
  server on record adds `stopped: { at, by, run, port, taskId }` to it, and the records
  file lists it with ⚠️ for master-agent to tell the human.

## Every agent and normal sessions

- Edits that add shortcuts (@ts-ignore, eslint-disable, `as any`, skipped tests,
  empty catch, comments like "TODO" or "workaround") or break the Angular rules in
  `lib/angular-rules.mjs` (interfaces in components, `any`, \*ngIf/\*ngFor/\*ngSwitch,
  ngClass/ngStyle, @Input/@Output, TestBed.flushEffects) are denied in subagents,
  and the main session asks the human first. Only what an edit adds is checked. The
  reason's heading says which rules are broken: "breaks the integrity rules", "breaks
  the security rules", or "breaks the integrity and security rules" when both
  (shell commands: "in ways the … rules don't allow").
- The security rules in `lib/security-rules.mjs` go through the same check, for
  script files (.ts, .js, .mjs, .cjs and the like), HTML and, for secrets only, config
  files (below). Only patterns that are dangerous wherever they appear are blocked;
  anything that needs judgement is left to review. In script files, and in
  `<script>` elements of HTML:
  - DomSanitizer `bypassSecurityTrustHtml/Script/Style/Url/ResourceUrl(` calls (a
    method of that name being defined is not a call);
  - `eval(` (also `window.`/`globalThis.`/`self.`/`global.eval(`), `new Function(` and
    `Function(`, and `setTimeout`/`setInterval` whose first argument is a string or
    template literal;
  - `document.write(` / `document.writeln(`;
  - `.innerHTML` / `.outerHTML` assigned (`=` or `+=`), `insertAdjacentHTML(`'s HTML
    argument, and Renderer2 `setProperty(el, 'innerHTML' | 'outerHTML', value)`, when
    the value isn't a plain string literal without `${}`. Angular's `[innerHTML]`
    binding is sanitized, so templates' markup is not checked;
  - a string literal of 16 or more characters, with no whitespace, assigned to a name
    ending in password, passwd, secret, secret key, api key, access token, auth token,
    private key or client secret (`dbPassword = '…'`, `apiKey: '…'`,
    `'client_secret': '…'`).
    Placeholders (`<…>`, `changeme`, `xxx`, `your-…`, `example`, `${…}`, `__X__`,
    `%X%`, `#{X}#`), dotted keys, URLs, paths and keys that are public by design
    (Google `AIza…`, Stripe `pk_live_`/`pk_test_`, Mapbox `pk.`) are not secrets.

  Anywhere in a script or HTML file, comments included: private key blocks
  (`-----BEGIN … PRIVATE KEY-----` followed by key data), AWS access key ids
  (`AKIA`/`ASIA` + 16), GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`,
  `github_pat_`), Slack tokens (`xox[baprs]-`), Stripe live secret keys
  (`sk_live_`/`rk_live_`), npm tokens (`npm_` + 36) and signed JWTs (a header that
  decodes to JSON with an `alg` other than `none`, and a JSON payload; a Supabase
  anon key, role `anon`, is public).
  Documented examples (`…EXAMPLE`) and runs of one character are not secrets.

  Comments, string and template text, and regular expressions are not code, so
  `// eval(x)`, `'call eval('` and `/eval\(/` are fine, as are `evaluate(`, `myEval(`,
  `obj.eval(` and `.innerHTMLText`. Spec and test files (`*.spec.*`, `*.test.*`,
  `*-spec.*`, `*.cy.*`) are exempt from the sanitizer, DOM HTML, named-secret and JWT
  rules (tests build SafeValues, DOM and tokens from their own fixtures) but not from
  the code-execution rules or the other secret formats. Messages never show a secret;
  a secret replaced by a different one counts as added.

  Config files get the secret rules only, not the code rules or the shortcut and
  Angular checks: `.json`, `.yml`/`.yaml`, `.env` and `.env.*`, `.properties`,
  `.ini`, `.toml` and `.npmrc`. The known formats are found anywhere, comments
  included; secrets by name are read with each format's key/value syntax: JSON
  `"apiKey": "…"`, YAML `api_key: …` (also `- KEY=…` Compose lists), env
  `API_KEY=…` (also `export`), properties `db.password=…`, ini/TOML
  `password = …` (dotted TOML keys too), .npmrc `//host/:_authToken=…` and `_auth=…`.
  The value rules are the same as in code (16+ characters, no whitespace, not a
  placeholder, a `${VAR}`/`$VAR`/`${{ … }}`/`{{ … }}`/`%(var)s` lookup, a URL, a
  path or a public key).
  Left out or exempt:
  - lock files (package-lock.json, npm-shrinkwrap.json, pnpm-lock.yaml; yarn.lock and
    bun.lock have no config extension): generated, often megabytes, and their
    integrity hashes would be noise;
  - `.env.example`/`.sample`/`.template`/`.defaults` (the names
    `checks/files.mjs` lets agents read) and test data (a `test`, `tests`,
    `__tests__`, `spec`, `specs`, `fixture`, `fixtures` or `__fixtures__` folder
    of the project-relative path, or `*.spec|test|fixture.<ext>`): sample values, so
    exempt from secrets by name and JWTs, like spec files, but not from the other
    formats;
  - translation files (an `i18n`, `l10n`, `locale(s)` or `translation(s)` folder):
    display text, so exempt from secrets by name only.

  Only the Angular rules read the whole file on disk, so a config file's edit is
  checked from the edit's own text (Write: the old file and the new content).
- Edits to angular.json, tsconfig\*.json and environment.prod.ts ask the human.
- Shell commands that delete files ask the human.
- Shell commands (Bash, PowerShell) are checked after they run, in git projects
  (git-ignored files, so usually .env files with real values, are not seen):
  if they added shortcuts, Angular rule breaks or security problems, changed a
  protected config file, changed files outside the developers' assignments, or
  master-agent or developer-agent changed files, Claude is told to undo them.
- Angular CLI MCP run_target asks before running a deploy target.

## Code layout

`hooks/guardrails.mjs` only routes. Every deny, ask, allow and block writes its output
and exits the process, so the first decision made ends the hook, and the order of the
calls below is part of the behaviour. Each check gets a per-call context
`{ input, agent, event, asks }`; `asks` collects what the human is asked about in this
tool call, so one prompt lists them all, while a deny anywhere still wins.

| Module | What it enforces |
| --- | --- |
| `checks/constants.mjs` | Agent sets (`SECURITY_AGENT` and the testing team among the guarded, `TESTING_TEAM`, `TESTER_SET`, `BROWSER_TESTERS`), `MAY_START`, tool groups, `MAX_BLOCKS`, the "Accept ISS" and "Test files" questions' forms |
| `checks/util.mjs` | Project root, list formatting, short ids, YAML value helpers |
| `checks/output.mjs` | deny / ask / allow / block, and the send-back limit (`stopBlock`, `handbackReject`) |
| `checks/dispatch.mjs` | Who may start which agent; developer slots; calls the security and testing dispatch checks below |
| `checks/browser.mjs` | The browser servers' owners, allow lists, URL and file rules; visual-tester's measurements (scripts, names, hover then record then screenshot) and its ledger at PostToolUse; one run per browser at dispatch and start |
| `checks/testing.mjs` | The testing team's tools, testing-agent's dispatch per mode, the testers' dispatch and slots, the browser calls and audit command allowed without a prompt, qa specs recorded, testers' slots freed at their stop |
| `checks/test-files.mjs` | The "Test files" question and recording the human's answer |
| `checks/test-server.mjs` | testing-agent's `ng serve`: the allowed form, its record and task id, stopping it without the prompt |
| `checks/security.mjs` | security-agent's tools and audit allow, its dispatch per mode (one pending at a time), the threat review gate on developer-agent |
| `checks/fix-rounds.mjs` | Issue records, fix-round dispatch checks, ending a round |
| `checks/accept.mjs` | The "Accept ISS" question and recording the human's answer |
| `checks/files.mjs` | File tools, reads and secrets, developer write scope, Angular CLI MCP tools, protected config, deploy target |
| `checks/edits.mjs` | Shortcuts, Angular rule breaks and security problems an edit adds |
| `checks/shell.mjs` | Deleting commands, shell snapshots and their changes, check commands |
| `checks/read-gate.mjs` | Required reads before work, readable session files, the records file refresh |
| `checks/runs.mjs` | TaskStop and stopped runs (browser testers' slots included) |
| `checks/reports/delivery.mjs` | SubagentHandback and SubagentStop: which report check runs |
| `checks/reports/plan.mjs` | plan-agent's report: facts, question ids, re-plans as drafts, `changes_from_previous` against the hook's comparison, the `Confirm plan` confirmation, the candidate plan |
| `checks/plan-gate.mjs` | plan-agent's `Confirm plan` question before it is asked, and no SendMessage resume of plan-agent or architect-agent |
| `checks/reports/architect.mjs` | architect-agent's report on the plan its run started on, and the component map recorded with a valid architecture |
| `checks/reports/developer.mjs` | A developer's report |
| `checks/reports/development.mjs` | developer-agent's report, including the end-of-task checks (build, duplicate interfaces, presentational components that inject) |
| `checks/reports/security.mjs` | security-agent's report per mode, and what a valid one records |
| `checks/reports/testing.mjs` | testing-agent's report per mode, and what a valid one records |
| `checks/reports/tester.mjs` | A tester's report, visual-tester's audits re-analysed, and what a valid one records |
| `checks/reports/verbatim.mjs` | Which run reports a lead agent's report doesn't carry verbatim |

Order of the calls per event:

- **PreToolUse**
  1. SubagentHandback: the report check of a contract agent (`onHandback`), then exit.
  2. Read: refresh the records file (`refreshRecords`).
  3. TaskStop: `checkTaskStop`.
  4. angular-agentic-kit agents: `checkReadBeforeWork`, then `onGuardedPreToolUse`; security-agent
     then `checkSecurityTools`; the testing team `checkTestingTools`. The plugin's browser
     tools: `checkBrowserTool`. testing-agent: `checkServeCommand`.
  5. Agent: `checkDispatch` (for plan-agent the new request's ask or the `Human answers`
     check, for architect-agent the candidate plan's ask, for developer-agent
     `checkThreatReviewDone`, for security-agent `checkSecurityDispatch`, for testing-agent
     `checkTestingDispatch`, for the testers last `checkTesterDispatch`, which reserves the
     slot). SendMessage: `checkResumeMessage`. AskUserQuestion: `checkPlanQuestion`,
     `checkAcceptQuestion`, `checkTestFilesQuestion`.
  6. Everyone: `checkEditContent`, `checkProtectedConfig`, `checkDeletion`, `checkDeploy`;
     then one ask listing everything they collected.
  7. `recordQaSpecWrite` (logic-tester's Write of a new qa spec), `snapshotShell`.
  8. Last, because allow skips the human's prompt and PostToolUse needs the snapshot:
     `isAllowedCheck`, `isAllowedAudit` (then `recordAuditRun`), `isAllowedServe` (which
     records the test server), `isAllowedServerStop`, `isAllowedBrowserCall`,
     `isAllowedVisualAudit`, `isAllowedSkillRead`, `isAllowedSessionRead`.
- **PostToolUse**: TaskStop `onServerStopped`, then `onTaskStop`; AskUserQuestion
  `recordPlanQuestionAnswer` (plan-agent's answered questions), then `acceptAnswerLines` and
  `testFilesAnswerLines`, printed as one context; the plugin's Chrome DevTools tools
  `onBrowserToolDone` (visual-tester's ledger); anything else `onServeStarted`, then
  `checkShellChanges`.
- **SubagentStop** of a contract agent (security-agent and the testing team included):
  `onSubagentStop`; then, for a tester whose run was let end, `onTesterStop`.
- **Stop**: `reconcileRuns`.

A guardrail error fails closed for angular-agentic-kit's agents, the testing team included, and for
starting them (the PreToolUse call is denied); everyone else fails open, so a guard bug
never breaks normal sessions.

Input that isn't Claude Code's never breaks the session: when stdin is not JSON, or is
JSON but not an object (`null`, an array, a string, a number), or its `agent_type` is
set but not a string, `guardrails.mjs` exits 0 with no output. `session-start.mjs` and
`subagent-start.mjs` treat such input as no input and still add what needs none: the
integrity rules (and, at session start, the skills folder and any Node.js warning).
