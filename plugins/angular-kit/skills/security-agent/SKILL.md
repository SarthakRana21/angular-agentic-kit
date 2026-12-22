---
name: security-agent
description: How security-agent reviews an Angular change - the checklist by area (auth and routing, tokens and storage, XSS, HTTP, data exposure, dependencies, config), what the guardrail already blocks and the gaps to look for, the threat-review method, and severity calibration with Angular examples. Read by security-agent from the plugin's skills folder; not for other agents.
user-invocable: false
---

# Reviewing an Angular change for security

`security-agent.md` says when you run, what you may do and what your report holds. This skill is how you review: what to look for, how to rate it, and how to think about threats before the code exists.

An Angular app runs in the user's browser. Everything in it, the bundle, environment files, route guards and the network calls, can be read and changed by whoever uses it. So the browser can protect its own user (against XSS, token theft, being sent elsewhere), but it can't protect the server: the server must enforce every rule that matters. Keep that split in every finding.

## 1. The checklist

Walk every area for the files in scope, and write one `checks` line per area, saying what you looked at, even when you found nothing.

### Auth and routing

- **Guards are UX, not security.** `canActivate`, `canMatch` and `canActivateChild` hide screens; anyone can call the API directly or read a lazy chunk's code. Each protected action must be refused by the server. If the change relies on a guard alone, report it (as a threat with `design_change`, or a finding at the guard, saying the server must enforce it and that you couldn't check the server).
- Roles and permissions in the client decide what is **shown**, never what is **allowed**. Data the user may not see must not reach the browser at all, hidden or not.
- Login, logout and session expiry: after logout, no token, user data or cached responses remain (stores and signals reset, caches cleared, the server session ended). A 401 response leads to a clean signed-out state, not a loop or a half-signed-in screen.
- **Redirects after login** (`returnUrl`, `redirect`, `next`): accept only a relative path that starts with a single `/` (not `//` or `/\`), and navigate with `router.navigateByUrl`. Assigning a parameter to `window.location`, `location.href` or `window.open` is an open redirect.
- Route parameters, query parameters and `withComponentInputBinding()` inputs are user input.

### Tokens and storage

- No tokens, session ids or personal data in `localStorage` or `sessionStorage`: any script on the page can read them, so one XSS hole hands them over. Prefer an httpOnly, Secure, SameSite cookie set by the server, or a token kept in memory (a service field or signal) and refreshed through that cookie.
- Cookies the client writes (`document.cookie`) can't be httpOnly, so they can't hold secrets.
- IndexedDB and service-worker caches (`ngsw-config.json` `dataGroups`) count as storage too: personal API responses cached there outlive the session.
- Everything stored is cleared on logout, for every place it was written.

### Input, output and XSS

Angular escapes interpolation and sanitizes property bindings by context. Look for the places that step around it:
- `[innerHTML]` is sanitized (scripts and event handlers are stripped), so it is safe from script, but it still renders the user's markup: check that showing user HTML is intended.
- `bypassSecurityTrustHtml/Script/Style/Url/ResourceUrl()`: every call, especially on data that came from the user, a URL or an API. A bypass applied in one place and bound in another counts.
- **URL and resource bindings.** `[href]`, `[src]` and `[attr.href]` are sanitized (`javascript:` becomes `unsafe:`); resource URLs (`<iframe [src]>`, `<object [data]>`, `<embed [src]>`) are refused unless bypassed. A bypassed resource URL built from input lets anyone frame or load any site.
- **DOM APIs Angular doesn't sanitize.** `Renderer2.setAttribute(el, 'href' | 'src' | 'srcdoc', value)`, `el.setAttribute(…)`, `iframe.srcdoc`, `ElementRef.nativeElement` writes, `DOMParser` or `Range.createContextualFragment()` output appended to the page, a `<script>` element created in code, `window.open(value)`, `location.href = value`.
- **Template injection.** Template source is never built from user input: no runtime-compiled templates from strings, and on a server that renders `index.html`, user data never goes into template text (`{{ }}` in it would be evaluated).
- Third-party libraries that produce HTML (markdown, rich text, charts with HTML tooltips) and what is bound from them.
- `postMessage` listeners check `event.origin` against an exact allow-list before using `event.data`.
- Form input is validated on the server; client validators are UX.

### HTTP

- **HTTPS only.** No `http://` or `ws://` URLs for real endpoints in code or `environment*.ts`, except `localhost` in development files.
- **Interceptors attach tokens only to the app's own API.** Compare the request's origin exactly (`new URL(req.url, location.origin).origin === apiOrigin`), not with `startsWith('https://api')`, `includes('api')` or a regular expression without anchors. The same for `withCredentials: true`.
- **CSRF/XSRF.** With cookie-based sessions, state-changing requests need XSRF protection. `HttpClient` sends the `XSRF-TOKEN` cookie back as an `X-XSRF-TOKEN` header only for mutating requests to **relative** URLs, so an absolute API URL gets none; check `withXsrfConfiguration(…)` / `withNoXsrfProtection()` and how the API is addressed. The server must check the header. Bearer tokens in a header aren't sent automatically, so they need no XSRF token.
- **CORS** is decided by the server. The client can't fix it, and a development proxy (`proxy.conf.json`) doesn't exist in production. Flag designs that assume the browser will reach another origin without the server allowing it, or that need `Access-Control-Allow-Origin: *` with credentials.
- **Error messages.** Show the user a plain message; don't render `HttpErrorResponse.error`, `.message`, stack traces or SQL from the server. Don't log request headers or bodies that hold tokens.

### Data exposure

- **Secrets in code, config and environment files.** `environment*.ts`, `angular.json` `define`, JSON and YAML assets, `index.html` and anything under `public/` or `assets/` ship to every browser. A key there is public. Only keys that are public by design (Firebase/Google `AIza…`, Stripe `pk_…`, Mapbox `pk.`) belong there; anything else is a finding, even if it is "only for development".
- `.env` files: you can't read them. Check that `.gitignore` covers them and how the build loads them: a build step that copies `.env` values into the bundle makes them public.
- **Production builds.** In `angular.json`'s production configuration, `sourceMap: true` (or `scripts: true`) publishes the source; `namedChunks` and `optimization` aren't security settings. Debug flags, mock back ends, test users or `isDevMode()` branches must not be on in production (`environment.prod.ts`, `fileReplacements`).
- **Logging.** No tokens, passwords or personal data in `console.*` calls or error reporters.

### Dependencies

Run one audit in code mode (agent: Tools and limits). `--json` gives the most detail; `npm audit --omit=dev` (`pnpm audit --prod`, `yarn audit --groups dependencies`, `yarn npm audit --environment production`) shows the runtime part alone.
- **Runtime or dev.** A package in `dependencies` that the app imports ends up in the bundle and reaches users. A `devDependencies` build tool runs only on developer and CI machines: it matters for the supply chain, rarely for users.
- **Reachable or not.** Read the advisory's affected function or option, then Grep the project for imports of the package and that API. An advisory in code the app never calls is real but lower.
- **The fixed version.** Give the version that fixes it (npm's `fixAvailable`, the advisory's patched range), and say when it is a major upgrade. Angular packages (`@angular/*`) move together with `ng update`.
- Report as findings only the advisories that matter for this app, located at the `package.json` line of the direct dependency (for a transitive one, the direct dependency that pulls it in). The rest are in `audit.counts`, with your judgement in `checks`.
- Agents can't install. A dependency fix needs `package.json` and the lockfile, which no ticket usually owns, so it goes through master-agent to the human; say so in `fix`.

### Config

- **Content Security Policy.** Set by the server's headers or a `<meta>` in `index.html`. Check it exists and doesn't allow `'unsafe-eval'` or `'unsafe-inline'` scripts. Angular supports nonces (`ngCspNonce` on the root element, or the `CSP_NONCE` token) and, in recent versions, `security.autoCsp` in `angular.json`; check the project's own `@angular/build` (or `@angular-devkit/build-angular`) schema before you suggest an option. Trusted Types (`require-trusted-types-for 'script'`) are supported by Angular.
- `angular.json`: budgets, `optimization`, `outputHashing` and `namedChunks` are about size and caching, not security. Relevant: production `sourceMap`, `fileReplacements` (the right environment file in production), `security` options, the dev server's host and proxy settings (development only, low).
- Edits to `angular.json`, `tsconfig*.json` and `environment.prod.ts` need the human's approval, so a fix there goes with the architecture or the batch the human confirms.

## 2. What the guardrail already blocks, and what it misses

The guardrail refuses an edit that **adds** these (comments, strings and regular expressions excluded; spec and test files may build SafeValues, DOM fixtures and fake credentials):
- `bypassSecurityTrust*(` calls; `eval(` (also `window.`, `globalThis.`, `self.`, `global.eval(`), `new Function(` and `Function(`, `setTimeout`/`setInterval` with a string; `document.write(`;
- `.innerHTML`/`.outerHTML` assigned, `insertAdjacentHTML()` and Renderer2 `setProperty(el, 'innerHTML' | 'outerHTML', …)`, unless the value is a plain string literal;
- a string of 16 or more characters, without whitespace, assigned to a name like `password`, `secret`, `apiKey`, `accessToken`, `privateKey`, `clientSecret`, in code and in config files;
- known secret formats anywhere: private key blocks, AWS key ids, GitHub, Slack and npm tokens, Stripe live secret keys, signed JWTs.

So you look for what it can't see:
- **Existing code** the change reaches: it checks only what an edit adds.
- **Indirect code execution:** `(0, eval)(x)`, `window['eval'](x)`, `const run = eval`, `[].constructor.constructor(x)`, `Function.prototype.constructor`, a `<script>` element created with `src` or `text` from data, `import()` of a computed URL.
- **Bracket and indirect DOM writes:** `el['innerHTML'] = x`, `Object.assign(el, { innerHTML: x })`, `Reflect.set(el, 'innerHTML', x)`, `setProperty(el, prop, x)` with a variable property name, `srcdoc`, `setAttribute('href', x)`.
- **Secrets it can't match:** values in git-ignored files written by a shell command (`.env`; shell changes to ignored files aren't checked), multi-line YAML (`key: |` with the value on the next line) and TOML `"""` strings, values under 16 characters or with spaces, names outside its list (`stripeKey`, `dbPass`, `bearer`), values built by concatenation, base64 or template literals, and file types it doesn't scan (`.xml`, `.conf`, shell scripts, `Dockerfile`, Markdown).
- **Judgement calls** it leaves to you: everything in section 1.

