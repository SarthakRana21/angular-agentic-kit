// Tests for plugins/angular-kit/lib/security-rules.mjs. Run: node --test tests/
// Secret-shaped values are joined at run time, so this file holds no secret format
// that a secret scanner (or these rules) would flag.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isConfigFile, scanScript, securityRuleViolations } from "../plugins/angular-kit/lib/security-rules.mjs";

const check = (after, file = "src/app/a.ts", before = "") => securityRuleViolations({ file, before, after });
const has = (list, text) => list.some((v) => v.includes(text));
const join = (...parts) => parts.join("");

// ---------- reading the code ----------

test("scanScript blanks comments, literal text and regular expressions, keeping offsets", () => {
  const text = "a = 'x y'; // eval(\nb = /eval\\(/g; c = `t ${d} u`;";
  const { code, literals } = scanScript(text);
  assert.equal(code.length, text.length);
  assert.equal(code, `a = '   ';${" ".repeat(9)}\nb = ${" ".repeat(9)}; c = \`  \${d}  \`;`);
  assert.deepEqual(
    literals.map(({ quote, value, interpolated }) => ({ quote, value, interpolated })),
    [
      { quote: "'", value: "x y", interpolated: false },
      { quote: "`", value: "t ${d} u", interpolated: true },
    ],
  );
});

test("scanScript tells a division from a regular expression", () => {
  assert.equal(scanScript("x = a / b / c;").code, "x = a / b / c;");
  assert.equal(scanScript("x = (a) / 2 / f(b);").code, "x = (a) / 2 / f(b);");
  assert.equal(scanScript("return /a/.test(s);").code, "return    .test(s);");
  assert.equal(scanScript("f(/[/]x/);").code, "f(      );");
});

test("scanScript reads code inside ${} and an unclosed quote as code", () => {
  assert.equal(scanScript("`a ${eval(x)} b`").code, "`  ${eval(x)}  `");
  assert.equal(scanScript("`a ${`b ${c}`} d`").code, "`  ${`  ${c}`}  `");
  assert.equal(scanScript("it's eval(x)").code, "it's eval(x)");
  assert.equal(scanScript("end of a template` + eval(x)").code, "end of a template` + eval(x)");
});

test("scanScript reads unclosed nested templates in linear time, and nesting beyond the limit as code", () => {
  const unclosed = "`${".repeat(30000);
  const started = Date.now();
  assert.equal(scanScript(unclosed).code, unclosed);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  const deep = (levels) => "`${".repeat(levels) + "x" + "}`".repeat(levels);
  assert.equal(scanScript(deep(16)).literals.length, 16);
  assert.equal(scanScript(deep(17)).literals.length, 16, "the innermost backtick pair beyond the limit is code");
});

// ---------- DomSanitizer bypasses ----------

test("each DomSanitizer bypass is reported, with what to do instead", () => {
  for (const kind of ["Html", "Script", "Style", "Url", "ResourceUrl"]) {
    const v = check(`const safe = this.sanitizer.bypassSecurityTrust${kind}(value);`);
    assert.equal(v.length, 1, kind);
    assert.ok(v[0].startsWith(`\`bypassSecurityTrust${kind}()\`: turns off Angular's sanitization`), v[0]);
    assert.ok(v[0].includes("XSS"));
    assert.ok(v[0].includes("sanitizer's sanitize(); never bypassSecurityTrust*"));
  }
});

test("a bypass in a comment, a string or a method definition isn't reported", () => {
  for (const after of [
    "// never call bypassSecurityTrustHtml(value)",
    "const note = 'bypassSecurityTrustHtml(x) is banned';",
    "class FakeSanitizer {\n  bypassSecurityTrustHtml(value: string): SafeHtml {\n    return value as SafeHtml;\n  }\n}",
  ]) {
    assert.deepEqual(check(after), [], after);
  }
});

test("spec files may bypass the sanitizer to build a SafeValue for the code under test", () => {
  assert.deepEqual(check("const safe = sanitizer.bypassSecurityTrustHtml('<b>x</b>');", "src/app/safe.pipe.spec.ts"), []);
  assert.equal(check("const safe = sanitizer.bypassSecurityTrustHtml(html);", "src/app/safe.pipe.ts").length, 1);
});

// ---------- strings run as code ----------

test("eval, new Function, Function and string timers are reported", () => {
  const cases = [
    ["eval(code);", "`eval()`: runs a string as code"],
    ["window.eval(code);", "`eval()`"],
    ["globalThis.eval(code);", "`eval()`"],
    ["const f = new Function('a', 'return a');", "`new Function()`: compiles a string into code"],
    ["const g = Function('return this')();", "`Function()`: compiles a string into code"],
    ["setTimeout('refresh()', 100);", "`setTimeout()` with a string: the string is compiled and run like eval(). Pass a function instead"],
    ['setInterval("tick()", 5);', "`setInterval()` with a string"],
    ["setTimeout(`go(${id})`, 5);", "`setTimeout()` with a string"],
    ["window.setTimeout('x()');", "`setTimeout()` with a string"],
  ];
  for (const [after, message] of cases) {
    const v = check(after);
    assert.equal(v.length, 1, after);
    assert.ok(v[0].startsWith(message), `${after}: ${v[0]}`);
  }
});

