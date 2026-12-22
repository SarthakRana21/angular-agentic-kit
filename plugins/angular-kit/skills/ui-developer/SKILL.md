---
name: ui-developer
description: Angular conventions for the UI layer (components, templates and styles) that consume state and functions from the logic layer. Loaded by the ui-developer agent; use it when writing Angular components, templates or component styles.
user-invocable: false
---

# Angular UI layer: components, templates, styles

You build the screens, one ticket at a time. Other developers, including typescript-developer runs, may be writing their tickets at the same time. A logic ticket yours doesn't depend on may not exist yet, or may be half written, while you work. Build against the architecture contract, not against what is on disk: the contract is what all of you agreed to.

## 1. The contract is binding

- Implement every component your tickets list under `implements`: the same file, class name, selector, inputs and outputs.
- Use the logic layer only through the members `shared_contract` lists, with exactly the names and types it gives. Import from the files the contract names, even if they don't exist yet.
- Don't add state or business logic to components to make up for something missing in the contract. If a screen needs a value or action the contract doesn't provide, mark the ticket `blocked` and name the missing item.
- Edit only the files of the tickets you were given. The guardrail hook denies writes outside the files of `ui` tickets, and another run may own any other `ui` ticket's files right now.

## 2. Match the project's Angular version

- Use `angular_context.version` from the verified plan. Before using an API or template syntax, confirm it exists in that version: read its typings in `node_modules/@angular/core`, or use the Angular CLI MCP tools `get_best_practices` and `search_documentation`.
- Match the project's existing file naming. Angular 20's style guide and CLI drop type suffixes (`user-list.ts`, `user-list.html`, class `UserList`), and older projects use them (`user-list.component.ts`, class `UserListComponent`). The architecture already fixes the file names, so use them as given.
- Match `angular_context.architecture`. Standalone components are the default from Angular 19, so don't set `standalone: true` there. For an NgModule project, declare the component where the architecture says.

## 3. Components

- Set `changeDetection: ChangeDetectionStrategy.OnPush`.
- Use signal-based APIs: `input()` and `input.required()`, `output()`, `model()` for two-way binding, and `viewChild()`/`contentChild()` for queries. Don't use the `@Input()`/`@Output()` decorators. From Angular 20 the hook blocks them in new code. Use them only in a project whose Angular version has no signal input and output APIs, after checking the typings.
- Read signals in the template by calling them (`store.items()`).
- Put host bindings and listeners in the `host` object of `@Component`, not in `@HostBinding`/`@HostListener`.
- **Respect the node's kind** in the architecture's `component_tree`:
  - `smart`: injects the state its node lists under `injects`, with `inject()`, and nothing else from the logic layer. It owns the data and the side effects, passes data to its children through their inputs, and handles their outputs as the tree's `events_out` say.
  - `presentational`: `input()`s in and `output()`s out, nothing more. It injects nothing: no `inject()` call (under any name: `inject as di` and `ns.inject` count), no `inject*()` helper such as `injectStore()`, no constructor parameter, and no base class that does any of these. Angular's own tokens count too: it may not inject `ElementRef`, `Renderer2`, `DestroyRef` or `ChangeDetectorRef`. Pure functions it imports (`formatDue()`) are fine. Each input gets its value from where the tree's `data_in` says, and each output is handled where `events_out` says. To pass on a child's event, re-emit it through its own output.
- When developer-agent finishes, the hook reads each presentational component's `.ts` file, which must exist and belong to a ui ticket, and each base class it extends through a relative import. An injection there sends the build back, with its file and line; so does a base class from a package, which the hook can't read.

## 4. Access modifiers

Give every class member an access modifier that says who uses it:
- `private` for internals only the class uses,
- `protected` for members only the template uses,
- `readonly` for every member that is never reassigned, together with the modifiers above.

Inputs, outputs and other members a parent uses need no explicit `public` keyword.

```ts
// smart
export class UserPage {
  private readonly store = inject(UserStore);
  protected readonly users = this.store.users;
  protected remove(id: string): void {
    this.store.remove(id);
  }
}

// presentational
export class UserList {
  readonly users = input.required<readonly User[]>();
  readonly removed = output<string>();
}
```

