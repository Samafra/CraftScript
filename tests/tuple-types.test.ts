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
function execute(source: string) {
  const ast = parse(source); const checker = new TypeChecker(); checker.check(ast);
  return spawnSync(process.execPath, ['--input-type=module', '-e', new Emitter(checker.nodeTypes).emit(ast)], {
    encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' },
  });
}

it('G.4: sintaxis de tuplas, composición con alias/uniones/arreglos, formato y contexto', () => {
  const source = `
    export type Pair = [number, string,];
    export type Nested = [Pair, true | null, number[]];
    export type List = Pair[];
    export type Empty = [];
    export type Single = [1];
    export type Combined = Pair & Pair;
    let pair: Pair = [1, "a"];
    let nested: Nested = [pair, true, [1, 2]];
    let list: List = [[1, "a"], [2, "b"]];
    let empty: Empty = [];
    let one: Single = [1];
    let n: Pair | null = [1, "a"];
    if (n != null) { print(n[0]); }
    let byLength: [number] | [number, string] = [2, "b"];
    let arr = [1, 2]; arr.push(3);
  `;
  const ast = parse(source);
  const first = ast.body[0];
  assert.ok(first.kind === 'Export' && first.declaration.kind === 'TypeAlias');
  assert.equal(first.declaration.target.kind, 'TupleType');
  const exports = check(source);
  for (const [name, expected] of [['Pair', '[number, string]'], ['Nested', '[[number, string], true | null, number[]]'], ['List', '[number, string][]'], ['Empty', '[]'], ['Single', '[1]'], ['Combined', '[number, string]']]) {
    assert.equal(typeToString(exports.get(name)!.type), expected);
  }
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  assert.doesNotThrow(() => check(formatted));
  for (const source of ['type T = [number,;', 'type T = [, number];', 'type T = [number, ...string[]];', 'type T = [number?];']) {
    assert.throws(() => parse(source), (err: unknown) => err instanceof CraftError && (err.phase === 'Parser' || err.phase === 'Lexer'));
  }
});

it('G.4: acceso preciso, escrituras, resto, copias, spread e iteración en JavaScript', () => {
  const run = execute(`
    type Pair = [number, string];
    fn make(n: number): Pair { return [n, "a"]; }
    fn readAt(x: Pair, i: number): number | string { return x[i]; }
    let x = make(1);
    x[0]++; x[1] += "b";
    let y: Pair = x; y[0] += 2;
    let exact: 2 = x.length;
    let [n, ...rest] = x;
    let tail: [string] = rest; tail[0] = "copy";
    let [a, b, ...empty] = x; let zero: [] = empty;
    let joined: [number, string, true] = [...x, true];
    let nestedSpread: [number, string, boolean] = [...[1, "c"], false];
    let copy: (number | string)[] = [...x]; copy.push(5);
    print(x[0]); print(x[(1)]); print(tail[0]); print(zero.length);
    print(joined[2]); print(nestedSpread[1]); print(copy.length);
    print(readAt(x, 1));
    let both: [number, number] = [4, 5]; let i: number = 1; both[i]++;
    print(both[1]);
    let same: [number, string, number] = [1, "x", 2]; let finite: 0 | 2 = 2; same[finite] += 3;
    print(same[2]);
    let total = 0;
    for (const value in x) { if (value == 4) { total += 1; } }
    print(total);
  `);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), '4\nab\ncopy\n0\ntrue\nc\n3\nab\n6\n5\n1');
});