test("look-alike names, methods and definitions aren't eval", () => {
  for (const after of [
    "myEval(x);",
    "evaluate(x);",
    "this.eval(x);",
    "parser.eval(expr);",
    "await page.$eval('h1', (e) => e.textContent);",
    "const evalResult = 1;",
    "class Calc {\n  eval(expr: string): number {\n    return 0;\n  }\n}",
    "function eval2(x) {}",
    "const isFn = value instanceof Function;",
    "callback: Function;",
    "setTimeout(() => refresh(), 100);",
    "setTimeout(refresh, 100);",
    "setInterval(this.tick.bind(this), 5);",
  ]) {
    assert.deepEqual(check(after), [], after);
  }
});

test("eval and friends in comments, strings and regular expressions aren't reported", () => {
  for (const after of [
    "// eval(x) is not allowed",
    "/* new Function('a') */",
    "const doc = 'never call eval( or setTimeout(\"x\")';",
    'const md = "use document.write( never";',
    "const tpl = `eval(x)`;",
    "const re = /eval\\(|new Function\\(/;",
    "if (/document\\.write\\(/.test(src)) {}",
  ]) {
    assert.deepEqual(check(after), [], after);
  }
});

test("eval inside a template literal's ${} is code", () => {
  assert.equal(check("const s = `value: ${eval(x)}`;").length, 1);
});

test("spec files are checked for strings run as code", () => {
  assert.equal(check("eval('1 + 1');", "src/app/a.spec.ts").length, 1);
  assert.equal(check("setTimeout('done()', 0);", "src/app/a.test.js").length, 1);
});

// ---------- document.write ----------

test("document.write and writeln are reported, including through an injected DOCUMENT", () => {
  assert.deepEqual(check("document.write(html);"), [
    "`document.write()`: writes raw, unsanitized HTML into the page (XSS) and blocks rendering. Render through Angular templates, or create elements with Renderer2",
  ]);
  assert.ok(has(check("this.document.writeln('<p>x</p>');"), "`document.writeln()`"));
  assert.deepEqual(check("mydocument.write(x); doc.write(x); const write = document.writeable;"), []);
  assert.equal(check("document.write('<p>x</p>');", "src/app/a.spec.ts").length, 1, "spec files too");
});

// ---------- HTML written into the DOM ----------

test("innerHTML and outerHTML assigned from anything but a plain literal are reported", () => {
  const cases = [
    ["el.innerHTML = html;", "`.innerHTML =`"],
    ["el.innerHTML += row;", "`.innerHTML +=`"],
    ["el.outerHTML = '<b>' + name + '</b>';", "`.outerHTML =`"],
    ["this.host.nativeElement.innerHTML = `<p>${text}</p>`;", "`.innerHTML =`"],
    ["el!.innerHTML = cond ? a : b;", "`.innerHTML =`"],
    ["el.innerHTML =\n  render(data);", "`.innerHTML =`"],
  ];
  for (const [after, what] of cases) {
    const v = check(after);
    assert.equal(v.length, 1, after);
    assert.ok(v[0].startsWith(`${what} with a value that isn't a plain string literal`), v[0]);
    assert.ok(v[0].includes("Bind it with Angular's [innerHTML], which sanitizes, or set textContent"), v[0]);
  }
});

test("plain literals, comparisons and look-alike properties aren't reported", () => {
  for (const after of [
    "el.innerHTML = '';",
    'el.innerHTML = "<b>static</b>";',
    "el.innerHTML += `<li>static</li>`;",
    "list.forEach((el) => (el.innerHTML = ''));",
    "if (el.innerHTML === html) {}",
    "if (el.innerHTML == html) {}",
    "el.innerHTMLText = html;",
    "const html = el.innerHTML;",
    "// el.innerHTML = html;",
    "const tpl = '<div [innerHTML]=\"html\"></div>';",
  ]) {
    assert.deepEqual(check(after), [], after);
  }
});

test("insertAdjacentHTML is reported unless its HTML is a plain literal", () => {
  const v = check("el.insertAdjacentHTML('beforeend', html);");
  assert.equal(v.length, 1);
  assert.ok(v[0].startsWith("`insertAdjacentHTML()` with HTML that isn't a plain string literal"));
  assert.equal(check("el.insertAdjacentHTML('beforeend', `<li>${item}</li>`);").length, 1);
  assert.equal(check("el.insertAdjacentHTML('beforeend', '<li>' + item + '</li>');").length, 1);
  assert.deepEqual(check("el.insertAdjacentHTML('beforeend', '<hr>');"), []);
  assert.deepEqual(check("el.insertAdjacentHTML(pos, `<hr>`);"), []);
  assert.deepEqual(check("el.insertAdjacentText('beforeend', text);"), []);
});

