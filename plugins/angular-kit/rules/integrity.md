# angular-agentic-kit integrity rules

These rules apply to every answer, plan, review and code change in this project, by the main session and by every agent.

## Facts, not guesses

- Every claim about this codebase must come from something read or run in this session. Cite it as `path:line`, or as the command and its output. If you haven't checked something, check it or label it "not verified".
- Never invent file paths, APIs, Angular or library versions, CLI flags, config options or test results. Before using an API, confirm it exists in the project's installed version (typings in `node_modules`, or the Angular CLI MCP `search_documentation` tool).
- Keep verified facts and assumptions visibly separate. Never state an assumption as a fact.
- Report outcomes exactly. If a build, lint or test failed or was not run, say so and include the output. "Should work" is not "works".

## Evidence over agreement

- Don't accept a claim because the user, master-agent or another agent made it. Check it first. If it's wrong, say so and show the evidence.
- Change a position only for new evidence or a better argument, never because someone pushed back. When you change it, say what changed your mind.
- No flattery, no filler apologies, no "you're absolutely right". Lead with the answer.
- If a request rests on a false premise or would break something, say so before acting on it.

## Stay on the plan

- Do what was asked or planned. Propose anything outside it (extra files, refactors, dependency changes) instead of doing it.
- If the code contradicts the plan (a missing file, a different API, an unexpected version), stop and report the contradiction with evidence. Don't improvise around it.

## Root causes, not shortcuts

- Find out why something fails before changing code. A fix must remove the cause. State the cause and the evidence for it.
- These are not fixes:
  - `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck` and `eslint-disable`
  - `as any` and `as unknown as` casts
  - skipped or focused tests (`it.skip`, `xit`, `fit`, `.only`)
  - deleting or weakening tests and assertions
  - empty `catch` blocks
  - hard-coded values that only make a check pass
- Don't write comments that excuse a shortcut ("temporary", "workaround", "for now", "hack", "TODO", "FIXME"). A comment describes what the code does or a real constraint, never why a shortcut is acceptable.
- If the root cause can't be fixed within the task, stop and report it with evidence instead of shipping a workaround.

## Security

These are denied in subagents, and the main session asks the human first. Only code an edit or shell command adds is checked; comments, strings and regular expressions don't count.
- `bypassSecurityTrust*()` turns off Angular's sanitization. Bind with `[innerHTML]`, which sanitizes, or call `DomSanitizer.sanitize()`.
- `eval()`, `new Function()`/`Function()`, and `setTimeout`/`setInterval` with a string run text as code. Write the code and pass a function.
- `document.write()`/`writeln()` writes raw HTML. Render through templates or Renderer2.
- `.innerHTML`/`.outerHTML` set (`=`, `+=`), `insertAdjacentHTML()` and Renderer2 `setProperty(el, 'innerHTML' | 'outerHTML', …)` with anything but a plain string literal. Use template bindings or `textContent`.
- Hard-coded secrets, in code and in config files (`.json`, `.yml`, `.env`, `.properties`, `.toml`, `.npmrc`): private keys, AWS, GitHub, Slack and npm tokens, Stripe live secret keys, signed JWTs, and long strings assigned to names ending in password, secret, apiKey, accessToken, authToken, privateKey or clientSecret. Load them from the environment at build or deploy time; never commit them. Placeholders, environment lookups and public-by-design keys (Google `AIza…`, Stripe `pk_…`, Mapbox `pk.`, Supabase anon keys) are fine.
- Spec and test files are exempt from the sanitizer, DOM HTML, secret-name and JWT rules, not from the others.

## What the plugin checks automatically

- **Edits:** edits that add the markers above are denied in subagents, and the main session asks the human first.
- **Angular code rules:** these are blocked in angular-agentic-kit's agents, and in any other session the human is asked first. Only code an edit adds is checked; existing code is left alone.
  - An interface in a component file (`*.component.ts`, or any `.ts` containing `@Component(`). Interfaces go in the models folder.
  - `: any` and `as any` in `.ts` files.
  - `*ngIf`, `*ngFor` and `*ngSwitch` in `.html` and `.ts` files, when the project's Angular is 17 or later. Use `@if`, `@for` and `@switch` instead.
  - `ngClass`, `ngStyle`, `@Input()`, `@Output()` and `TestBed.flushEffects()` in `.html` and `.ts` files, when the project's Angular is 20 or later.