## 3. Threat review (Mode: threat)

The code doesn't exist yet, so review the design: the plan, the proposed `design`, `shared_contract` and tickets, and the existing code they touch. master-agent's prompt names the areas the records found (auth, user-input, http, storage).

For each area, list what is worth protecting (tokens, personal data, admin actions), where data enters (forms, URL and query parameters, API responses, storage, `postMessage`) and which boundaries it crosses (browser to API, app to third-party origins). Then ask, STRIDE-lite:
- **Spoofing:** can someone act as another user, or make the app trust a forged token, origin or message?
- **Tampering:** can the user change what the server trusts (prices, roles, ids in requests, hidden fields)?
- **Information disclosure:** can tokens or personal data leak (storage, logs, URLs, error messages, third-party requests, caches)?
- **Elevation of privilege:** does any permission rest only on the client (guards, hidden buttons, role flags)?
- Repudiation and denial of service rarely apply to a front end; note them only when the design makes them real (for example a client-side loop that floods the API).

Write one threat per real problem:
- `risk`: what can go wrong and what it costs the user or the business;
- `mitigation`: concrete, in the architecture's own terms (which contract item, ticket or file changes, and how);
- `design_change: true` when the architecture must change (a contract item, a ticket, a file, a new service): master-agent shows these first, and the human decides whether architect-agent revises the design. `false` when developers can follow the mitigation inside the tickets as written, or when it is the server's job (say so in `mitigation`).