test("Renderer2 setProperty of innerHTML or outerHTML is reported unless the value is a plain literal", () => {
  const v = check("this.renderer.setProperty(el, 'innerHTML', html);");
  assert.equal(v.length, 1);
  assert.ok(v[0].startsWith("`setProperty(…, 'innerHTML', …)` with a value that isn't a plain string literal: Renderer2 sets it as is"));
  assert.equal(check('renderer.setProperty(el, "outerHTML", build(x));').length, 1);
  assert.deepEqual(check("this.renderer.setProperty(el, 'innerHTML', '');"), []);
  assert.deepEqual(check("this.renderer.setProperty(el, 'textContent', text);"), []);
  assert.deepEqual(check("el.style.setProperty('--size', size);"), []);
});

test("spec files may build DOM from their own fixtures", () => {
  const after = "fixture.nativeElement.innerHTML = template;\nhost.insertAdjacentHTML('beforeend', row);";
  assert.deepEqual(check(after, "src/app/list.component.spec.ts"), []);
  assert.deepEqual(check(after, "e2e/app.e2e-spec.ts"), []);
  assert.deepEqual(check(after, "cypress/e2e/list.cy.ts"), []);
  assert.equal(check(after, "src/app/list.component.ts").length, 2);
});

// ---------- secrets of a known format ----------

const AWS_KEY = join("AKIA", "Z3MSJV4WWNAYKXQK");
const GITHUB_TOKEN = join("ghp", "_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8");
const GITHUB_PAT = join("github", "_pat_", "11ABCDEFG0123456789abc", "_", "Zx81Kq0Lm2Nb7Vc4Xs9Pq3Wd5Ef6Rg7Th8Yj9Uk0Il1Om2Pn3Qa4Sb5Tc6Ud7Ve8Wf9X");
const SLACK_TOKEN = join("xox", "b-", "1234567890-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx");
const STRIPE_KEY = join("sk", "_live_", "51HxQ2rLkd8sZp0aB3cD4eF5g");
const KEY_BODY = "MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun";
const PEM = (kind = "RSA ") => join("-----BEGIN ", kind, "PRIVATE KEY", "-----");
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = (header, payload) => `${b64(header)}.${b64(payload)}.SflKxwRJSMeKKF2QT4fwpMeJf36POk5yJV_adQssw5c`;
const SIGNED_JWT = jwt({ alg: "HS256", typ: "JWT" }, { sub: "1234567890", name: "John Doe", iat: 1516239022 });

test("secrets of a known format are reported, without showing the secret", () => {
  const cases = [
    [`const key = '${AWS_KEY}';`, "AWS access key id (`AKIA…`)"],
    [`const key = '${join("ASIA", "Z3MSJV4WWNAYKXQK")}';`, "AWS access key id (`ASIA…`)"],
    [`const token = "${GITHUB_TOKEN}";`, "GitHub token (`ghp_…`)"],
    [`const token = "${GITHUB_PAT}";`, "GitHub token (`github_pat_…`)"],
    [`const token = '${SLACK_TOKEN}';`, "Slack token (`xoxb-…`)"],
    [`const key = '${STRIPE_KEY}';`, "Stripe live secret key (`sk_live_…`)"],
    [`const pem = \`${PEM()}\n${KEY_BODY}\n-----END RSA PRIVATE KEY-----\`;`, "private key block (`-----BEGIN RSA PRIVATE KEY-----`)"],
    [`const pem = '${PEM("")}\\n' +\n  '${KEY_BODY}';`, "private key block (`-----BEGIN PRIVATE KEY-----`)"],
    [`const auth = '${SIGNED_JWT}';`, "JSON Web Token (`eyJ…`): a signed token is a credential anyone can replay"],
  ];
  for (const [after, what] of cases) {
    const v = check(after);
    assert.equal(v.length, 1, after);
    assert.ok(v[0].startsWith(`${what}`), v[0]);
    assert.ok(v[0].includes("Load secrets from the environment at build/deploy time"), v[0]);
    assert.ok(v[0].includes("never commit them"), v[0]);
    for (const secret of [AWS_KEY, GITHUB_TOKEN, SLACK_TOKEN, STRIPE_KEY, KEY_BODY, SIGNED_JWT]) {
      assert.ok(!v[0].includes(secret.slice(4, 14)), `the message shows the secret: ${v[0]}`);
    }
  }
});

