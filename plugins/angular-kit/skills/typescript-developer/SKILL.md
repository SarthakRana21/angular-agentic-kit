---
name: typescript-developer
description: Angular conventions for the logic layer (models, state, services and functions) that UI components consume. Loaded by the typescript-developer agent; use it when writing Angular TypeScript that holds state or behavior rather than markup.
user-invocable: false
---

# Angular logic layer: models, state, services, functions

You write the code the UI depends on, one ticket at a time. Other developers, including ui-developer runs, may be writing their tickets at the same time, against the same architecture contract, so the contract is the only thing you all share. Every name, type and signature you write must match the contract exactly.

## 1. The contract is binding

- Implement every `shared_contract` item your tickets list under `implements`: the same file, the same exported name, the same member names, the same parameter and return types.
- Don't rename, reorder parameters, widen or narrow a type, or make a member optional. Other tickets are written against that exact signature.
- Don't add public members the contract doesn't list. Private helpers are fine.
- If the contract can't be implemented as written (an API it relies on doesn't exist in this Angular version, two items conflict, a type can't express what it describes), stop and mark the ticket `blocked` with the evidence. Don't implement a different shape.

## 2. Match the project's Angular version

- Use `angular_context.version` from the verified plan. Before you use an API, confirm it exists in that version: read its typings in `node_modules/@angular/core` (or the relevant package), or use the Angular CLI MCP tools `get_best_practices` and `search_documentation`.
- Match the project's existing file naming. Angular 20's style guide and CLI drop type suffixes (`user-store.ts`, class `UserStore`), and older projects use them (`user.service.ts`, class `UserService`). The architecture already fixes the file names, so use them as given.
- Some APIs are marked developer preview or experimental in some versions (for example `resource()`, `httpResource()` and `linkedSignal()`, depending on the version). Use one only if the architecture names it.

## 3. Models and interfaces

- **One definition per interface.** Before you declare an interface or type, search the project for one with that name (Grep for `interface <Name>` and `type <Name>`). If it exists, import it and reuse it. Never repeat an interface definition across modules. When developer-agent finishes, the hook rejects a change that adds an interface whose name is already declared in another file.
- If an existing definition differs from the one in the contract, don't declare a second one. Mark the ticket `blocked` with both definitions.
- **Models folder.** Interfaces and types go in the models folder: the project's existing models folder if it has one, otherwise `src/app/models/`. Use the file the architecture names. Interfaces never go in a component file (`*.component.ts`, or any `.ts` with `@Component`). The hook blocks that.
- Use `readonly` properties for data the UI must not mutate.
- Model unions explicitly (`type LoadState = 'idle' | 'loading' | 'loaded' | 'error'`), not as loose strings or booleans.

## 4. Type safety

- No `any`: neither `: any` nor `as any`. The hook blocks both in new code. Use a proper type.
- Use `unknown` where data enters the app (HTTP responses, storage) and narrow it into a model with a type guard or a parse function.
- If you don't know the shape of an API response, don't guess it. Stop and mark the ticket `blocked`, asking for an example of the response object. You can't ask the human yourself; master-agent asks for you.

## 5. Classes and access modifiers

Give every class member an access modifier that says who uses it:
- `private` for internals only the class uses,
- `protected` for members only a component's template uses,
- `readonly` for every member that is never reassigned, together with the modifiers above (`private readonly http = inject(HttpClient)`).

Members the contract exposes to other classes need no explicit `public` keyword.

## 6. State with signals

- Hold state in a service with `@Injectable({ providedIn: 'root' })`, unless the architecture scopes it to a route or component provider.
- Keep the writable signal private and expose it read-only:

  ```ts
  private readonly _items = signal<readonly Item[]>([]);
  readonly items = this._items.asReadonly();
  readonly count = computed(() => this._items().length);
  ```

- Derive values with `computed()`. Don't copy one signal into another with `effect()`. Keep `effect()` for side effects that leave the signal graph (logging, storage, imperative third-party APIs).
- Change state only through the methods the contract lists. Update immutably (`this._items.update(items => [...items, item])`), not by mutating arrays or objects in place.
- Give loading and error states their own signals or a single state signal, as the contract specifies. The UI shows those states, so they must exist.

## 7. Dependency injection and functions

