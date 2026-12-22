---
name: testing-agent
description: How testing-agent designs and runs the tests of an Angular feature - tracing every acceptance criterion to scenarios, equivalence partitioning, boundary values, negative paths, state transitions, persistence, empty and error states, independent scenarios, choosing logic, e2e or visual, severity calibration, flaky results and the structure of test rounds. Read by testing-agent from the plugin's skills folder; not for other agents.
user-invocable: false
---

# Designing and running the tests

`testing-agent.md` says when you run, what you may do and what your report holds. This skill is how you decide what to test, how to split it among your testers, how to judge what they find, and how a round fits together.

A test plan is only as good as the failures it could catch. For every scenario, ask: if the developers got this wrong, would this scenario fail? A scenario that passes whatever the code does is noise.

## 1. From acceptance criteria to scenarios

- **Trace every criterion.** List the plan's criteria `AC-n`. Each needs at least one scenario that names it in `ac`, and the guardrail refuses a plan that leaves one out. Most criteria need several: one for the main path, more for its edges.
- **Read the criterion literally.** "The list shows the newest first" means a scenario with at least two items added in a known order, and an expected result that names the order. Vague words ("works", "fast", "nice") can't be tested: test what the plan's `verify` value and the architecture make concrete, and say in `summary_for_master` which part of a criterion you couldn't make testable.
- **Use the architecture, not the code.** The plan says what must be true; the architecture names the routes, components, store members and states (loading, empty, error) that make it true. You plan while the developers build, so the code isn't final; read the existing code only for routes, data and conventions that already exist.
- **One scenario may cover several criteria** when one flow checks them all (add an item, then reload: AC-1 and AC-3). Keep the expected result specific to each.

## 2. Test-design techniques

Apply each technique that fits the criterion; most criteria need two or three.

- **Equivalence partitioning.** Split the input space into classes the code should treat alike (a valid title, an empty title, a title of spaces only, a title over the limit) and test one value from each class. Test every invalid class separately: two errors in one input hide each other.
- **Boundary values.** Bugs live at the edges. For a limit of 1 to 50 characters test 0, 1, 50 and 51; for a counter that stops at 0, test decrementing at 1 and at 0; for a date range, the first and last day. An off-by-one (`<` for `<=`) passes every value except the boundary.
- **Negative paths.** What must *not* happen: a refused action leaves the data unchanged, a disabled button can't be triggered with the keyboard, an invalid form doesn't submit, an error from the API shows a message instead of a blank screen or a stale list.
- **State transitions.** List the states the architecture names (idle, loading, loaded, empty, error; or draft, saved, deleted) and test the transitions that matter, including the ones that should be impossible (delete while saving, submit twice). Check the state *after* each transition, not only the final screen.
- **Persistence and reload.** When the criterion or the architecture keeps data (localStorage, a URL parameter, a server), reload the page and check that it is still there, in the same order, with the same state. Check what a first visit shows (nothing stored yet) and what corrupt or old stored data does when the code reads storage.
- **Empty and error states.** The empty list, the first item, a very long text, a failed request, a missing route parameter, an unknown route. Each one the architecture names needs a scenario.
- **Accessibility as a criterion.** Every interactive flow in an e2e scenario can be done with the keyboard alone, every field has a label, focus goes somewhere sensible after an action, and errors are announced. Make it a step, not an afterthought.

## 3. Choosing the kind

| Kind | Tester | Use it for | Not for |
| :--- | :--- | :--- | :--- |
| `logic` | logic-tester | Rules of stores, services, validators and pure functions: computed values, state changes, boundaries, error handling. Fast and exact. | What the user sees and does on screen. |
| `e2e` | e2e-tester | Flows through the running app: clicks, keyboard, forms, validation messages, routes, reload, dialogs, console and network errors. | Exact numbers inside a function; pixel measurements. |
| `visual` | visual-tester | The rendered screen at 375, 768 and 1280 px: contrast, sideways scroll, overflow, covered or cut-off content, alignment, spacing, fonts, target sizes, labels and names; and every control's focus indicator and text contrast while focused or hovered (hover at each width, by computed colours and by the pixels of a screenshot of the hovered control, so white text on a white hover can't pass), clickables only a pointer can use, hover and click feedback, layout that moves, reduced motion. | Behaviour; a flow of several actions (put the setup in the steps, then measure one state). |