test("known-format secrets are found in comments and in HTML too", () => {
  assert.equal(check(`// staging key: ${AWS_KEY}`).length, 1);
  assert.equal(check(`<!-- token ${GITHUB_TOKEN} -->\n<p>hi</p>`, "src/index.html").length, 1);
  assert.equal(check(`<meta name="k" content="${STRIPE_KEY}">`, "src/app/a.component.html").length, 1);
});

test("documented examples, placeholders and code that handles key formats aren't secrets", () => {
  for (const after of [
    `const key = '${join("AKIA", "IOSFODNN7EXAMPLE")}';`,
    `const key = '${join("AKIA", "XXXXXXXXXXXXXXXX")}';`,
    `const key = '${join("sk", "_live_", "x".repeat(24))}';`,
    `const token = '${join("ghp", "_", "0".repeat(36))}';`,
    `const token = '${join("xox", "b-your-token-here")}';`,
    "const prefix = 'ghp_';",
    "if (key.startsWith('AKIA')) {}",
    `if (pem.startsWith('${PEM("")}')) {}`,
    `const header = '${PEM("ENCRYPTED ")}';`,
    "const isStripe = /^sk_live_[0-9a-zA-Z]{24,}$/.test(key);",
  ]) {
    assert.deepEqual(check(after), [], after);
  }
});

test("known-format secrets are reported in spec files too, but JWTs there are fixtures", () => {
  assert.equal(check(`const key = '${AWS_KEY}';`, "src/app/a.spec.ts").length, 1);
  assert.deepEqual(check(`const token = '${SIGNED_JWT}';`, "src/app/auth.service.spec.ts"), []);
});

test("only full signed JWTs are secrets", () => {
  const unsigned = jwt({ alg: "none", typ: "JWT" }, { sub: "1" });
  const anon = jwt({ alg: "HS256", typ: "JWT" }, { iss: "supabase", role: "anon" });
  const serviceRole = jwt({ alg: "HS256", typ: "JWT" }, { iss: "supabase", role: "service_role" });
  const noAlg = jwt({ typ: "JWT" }, { sub: "1" });
  assert.deepEqual(check(`const t = '${unsigned}';`), [], "alg none authenticates nothing");
  assert.deepEqual(check(`const supabaseKey = '${anon}';`), [], "a Supabase anon key is public by design");
  assert.equal(check(`const supabaseKey = '${serviceRole}';`).length, 1, "the service role key is a secret");
  assert.deepEqual(check(`const t = '${noAlg}';`), [], "a header without alg");
  assert.deepEqual(check("const t = 'eyJhbGciOi.eyJzdWIiOiIx.sig';"), [], "too short to be a token");
  assert.deepEqual(check("const t = 'eyJub3Rqc29u.eyJub3Rqc29u.SflKxwRJSMeKKF2QT4fwpMeJf36POk5yJV';"), [], "parts that aren't JSON");
});

// ---------- secrets by name ----------

const PASSWORD = "S3cr3t!Passw0rd#2024";
const HEX_KEY = "a8f5f167f44f4964e6c998dee827110c";

test("a long string literal assigned to a secret-sounding name is reported", () => {
  const cases = [
    [`const dbPassword = '${PASSWORD}';`, "dbPassword"],
    [`const API_KEY = "${HEX_KEY}";`, "API_KEY"],
    [`export const environment = { apiKey: '${HEX_KEY}' };`, "apiKey"],
    [`const cfg = { 'client_secret': '${HEX_KEY}' };`, "client_secret"],
    [`const cfg = { "access-token": "${HEX_KEY}" };`, "access-token"],
    [`private readonly secretKey: string = '${HEX_KEY}';`, "secretKey"],
    [`this.privateKey = \`${HEX_KEY}\`;`, "privateKey"],
    [`function connect(passwd = '${PASSWORD}') {}`, "passwd"],
    [`const JWT_SECRET = '${HEX_KEY}';`, "JWT_SECRET"],
  ];
  for (const [after, name] of cases) {
    const v = check(after);
    assert.equal(v.length, 1, after);
    assert.ok(v[0].startsWith(`\`${name}\` set to a hard-coded string (`), v[0]);
    assert.ok(v[0].includes("Load secrets from the environment at build/deploy time"), v[0]);
    assert.ok(!v[0].includes(PASSWORD) && !v[0].includes(HEX_KEY), "the message shows the secret");
  }
});

