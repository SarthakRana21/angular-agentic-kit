// Tests for plugins/angular-kit/lib/angular-rules.mjs. Run: node --test tests/
import assert from "node:assert/strict";
import { test } from "node:test";
import { angularMajor, angularRuleViolations } from "../plugins/angular-kit/lib/angular-rules.mjs";

const check = (args) => angularRuleViolations({ angularVersion: "20.1.0", ...args });
const has = (list, text) => list.some((v) => v.includes(text));

// ---------- interfaces in component files ----------

test("an interface added to a *.component.ts file is reported with the models folder", () => {
  const v = check({ file: "src/app/user/user.component.ts", after: "export interface User {\n  id: number;\n}\n" });
  assert.deepEqual(v, ["interface `User` in a component file: move it to src/app/models and import it"]);
});

test("a non-exported interface is reported too, and modelsDir is used", () => {
  const v = check({ file: "a.component.ts", after: "interface Row { id: string }", modelsDir: "src/models/" });
  assert.deepEqual(v, ["interface `Row` in a component file: move it to src/models and import it"]);
});

test("a .ts file is a component when fileText or after has @Component(", () => {
  const after = "interface Item { id: number }";
  const fileText = `import { Component } from '@angular/core';\n@Component ({ selector: 'x' })\nexport class X {}\n${after}`;
  assert.equal(check({ file: "src/app/x.ts", after, fileText }).length, 1);
  assert.equal(check({ file: "src/app/x.ts", after: `@Component({})\nclass X {}\n${after}` }).length, 1);
});

test("interfaces in non-component files are fine", () => {
  assert.deepEqual(check({ file: "src/app/models/user.ts", after: "export interface User { id: number }" }), []);
  assert.deepEqual(check({ file: "src/app/user.service.ts", after: "interface Page { n: number }", fileText: "@Injectable()" }), []);
});

test("a spec file is a component only by the same test", () => {
  assert.deepEqual(check({ file: "a.component.spec.ts", after: "interface Fixture { a: number }" }), []);
  assert.equal(check({ file: "a.component.spec.ts", after: "interface Fixture { a: number }", fileText: "@Component({})" }).length, 1);
});

test("an existing interface kept by the edit isn't reported, a renamed one is", () => {
  const before = "export interface User { id: number }";
  assert.deepEqual(check({ file: "a.component.ts", before, after: "export interface User { id: number; name: string }" }), []);
  assert.deepEqual(check({ file: "a.component.ts", before, after: "" }), []);
  const v = check({ file: "a.component.ts", before, after: "export interface Person { id: number }" });
  assert.equal(v.length, 1);
  assert.ok(has(v, "`Person`"));
});

test("an interface in a comment isn't reported", () => {
  assert.deepEqual(check({ file: "a.component.ts", after: "// interface Old {}\n/*\ninterface Older {}\n*/" }), []);
});

// ---------- any ----------

test("`any` annotations, casts and type arguments are reported in .ts, .mts and .cts", () => {
  for (const file of ["a.ts", "a.mts", "a.cts"]) {
    assert.equal(check({ file, after: "let x: any = 1;" }).length, 1, file);
  }
  const cases = [
    "let rows: any[] = [];",
    "function f(x: any) {}",
    "function f(x?: any) {}",
    "const y = z as any;",
    "const y = z as any[];",
    "async load(): Promise<any> {}",
    "const m = new Map<string, any>();",
    "let u: string | any;",
    "type F = () => any;",
    "const y = <any>z;",
  ];
  for (const after of cases) {
    const v = check({ file: "a.service.ts", after });
    assert.equal(v.length, 1, after);
    assert.ok(has(v, "use a proper type"), after);
    assert.ok(has(v, "response object's shape"), after);
  }
});

test("words that start with `any` and `any` in comments or strings aren't reported", () => {
  const cases = [
    "let x: anything;",
    "let x: anyValue = 1;",
    "const y = z as anyType;",
    "const y = z as AnyThing;",
    "// note: any value works",
    "/* returns: any row */",
    "const msg = 'pick: any';",
    'const msg = "a, any, b";',
    "const tpl = `label: any`;",
    "const ok = items.some((i) => i.any);",
  ];
  for (const after of cases) assert.deepEqual(check({ file: "a.ts", after }), [], after);
});

