# Benchmark: should angular-agentic-kit bundle CodeGraph?

**No.** Adding the [CodeGraph](https://github.com/colbymchenry/codegraph) MCP server didn't make Claude more accurate. It cost 15% more, and it misses Angular template bindings. Users who want it can install it themselves.

## Setup

- **A:** angular-agentic-kit only. **B:** angular-agentic-kit + CodeGraph 1.6.7.
- **Project:** [Kavita](https://github.com/Kareadita/Kavita) web UI (Angular 22, about 1,000 `.ts` files and 300 templates).
- 4 tasks × 2 runs × 2 setups = 16 headless `claude -p` runs on Sonnet 5.5. The only difference between A and B was the MCP config. Answers were graded against correct answers written before the runs.

| Task | What Claude had to do |
|---|---|
| T1 | Find every user of `KeyBindService` |
| T2 | Trace how `CollectionDetailComponent` gets its data, from route to template |
| T3 | List which components render `<app-entity-title>`, and what they bind |
| T4 | Rename an `input()` across its TypeScript file and 4 templates. The build must still pass |

## Results

| | Correct | Avg cost | Avg time |
|---|---|---|---|
| **A** (angular-agentic-kit) | 8/8 | $0.085 | 34.8 s |
| **B** (+ CodeGraph) | 8/8 | $0.099 | 33.5 s |

- **Same accuracy.** Every answer and every edit was correct in both setups.
- **CodeGraph was barely used.** Claude called it in only 2 of 8 runs, both on T2, and those runs cost about 40% more.
- **It costs even when it's not used.** Having it loaded adds 3–4k tokens to every request.

## Where CodeGraph falls short for Angular

| Link | Indexed? |
|---|---|
| `inject()` consumers, routes, child-component tags | Yes |
| Template expressions and `[input]` / `(output)` bindings | **No**: HTML isn't indexed |

For an input bound in 6 templates, CodeGraph reported "1 caller". A rename that trusted it would have broken the build. It also needs a 269 MB install and a 56 MB index in each project, and its telemetry is on by default.

## Limits

- Small sample (2 runs per cell), and easy tasks on a mid-sized app.
- angular-agentic-kit's language servers didn't run in either setup, which favoured CodeGraph.
- To revisit: run T2-style tracing on a large Angular monorepo, cloned somewhere the language servers can run.

## Fixes from this benchmark

1. **Node.js version check.** The Angular CLI MCP server used to exit silently on an unsupported Node.js version. Now the server ([mcp/angular-cli.mjs](plugins/angular-kit/mcp/angular-cli.mjs)) and a SessionStart hook ([hooks/session-start.mjs](plugins/angular-kit/hooks/session-start.mjs)) explain why.
2. **Tailwind MCP start-up.** `npx` took 20–25 s per start and once hit Claude Code's 30 s limit. [mcp/tailwindcss.mjs](plugins/angular-kit/mcp/tailwindcss.mjs) now installs the server once, so later starts take about 1 s.