test("short values, placeholders, env lookups and other shapes aren't named secrets", () => {
  for (const after of [
    "const password = 'short';",
    "form = { password: '' };",
    "const apiKey = '<your-api-key-here>';",
    "const apiKey = 'your-api-key-goes-here';",
    "const password = 'changeme-changeme-123';",
    "const apiKey = 'xxxxxxxxxxxxxxxxxxxxxxxx';",
    "const clientSecret = '****************';",
    "const apiKey = 'example-key-1234567890';",
    "const apiKey = '${API_KEY_FROM_THE_BUILD}';",
    "const apiKey = '__API_KEY_PLACEHOLDER__';",
    "const apiKey = '%NG_APP_API_KEY_VALUE%';",
    "const apiKey = '#{ApiKeyFromThePipeline}#';",
    "const apiKey = process.env.API_KEY;",
    "const apiKey = environment.apiKey;",
    "const apiKey = import.meta.env.NG_APP_API_KEY;",
    "const apiKey = `${base}-${suffix}-0123456789`;",
    "const password = 'LOGIN.FORM.PASSWORD_LABEL';",
    "const secret = 'https://vault.internal/v1/kv/app';",
    "const privateKey = './keys/private-key.pem';",
    "const password = 'Enter your password to continue';",
  ]) {
    assert.deepEqual(check(after), [], after);
  }
});

test("names that only contain a secret word, and comparisons, aren't named secrets", () => {
  for (const after of [
    `const passwordPattern = '^(?=.*[A-Z])(?=.*\\\\d).{8,}$';`,
    `const apiKeyHeader = 'X-Custom-Api-Key-Header';`,
    `const secretName = '${HEX_KEY}';`,
    `const PASSWORD_MIN_LENGTH_HINT = '${HEX_KEY}';`,
    `if (password === '${PASSWORD}') {}`,
    `if (password != '${PASSWORD}') {}`,
    `headers.set('X-Api-Key', '${HEX_KEY}');`,
    `const check = (password) => '${HEX_KEY}';`,
    `// const apiKey = '${HEX_KEY}';`,
  ]) {
    assert.deepEqual(check(after), [], after);
  }
});

test("keys that are public by design aren't secrets: Firebase/Google, Stripe publishable, Mapbox public", () => {
  const firebase = join("AIza", "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q");
  const after =
    "export const environment = {\n  firebase: {\n" +
    `    apiKey: '${firebase}',\n    authDomain: 'demo-app.firebaseapp.com',\n  },\n` +
    `  stripeApiKey: '${join("pk", "_live_", "51HxQ2rLkd8sZp0aB3cD4eF5g")}',\n` +
    `  mapboxAccessToken: '${join("pk", ".", "eyJ1IjoiZGVtbyIsImEiOiJjazEyMyJ9", ".", "abc123def456")}',\n};`;
  assert.deepEqual(check(after, "src/environments/environment.ts"), []);
});

test("spec files may use made-up credentials", () => {
  assert.deepEqual(check(`const password = '${PASSWORD}';`, "src/app/login.component.spec.ts"), []);
  assert.deepEqual(check(`const apiKey = '${HEX_KEY}';`, "src/app/api.test.ts"), []);
});

// ---------- HTML ----------

test("in HTML only <script> code is checked; Angular's [innerHTML] binding is fine", () => {
  assert.deepEqual(check('<div [innerHTML]="html"></div>\n<p (click)="go()">eval(x)</p>', "src/app/a.component.html"), []);
  const index =
    "<!doctype html>\n<html><head>\n" +
    `<script>document.write(banner); var apiKey = "${HEX_KEY}";</script>\n` +
    '<script type="application/ld+json">{"name": "eval(x)"}</script>\n' +
    "<!-- <script>eval(x)</script> -->\n</head></html>";
  const v = check(index, "src/index.html");
  assert.equal(v.length, 2, v.join("\n"));
  assert.ok(has(v, "`document.write()`"));
  assert.ok(has(v, "`apiKey` set to a hard-coded string"));
  assert.equal(check('<script type="module">eval(x)</script>', "src/index.html").length, 1);
});

// ---------- added-only comparison ----------

test("only what the change adds is reported", () => {
  const before = "eval(a);\nel.innerHTML = html;";
  assert.deepEqual(check("eval(b);\nel.innerHTML = other;", "src/app/a.ts", before), [], "kept, with edits around them");
  assert.deepEqual(check("run(a);", "src/app/a.ts", before), [], "removed");
  assert.equal(check("eval(a);\neval(b);\nel.innerHTML = html;", "src/app/a.ts", before).length, 1, "a second eval");
});

test("a secret replaced by a different secret counts as added; the same one kept doesn't", () => {
  const before = `const apiKey = '${HEX_KEY}';\nconst aws = '${AWS_KEY}';`;
  assert.deepEqual(check(`const apiKey = '${HEX_KEY}';\nconst aws = '${AWS_KEY}';\nconst x = 1;`, "src/app/a.ts", before), []);
  const rotated = check(`const apiKey = '${HEX_KEY.replace("a8", "b9")}';\nconst aws = '${AWS_KEY}';`, "src/app/a.ts", before);
  assert.equal(rotated.length, 1);
  assert.ok(rotated[0].startsWith("`apiKey` set to a hard-coded string"));
});