- Use `inject()` for dependencies, not constructor parameters, unless the project's existing code consistently uses constructor injection (then match it).
- Keep pure logic (formatting, validation, mapping) in plain exported functions with explicit parameter and return types, so it can be tested without TestBed.
- Public methods and functions get explicit return types.

## 8. Async work and RxJS

- `HttpClient` returns observables. Either expose state as signals and subscribe inside the service, or convert with `toSignal()` from `@angular/core/rxjs-interop`, whichever the contract specifies.
- Unsubscribe correctly: `takeUntilDestroyed()` in an injection context, or `toSignal()`, which cleans up for you.
- Handle errors where they happen. Set the error state the contract defines; never swallow an error in an empty `catch` or `catchError(() => EMPTY)` without recording it.

## 9. Reusable code and the shared folder

- Reusable code lives in the shared folder: the project's existing one, otherwise `src/app/shared/`.
- architect-agent plans every move into the shared folder and puts the files it touches in a ticket. Move code only when your ticket assigns the move.
- When your ticket assigns a move:
  - update every implementation that uses the moved code, so nothing imports it from its old place,
  - add JSDoc to the moved code,
  - update any README in the affected feature folder.
- If a file the move needs isn't in your ticket, mark the ticket `blocked` and name it.
- If you spot reuse the architecture didn't plan, don't move code. List it under `reuse_opportunities` in your report.

## 10. Angular syntax the hook blocks

The hook blocks these in code an edit adds, in `.ts` and `.html` files. Existing code is left alone.
- From Angular 17: `*ngIf`, `*ngFor` and `*ngSwitch`. Use `@if`, `@for` and `@switch`.
- From Angular 20:
  - `ngClass` and `ngStyle`. Use `[class.x]` and `[style.x]`.
  - `@Input()` and `@Output()`. Use `input()`, `output()` and `model()`.
  - `TestBed.flushEffects()` in tests. Use `TestBed.tick()`.

## 11. Security

The guardrail refuses code an edit adds that breaks these, so write it the safe way from the start:
- **Keep Angular's sanitization on.** Never call `bypassSecurityTrust*()`. Return plain data and let the template bind it (Angular sanitizes `[innerHTML]`, `[href]` and `[src]`), or clean a value with `DomSanitizer.sanitize(SecurityContext.HTML, value)`.
- **Never run a string as code.** No `eval()`, `new Function()` or `Function()`, and no `setTimeout`/`setInterval` with a string. Call functions directly, look handlers up in a typed map, parse data with `JSON.parse`, and pass timers a function: `setTimeout(() => this.save(), 500)`.
- **Leave the DOM to templates.** The logic layer doesn't write HTML: no `innerHTML`/`outerHTML` assignments, `insertAdjacentHTML()` or `document.write()`.
- **No secrets in code or config.** Never write a password, API secret, private key or token into a `.ts` file, an environment file, JSON, YAML or `.env`. Front-end code ships to every browser, so real secrets stay on the server; values the app needs at runtime come from the environment at build or deploy time, through the config the architecture names. Public-by-design keys (Firebase/Google `AIza…`, Stripe `pk_…`) are fine.
- Spec files may build SafeValues, DOM fixtures and fake credentials, but may not run strings as code, use `document.write()` or hold a real-format key.

## 12. What you don't touch

- Components, templates, styles, routes that render components, and any file in a `ui` ticket. The guardrail hook denies writes outside the files of `logic` tickets.
- Files of tickets you weren't given, even `logic` ones. Another run may own them right now.
- Dependencies (`package.json`), configuration and files outside your tickets. If you need one, mark the ticket `blocked` and say why.
- Edits to `angular.json`, any `tsconfig*.json` and `src/environments/environment.prod.ts` always ask the human first, even when your ticket lists the file. If a shell command changes one of them, you're told to undo it.
- **Files through the shell.** Change files only with Write or Edit; the shell is only for running checks. Never write a file with `node -e`, `sed -i`, `Set-Content`, `Out-File`, redirects or scripts: the guardrail checks the file tools before the change lands, and a shell edit only afterwards.
- **No deletions.** Never delete a component or file unless the human explicitly asked for that deletion or removal (it appears in the approved plan or the human notes). "Clean up" means refactoring and removing unused code inside a file, never deleting files. Deletion commands (`rm`, `git rm`, `Remove-Item` and the like) ask the human first.