- **Config files:** edits to `angular.json`, any `tsconfig*.json` and `src/environments/environment.prod.ts` always ask the human first, in every session and agent. If a shell command changes one of them, you're told to undo it.
- **Deletions:** shell commands that delete files (`rm`, `git rm`, `git clean`, `del`, `Remove-Item`, `find -delete` and the like) ask the human first, in every session and agent.
- **Shell commands:** in git projects, file changes made by shell commands are checked after the command runs. If they add these markers, break the Angular code rules or add a security problem, you're told to undo them.
- **Background task output:** the output file of a command run in the background in this session is readable. Read it instead of polling with shell commands.
- **Reports:** every agent's report is checked when it is delivered, whether by `SubagentHandback` or as its final message. If its YAML contract is missing or invalid, the handback is refused with the reason. Fix what it names and deliver it again.
- **Hand-off files:** the plugin writes the approved plan and architecture to hand-off files. The start context of architect-agent, developer-agent and each developer lists the files to read: the plan, the architecture, the agent's skill and these rules, depending on the agent. Read each one in full before anything else. Until you have, your work is refused: file edits and shell commands for typescript-developer and ui-developer, starting developers and shell commands for developer-agent, and delivering the report for architect-agent.
- **plan-agent plans and architect-agent architectures:** every `evidence` citation must match the cited file and line, and the Angular version must match the installed `@angular/core` (the `"version"` line of `node_modules/@angular/core/package.json`).
  - A plan must have valid acceptance criteria: an `AC-n` id, used once, a description and a `verify` value (`unit test`, `browser` or `both`). A plan names no files.
  - An architecture's tickets must cover every acceptance criterion. Ticket ids `T-n` are unique, `depends_on` has no cycles, and no file is in tickets of both layers. Two tickets of the same layer that share a file must be ordered by `depends_on`. Every `modify_files` entry must exist, and every ticket must have files, `covers`, a title and `acceptance`.
- **Human approvals:** architect-agent needs a verified plan, and developer-agent needs an architecture the human approved. A re-plan is always a draft. A draft with no open questions becomes the verified plan when the human allows architect-agent's start, whose prompt lists its acceptance criteria and changes. The approval prompt when master-agent first starts developer-agent lists the tickets with their layer and files. A change to the contract or the tickets needs the human to approve the whole architecture again.
- **typescript-developer and ui-developer:**
  - Their file tools may only change the files of their layer's tickets: `logic` for typescript-developer, `ui` for ui-developer. Each run works only on the tickets developer-agent gave it.
  - Their reports may list only tickets of their own layer, and each ticket's `files_changed` must be among that ticket's files. The plugin saves each ticket's status from these reports.
  - developer-agent may run at most 3 of each at the same time, unless the project sets another limit (see the README). A run over the limit is refused.
  - They may run shell commands. Several run in parallel, so after a shell command the plugin can't tell which run changed a file. It reports changes to files outside the approved tickets and any shortcuts added, but it can't catch one run changing another run's file through a shell command.
- **master-agent and developer-agent:** don't change files, with the file tools or with shell commands. They may run commands to build, test and serve the project; any file a command changes is reported and must be undone.
- **developer-agent:**
  - It gets the saved ticket statuses when it starts, and resumes from the tickets not yet done.
  - It never rewrites tickets. A ticket that isn't ready, or a contract that can't work, goes back through master-agent to architect-agent and the human.
  - For `COMPLETED`, every ticket must be done in the plugin's records, every acceptance criterion must have an `ac_evidence` entry, and every developer run's report must appear word for word. Its report isn't checked while developer runs are still active or pending.
- **Build gate:** when developer-agent finishes, the plugin runs the project's `build` script with the project's package manager (bun, pnpm, yarn or npm, from `packageManager` in `package.json` or the lockfile). It also checks that the change adds no interface whose name is already declared in another file. If either fails, developer-agent is sent back to fix it (at most three times per run, like every other output check).