test("the same problem added several times is one line with the count", () => {
  const v = check("eval(a);\neval(b);\neval(c);");
  assert.equal(v.length, 1);
  assert.ok(v[0].endsWith("(added 3 times)"));
});

test("script and HTML files are checked; styles, docs and other files aren't", () => {
  for (const file of ["a.ts", "a.mts", "a.cts", "a.js", "a.mjs", "a.cjs", "a.tsx", "a.jsx"]) {
    assert.equal(check("eval(x);", file).length, 1, file);
  }
  for (const file of ["a.scss", "README.md", "a.css", "a.txt", "Dockerfile"]) {
    assert.deepEqual(check(`eval(x); const key = '${AWS_KEY}';`, file), [], file);
  }
});

// ---------- config files ----------

const NPM_TOKEN = join("npm", "_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8");
const CONFIG_ADVICE = "Reference it instead (`${VAR}` from the environment, or the CI/deploy platform's secret store)";
const ENV_ADVICE = "Leave the value empty or a placeholder for a human to fill in, and keep the file git-ignored";

test("config files are JSON, YAML, .env and .env.*, .properties, .ini, TOML and .npmrc, but not lock files", () => {
  for (const file of [
    "src/assets/config.json",
    "angular.json",
    "deploy/app.yml",
    "k8s/secret.YAML",
    ".env",
    "apps/api/.env.local",
    ".env.production",
    ".env.example",
    "src/main/resources/application.properties",
    "setup.ini",
    "netlify.toml",
    ".npmrc",
    "C:\\work\\app\\.env",
  ]) {
    assert.ok(isConfigFile(file), file);
  }
  for (const file of ["package-lock.json", "web/npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", ".envrc", "a.ts", "README.md", "a.jsonc"]) {
    assert.ok(!isConfigFile(file), file);
  }
});

test("a secret-named key with a hard-coded value is reported in each config format, without showing the value", () => {
  const cases = [
    ["src/assets/config.json", `{\n  "api": { "apiKey": "${HEX_KEY}", "url": "https://api.example.com" }\n}`, "apiKey"],
    ["src/assets/config.json", `{"name":"app","client_secret":"${HEX_KEY}"}`, "client_secret"],
    ["deploy/values.yaml", `db:\n  host: db.internal\n  password: ${PASSWORD}  # rotate yearly`, "password"],
    ["deploy/values.yml", `"api-key": '${HEX_KEY}'`, "api-key"],
    ["k8s/secret.yaml", `stringData:\n  - DB_PASSWORD: "${PASSWORD}"`, "DB_PASSWORD"],
    ["docker-compose.yml", `services:\n  db:\n    environment:\n      - POSTGRES_PASSWORD=${HEX_KEY}`, "POSTGRES_PASSWORD"],
    [".env", `NODE_ENV=production\nAPI_KEY=${HEX_KEY}`, "API_KEY"],
    [".env.local", `export JWT_SECRET="${HEX_KEY}" # local only`, "JWT_SECRET"],
    [".env.production", `DB_PASSWORD='${PASSWORD}'`, "DB_PASSWORD"],
    ["src/main/resources/application.properties", `spring.datasource.password=${PASSWORD}`, "spring.datasource.password"],
    ["src/main/resources/application.properties", `mail.secret: ${HEX_KEY}`, "mail.secret"],
    ["setup.ini", `[database]\npassword = ${PASSWORD} ; prod`, "password"],
    ["netlify.toml", `[context.production]\ndatabase.password = "${PASSWORD}"`, "database.password"],
    ["netlify.toml", `"api_key" = '${HEX_KEY}'`, "api_key"],
    [".npmrc", `registry=https://registry.npmjs.org/\n//npm.pkg.github.com/:_authToken=${HEX_KEY}`, "//npm.pkg.github.com/:_authToken"],
    [".npmrc", `_auth=${Buffer.from(`deploy-user:${PASSWORD}`).toString("base64")}`, "_auth"],
  ];
  for (const [file, after, name] of cases) {
    const v = check(after, file);
    assert.equal(v.length, 1, `${file}: ${after}\n${v.join("\n")}`);
    assert.ok(v[0].startsWith(`\`${name}\` set to a hard-coded value (`), v[0]);
    assert.ok(v[0].includes(file.includes(".env") ? ENV_ADVICE : CONFIG_ADVICE), v[0]);
    assert.ok(!v[0].includes(PASSWORD) && !v[0].includes(HEX_KEY), `the message shows the secret: ${v[0]}`);
  }
});

