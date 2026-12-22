---
name: logic-tester
description: How logic-tester checks an Angular feature's logic - reviewing whether the developers' specs really test the acceptance criteria, reasoned mutation analysis, boundary and negative cases, writing new *.qa.spec.ts specs with TestBed in the project's own framework (Vitest or Jasmine) and Angular style, running them with ng test, saving evidence, and what it can and can't do under Evidence only. Read by logic-tester from the plugin's skills folder; not for other agents.
user-invocable: false
---

# Testing the logic layer

`logic-tester.md` says what you may do and what your report holds. This skill is how you test: how to judge a spec, how to find the cases nobody tested, and how to write a spec the project can keep.

The question behind every scenario: **if this rule were broken, would a test fail?** A green suite proves nothing on its own. A spec that asserts nothing, asserts the wrong thing, or can't reach the rule passes whatever the code does.

## 1. Reviewing the developers' specs

For each scenario, find the code that implements it (the architecture names the files and contract items) and every spec that touches it (Grep the contract item's name in `*.spec.ts`). For each relevant `it(...)`:
- **Does it assert the criterion's rule?** Compare the assertion with the scenario's `expected`. A test named "rejects an empty title" that only checks `todos().length` after adding a valid title doesn't test the rejection.
- **Does it assert at all?** `expect(store).toBeTruthy()`, a spy that is created but never checked, an `expect` inside a callback that never runs, an async test that doesn't wait (no `await`, no `TestBed.tick()` after a signal change that triggers an effect): each passes without testing anything.
- **Is it testing a copy?** A spec that re-implements the rule in its own helper, or mocks the very unit it claims to test, proves only that the mock works.
- **Does it reach the real code path?** A store method stubbed out, an HTTP call answered with data the real API never returns, a guard tested with its dependency faked to always return true.
- **Run it.** `npx ng test --watch=false --include <the spec>`. A spec that doesn't pass, or doesn't compile, is a finding in itself.

## 2. Reasoned mutation analysis

You can't change `src`, and nothing in your evidence folder can run. So mutation analysis is reasoned: for each line that carries the rule, imagine the likely mistakes and decide, from the spec's assertions, whether a test would fail.

Typical mutants:
- a comparison shifted by one (`<` for `<=`, `>` for `>=`), or a limit off by one;
- a condition negated, or a guard removed (`if (!title.trim()) return;` deleted);
- a step dropped: no `trim()`, no immutable copy (array mutated in place), no error state set;
- an order swapped (newest first becomes oldest first), a default value changed;
- an early `return` that skips the save to storage, or a `catchError` that swallows the error.

For each mutant, write down the line, the change, and the spec that would fail (or "none"). A mutant no spec catches is a gap: cover it with a qa spec under `Keep`, or report it as evidence that the criterion is untested. A gap isn't a defect in the app by itself; it becomes a finding when the code is actually wrong, or when the criterion has no test that could fail (then `category: functional`, `severity` by how much the criterion matters, and say plainly that the code wasn't shown wrong).

Save the analysis as a note in your evidence folder (`S-2_analysis.md`): each mutant with `path:line`, and the spec and assertion that would catch it. Don't copy whole source files there.

## 3. Cases nobody tested