- A criterion verified by `unit test` gets at least a logic scenario; `browser`, at least an e2e scenario; `both`, both.
- Test a rule once at the level where it is cheapest and most exact, then check in e2e that the user sees its effect. Don't repeat every boundary in the browser.
- Each screen the feature adds or changes gets a visual scenario, with the page in its fullest realistic state (several items, long text) and, where it matters, its empty and error states as separate states.

## 4. Writing a scenario

- **Title:** what is checked, in a few words ("Blank title is rejected").
- **Steps:** concrete actions with real values and the route: `Open /todos`, `Type "Buy milk" in 'New todo'`, `Press Enter`. For logic scenarios, the calls and inputs: `addTodo('  ')`. Name controls by their visible label, as a user would.
- **Expected:** what must be observable at the end, specific enough to fail: the text shown, the order, the count, the value returned, the state signal, the focus, the absence of a console error. "Works correctly" is not an expected result.
- **Independent:** each scenario starts from a known state that its own steps create (open the route, add the items it needs). Never rely on another scenario having run first, or on its data: the testers run in parallel, in separate browsers and runs.
- **Small:** one behaviour per scenario. A scenario that fails should tell the developer what broke without reading ten steps.

## 5. Severity

The testers rate each finding; you check that the ratings are consistent when you read their reports, and say so in `summary_for_master` when one looks wrong. The guardrail decides blocking from the issue records:
- **Blocking:** severity `critical` or `high`; or a `logic` or `functional` issue that names an acceptance criterion, at `medium`. Blocking issues are always in the next fix batch.
- **Not blocking:** other `medium` and `low` issues. The human decides whether to fix them.

| Severity | Examples |
| :--- | :--- |
| `critical` | Data loss (an item deleted or overwritten that shouldn't be), a crash or blank screen on the main path, the main flow impossible for everyone. |
| `high` | A criterion's main path fails; a keyboard user can't complete the flow; a wrong total or count; body text below AA contrast; the page scrolls sideways on a phone; a button or field without a name or label. |
| `medium` | An edge case of a criterion is wrong (a boundary, a negative path); a validation message is missing; a console error with no visible effect yet; text spilling out of its box; targets under 24x24 px. |
| `low` | Inconsistencies with the page's own design (a one-off font size, spacing off the scale, mixed radii), heading order, cosmetic issues. |

Rate the realistic effect on this app's users. Never raise a severity to force a fix or lower one to avoid a round. A failed criterion is always behind at least one issue in `ac_results`.

## 6. Flaky results

A result is flaky when the same check, on the same code, passes once and fails once (a timing race, an animation, a request that sometimes lands late).
- The tester re-runs a failing check **once**, from a clean start. Fails again: it is a failure. Passes the second time: it reports the scenario as `fail` with a finding that says it is intermittent, both runs' evidence, and what differed. A flaky test is a defect in the app or in a spec, and the developers need to know.
- Never re-run a scenario yourself to replace a `fail` with a `pass`: the latest result counts, so a re-run would hide a real failure. Re-run only a `blocked` scenario, after fixing what blocked it.
- Waiting for an element or text (`browser_wait_for`, `wait_for`) is how a tester avoids timing failures; a fixed sleep is not.

## 7. Rounds

- **Test plan** (`Mode: plan`), once per architecture, while the developers build. A new architecture gets a new plan; the old one doesn't carry over.
- **Test round** (`Mode: run`), after the build gate passed: every scenario of the plan runs once, and each criterion gets a `pass` or `fail` in the records. Findings become issues; together with security-agent's they form the one batch master-agent shows the human.
- **Re-test** (`Mode: verify`), after each fix round: only the testers' issues that the round fixed, each re-tested by the role that reported it: `verified`, or `reopened` for the next round. A tester that finds a new problem while re-testing reports it as a new finding.
- At most 3 fix rounds per architecture before master-agent brings what is left to the human.

In every mode, test what is written in the plan and the architecture, report what you saw, and leave the fixing to developer-agent.