test("known-format secrets are reported anywhere in a config file, comments included", () => {
  const cases = [
    ["src/assets/config.json", `{ "awsKey": "${AWS_KEY}" }`, "AWS access key id (`AKIA…`)"],
    ["deploy/app.yml", `# old key: ${AWS_KEY}\nregion: eu-west-1`, "AWS access key id (`AKIA…`)"],
    [".env", `GH=${GITHUB_TOKEN}`, "GitHub token (`ghp_…`)"],
    ["settings.ini", `[slack]\nhook = ${SLACK_TOKEN}`, "Slack token (`xoxb-…`)"],
    ["pay.toml", `stripe = "${STRIPE_KEY}"`, "Stripe live secret key (`sk_live_…`)"],
    [".npmrc", `//registry.npmjs.org/:_authToken=${NPM_TOKEN}`, "npm access token (`npm_…`)"],
    ["app.properties", `auth.header=${SIGNED_JWT}`, "JSON Web Token (`eyJ…`)"],
  ];
  for (const [file, after, what] of cases) {
    const v = check(after, file);
    assert.equal(v.length, 1, `${file}: ${v.join("\n")}`);
    assert.ok(v[0].startsWith(what), v[0]);
    for (const secret of [AWS_KEY, GITHUB_TOKEN, SLACK_TOKEN, STRIPE_KEY, NPM_TOKEN, SIGNED_JWT]) {
      assert.ok(!v[0].includes(secret.slice(4, 14)), `the message shows the secret: ${v[0]}`);
    }
  }
  assert.equal(check(`const token = '${NPM_TOKEN}';`).length, 1, "npm tokens are a known format in code too");
  assert.deepEqual(check(`const token = '${join("npm", "_", "x".repeat(36))}';`), [], "a run of one character");
});

test("code rules don't apply to config files", () => {
  const after =
    '{\n  "scripts": { "start": "node -e \\"eval(process.argv[1])\\"" },\n' +
    '  "snippet": "el.innerHTML = html; document.write(x); sanitizer.bypassSecurityTrustHtml(v)"\n}';
  assert.deepEqual(check(after, "package.json"), []);
  assert.deepEqual(check("run: setTimeout('x()', 1)\nhtml: el.innerHTML = html", "ci.yml"), []);
});

test("placeholders, environment lookups, public keys and other shapes in config files aren't secrets", () => {
  const firebase = join("AIza", "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q");
  const stripePublic = join("pk", "_live_", "51HxQ2rLkd8sZp0aB3cD4eF5g");
  const cases = [
    ["src/assets/config.json", `{ "firebase": { "apiKey": "${firebase}" }, "stripeApiKey": "${stripePublic}" }`],
    ["src/assets/config.json", '{ "apiKey": "", "password": "short", "clientSecret": "<your-client-secret>" }'],
    ["src/assets/config.json", '{ "apiKey": "${API_KEY}", "dbPassword": "__DB_PASSWORD__", "secret": "#{AppSecret}#" }'],
    ["src/assets/config.json", `{ "passwordPolicy": "${HEX_KEY}", "apiKeyHeader": "X-Custom-Api-Key-Header" }`],
    ["src/assets/config.json", '{ "password": "Enter your password to continue", "secret": "https://vault.internal/v1/kv/app" }'],
    [".github/workflows/ci.yml", "env:\n  NPM_TOKEN: ${{ secrets.NPM_TOKEN }}\n  API_KEY: ${{ secrets.API_KEY }}"],
    ["charts/app/templates/secret.yaml", "data:\n  password: {{ .Values.db.password | b64enc }}\n  apiKey: !vault |\n    $ANSIBLE_VAULT;1.1;AES256"],
    ["deploy/app.yml", "db:\n  password: $DB_PASSWORD_FROM_ENVIRONMENT\n  secret: '${DB_SECRET:-}'\n  passwordFile: /run/secrets/db_password"],
    [".env", "API_KEY=\nDB_PASSWORD=${DB_PASSWORD_FROM_VAULT}\nSECRET=changeme-changeme-changeme\n# API_KEY is set by the pipeline"],
    [".env.production", "CLIENT_SECRET=xxxxxxxxxxxxxxxxxxxxxxxx\nPRIVATE_KEY=./keys/private-key.pem"],
    ["app.properties", "spring.datasource.password=${DB_PASSWORD}\nmessages.password=LOGIN.FORM.PASSWORD_LABEL"],
    ["settings.ini", `[auth]\npassword = %(DATABASE_PASSWORD)s\n; password = ${HEX_KEY}`],
    ["netlify.toml", `api_key = "{{ env.API_KEY }}"\n# api_key = "${HEX_KEY}"\nport = 5432`],
    [".npmrc", "//registry.npmjs.org/:_authToken=${NPM_TOKEN}\nalways-auth=true"],
  ];
  for (const [file, after] of cases) {
    assert.deepEqual(check(after, file), [], `${file}: ${after}`);
  }
});