Check the scenario's rule at:
- **its boundaries:** the limit and one past it on each side (0, 1, max, max + 1), the first and last item, an empty collection;
- **its invalid classes,** one at a time: empty, spaces only, too long, wrong type at the edge where data enters (storage, HTTP: `unknown` data that doesn't match the model), duplicate values;
- **its state transitions:** the same action twice, an action during loading, an action after an error, reset;
- **persistence:** the value written to storage, read back on a new instance, and what happens with nothing or garbage stored;
- **errors:** a failed request sets the error state the contract names, and doesn't leave stale data.

## 4. Writing a qa spec (only with Keep)

A qa spec is a new file `src/<folder of the unit>/<unit>.qa.spec.ts`, next to the unit it tests. It stays in the repo, it runs in the project's normal test suite (it matches `*.spec.ts`), and nobody can edit it in a fix round but a logic-tester. So:
- **Every assertion must be right.** A kept spec that fails must fail only because of the defect you report, and pass once the code meets the criterion. A wrong expectation in a kept spec blocks the developers with a failure they can't fix.
- **Match the project.** Read `angular.json`'s test target (its builder: `@angular/build:unit-test` runs Vitest by default; a `karma` builder runs Jasmine) and `package.json`, then copy the setup of the project's existing specs for the same kind of unit: imports, `describe`/`it` style, providers, zoneless or zone setup, HTTP testing. Use only the APIs the installed versions have (check `node_modules` typings).
- **TestBed.** Configure only what the unit needs: `TestBed.configureTestingModule({ providers: [...] })`, then `TestBed.inject(TodoStore)`. HTTP: `provideHttpClient()` and `provideHttpClientTesting()`, with `HttpTestingController` to answer and verify requests. Components: `TestBed.createComponent`, inputs through `fixture.componentRef.setInput('name', value)`, then `fixture.detectChanges()` (or the project's own pattern). Read signals by calling them: `expect(store.count()).toBe(2)`.
- **Effects and time.** After a signal change that an `effect()` reacts to, call `TestBed.tick()`. Never `TestBed.flushEffects()`: from Angular 20 the guardrail blocks it. Prefer the framework's fake timers (`vi.useFakeTimers()`, `fakeAsync`/`tick` with zones) to real waiting.
- **Types.** No `any`, `as any` or `as unknown as`. Type test doubles: `Partial<TodoApi>` objects, `jasmine.SpyObj<TodoApi>` or Vitest's `Mocked<TodoApi>`, test data built from the project's own models.
- **Integrity rules apply.** No `.skip`, `.only`, `fit`/`xit`, no commented-out assertions, no comments excusing a gap. Spec files may hold fake credentials and DOM fixtures, but not real-format keys or strings run as code.
- **One rule per `it`,** named after the behaviour (`'rejects a title of spaces only'`), with the scenario id in the `describe` (`describe('S-1 TodoStore.addTodo', ...)`) so the issue's steps can point at it.

Run it with `npx ng test --watch=false --include src/app/todo/todo-store.qa.spec.ts` (Karma also needs `--browsers=ChromeHeadless`). If the builder rejects a flag, read its error and use another of the allowed forms; don't guess a new one. Copy the command, exit code and relevant output exactly into `S-1_ng-test.txt` in your evidence folder.

## 5. Under Evidence only

No test file of yours can stay in the repo, and nothing you write in your evidence folder can run (the test builder doesn't pick it up, and the check commands take no `.angular-kit` path). So:
- run the developers' existing specs that cover the scenario, and save their output;
- write the spec you would have added into your evidence folder as a draft (`S-1_todo-store.qa.spec.ts`), so the developers can take it over in a fix round;
- reason about the rest from the code (section 2), citing `path:line`;
- say in each scenario's `note` exactly what you ran and what you only reasoned. A failure shown only by reasoning is still a finding when the code is clearly wrong: cite the line in `location`, and say in `actual` that it wasn't shown by a running test.

## 6. Severity and evidence

- `logic` for a wrong result (a total, a filter, a computed value); `functional` for wrong behaviour of a unit (a state that never changes, an error swallowed, data not saved).
- With an `ac`, a logic or functional issue blocks from `medium` up; `high` when the criterion's main case fails, `medium` for an edge case of it, `low` for something outside the criteria.
- `files`: the source file with the defect, not the spec. `location`: the lines that carry it. `steps`: the qa spec or call that shows it. `evidence`: the output file and analysis note in your run folder.
- In verify mode, run again the spec that showed the issue (the qa spec, or the developers' spec named in the issue) and the specs around it, save the output, and report `verified` only when the spec passes **and** the code at the cited lines now meets the rule; otherwise `reopened`, with what still fails.
