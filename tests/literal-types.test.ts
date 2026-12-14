import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { Parser } from '../src/parser/parser.js';
import { TypeChecker } from '../src/checker/checker.js';
import { typeToString } from '../src/checker/types.js';
import { compileProject } from '../src/compiler.js';
import { SemanticAnalyzer } from '../src/checker/analyzer.js';
import { Emitter } from '../src/codegen/emitter.js';
import { formatCraftScript } from '../src/formatter/formatter.js';
import { CraftError } from '../src/utils/errors.js';

const parse = (source: string) => new Parser(new Lexer(source).tokenize()).parse();
const check = (source: string) => new TypeChecker().check(parse(source));
const invalid = (source: string, message: RegExp) => assert.throws(() => check(source),
  (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker' && message.test(err.message), source);

it('G.2: sintaxis, normalización, formato y ampliación al primitivo', () => {
  const source = String.raw`export type Label = "a\"b" | "a\"b" | "c";
    export type Code = -1.5 | 0 | 42;
    export type Flag = true | false;
    export type Wide = 1 | number | "a" | string;
    let n: Code = -1.5;
    let s: Label = "a\"b";
    let b: true = true;
    let x: number = n; let y: string = s; let z: boolean = b;
    let inferred = "a"; inferred = "b";
    const constant = 1; let broad: number = constant;`;
  const ast = parse(source);
  const first = ast.body[0];
  assert.ok(first.kind === 'Export' && first.declaration.kind === 'TypeAlias');
  assert.equal(first.declaration.target.kind, 'UnionType');
  const exports = check(source);
  assert.equal(typeToString(exports.get('Label')!.type), String.raw`"a\"b" | "c"`);
  assert.equal(typeToString(exports.get('Code')!.type), '-1.5 | 0 | 42');
  assert.equal(typeToString(exports.get('Flag')!.type), 'boolean');
  assert.equal(typeToString(exports.get('Wide')!.type), 'number | string');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  assert.doesNotThrow(() => check(formatted));
  for (const bad of ['type A = -true;', 'type A = 1 + 2;', 'type A = ' + '9'.repeat(310) + ';']) {
    assert.throws(() => parse(bad), (err: unknown) => err instanceof CraftError && err.phase === 'Parser');
  }
});

it('G.2: contexto literal en parámetros, retornos, genéricos, arrays, structs y operadores', () => {
  const source = `
    type State = "ready" | "done";
    type Code = 2 | -1;
    struct Job { state: State; }
    struct Box<T> { value: T; }
    fn identity<T>(x: T): T { return x; }
    fn choose<T>(x: T, fallback: T | "none"): T { return x; }
    fn ready(): State { return "ready"; }
    fn count(c: Code): number { return c * 3 + c; }
    fn label(s: State): string { return s.toUpperCase() + s.length; }
    fn active(b: true): boolean { return b && !false; }
    async fn wait(): Promise<"done"> { return "done"; }
    let state: State = ready(); state = "done";
    let job = Job { state: "ready" }; job.state = state;
    let codes: Code[] = [2, -1]; codes.push(2); codes[0] = -1;
    let box = Box<"ready"> { value: "ready" };
    let fnValue: () => "done" = () => "done";
    let exact: "ready" = identity<"ready">("ready");
    let n: number = choose(7, "none");
    n += codes[0];
    print(label(exact)); print(count(2)); print(active(true));
    print(\`\${box.value}:\${fnValue()}:\${n}\`);
  `;
  const ast = parse(source);
  const checker = new TypeChecker(); checker.check(ast);
  const js = new Emitter(checker.nodeTypes).emit(ast);
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', js], {
    encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'READY5\n8\ntrue\nready:done:6');
});

it('G.2: rechaza valores distintos, conversiones implícitas inseguras y mutaciones', () => {
  for (const source of [
    'let s: "a" = "b";', 'let n: -1 = 1;', 'let b: true = false;',
    'let s: string = "a"; let narrow: "a" = s;',
    'const n = 1; let narrow: 1 = n;', 'let n: 1 = 0 + 1;',
    'let b: boolean = true; let narrow: true = b;',
    'let x: 1 | 2 = 1; x = 3;', 'let x: 1 | 2 = 1; x++;',
    'let x: 1 | 2 = 1; x += 1;', 'let x: "a" = "a"; x += "a";',
    'let a: (1 | 2)[] = [1]; a.push(3);', 'let a: (1 | 2)[] = [1]; a[0] = 3;',
    'let a: 1[] = [1]; let wide: number[] = a;',
    'let a: number[] = [1]; let narrow: 1[] = a;',
    'fn f(x: "a"): void {} f("b");', 'fn f(): false { return true; }',
    'struct A { n: 1; } let a = A { n: 2 };',
    'interface Wide { n: number; } struct A { n: 1; } let w: Wide = A { n: 1 };',
    'interface Narrow { n: 1; } struct A { n: number; } let w: Narrow = A { n: 1 };',
    'fn id<T>(x: T): T { return x; } let x = id<"a">("b");',
  ]) invalid(source, /incompatible|asignar|requiere|aplicar/i);
});

it('G.2: match exhaustivo y narrowing exacto con asignación, llamadas y comodines', () => {
  assert.doesNotThrow(() => check(`
    type State = "a" | "b" | null;
    fn select(s: State): number {
      return match (s) { "a" => s.length, "b" => s.length, null => 0 };
    }
    fn numberCode(n: -1 | 42): number {
      return match (n) { -1 => n + 1, 42 => n + 2 };
    }
    fn fallback(s: State): "b" | null {
      return match (s) { "a" => null, _ => s };
    }
    fn flag(b: boolean): false {
      if (b == true) { return false; } return b;
    }
    fn narrow(s: State): "b" | null {
      if (s == "a") { return null; } return s;
    }
    fn both(s: State): string {
      if (s != null && s != "a") { let b: "b" = s; return b; }
      return "a";
    }
    fn restore(s: "a" | "b"): void {
      if (s == "a") { let a: "a" = s; s = "b"; print(s); }
    }
    fn booleanMatch(b: true | null): number {
      return match (b) { true => 1, null => 2 };
    }
  `));
  for (const [source, regex] of [
    ['let s: "a" | "b" = "a"; let v = match (s) { "a" => 1 };', /exhaustiva/],
    ['let s: 1 | 2 = 1; let v = match (s) { 3 => 1, _ => 0 };', /incompatible/],
    ['let s: "a" = "a"; let v = match (s) { "a" => 1, "a" => 2 };', /duplicado/],
    ['let s: string = "a"; let v = match (s) { "a" => 1 };', /exhaustiva/],
    ['let s: "a" | "b" = "a"; if (s == "a") { s = "b"; let a: "a" = s; }', /asignar/],
    ['let s: "a" | "b" = "a"; fn change(): void { s = "b"; } if (s == "a") { change(); let a: "a" = s; }', /asignar/],
  ] as const) invalid(source, regex);
});

it('G.2: export/import de literales sin bindings JS y tipos declarados visibles en LSP', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-literal-'));
  try {
    const lib = join(root, 'types.csc');
    const entry = join(root, 'main.csc');
    writeFileSync(lib, 'export type State = "ready" | "done";\nexport fn ready(): State { return "ready"; }');
    const source = 'import { State, ready } from "./types";\nlet state: State = "ready";\nlet other: State = ready();\nprint(state.toUpperCase());';
    writeFileSync(entry, source);
    const project = compileProject(entry);
    const mod = project.modules.get(entry)!;
    assert.match(mod.jsCode, /import \{ ready \} from "\.\/types\.js"/);
    assert.doesNotMatch(project.modules.get(lib)!.jsCode, /\btype State\b/);
    const analyzer = new SemanticAnalyzer(project.modules);
    assert.match(analyzer.getHover(entry, 2, 12)?.contents ?? '', /\(type\) State: "ready" \| "done"/);
    assert.match(analyzer.getHover(entry, 2, 5)?.contents ?? '', /state: "ready" \| "done"/);
    assert.ok(analyzer.getCompletions(entry, 4, 13, source).some(item => item.label === 'toUpperCase'));
    writeFileSync(entry, 'import { State } from "./types"; let s: State = "wrong";');
    assert.throws(() => compileProject(entry), /asignar/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