test(".env templates list sample values: only known-format secrets are reported there", () => {
  for (const file of [".env.example", ".env.sample", ".env.template", "apps/api/.env.defaults"]) {
    assert.deepEqual(check(`API_KEY=${HEX_KEY}\nDB_PASSWORD=${PASSWORD}\nAUTH=${SIGNED_JWT}`, file), [], file);
    assert.equal(check(`AWS_ACCESS_KEY_ID=${AWS_KEY}`, file).length, 1, `${file}: a real key format is still a leak`);
  }
  assert.equal(check(`API_KEY=${HEX_KEY}`, ".env.example.local").length, 1, "not a template name");
  assert.equal(check(`API_KEY=${HEX_KEY}`, ".env.test").length, 1, "the test environment's own file is checked");
});

test("config test data under test, spec or fixture paths may use made-up credentials and tokens", () => {
  const made = `{ "password": "${PASSWORD}", "token": "${SIGNED_JWT}" }\npassword: ${PASSWORD}\npassword=${PASSWORD}`;
  for (const file of [
    "cypress/fixtures/users.json",
    "src/test/resources/application.properties",
    "tests/config.yml",
    "src/app/__fixtures__/auth.json",
    "e2e/spec/settings.ini",
    "src/app/users.fixture.json",
    "src/app/api.spec.json",
  ]) {
    assert.deepEqual(check(made, file), [], file);
    assert.equal(check(`{ "awsKey": "${AWS_KEY}" }`, file).length, 1, `${file}: known formats still count`);
  }
  assert.equal(check(`password: ${PASSWORD}`, "src/attestation/config.yml").length, 1, "a folder that only contains the word");
});

test("translation files are display text: only known-format secrets are reported there", () => {
  const labels = '{ "CONFIRM_PASSWORD": "Passwortbestaetigung", "LOGIN": { "PASSWORD": "Kennworteingabefeld" } }';
  assert.deepEqual(check(labels, "src/assets/i18n/de.json"), []);
  assert.deepEqual(check(labels, "public/locales/de/common.json"), []);
  assert.equal(check(labels, "src/assets/config.json").length, 2, "the same keys outside a translation folder");
  assert.equal(check(`{ "note": "${AWS_KEY}" }`, "src/assets/i18n/en.json").length, 1);
});

test("lock files are never scanned", () => {
  const after = `"node_modules/x": { "integrity": "sha512-${"A1b2".repeat(22)}==", "password": "${PASSWORD}", "key": "${AWS_KEY}" }`;
  for (const file of ["package-lock.json", "apps/web/package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"]) {
    assert.deepEqual(check(after, file), [], file);
  }
});

test("in config files only what the change adds is reported, and Windows paths work", () => {
  const before = `{\n  "apiKey": "${HEX_KEY}",\n  "aws": "${AWS_KEY}"\n}`;
  assert.deepEqual(check(`{\n  "apiKey": "${HEX_KEY}",\n  "aws": "${AWS_KEY}",\n  "debug": true\n}`, "config.json", before), [], "kept");
  const rotated = check(`{\n  "apiKey": "${HEX_KEY.replace("a8", "b9")}",\n  "aws": "${AWS_KEY}"\n}`, "config.json", before);
  assert.equal(rotated.length, 1);
  assert.ok(rotated[0].startsWith("`apiKey` set to a hard-coded value"));
  assert.equal(check(`API_KEY=${HEX_KEY}`, "C:\\work\\app\\.env").length, 1);
  assert.deepEqual(check(`password: ${PASSWORD}`, "C:\\work\\app\\cypress\\fixtures\\user.yml"), []);
});

test("big config files are read in linear time", () => {
  const value = (i) => `value-${i}-${HEX_KEY}`;
  const json = `{\n${Array.from({ length: 60000 }, (_, i) => `  "key${i}": "${value(i)}",`).join("\n")}\n  "apiKey": "${HEX_KEY}"\n}`;
  const yaml = Array.from({ length: 60000 }, (_, i) => `key${i}: ${value(i)} # note`).join("\n");
  const env = Array.from({ length: 60000 }, (_, i) => `KEY_${i}=${value(i)}`).join("\n");
  const longLines = [
    ["a.json", '"'.repeat(200000)],
    ["a.json", `"${"a".repeat(200000)}`],
    ["a.json", `"${"\\".repeat(200000)}`],
    ["a.yml", "a".repeat(200000)],
    ["a.yml", `- ${"a".repeat(200000)}`],
    [".env", "A".repeat(200000)],
    ["a.properties", `${" ".repeat(200000)}x`],
    ["a.ini", `${" ".repeat(200000)}x`],
    ["a.toml", `k = "${"\\".repeat(200001)}`],
  ];
  const started = Date.now();
  assert.equal(check(json, "big.json").length, 1);
  assert.deepEqual(check(yaml, "big.yml"), []);
  assert.deepEqual(check(env, ".env"), []);
  for (const [file, after] of longLines) assert.deepEqual(check(after, file), [], file);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});
