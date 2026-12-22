# angular-agentic-kit

A Claude Code plugin for working in Angular projects. It is in early development: skills, commands, agents, hooks and MCP servers are added to this folder as they are built, and each one is listed below once it ships.

## Install

In Claude Code, add the marketplace and install the plugin:

```
/plugin marketplace add OWNER/REPO
/plugin install angular-agentic-kit@angular-agentic-kit
```

## Requirements

- Claude Code
- An Angular project. The plugin uses your project's own Angular CLI and package manager, so it needs no extra dependencies.
- Node.js with npm. The language servers and MCP servers are fetched with `npx`/`npm` the first time they start, so the first start needs internet access.
- Google Chrome, version 149 or later, for the browser servers (below).
- A Node.js version your Angular CLI supports (see the `engines` field in `node_modules/@angular/cli/package.json`; Angular CLI 22 needs `^22.22.3 || ^24.15.0 || >=26.0.0`). If the `node` on your PATH is too old, the plugin tells you when a session starts, and the Angular CLI MCP server doesn't start until you switch Node.js versions and restart Claude Code.

## Language servers

Claude gets errors right after it edits a file:

- **`.ts`, `.js` and related files:** TypeScript errors from `typescript-language-server`, using your project's own `typescript` package.
- **`.html` templates:** Angular template errors from the Angular language server for your project's Angular major version (for example 19.x for Angular 19). It is installed into the plugin's data folder the first time each major is used.

Inline templates (`template:` inside a `.ts` file) are not checked, because Claude Code uses one language server per file type and `.ts` goes to TypeScript. If you also have Anthropic's `typescript-lsp` plugin enabled, only one of the two will handle `.ts` files.

## Angular CLI MCP server

The plugin runs your project's own Angular CLI MCP server (`ng mcp`), so best practices and documentation match your Angular version. `ng mcp` exists from Angular CLI 20.1.0; on older projects, or outside an Angular project, the plugin uses the latest Angular CLI instead. Older CLIs offer fewer MCP tools: 20.x has only two or three, 21.x has six, and 22.x adds `run_target` and the dev server tools.

## Integrity rules

[rules/integrity.md](rules/integrity.md) lists the rules the plugin holds Claude and its agents to:
- back every claim with a cited fact;
- disagree when the evidence says so;
- stay on the plan;
- fix root causes instead of adding shortcuts or comments that excuse them.

Hooks add these rules to the main session and to every subagent. They also enforce part of them:

- **Shortcut edits.** An edit to a code, template or style file that adds `@ts-ignore`, `@ts-expect-error`, `eslint-disable`, `as any`, `as unknown as`, a skipped or focused test, an empty `catch`, or a comment like "TODO", "workaround" or "for now" is denied in subagents. In the main session, you're asked to approve it.
- **Angular code rules.** In angular-agentic-kit's agents these are blocked; in any other session you're asked to approve them. Only code an edit adds is checked, so existing code is left alone.
  - An interface in a component file (`*.component.ts`, or any `.ts` containing `@Component(`). Claude is pointed to the models folder.
  - `: any` or `as any` in a `.ts` file.
  - `*ngIf`, `*ngFor` or `*ngSwitch` in a `.html` or `.ts` file, when the project's Angular is 17 or later. Claude is told to use `@if`, `@for` and `@switch` instead.
  - `ngClass`, `ngStyle`, `@Input()`, `@Output()` or `TestBed.flushEffects()` in a `.html` or `.ts` file, when the project's Angular is 20 or later.