test("`.d.ts` files are exempt", () => {
  assert.deepEqual(check({ file: "src/types/global.d.ts", after: "declare const x: any;" }), []);
  assert.deepEqual(check({ file: "a.component.d.ts", after: "interface X {}" }), []);
});

test("existing `any` kept by the edit isn't reported; removing it is fine; a second one is", () => {
  const before = "let x: any = 1;";
  assert.deepEqual(check({ file: "a.ts", before, after: "let x: any = 2;" }), []);
  assert.deepEqual(check({ file: "a.ts", before, after: "let x: number = 2;" }), []);
  const v = check({ file: "a.ts", before, after: "let x: any = 2;\nlet y: any = 3;" });
  assert.equal(v.length, 1);
});

test("the same violation added several times is one line with the count", () => {
  const v = check({ file: "a.ts", after: "let x: any;\nlet y: any;\nlet z: any;" });
  assert.equal(v.length, 1);
  assert.ok(v[0].endsWith("(added 3 times)"));
});

// ---------- structural directives ----------

const TEMPLATE = `<div *ngIf="ok"></div>
<li *ngFor="let i of items"></li>
<div [ngSwitch]="k"><p *ngSwitchCase="1"></p><p *ngSwitchDefault></p></div>`;

test("structural directives are reported in .html from Angular 17", () => {
  const v = angularRuleViolations({ file: "a.component.html", after: TEMPLATE, angularVersion: "17.0.0" });
  assert.equal(v.length, 5);
  for (const d of ["*ngIf", "*ngFor", "[ngSwitch]", "*ngSwitchCase", "*ngSwitchDefault"]) {
    assert.ok(v.includes(`\`${d}\` found: Use @if, @for, and @switch control flow instead.`), d);
  }
});

test("structural directives in inline templates of .ts files are reported", () => {
  const after = "@Component({ template: `<p *ngIf=\"x\"></p>` })\nexport class A {}";
  const v = angularRuleViolations({ file: "a.component.ts", after, angularVersion: "18.2.0" });
  assert.deepEqual(v, ["`*ngIf` found: Use @if, @for, and @switch control flow instead."]);
});

test("directives in comments, and look-alike names, aren't reported", () => {
  const after = '<!-- was *ngIf -->\n<p ngIfx="1"></p>\n@if (ok) { <p></p> }';
  assert.deepEqual(angularRuleViolations({ file: "a.html", after, angularVersion: "19.0.0" }), []);
  assert.deepEqual(angularRuleViolations({ file: "a.ts", after: "// replaced *ngFor with @for", angularVersion: "19.0.0" }), []);
});

test("existing directives kept by the edit aren't reported; removing one is fine", () => {
  const before = '<div *ngIf="a"><span>old</span></div>';
  const args = { file: "a.html", angularVersion: "19.0.0" };
  assert.deepEqual(angularRuleViolations({ ...args, before, after: '<div *ngIf="a"><span>new</span></div>' }), []);
  assert.deepEqual(angularRuleViolations({ ...args, before, after: "@if (a) { <span>new</span> }" }), []);
  assert.equal(angularRuleViolations({ ...args, before, after: `${before}<p *ngIf="b"></p>` }).length, 1);
});

// ---------- Angular 20 style ----------

test("ngClass and ngStyle bindings and imports are reported from Angular 20", () => {
  const html = '<p [ngClass]="c"></p><p [ngStyle]="s"></p><p ngClass="a b"></p><p ngStyle = "x"></p>';
  const v = check({ file: "a.html", after: html });
  assert.equal(v.length, 4);
  assert.ok(v.every((s) => s.includes("[class.x]") && s.includes("[style.x]")));
  const ts = "import { NgClass, NgStyle } from '@angular/common';\n@Component({ imports: [NgClass] })\nclass A {}";
  const t = check({ file: "a.component.ts", after: ts });
  assert.deepEqual(t.sort(), [
    "`NgClass` found: use `[class.x]` / `[style.x]` bindings instead of ngClass / ngStyle (added 2 times)",
    "`NgStyle` found: use `[class.x]` / `[style.x]` bindings instead of ngClass / ngStyle",
  ]);
});