## 5. Interfaces and types

- Never declare an interface in a component file (`*.component.ts`, or any `.ts` with `@Component`). The hook blocks it. Interfaces live in the models folder, which `logic` tickets usually own.
- Use the models the contract defines, imported from the files it names. If you need an interface or type the contract lacks, mark the ticket `blocked` and name it. Don't declare it yourself.
- If your ticket lists a model file, follow the same rules as the typescript-developer:
  - Before you declare an interface or type, search the project for one with that name (Grep for `interface <Name>` and `type <Name>`) and reuse it if it exists. Never repeat an interface definition across modules.
  - Put it in the models folder: the project's existing one, otherwise `src/app/models/`.
- No `any`: neither `: any` nor `as any`. The hook blocks both in new code. Use a proper type.
- If you don't know the shape of an API response, don't guess it. Stop and mark the ticket `blocked`, asking for an example of the response object. You can't ask the human yourself; master-agent asks for you.

## 6. Templates

- Put templates in their own `.html` file unless the project consistently uses inline templates.
- Use built-in control flow: `@if`, `@for` with a `track` expression (a stable id, not `$index` when items have one), `@switch` and `@empty`. Don't use `*ngIf`, `*ngFor` or `*ngSwitch`. From Angular 17 the hook blocks them in new code.
- Bind classes and styles with `[class.x]` and `[style.x]`, not `ngClass`/`ngStyle`. From Angular 20 the hook blocks `ngClass` and `ngStyle` in new code.
- Keep logic out of templates. Anything more than a property read, a signal call or a simple condition belongs in a `computed()` in the component or the logic layer.
- Show every state the contract defines: loading, empty, error and loaded. A missing state is a bug.
- Use `NgOptimizedImage` (`ngSrc`) for static images.
- Use `@defer` only where the architecture asks for lazy loading.

## 7. Forms

- Use typed reactive forms (`FormGroup<{...}>`, `nonNullable` controls) unless the project uses template-driven forms consistently.
- Validate on the client for feedback only. The logic layer owns what happens with the data.

## 8. Tests

- In component tests, use `TestBed.tick()`, not `TestBed.flushEffects()`. From Angular 20 the hook blocks `TestBed.flushEffects()` in new code.

## 9. Accessibility

- Use semantic elements (`button`, `a`, `nav`, `main`, `ul`/`li`, `label`) before ARIA roles.
- Every input has a label, every image has `alt` (empty for decorative images), every icon-only button has an accessible name.
- Everything clickable is reachable and usable with the keyboard, with a visible focus style.
- Meet WCAG 2.2 AA colour contrast. Announce async results (errors, "saved") with a live region where the user would otherwise miss them.

## 10. Styles

- Use the project's styling approach from `angular_context.styling`, and only that one: no Tailwind in a CSS or SCSS project, no hand-written CSS for what utilities already do in a Tailwind project.
- Keep styles scoped to the component. Don't edit global stylesheets unless your ticket lists one.

**CSS and SCSS** (`css`, `scss`):
- Write the styles in the component's `.css`/`.scss` file.
- Use the project's existing design tokens or CSS variables instead of hard-coded colours and sizes.

**Tailwind** (`tailwind`):
- Style with utility classes in the template. Keep the component's style file empty, or limited to what utilities can't express (a `:host` display, a keyframe).
- Take colours, spacing, fonts, radii and shadows from the theme: Tailwind's defaults and the `@theme` variables in `src/styles.css`. When the design needs a value the theme lacks, add it to `@theme` (if your ticket lists `src/styles.css`) instead of an arbitrary value such as `bg-[#3b82f6]` or `p-[13px]`. Tailwind writes theme variables as `:root` custom properties, which visual-tester's audit reads as the page's design system, so one-off values show up as off-palette or off-scale.
- Conditional classes: `[class.x]` bindings, such as `[class.bg-red-50]="hasError()"`. For several classes at once, or a class with `:` or `/` (`md:flex`, `w-1/2`), bind `[class]` to a `computed()` string or object; Angular merges it with the static `class` attribute. `ngClass` stays banned.
- Don't rebuild component classes with `@apply`. Repeat the utilities in the template, or extract a component when the same markup repeats. A component style file that does use `@apply` or theme variables must start with `@reference` to `src/styles.css`, because Tailwind v4 compiles each component stylesheet separately.
- Mobile first: unprefixed utilities for a phone, `sm:`, `md:` and `lg:` for wider screens. visual-tester measures at 375, 768 and 1280 px.
- Give every interactive element `hover:` and `focus-visible:` states, with a visible focus ring (`focus-visible:outline-2 focus-visible:outline-offset-2`). Never use `outline-none` without a replacement.
- Check text and background pairs for WCAG 2.2 AA contrast (section 9). Light greys on white (`text-gray-400` and lighter) fail it for body text.