it('G.4: uniones de tuplas, selección contextual y operaciones válidas en todas las alternativas', () => {
  const source = `
    type Result = ["ok", number] | ["error", string];
    fn result(ok: boolean): Result {
      if (ok) { return ["ok", 4]; }
      return ["error", "missing"];
    }
    let r: Result = result(false);
    let tag: "ok" | "error" = r[0];
    let [kind, ...payload] = r;
    let copied: (string|number)[] = [...r];
    let joined: [string, string|number] = [...r];
    let other: [number, string] | [number, boolean] = [2, true];
    other[0] = 8;
    let sized: [number] | [number, string] = [1, "x"];
    let l: 1 | 2 = sized.length;
    let [start, ...suffix] = sized;
    print(tag); print(payload[0]); print(copied.join(":"));
    print(joined[1]); print(other[0]); print(l); print(suffix.length);
    let mapped: string[] = r.map((v) => \`\${v}\`); print(mapped.join("/"));
  `;
  const run = execute(source);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'error\nmissing\nerror:missing\nmissing\n8\n2\n1\nerror/missing');
  for (const [source, regex] of [
    ['let x: ["ok", number] | ["error", string] = ["ok", "wrong"];', /Ninguna alternativa/],
    ['let x: ["ok", number] | ["error", string] = ["ok", 1]; x[0] = "error";', /heterogénea/],
    ['let x: [number] | [number,string] = [1]; print(x[1]);', /fuera de rango/],
    ['let x: [number] | [number,string] = [1]; let [a,b] = x;', /fuera de rango/],
    ['let x: [number] | [number,string] = [1]; let y: [number,string] = [...x];', /longitud conocida/],
    ['let x: [number] | [number,string] = [1]; x.push(2);', /longitud fija/],
  ] as const) invalid(source, regex);
});

it('G.4: rechaza cambios de forma, alias de arrays, índices estáticos inválidos y escrituras ambiguas', () => {
  for (const [source, regex] of [
    ['let x: [number, string] = [1];', /Longitud incompatible/],
    ['let x: [number] = [1, 2];', /Longitud incompatible/],
    ['let x: [number, string] = ["a", 1];', /Elemento 1.*incompatible/],
    ['type Bad = [void];', /void/],
    ['let x: [] = [1];', /Longitud incompatible/],
    ['let x = [1, "a"];', /Todos los elementos/],
    ['let x: [number, number] = [1,2]; let y: number[] = x;', /asignar/],
    ['let x: number[] = [1,2]; let y: [number, number] = x;', /asignar/],
    ['let x: [1] = [1]; let y: [number] = x;', /asignar/],
    ['let x: [number, string] = [1,"a"]; let y: [string,number] = x;', /asignar/],
    ['let x: [number] = [1]; x[0] = "a";', /asignar/],
    ['let x: [number] = [1]; print(x[-1]);', /fuera de rango/],
    ['let x: [number] = [1]; print(x[1]);', /fuera de rango/],
    ['let x: [number] = [1]; print(x[0.5]);', /fuera de rango/],
    ['let x: [number] = [1]; print(x[x.length]);', /fuera de rango/],
    ['let x: [number] = [1]; let n: 0 | 1 = 0; print(x[n]);', /fuera de rango/],
    ['let x: [] = []; let n = 0; print(x[n]);', /tupla vacía/],
    ['let x: [number,string] = [1,"a"]; let i = 0; x[i] = 2;', /heterogénea/],
    ['let x: [number,string] = [1,"a"]; let i: 0 | 1 = 0; x[i]++;', /heterogénea/],
    ['let x: [number] = [1]; x.push(2);', /longitud fija/],
    ['let x: [number] = [1]; x.pop();', /longitud fija/],
    ['let x: [number] = [1]; x.length = 2;', /solo lectura/],
    ['let x: [number] = [1]; let [a,b] = x;', /fuera de rango/],
    ['let arr: number[] = [1]; let x: [number] = [...arr];', /longitud conocida/],
    ['let x: [number] = [1]; let y: [number, number] = [...x];', /Longitud incompatible/],
    ['let x: [number,string] = [1,"a"]; fn f(v: number): number { return v; } x.map(f);', /callback/],
  ] as const) invalid(source, regex);
  const failed = execute('let x: [number,string] = [1,"a"]; let i = 2; print(x[i]);');
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /RangeError.*fuera de rango/);
});