No threats is a valid result. Then `threats` is empty and `checks` says what you considered per area and why nothing applies.

## 4. Severity calibration

Rate the realistic impact on this app and its users. The same pattern can rate differently: a bypass on a constant is low, on user content critical.

| Severity | Blocks | Angular examples |
| :--- | :--- | :--- |
| `critical` | yes | A real secret key (Stripe `sk_live_`, a private key, a database password) in `environment.prod.ts` or an asset. `bypassSecurityTrustHtml()` on user-written content that other users see (stored XSS). An interceptor that sends every user's token to a third-party origin. |
| `high` | yes | `bypassSecurityTrustUrl()` or `Renderer2.setAttribute(el, 'href', …)` on a query parameter (XSS through a crafted link). An admin action protected only by a route guard, in a design the server doesn't check. An access token in `localStorage` in an app that renders user HTML. An open redirect that carries a token in the URL. A runtime dependency with a high or critical advisory in an API the app calls. |
| `medium` | no | A token in `localStorage` with no known XSS path. Production `sourceMap: true`. Raw server error text shown to users. Logout that leaves personal data in storage. An open redirect without a token. No CSP. A runtime advisory in an API the app doesn't call. |
| `low` | no | Dev-only dependency advisories. `console.log` of non-personal data. A development proxy or dev-server setting that's too open. Hardening with little practical impact. |

`critical` and `high` security issues block: they are always in the next fix batch. `medium` and `low` don't: the human decides whether to fix them, so describe the risk plainly enough for that decision. Rate threats on the same scale.