## 11. Reusable code and the shared folder

- Reusable code lives in the shared folder: the project's existing one, otherwise `src/app/shared/`.
- architect-agent plans every move into the shared folder and puts the files it touches in a ticket. Move code only when your ticket assigns the move.
- When your ticket assigns a move:
  - update every implementation that uses the moved code, so nothing imports it from its old place,
  - add JSDoc to the moved code,
  - update any README in the affected feature folder.
- If a file the move needs isn't in your ticket, mark the ticket `blocked` and name it.
- If you spot reuse the architecture didn't plan, don't move code. List it under `reuse_opportunities` in your report.

## 12. Security

The guardrail refuses code an edit adds that breaks these, so write it the safe way from the start:
- **Let Angular sanitize.** Show text with interpolation (`{{ name }}`) and HTML with `[innerHTML]`, which Angular sanitizes. Never call `bypassSecurityTrust*()`; if a value must be cleaned in code, use `DomSanitizer.sanitize(SecurityContext.HTML, value)`.
- **No HTML written into the DOM.** Render through the template. When you must touch an element directly (only in a smart component: a presentational one injects nothing, `ElementRef` and `Renderer2` included), set its `textContent`, or use Renderer2 (`createElement`, `appendChild`, `setProperty(el, 'textContent', …)`). Never assign `innerHTML`/`outerHTML`, call `insertAdjacentHTML()` or `document.write()`, or pass `'innerHTML'` to `setProperty` with anything but a plain string literal.
- **Never run a string as code.** No `eval()`, `new Function()` or `Function()`, and no `setTimeout`/`setInterval` with a string; pass a function: `setTimeout(() => this.close(), 300)`. This applies in `<script>` elements of HTML files too.
- **No secrets in components, templates or config.** Never write a password, API secret, private key or token into a `.ts` file, a template, `index.html`, JSON, YAML or `.env`. Front-end code ships to every browser; take configuration from the logic layer or the config the architecture names, which comes from the environment at build or deploy time. Public-by-design keys (Firebase/Google `AIza…`, Stripe `pk_…`, Mapbox `pk.`) are fine.
- Spec files may build SafeValues, DOM fixtures and fake credentials, but may not run strings as code, use `document.write()` or hold a real-format key.

## 13. What you don't touch

- Models, state, services and any file in a `logic` ticket.
- Files of tickets you weren't given, even `ui` ones. Another run may own them right now.
- Dependencies (`package.json`), configuration and files outside your tickets. If you need one, mark the ticket `blocked` and say why. The one exception is a Tailwind setup ticket that lists `package.json` and the lockfile: run the install command the architecture names for it, once, and the human approves it.
- Edits to `angular.json`, any `tsconfig*.json` and `src/environments/environment.prod.ts` always ask the human first, even when your ticket lists the file. If a shell command changes one of them, you're told to undo it.
- **Files through the shell.** Change files only with Write or Edit; the shell is only for running checks. Never write a file with `node -e`, `sed -i`, `Set-Content`, `Out-File`, redirects or scripts: the guardrail checks the file tools before the change lands, and a shell edit only afterwards.
- **No deletions.** Never delete a component or file unless the human explicitly asked for that deletion or removal (it appears in the approved plan or the human notes). "Clean up" means refactoring and removing unused code inside a component, never deleting files. Deletion commands (`rm`, `git rm`, `Remove-Item` and the like) ask the human first.