it('G.4: genéricos, literales contextuales, funciones flecha, interfaces, promesas y métodos seguros', () => {
  const source = `
    type Pair<A,B> = [A,B];
    fn first<A,B>(value: Pair<A,B>): A { return value[0]; }
    fn direct<A,B>(a: A, b: B): Pair<A,B> { return [a,b]; }
    fn nested<T>(p: [[T], string]): T { return p[0][0]; }
    fn code(): ["ok", 200] { return ["ok", 200]; }
    async fn future(): Promise<Pair<number,string>> { return [5, "x"]; }
    struct Box<T> { value: [T,string]; }
    interface View { value: [number,string]; }
    let directValue: number = first([1, "x"]);
    let nestedValue: number = nested([[2], "s"]);
    let literal: "ok" = first<"ok",200>(["ok",200]);
    let tuple = direct(3, "b");
    let fnValue: () => [number, string] = () => [4, "c"];
    let box = Box { value: [5, "d"] };
    let view: View = box;
    let result: (number|string)[] = tuple.slice(0);
    let filtered: (number|string)[] = tuple.filter((v) => v == 3);
    let found: number|string|null = tuple.find((v) => v == "b");
    let mapped: string[] = tuple.map((v) => \`\${v}\`);
    let present: boolean = tuple.includes("b");
    print(directValue + nestedValue + fnValue()[0] + view.value[0]);
    print(code()[0]); print(result.join(",")); print(filtered[0]); print(found == "b"); print(mapped.join("-")); print(present);
    let empty: [] = []; print(empty.slice(0).length); print(empty.includes(1));
  `;
  const run = execute(source);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), '12\nok\n3,b\n3\ntrue\n3-b\ntrue\n0\nfalse');
  invalid('fn f<T>(x: [T,T]): T { return x[0]; } let n = f([1,"a"]);', /incompatible/);
  invalid('fn nothing(): void {} fn wrap<T>(x:T): [T] { return [x]; } let value = wrap(nothing());', /void/);
  invalid('interface A { value: [number,string]; } struct B { value: [1,string]; } let a: A = B { value: [1,"a"] };', /asignar/);
});

it('G.4: import/export, hover, tipos de bindings desestructurados y completado sin métodos de tamaño variable', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-tuple-'));
  try {
    const lib = join(root, 'types.csc'); const entry = join(root, 'main.csc');
    writeFileSync(lib, 'export type Pair<A,B> = [A,B];\nexport fn pair(): Pair<number,string> { return [2,"a"]; }');
    const source = 'import { Pair, pair } from "./types";\nlet value: Pair<number,string> = pair();\nlet [count, ...tail] = value;\nprint(value.length);\nprint(tail.length);\nprint(count);';
    writeFileSync(entry, source);
    const project = compileProject(entry);
    const mod = project.modules.get(entry)!;
    assert.match(mod.jsCode, /import \{ pair \} from "\.\/types\.js"/);
    assert.doesNotMatch(project.modules.get(lib)!.jsCode, /\btype Pair\b/);
    const analyzer = new SemanticAnalyzer(project.modules);
    assert.match(analyzer.getHover(entry, 2, 5)?.contents ?? '', /value: \[number, string\]/);
    assert.match(analyzer.getHover(entry, 3, 6)?.contents ?? '', /count: number/);
    assert.match(analyzer.getHover(entry, 3, 16)?.contents ?? '', /tail: \[string\]/);
    const completions = analyzer.getCompletions(entry, 4, 13, source);
    assert.equal(completions.find(item => item.label === 'length')?.detail, '2');
    assert.ok(completions.some(item => item.label === 'map'));
    assert.ok(!completions.some(item => item.label === 'push' || item.label === 'pop'));
    assert.equal(analyzer.getCompletions(entry, 5, 12, source).find(item => item.label === 'length')?.detail, '1');
    writeFileSync(entry, 'import { Pair, pair } from "./types"; let x: Pair<number,string> = pair(); x[1] = 2;');
    assert.throws(() => compileProject(entry), /asignar/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