- **Security.** Checked the same way: denied in subagents, and the main session asks you; only code an edit adds counts, and comments, strings and regular expressions don't. It covers DomSanitizer `bypassSecurityTrust*()` calls; `eval()`, `new Function()` and `setTimeout`/`setInterval` with a string; `document.write()`; HTML written into the DOM from anything but a plain string literal (`.innerHTML`/`.outerHTML`, `insertAdjacentHTML()`, Renderer2 `setProperty(el, 'innerHTML', …)`); and hard-coded secrets in code and in config files (`.json`, `.yml`, `.env`, `.properties`, `.toml`, `.npmrc`; lock files are skipped): private keys, AWS, GitHub, Slack and npm tokens, Stripe live secret keys, signed JWTs, and long strings assigned to names like `password` or `apiKey`. A refusal says which rules were broken: integrity, security, or both. Placeholders, environment lookups and public-by-design keys (Google `AIza…`, Stripe `pk_…`, Mapbox `pk.`, Supabase anon keys) pass. Spec and test files may bypass the sanitizer, write DOM HTML and hold fake credentials and JWTs, but not run strings as code or hold real-format keys. Claude is pointed to template binding, `textContent`, and secrets loaded from the environment at build or deploy time. See [hooks/GUARDRAILS.md](hooks/GUARDRAILS.md) for the exact rules.
- **Config files.** An edit to `angular.json`, any `tsconfig*.json` or `src/environments/environment.prod.ts` always asks you first, in every session and agent. If a shell command changes one of them, Claude is told to undo it.
- **Deletions.** A shell command that deletes files (`rm`, `git rm`, `git clean`, `del`, `Remove-Item`, `find -delete` and the like) always asks you first, in every session and agent.
- **Reports.** Every agent's report is checked when it is delivered, whether by `SubagentHandback` or as its final message. If the YAML contract is missing or invalid, the handback is refused with the reason, and the agent fixes it and delivers it again.
- **Hand-off files.** The plugin writes the approved plan and architecture to hand-off files from its records. The start context of architect-agent, developer-agent and each developer is a short list of files to read: the plan, the architecture, the agent's skill and the integrity rules, depending on the agent. In a fix round, developer-agent and each developer also get `issues.md`, the confirmed batch of issues. security-agent gets the plan, the architecture, its skill and the integrity rules, and in verify mode the issues it re-checks. testing-agent and each tester get the plan, the architecture, the test plan (`test-plan.md`, except testing-agent in plan mode), their skill and the integrity rules, and in verify mode the issues to re-test. Until the agent has read each one, its real work is refused: file edits and shell commands for typescript-developer and ui-developer, starting developers and shell commands for developer-agent, delivering its report for architect-agent, the audit and the report for security-agent, starting testers and the report for testing-agent, and browser calls, commands, file writes and the report for the testers.
- **Plans and architectures.** Each `evidence` citation must match the cited file and line, and `angular_context.version` must match the installed `@angular/core` (the `"version"` line of `node_modules/@angular/core/package.json`, not the range in `package.json`). One that fails is sent back and unlocks nothing.
  - A plan must have valid acceptance criteria: each with an `AC-n` id, used once, a description and a `verify` value (`unit test`, `browser` or `both`).
  - An architecture's tickets must follow these rules: every acceptance criterion is covered by at least one ticket; ticket ids `T-n` are unique; `depends_on` has no cycles; no file is in tickets of both layers; two tickets of the same layer that share a file are ordered by `depends_on`; every `modify_files` entry exists; and every ticket has files, `covers`, a title and `acceptance`.
  - When the contract has components, the architecture must have a `component_tree`: every component, smart (injects state, owns data and side effects) or presentational (only `input()` and `output()`), with its parent and children, what it injects, where each input comes from and who handles each output. The parent and child links must agree, with no cycles; a presentational component may not inject anything or use a state member or an `inject...` helper (standalone functions are fine), and its file must be in a ui ticket; malformed entries (a component that isn't a mapping with a `name`, `injects` that isn't a list of names, a `parent` that isn't a name) are refused, not ignored; a component may inject only contract state or an existing class cited in `evidence`; and every input and output must be wired. From a valid tree the plugin renders a component map, which master-agent shows you verbatim with the design.
- **Developer runs.** developer-agent may run several typescript-developer and ui-developer runs at once, up to the limit per layer (3 by default, see [Settings](#settings)). A run over the limit is refused, and developer-agent waits for one to finish.
- **Developers.** A typescript-developer's file tools may only change the files of `logic` tickets, and a ui-developer's only the files of `ui` tickets. Each run works only on the tickets developer-agent gives it. A developer's report must list only tickets of its own layer, and each ticket's `files_changed` must be among that ticket's files. Developers may also run shell commands. Because several run in parallel, the plugin can't tell which run's shell command changed a file. It reports changes to files outside the approved tickets and any shortcuts added, but it can't catch one run changing another run's file through a shell command. Developers change files only with Write or Edit, which the plugin checks before the change lands; a shell edit is caught only afterwards, so they use the shell only for checks. developer-agent may not change files with shell commands.
- **Ticket statuses.** The plugin saves each ticket's status from the developer reports and gives the statuses to developer-agent when it starts. Started again, developer-agent resumes from the tickets not yet done.
- **developer-agent's report.** For `COMPLETED`, every ticket must be done in the plugin's records, every acceptance criterion must have an `ac_evidence` entry, and every developer run's report must appear word for word. The report isn't checked while developer runs are still active or pending. A developer run can finish, and be recorded, a moment before its task notification reaches developer-agent. If developer-agent ends a turn without a report while no developer run is active, it is sent back with a list of the finished runs and their tickets, and told to trust those records: the notifications arrive while it works, so it runs the wave check now and reports once it has each run's report. A report that leaves out a finished run's report entirely gets the same explanation. These "no complete report yet" send-backs have their own allowance, separate from the send-backs about the report's content, so a late notification can't use up the checks of the real report. When a developer run is stopped before it reports, developer-agent starts nothing new and reports `STOPPED`: it must name each stopped run's tickets and what it saw, and carry every report it did receive. A `STOPPED` report is checked even while runs are still on record, and the build gate doesn't run.
- **Stopped runs.** Claude Code fires `SubagentStart` again when a background agent resumes after a notification, so the plugin treats only a new agent id as a new run, and a resumed run keeps its records. Claude Code doesn't report the end of a run that was stopped instead of finishing, so the plugin clears its records itself: when an agent stops it with `TaskStop`, and, for runs you stop from `/tasks`, when the main session's turn ends. Stopping developer-agent also clears its developer runs. Otherwise a stopped run would keep developer-agent's report unchecked and hold a developer slot for up to two hours. Each stopped run is noted in the plugin's records.
- **Stopping work.** Of angular-agentic-kit's agents, only master-agent may use `TaskStop`, and only when you ask it to stop, cancel or pause work. Before it stops developer-agent, or one developer while developer-agent continues, Claude Code asks you to confirm. It stops developer-agent first and then any developers still running, because a run that is still going would react to its developer being stopped. Afterwards it shows you the tickets done, the tickets not done and the files that may be half-written, and asks whether to resume, revert or re-plan. You can also stop agents yourself from `/tasks`.
- **Records file.** master-agent reads the plugin's records of its session from one Markdown file: the plan and architecture on record and whether you approved the architecture, each ticket's status, the architecture's component map (`## Component map`), the developer runs running or requested, the stopped runs, the issues, the issues you accepted unfixed, the current fix batch, security-agent's reviews, the testing team's test plan, test-files answer, test rounds and verifications (`## Testing`), and testing-agent's test servers (`## Test servers`, each stop marked ⚠️). The plugin rewrites the file just before each Read of it, so it is always current. The SessionStart hook gives master-agent its path, and all of angular-agentic-kit's agents may read it. Two more sections back master-agent's own check of a finished build:
  - **Final checks:** each final-check run for a `COMPLETED` report of the current developer-agent run: its time, the build command and result, the duplicate interfaces found, the presentational components found injecting, and the outcome (passed, sent back, or let through after the send-back limit).
  - **Let through after the send-back limit:** every check the plugin stopped enforcing after its limit, with the agent, run, time and reason.

  If Final checks has no passed entry for the run, or anything was let through, master-agent tells you the plugin didn't confirm it and treats it as unverified.
- **Build gate.** When developer-agent finishes, the plugin runs the project's `build` script with the project's package manager (bun, pnpm, yarn or npm, from `packageManager` in `package.json` or the lockfile). It also checks that the change adds no interface whose name is already declared in another file, and that no component the approved component tree marks presentational injects anything, reported with file and line: no `inject()` call under any name (`inject as di`, `ns.inject`), no `inject*()` helper such as `injectStore()`, no constructor parameter on the component class, and no base class, followed through relative imports, that does one of these. Angular's own tokens count too: a presentational component may not inject `ElementRef`, `Renderer2`, `DestroyRef` or `ChangeDetectorRef`. A presentational component's file that is missing, or in no ui ticket, fails the check too. If any of them fails, developer-agent is sent back to fix it (at most three times per run, like every other output check).
- **Shell commands.** File changes made by Bash or PowerShell commands (for example `sed -i` or `echo >>`) are checked for shortcuts, the Angular code rules and the security rules after the command runs. If the command broke a rule, Claude is told to undo the change. Claude Code's own temporary save files (`<file>.tmp.<pid>.<hex>`) are ignored, but only when `<file>` exists.
- **Background task output.** The output file of a command run in the background is readable by the session's agents, so they read it instead of polling with shell commands.

## Agents

Start the workflow with master-agent as the main session: `claude --agent angular-agentic-kit:master-agent`.

```
master-agent ─┬─ plan-agent            acceptance criteria; the human approves the plan
              ├─ architect-agent       design, exact contract and tickets; the human approves it
              ├─ security-agent        threat review of the design, code review and audit, re-checks of fixes
              ├─ developer-agent       checks the tickets, runs them in waves, then tests and builds
              │    ├─ typescript-developer ×N   logic tickets: models, state, services, functions  ┐ in
              │    └─ ui-developer ×N           ui tickets: components, templates, styles          ┘ parallel
              └─ testing-agent         test plan from the criteria, test runs, re-tests of fixes
                   ├─ logic-tester ×N           reviews and runs specs; adds *.qa.spec.ts if you keep them
                   ├─ e2e-tester                drives the app like a user (Playwright)
                   └─ visual-tester             measures the page at 375, 768, 1280 px (Chrome DevTools)
```

| Agent | File | What it may do |
| --- | --- | --- |
| master-agent | `agents/master-agent.md` | Talks to the human, starts plan-agent, architect-agent, security-agent, developer-agent and testing-agent, and shows the ticket board. Runs commands to check and operate the project (build, test, serve, git status), but never changes files. Stops work with `TaskStop` when you ask. Follows `skills/master-orchestration`, which it reads from the plugin's skills folder. |
| plan-agent | `agents/plan-agent.md` | Inspects the workspace, confirms intent with the human, and writes acceptance criteria. Declares the security areas the work touches. Names no files. Read-only. |
| architect-agent | `agents/architect-agent.md` | Writes a short design, the shared contract and the tickets, and decides every file. Reuses existing interfaces and plans moves into the shared folder. Read-only. |
| security-agent | `agents/security-agent.md` | Reviews for master-agent in three modes: threats in the proposed architecture, the built code with a dependency audit, and the fixes of its own issues. Read-only: its only command is a dependency audit, and it never fixes code. Follows `skills/security-agent`. |
| developer-agent | `agents/developer-agent/developer-agent.md` | Checks each ticket is ready, runs the tickets in waves with several developers in parallel, checks each wave, then runs the full tests and the build. The build gate runs when it finishes. No file edits. |
| typescript-developer | `agents/developer-agent/typescript-developer.md` | Implements the `logic` tickets it is given. May run shell commands, such as type checks. Follows `skills/typescript-developer`. |
| ui-developer | `agents/developer-agent/ui-developer.md` | Implements the `ui` tickets it is given. May run shell commands, such as type checks. Follows `skills/ui-developer`. |
| testing-agent | `agents/testing-agent/testing-agent.md` | Tests for master-agent in three modes: the test plan, the test run with its testers, and re-tests of the testers' fixed issues. Starts and stops its own test server (`ng serve`). No file edits; runs only check commands. Follows `skills/testing-agent`. |
| logic-tester | `agents/testing-agent/logic-tester.md` | Reviews whether the developers' specs test the criteria and runs specs. Writes only in its evidence folder, plus new `src/**/*.qa.spec.ts` files when you chose `Keep`. Follows `skills/logic-tester`. |
| e2e-tester | `agents/testing-agent/e2e-tester.md` | Uses the app like a user in the Playwright browser and saves screenshots. No file tools, no shell. Follows `skills/e2e-tester`. |
| visual-tester | `agents/testing-agent/visual-tester.md` | Runs the plugin's visual audit in the Chrome DevTools browser and checks by hand what it can't measure. No file tools; its only command is the audit analysis. Follows `skills/visual-tester`. |

### How a change is built

1. plan-agent writes **acceptance criteria**: what must be true when the work is done, and whether each is checked by a unit test, in the browser, or both. The human approves the plan.
   - **Confirming the plan.** plan-agent ends by asking you a `Confirm plan` question that lists every acceptance criterion id. The plan counts as confirmed only when that was the last question you answered in its run, you answered `Confirm Plan`, and its ids are exactly the plan's.
   - **Questions and re-plans.** plan-agent's open questions have ids (`Q-1`, `Q-2`), and master-agent can't run plan-agent again until it passes your answer to each one. A re-run always comes back as a draft that lists what changed since the previous plan; the plugin compares the two plans itself (acceptance criteria, constraints, `angular_context`, `security_relevance`) and refuses a draft whose list leaves a change out or claims one that isn't there. Changes your answers didn't directly ask for are marked knock-on and shown first. You approve the draft in chat, and Claude Code asks once more when architect-agent starts, listing the plan's criteria and the plugin's own comparison with the previous plan. One such prompt waits at a time; an unanswered one expires after 30 minutes. If the plan changes while architect-agent runs, its architecture is refused.
   - **A new request.** When you ask for new work in the same session, master-agent starts plan-agent with `Request: new`; if a plan, its questions or its architecture are on record, Claude Code asks you to allow dropping them, listing what goes. plan-agent and architect-agent runs are never resumed with `SendMessage`, which would skip these checks.
   - **Tailwind CSS by default.** plan-agent follows the project's styling. When it finds none (only the Angular CLI's default styles, or no app yet), the plan uses Tailwind CSS v4 and says so, and architect-agent adds a setup ticket (the install asks you first; no `angular.json` or `tsconfig` change). You can choose another approach when you approve the plan.
2. architect-agent writes a short design, the exact shared contract, a **component tree** (which components are smart and which presentational, and how data flows between them), and **tickets**. Each ticket has a layer (`logic` or `ui`), the tickets it depends on, the criteria it covers, its files, and its own acceptance checks. A ticket depends on another only for real build order, never just because it uses a contract item, so `logic` and `ui` tickets usually run in the same wave. When the plan touches auth, user input, HTTP or storage, security-agent reviews the design for threats first. The human approves the architecture, with the threats in view.
3. developer-agent checks that every ticket is ready: clear, testable, its files and contract items exist, and it is about 1–4 files. A ticket that isn't ready goes back through master-agent to architect-agent and the human. developer-agent never rewrites tickets itself.
4. developer-agent runs the tickets in **waves**. A wave is every ticket whose dependencies are done. Each wave runs several developers in parallel, each with a batch of tickets; two runs of the same layer never share a file. After each wave it runs a type check and that wave's spec files. A failure goes back to the ticket's layer, with at most 2 retries per ticket.
5. At the end, developer-agent runs the full test suite and the build, and maps every acceptance criterion to a ticket and a test. Then the build gate runs.
6. master-agent runs the build and tests itself before it reports the work as done. Its Workflow Status shows a ticket board during and after the build.
7. While the developers build, testing-agent writes the test plan from the acceptance criteria. Once the build gate has passed, it tests the app with its testers, and security-agent reviews the built change and audits the dependencies. Their findings become issues, fixed in the same fix rounds.

If the contract has to change during the build, it goes back through master-agent to architect-agent, and the human approves the whole architecture again, with the changes marked.

### Issue records and fix rounds

After the build, the testers and security-agent report findings. The plugin checks each finding's evidence (screenshots and audit files under `.angular-kit/evidence/` must exist; a security finding's cited `path:line` must exist) and records it as an issue `ISS-n`, with its source, severity (critical, high, medium or low), category (logic, functional, visual, accessibility or security), acceptance criterion and ticket, files, location, steps, expected and actual result, evidence and status. A possible duplicate is flagged ("possible duplicate of ISS-x"), not merged.

- **Blocking issues:** critical or high severity, or a failed acceptance criterion (a logic or functional issue with an AC, at medium severity). Medium security findings, and other low and medium issues, don't block.
- **Statuses:** open → fixing → fixed → verified, or reopened when a re-test fails. Accepted means you chose not to fix it.
- **One batch per fix round.** master-agent shows you every open issue once. Blocking issues are always in the batch; you tick the non-blocking ones to add. A non-blocking issue you don't tick stays open, as a known issue that doesn't hold up completion, unless you ask to close it unfixed. master-agent starts developer-agent with `Issues: ISS-1, ISS-4, ...` on the first line; every open or reopened blocking issue must be on it. Claude Code asks you to confirm, listing each issue of the batch. That answer is the confirmation, like the architecture's approval. When developer-agent starts, the batch's issues become fixing, and the plugin writes the batch to a hand-off file, `issues.md`, which developer-agent and its developers must read first.
- **Accepting issues unfixed.** Only your answer to a question closes an issue unfixed. master-agent asks one question headed `Accept ISS`, listing the issues on an `Accept unfixed: ISS-3, ISS-7` line with each one's title, severity and whether it blocks, with an `Accept` option and at least one other, such as `Keep open`. Only master-agent (or the main session) may ask it. Before you see it, the plugin denies a question it couldn't record: a wrong form, an issue that isn't open or reopened or is in the current fix batch, or a blocking issue before 3 fix rounds have completed for the architecture. If you answer `Accept`, the plugin checks the issues against its records again and records them all as accepted, or none of them; any other answer records nothing. master-agent tells you what the plugin reports, "Recorded as accepted: …" or "Not recorded: …", and never claims an issue is accepted otherwise. A fix-round prompt with the old `Accepted:` line is denied.
- **The fix.** developer-agent gives each issue to the layer that owns its files in the architecture, or decides the owner when the files span both layers or none. A fix that needs a file outside the architecture goes back through architect-agent and you. Each developer fixes only its issues, only in its layer's files, at the root cause, and adds or fixes a test for a logic or functional issue. Its report lists each issue as fixed or blocked, with the files changed and the evidence. The plugin checks that each issue is the developer's and in the batch, and that the files are its layer's, then records the issue as fixed. developer-agent reports `COMPLETED` only when every issue of the batch is fixed and the usual final checks pass.
- **Re-test.** Once the fix round's final check passed, whoever reported each fixed issue re-checks it: testing-agent's testers their issues (`Mode: verify`), security-agent the security ones. Each becomes verified, or reopened.
- **Three fix rounds.** After 3 completed rounds for an architecture, master-agent stops and brings whatever is still open to you: accept the remaining issues (the `Accept ISS` question, which only now may hold blocking issues), change the plan or architecture, or run another round. It starts another round only if you explicitly ask, and the confirmation then reads "fix round 4, past the limit of 3".

The records file shows the issues in `## Issues`, the ones you accepted unfixed in `## Accepted by the human`, and the current batch in `## Current fix batch`.

### Security reviews

security-agent is an independent, read-only reviewer that reports only to master-agent. master-agent starts it with a mode on the first line of its prompt; the plugin denies a missing mode, and a mode whose conditions its records don't show.

- **Does the plan need a threat review?** plan-agent declares the areas the work touches in an optional `security_relevance: { touches: [auth | user-input | http | storage], reason: "…" }`. The plugin also scans the plan's text for security keywords (login, password, token, form, upload, http, api, cookie, localStorage and others; the list is in [hooks/GUARDRAILS.md](hooks/GUARDRAILS.md)). Either one makes the review required.
- **`Mode: threat`**, after architect-agent and before you approve the architecture: what can go wrong in the design, with a severity and a mitigation for each threat. Threats that need the architecture to change are marked `design_change: true`, and master-agent shows them first; you decide whether architect-agent revises the design. While the plan needs a review, developer-agent can't start for an architecture until one of that architecture is on record, so a revised architecture gets a new one.
- **`Mode: code`**, once developer-agent's report passed the build gate (and again after each fix round): a review of the change and everything it touches, against the checklist in `skills/security-agent`, plus one dependency audit. Each finding names a real `path:line`, the expected and actual behavior and a fix, and becomes an issue in category security. Critical and high ones block; medium and low don't, and you decide whether to fix them.
- **`Mode: verify`**, after a fix round: it re-checks the security issues the round fixed, and each becomes verified or reopened.
- **Its only command** is one dependency audit (`npm audit`, `pnpm audit`, `yarn audit`, `yarn npm audit` or `bun audit`, with read-only flags such as `--json` and `--omit=dev`), which runs without a permission prompt. `audit fix`, installs and every other command are denied, and it has no file tools.
- **Its report** is checked like the other agents': `status` (REVIEWED or BLOCKED), `mode`, a summary, the `checks` it made even when it found nothing, and its mode's own keys. The records file shows the results in `## Security review`.

### Testing

testing-agent is an independent test lead under master-agent, a peer of developer-agent: it tests what the plan and architecture say, not what the developers report. master-agent starts it with a mode on the first line of its prompt; the plugin denies a missing mode, and a mode whose conditions its records don't show.

- **The test-files decision.** When you approve an architecture, master-agent asks one question headed `Test files` (`Keep test files: yes|no?`, options `Keep` and `Evidence only`). With `Keep`, logic-tester may add new `src/**/*.qa.spec.ts` files, which stay in the repo and run with your tests. With `Evidence only`, it adds no test file: it tests with the existing specs and its own reasoning, and keeps its notes in the evidence folder. Either way the testers can't change your code or the developers' specs. A test run waits for your answer.
- **`Mode: plan`**, while the developers build: scenarios `S-n` written from every acceptance criterion (the main path, negative paths, boundaries, state changes, reload, empty and error states, keyboard use), each of one kind: `logic`, `e2e` or `visual`. Every criterion must be covered. The plugin records the plan and gives it to the testers as `test-plan.md`.
- **`Mode: run`**, once developer-agent's report passed the build gate: testing-agent starts the app with `npx ng serve --port <n>` in the background, runs logic-tester (several in parallel, up to the parallel limit), one e2e-tester and one visual-tester, stops its server, and reports each acceptance criterion as pass or fail with the scenarios and issues behind it. Its report carries every tester report word for word.
- **`Mode: verify`**, after a fix round: each fixed tester issue is re-tested by the tester role that reported it, and becomes verified or reopened.
- **The testers.** logic-tester reviews whether the developers' specs would fail if a rule broke, and runs specs with the plugin's check commands. e2e-tester drives the app in the Playwright browser: keyboard-only paths, validation messages, reloads, unknown routes, dialogs, console errors and failed requests. visual-tester runs the visual audit (below), focuses every interactive element for real, hovers, records and screenshots every one at each of the three widths (three browser calls per element per width; five for a control that only appears when its row or card is hovered), and samples one element per kind of control with hover, focus and click screenshots. Its measurements can only come from the plugin: it runs no script of its own in the page, and the plugin keeps the hash of every file its calls wrote, so a report naming a file written any other way, or changed since, is refused. Each report is checked when it is delivered: its scenarios or issues must be exactly those testing-agent gave it, every result needs evidence that exists in the tester's own run folder, every failed scenario needs a finding, and each valid finding becomes an issue.
- **Evidence.** Each tester run saves its files in `.angular-kit/evidence/<architecture>/<run>/`: screenshots `AC-<n>_<step>.png`, audit files `S-<n>_visual-<width>.json` (`ISS-<n>_visual-<width>.json` when re-testing an issue), states files `S-<n>_states-<width>.json`, hover files `S-<n>_hover-<width>.json` with one screenshot per element `S-<n>_hover-<width>.e<order>.png`, test output and notes. When the testing team first starts, the plugin creates `.angular-kit/.gitignore` (if missing), so git ignores everything in `.angular-kit/` except `settings.json`. Nothing in the evidence folder is ever committed.
- **The visual audit.** `lib/visual-audit-page.js` measures the rendered page in Chrome DevTools (computed styles, boxes, names and labels), and `lib/visual-audit.mjs` turns the measurements of 375, 768 and 1280 px into 29 checks: typography (families, sizes, weights, headings, line-height), alignment, spacing on the page's own base unit, text contrast (WCAG 2.2 AA), palette, sideways scroll, cut-off and overflowing text, overlapping controls, covered and clipped content, document language and title, image alternatives, form labels, button and link names, heading order, target size (24 x 24 px), positive tabindex, clickables a keyboard can't reach (a `<div (click)>`), radii and shadows, and findings at some widths only. It has no design rules of its own: it infers the design system from the page's `:root` tokens and the values most elements use. `lib/visual-audit-states.js` measures the states at 375, 768 and 1280 px: it lists every control a user can hover (hidden native checkboxes through their label, controls that appear on hover with what reveals them, clickables with only `cursor: pointer`), focuses each for real (focus indicator and its 3:1 contrast, text contrast while focused, layout that moves), reads the `:hover` and `:active` rules by the cascade (feedback, predicted hover and pressed contrast, reduced motion), and at every width records every control's text and icon colours, with every layer under them, while the tester hovers it. Right after each record the tester takes a screenshot of that control alone, and `lib/visual-pixels.mjs` measures it by its pixels (a plain-Node PNG decoder, `lib/png.mjs`): the colour a user actually sees against what is next to it, so a pseudo-element fill, a ripple, a gradient or an icon font can't hide white text on a white hover. That adds 10 `states.*` checks. Each check is pass, warn or fail with a suggested severity; high means body-text contrast failing, a sideways scroll, a button, link or field without a name or label, a clickable a keyboard can't reach, controls overlapping by a quarter or more, a control covered or cut off, no visible focus, or text below its contrast threshold while hovered or focused; critical means text or an icon below 1.5:1 in a state, or a hover screenshot with no visible text or icon, which can't be dismissed. The plugin re-runs the analysis on the files a report names: every failing check needs a finding at least as severe as suggested, or a dismissal with the reason; for the contrast checks and the keyboard check, each failing element must be named in a finding. In a re-test, the check of an issue the tester reports reopened is covered by that entry (for those per-element checks, only the elements the issue names).
- **Its report** is checked like the other agents': `status` (COMPLETED or BLOCKED), `mode`, a summary, and its mode's own keys. The records file shows the results in `## Testing`, including the issues the current run's testers recorded (id, scenario, check, severity, blocking), which testing-agent uses to name each failed criterion's issues, and its test servers in `## Test servers`. The `## Issues` table has a Scenario column.

Every agent reports to the one that started it, and all communication goes through master-agent. To keep context from being lost along the way:
- The hooks write the approved plan and architecture to hand-off files, straight from the plugin's records, not from another agent's copy. architect-agent gets the plan, and developer-agent, every developer run, security-agent, testing-agent and the testers get the plan and the architecture, as files listed in their start context. Each must read its files before it can work. developer-agent also gets the saved ticket statuses.
- Every report must end with its YAML contract, and is checked when it is delivered.
- developer-agent's final report must contain every developer run's report word for word, and testing-agent's every tester run's report.

Nothing is edited until the human has approved the plan and then the architecture. master-agent shows the architecture as a message and ends its turn, and you approve it, or say what to change, in chat. It doesn't use a question dialog for this, because text written earlier in the same turn may be hidden while the dialog is open. Claude Code asks once more when master-agent first starts developer-agent for a new architecture, listing the tickets with their layer and files. That answer is what unlocks the developers.

### Running the workflow

developer-agent and the developers run the project's type check, tests and build many times, and a permission prompt stops the build until you answer. So the plugin itself allows a fixed set of check commands without a prompt, for master-agent, developer-agent, typescript-developer, ui-developer, testing-agent and logic-tester, in Bash or PowerShell:

- `npx tsc --noEmit`, optionally with `-p <tsconfig file>` or `--project <tsconfig file>`
- `npx ng test` or `ng test`, optionally with `--watch=false`, `--no-watch`, `--include <path>`, `--include=<path>` or `--browsers=ChromeHeadless` (Karma)
- `npx ng build` or `ng build`, optionally with `-c <name>` or `--configuration <name>`
- `npx ng lint` or `ng lint`, with no options (so never `--fix`)
- `npm`, `pnpm`, `yarn` or `bun` with `run build`, `run test`, `run lint` or `test`, optionally followed by `--` and the `ng test` options above
- `git status` with `--short`, `-s`, `--porcelain`, `--untracked-files=all` or `-u`, and `git diff` with `--stat`, `--name-only`, `--name-status`, `--cached`, `--staged`, `--no-color` or `-- <paths>`

Each must be one plain command, with no `;`, `&`, `|`, `<`, `>`, backtick, `$`, parentheses, braces, quotes, `%` or line breaks. Paths must be relative and inside the project. The `npx` forms are allowed only when the project has `tsc` or `ng` installed in `node_modules`, so `npx` never downloads a package without asking. The agents run their checks in these forms. Any other command, such as `npx ng lint --fix` or `npx ng serve`, follows Claude Code's normal permission rules. If your project needs one during the build, allow it in `permissions.allow` in the project's `.claude/settings.json`.

### Settings

`maxParallelDevelopers` sets how many developers of each layer may run at the same time. The default is 3 per layer: up to 3 typescript-developer runs and 3 ui-developer runs at once. The same number limits logic-tester runs, counted apart from the developers. Values from 1 to 10 are accepted.

- **For you, in every project:** open `/config` in Claude Code and set the angular-agentic-kit option **maxParallelDevelopers** (Claude Code 2.1.269 or later). Leave it empty to use the project setting below.
- **For one project:** add this to `.angular-kit/settings.json` in the project:

  ```json
  { "maxParallelDevelopers": 3 }
  ```

The `/config` option wins when both are set.

To see what a shell command changed, the plugin uses a separate git index file in its data folder. It doesn't touch your index, `HEAD` or branches, and it skips files listed in `.gitignore`. This only works in git projects; in other projects, shell commands aren't checked. On a project with about 1,900 files, each shell command takes about 1.4 seconds longer: roughly 0.6 seconds before it and 0.75 seconds after it.

## Tailwind CSS MCP server

The plugin runs `tailwindcss-mcp-server` 0.1.1 for Tailwind documentation and utilities. The first start installs it into the plugin's data folder (about 10 seconds); later starts take about a second.

## Browser servers

The plugin bundles two browser servers for its testing team: Playwright MCP (`@playwright/mcp` 0.0.87) for e2e-tester and Chrome DevTools MCP (`chrome-devtools-mcp` 1.16.0) for visual-tester. Both start with every session; the first start installs each into the plugin's data folder, and a browser only opens, headless and with a fresh profile, when an agent first uses it. Both use your installed Google Chrome.

- **This machine only.** The browsers may load only `http` or `https` URLs on `localhost`, `127.0.0.1` or `[::1]`. The servers block other origins, and the plugin refuses every call that names another URL (`file:`, `data:`, `javascript:`, other hosts, or tricks such as `http://localhost@example.com`), because the servers' own limits don't cover redirects.
- **One owner each.** Only e2e-tester uses Playwright and only visual-tester uses Chrome DevTools, each with a fixed list of tools; no other angular-agentic-kit agent may use either. Your own session may use them, within the same URL and file rules.
- **One run per browser.** Two runs on one browser interfere, so the plugin starts one e2e-tester and one visual-tester at a time.
- **Evidence.** Screenshots and audit files go in `.angular-kit/evidence/<feature>/<run>/`, named `AC-<n>_<step>.png` and `S-<n>_visual-<width>.json`. The browsers may write files only there. When the testing team first starts, the plugin creates `.angular-kit/.gitignore` (if it is missing), which keeps everything in `.angular-kit/` out of git except `settings.json`.
- **The app under test.** testing-agent starts your app with `npx ng serve --port <n>` (optionally `--host localhost` or `127.0.0.1`, `--no-open`, `-c development`) in the background, without a permission prompt, and stops it when testing is done. Its stop doesn't ask you, but master-agent tells you about it (a ⚠️ line in the records' `## Test servers`). Any other `ng serve` by testing-agent is refused.

## What's included

| Component | Folder |
| --- | --- |
| Skills | `skills/` |
| Commands | `commands/` |
| Agents | `agents/` |
| Hooks | `hooks/hooks.json` |
| MCP servers | `.mcp.json` |
| LSP servers | `.lsp.json` |

## License

MIT