test("@Input and @Output decorators are reported in .ts from Angular 20", () => {
  const after = "@Input() name = '';\n@Input ({ required: true }) id!: string;\n@Output() changed = new EventEmitter<string>();";
  const v = check({ file: "a.component.ts", after });
  assert.deepEqual(v.sort(), [
    "`@Input()` decorator: use input() / output() (and model() for two-way binding) instead (added 2 times)",
    "`@Output()` decorator: use input() / output() (and model() for two-way binding) instead",
  ]);
  assert.deepEqual(check({ file: "a.component.ts", after: "name = input('');\nchanged = output<string>();" }), []);
});

test("TestBed.flushEffects is reported in .ts from Angular 20", () => {
  const v = check({ file: "a.component.spec.ts", after: "TestBed.flushEffects();" });
  assert.deepEqual(v, ["`TestBed.flushEffects()`: use `TestBed.tick()` instead"]);
  assert.deepEqual(check({ file: "a.component.spec.ts", after: "TestBed.tick();" }), []);
});

test("existing @Input kept by the edit isn't reported", () => {
  const before = "@Input() name = '';";
  assert.deepEqual(check({ file: "a.component.ts", before, after: "@Input() name = 'x';" }), []);
});

// ---------- version gating ----------

const MIXED_TS = "@Component({ template: `<p *ngIf=\"x\" [ngClass]=\"c\"></p>` })\nclass A {\n  @Input() a = '';\n  b: any;\n}\ninterface Row { id: number }";

const kinds = (v) => ({
  directive: has(v, "control flow"),
  angular20: has(v, "input() / output()") || has(v, "[class.x]"),
  any: has(v, "proper type"),
  iface: has(v, "interface `Row`"),
});

test("Angular 16 skips directives and the Angular 20 style", () => {
  assert.deepEqual(kinds(angularRuleViolations({ file: "a.component.ts", after: MIXED_TS, angularVersion: "16.2.0" })), {
    directive: false,
    angular20: false,
    any: true,
    iface: true,
  });
});

test("Angular 19 reports directives but allows @Input and ngClass", () => {
  assert.deepEqual(kinds(angularRuleViolations({ file: "a.component.ts", after: MIXED_TS, angularVersion: "19.2.14" })), {
    directive: true,
    angular20: false,
    any: true,
    iface: true,
  });
});

test("Angular 20 and later report everything", () => {
  for (const angularVersion of ["20.0.0", "^21.1.0", "22.3.0"]) {
    assert.deepEqual(kinds(angularRuleViolations({ file: "a.component.ts", after: MIXED_TS, angularVersion })), {
      directive: true,
      angular20: true,
      any: true,
      iface: true,
    });
  }
});

test("an unknown version skips both version-gated rules but checks interfaces and any", () => {
  assert.deepEqual(kinds(angularRuleViolations({ file: "a.component.ts", after: MIXED_TS })), {
    directive: false,
    angular20: false,
    any: true,
    iface: true,
  });
});

test("angularMajor reads plain and ranged versions", () => {
  assert.equal(angularMajor("22.3.0"), 22);
  assert.equal(angularMajor("^20.1.0"), 20);
  assert.equal(angularMajor("~17"), 17);
  assert.equal(angularMajor(null), null);
  assert.equal(angularMajor("latest"), null);
});

// ---------- other files ----------

test("other file types return no violations", () => {
  for (const file of ["a.scss", "a.js", "README.md", "a.json", "a.tsx"]) {
    assert.deepEqual(check({ file, after: '<p *ngIf="x"></p> let x: any; interface A {}' }), [], file);
  }
});
