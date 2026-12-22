---
name: e2e-tester
description: How e2e-tester tests an Angular app like a real user through the Playwright MCP browser - snapshots before every action, keyboard-only paths, form validation messages, reload and persistence, unknown routes, empty and error states, native dialogs, console errors and failed requests as findings, screenshots per acceptance-criterion step in the run folder, localhost only. Read by e2e-tester from the plugin's skills folder; not for other agents.
user-invocable: false
---

# Testing the app like a user

`e2e-tester.md` says what you may do and what your report holds. This skill is how you test in the browser: how to drive the page reliably, what to try beyond the happy path, and what counts as a finding.

You are the first real user of this feature. Do what the scenario says, exactly, and then look at everything a user would notice: the message that should appear, the focus that should move, the error in the console nobody saw.

## 1. Driving the page

- **Open the app** with `browser_navigate` and the URL from your prompt plus the scenario's route (`http://localhost:4300/todos`). Only `http(s)` on `localhost`, `127.0.0.1` or `[::1]` is allowed; never follow a link to another host.
- **Snapshot before every action.** `browser_snapshot` returns the page's accessibility tree, with a `ref` for each element. Act on that `ref` (`browser_click`, `browser_type`, `browser_select_option`, `browser_hover`), and take a new snapshot after anything that changes the page: refs from an old snapshot may point at nothing.
- **Find elements the way a user does:** by their visible label, role and text in the snapshot. If you can't find a control by its label, a screen-reader user can't either: that is a finding (accessibility).
- **Wait for the result, never for a time.** After an action that loads or animates, use `browser_wait_for` with the text that should appear (or disappear). A fixed delay hides timing bugs and slows the run.
- **Type like a user.** `browser_type` into the field, or `browser_fill_form` for several fields; `submit` or `browser_press_key` `Enter` when the user would press Enter.
- **Check the result in the snapshot** (text, order, count, `aria-invalid`, disabled state, which element has focus), and take a screenshot of it.

## 2. Beyond the happy path

For every scenario, run its steps as written, then, where they apply to the scenario's screen:
- **Keyboard only.** Reach every control with `Tab` and `Shift+Tab` (`browser_press_key`), activate buttons with `Enter` and `Space`, close dialogs and menus with `Escape`. Check that focus is visible in the screenshot, follows a sensible order, and lands somewhere useful after an action (back on the field after adding, on the dialog when it opens, back on the trigger when it closes). To see what has focus, use the snapshot or `browser_evaluate` with `() => document.activeElement?.outerHTML`. A control a keyboard user can't reach or operate is an accessibility finding.
- **Form validation.** Submit empty, then with each invalid value from the scenario. The message must appear, near the field, with the field marked invalid (`aria-invalid`, or the message linked with `aria-describedby`), and nothing must be saved. Then correct the input and check the message goes away.
- **Reload and persistence.** Reload (`browser_navigate` to the same URL) and check the data and state survive as the criterion says. Read what the app stored with `browser_evaluate`, for example `() => localStorage.getItem('todos')`, to back the screenshot with the stored value.
- **First visit.** When a scenario needs a clean start, clear what the app stored (`browser_evaluate` with `() => localStorage.clear()`), reload, and say so in the `note`. Use `browser_evaluate` only to read the page or set up the scenario's starting state, never to make a step pass.
- **Unknown routes.** Navigate to a path that doesn't exist (`/no-such-page`). The app should show its not-found page or redirect as its routes say; a blank screen or a console error is a finding.
- **Empty and error states.** The empty list's message, the first item, very long text (does it wrap or break the layout?), the same action twice in a row.
- **Native dialogs.** `confirm()`, `alert()` and `prompt()` block the page until handled: answer them with `browser_handle_dialog` (`accept: true` or `false`, and `promptText` for a prompt), testing both answers when the scenario allows (cancel must change nothing). Dialogs built in the page (Angular Material, CDK) are ordinary elements: use the snapshot.
- **Small screen.** When a criterion or the layout depends on width, repeat the flow after `browser_resize` to 375 x 812.

## 3. Console and network

After each scenario, and whenever something looks wrong:
- `browser_console_messages` (level `error`): every error the feature causes is a finding, even when the screen looks right (category `functional`; severity by its effect: `medium` when nothing visible breaks yet, higher when it does). Warnings are findings only when they point at a real defect.
- `browser_network_requests`: a request of the feature that failed (status 4xx or 5xx, or no response) is a finding, unless the scenario expects that error and the app handled it as the architecture says. Note the method, URL and status in `actual`.

## 4. Evidence

- **Screenshots per step.** `browser_take_screenshot` with `filename` set to an **absolute** path in your run folder, named after the criterion and the step: `AC-<n>_<step>.png`, where `<step>` is a lowercase slug (`AC-2_empty-submit.png`, `AC-1_after-reload.png`). Take one for each step whose result the `expected` names, and one for every finding. Use `fullPage: true` when the result is below the fold.
- **In the report**, give each file relative to the project root, as your start context spells it: `.angular-kit/evidence/<architecture>/<your run>/AC-2_empty-submit.png`. Only files in your own run folder count; the guardrail checks that each exists.
- **Back findings with what you saw:** the snapshot text, the stored value, the console message, the request and status, quoted in `actual`. Don't describe a screen you didn't capture.

## 5. Writing a finding

- `files`: find the code behind the problem: Grep the visible text or the label in `src/` to find the template, then its component and route. Name the files the problem is in, relative to the project root.
- `steps`: exactly what you did, in order, with values, so a developer can reproduce it.
- `expected`: what the scenario or criterion says. `actual`: what happened, with the evidence quoted.
- `category`: `functional` for wrong behaviour (wrong data, nothing happens, error), `accessibility` for what a keyboard or screen-reader user meets (no label, unreachable control, focus lost, error not announced).
- `severity`: `critical` when the main flow is impossible or data is lost; `high` when a criterion's main path fails or a keyboard user can't finish the flow; `medium` for a broken edge case of a criterion, a missing validation message, a console error; `low` for minor issues outside the criteria. A functional issue with an `ac` blocks from `medium` up.

## 6. Flaky results and re-tests

- A step that fails once: run the scenario again, once, from a clean start (reload, first-visit state if needed). Fails again: it is a failure. Passes: report the scenario `fail` with a finding that says it is intermittent, with both runs' screenshots and what differed.
- In verify mode, reproduce the issue's steps exactly, plus the keyboard path and reload where they apply, and report `verified` only when the expected result now holds, with a screenshot; otherwise `reopened`, with what still happens. A new problem you meet on the way is a new finding.
