import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { TokenType } from '../src/lexer/token.js';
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

const contracts = `
  interface Id { id: number; }
  interface Named { name: string; fn describe(): string; }
  interface Full { id: number; name: string; fn describe(): string; }
  type Entry = Id & Named;
  struct Item { id: number; name: string; fn describe(): string { return this.name; } }
  struct Other { id: number; name: string; fn describe(): string { return this.name; } }
  struct Partial { id: number; }
`;

it('G.3: lexer, precedencia, agrupación, formato y reducción de literales', () => {
  assert.deepEqual(new Lexer('& && | ||').tokenize().slice(0, 4).map(t => t.type),
    [TokenType.AMP, TokenType.AND, TokenType.PIPE, TokenType.OR]);
  const ast = parse('type A = X | Y & Z[]; type B = (X & Y)[];');
  const a = ast.body[0]; const b = ast.body[1];
  assert.ok(a.kind === 'TypeAlias' && a.target.kind === 'UnionType');
  const second = a.target.types[1];
  assert.ok(second.kind === 'IntersectionType' && second.types[1].kind === 'ArrayType');
  assert.ok(b.kind === 'TypeAlias' && b.target.kind === 'ArrayType' && b.target.elementType.kind === 'IntersectionType');
  const source = contracts + `
    export type C = (1 | 2 | "x") & number;
    export type D = string & "ok";
    export type E = true & boolean & true;
    export type F = (Id & Named)[];
    export type G = Id & Named & Id;
    export type H = (Id | Named) & Id;
    let c: C = 2; let d: D = "ok"; let e: E = true;
    fn pick(c: C): number { return match(c) { 1 => 1, 2 => 2 }; }
    let x = true && false; print(x);
  `;
  const exports = check(source);
  for (const [name, expected] of [['C','1 | 2'], ['D','"ok"'], ['E','true'], ['F','(Id & Named)[]'], ['G','Id & Named'], ['H','Id | Named & Id']]) {
    assert.equal(typeToString(exports.get(name)!.type), expected);
  }
  const formatted = formatCraftScript(source.replace('Id & Named & Id', 'Id&Named&Id'));
  assert.match(formatted, /Id & Named & Id/);
  assert.equal(formatCraftScript(formatted), formatted);
  assert.doesNotThrow(() => check(formatted));
  for (const source of ['let x = 1 & 2;', 'type T = number &;', 'type T = number && number;']) {
    assert.throws(() => parse(source), (err: unknown) => err instanceof CraftError && err.phase === 'Parser');
  }
});

it('G.3: contratos combinados, mutaciones, métodos, paso a interfaces y emisión JS', () => {
  const source = contracts + `
    fn label(v: Entry): string { v.id++; v.name += "!"; return v.describe(); }
    fn read(v: Id): number { return v.id; }
    fn project(v: Entry): Full { return v; }
    let item: Entry = Item { id: 1, name: "test" };
    item.id = 4;
    let parts: Entry[] = [item]; parts.push(Other { id: 2, name: "other" });
    let { id, name } = parts[0];
    print(id); print(name); print(label(item)); print(read(project(item)));
    let copied = Item { ...item }; print(copied.describe());
    let nominal: Item & Id = copied;
    let original: Item = nominal; print(original.id);
    let joined: (Id | Named) & Full = item;
    let full: Full = joined; print(full.name);
  `;
  const ast = parse(source);
  const checker = new TypeChecker(); checker.check(ast);
  const js = new Emitter(checker.nodeTypes).emit(ast);
  assert.doesNotMatch(js, /\btype Entry\b|\binterface Id\b/);
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', js], {
    encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), '4\ntest\ntest!\n5\ntest!\n5\ntest!');
});

it('G.3: rechaza contratos parciales, conflictos mutables, sobrecargas e intersecciones vacías', () => {
  for (const [source, regex] of [
    [contracts + 'let x: Entry = Partial { id: 1 };', /asignar/],
    [contracts + 'let x: Id = Item { id: 1, name: "x" }; let y: Entry = x;', /asignar/],
    [contracts + 'let x: Entry = Item { id: 1, name: "x" }; x.id = "bad";', /asignar/],
    [contracts + 'let x: Entry = Item { id: 1, name: "x" }; x.describe(1);', /esperaban/],
    [contracts + 'type Impossible = Item & Other;', /Intersección incompatible/],
    [contracts + 'type Impossible = Partial & Named;', /no satisface/],
    ['type Bad = number & string;', /Intersección incompatible/],
    ['type Bad = true & false;', /Intersección incompatible/],
    ['type Bad = void & number;', /void/],
    ['type Bad = number[] & string[];', /Intersección incompatible/],
    ['interface A { x: number; } interface B { x: 1; } type Bad = A & B;', /campo.*x/],
    ['type Bad = A & B; interface A { x: number; } interface B { x: string; }', /campo.*x/],
    ['interface A { fn read(): number; } interface B { fn read(): string; } type Bad = A & B;', /método.*read/],
    ['interface A { read: () => number; } interface B { fn read(): number; } type Bad = A & B;', /conflicto/],
    [contracts + 'let x: Entry[] = [Item { id: 1, name: "x" }]; let y: Id[] = x;', /asignar/],
    [contracts + 'let n: number & 1 = 2;', /asignar/],
    [contracts + 'let x = Entry { id: 1, name: "x" };', /constructor/],
  ] as const) invalid(source, regex);
});

it('G.3: alias genéricos, instanciación diferida, inferencia y campos recursivos', () => {
  assert.doesNotThrow(() => check(`
    type Both<A,B> = A & B;
    type View<T> = HasValue<T> & Id;
    type Restrict<T> = T & (number | string);
    type Scalar<T> = (T | 1) & number;
    interface Id { id: number; }
    interface HasValue<T> { value: T; }
    interface Tagged { tag: string; }
    type Recursive<T> = HasValue<T> & Tagged;
    struct Item<T> { value: T; id: number; }
    struct Node<T> { value: T; next: Node<T[]> | null; }
    interface Linked<T> { next: Both<Linked<T>, Tagged> | null; }
    type Link<T> = Both<Linked<T>, Tagged>;
    fn id<T>(v: T & Id): T { return v; }
    fn value<T>(v: View<T>): T { return v.value; }
    fn get<T>(v: Both<HasValue<T>, Id>): T { return v.value; }
    let a: View<number> = Item<number> { value: 5, id: 1 };
    let b: Both<Id, HasValue<number>> = a;
    let c: number = value(b); let d: number = get(a);
    let item: Item<number> = id(Item<number> { value: 3, id: 2 });
    let node = Node<number> { value: 1, next: null };
    let scalar: Both<number, 2> = 2;
    let narrowed: Restrict<number> = 3;
    let one: Scalar<string> = 1;
    fn asScalar<T>(v: T & (number | string)): number | string { return v; }
    fn text<T>(s: T & string): string { return s + "!"; }
    print(asScalar<number>(narrowed)); print(text<string>("ok"));
    print(c + d + item.value + node.value + scalar);
  `));
  invalid('type Both<A,B> = A & B; type Bad = Both<number, string>;', /Intersección incompatible/);
  invalid('type Restrict<T> = T & (number | string); type Bad = Restrict<boolean>;', /Intersección incompatible/);
  invalid('type Both<A,B> = A & B; interface A { x: number; } interface B { x: string; } type Bad = Both<A,B>;', /campo.*x/);
  invalid('interface A { x: number; } interface B { x: string; } struct Box<T> { value: T & A; } declare const box: Box<B>;', /campo.*x/);
  invalid('interface A { x: number; } interface B { x: string; } fn f<T>(x: T & A): void {} let b: B = BValue(); declare fn BValue(): B; f<B>(b);', /campo.*x/);
});

it('G.3: importación de contratos, hover, completado, definición y diagnósticos', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-intersection-'));
  try {
    const lib = join(root, 'types.csc'); const entry = join(root, 'main.csc');
    writeFileSync(lib, 'export interface A { id: number; }\nexport interface B { name: string; }\nexport type AB = A & B;\nexport struct Record { id: number; name: string; }');
    const source = 'import { AB, Record } from "./types";\nlet value: AB = Record { id: 1, name: "x" };\nprint(value.name);';
    writeFileSync(entry, source);
    const project = compileProject(entry);
    const mod = project.modules.get(entry)!;
    assert.match(mod.jsCode, /import \{ Record \} from "\.\/types\.js"/);
    assert.doesNotMatch(project.modules.get(lib)!.jsCode, /\btype AB\b|\binterface A\b/);
    const analyzer = new SemanticAnalyzer(project.modules);
    assert.match(analyzer.getHover(entry, 2, 5)?.contents ?? '', /value: A & B/);
    assert.match(analyzer.getHover(entry, 2, 12)?.contents ?? '', /\(type\) AB: A & B/);
    const completions = analyzer.getCompletions(entry, 3, 13, source);
    assert.ok(completions.some(item => item.label === 'id'));
    assert.ok(completions.some(item => item.label === 'name'));
    const definition = analyzer.getDefinition(entry, 3, 14);
    assert.equal(definition?.filePath, lib);
    assert.equal(definition?.line, 2);
    writeFileSync(entry, 'import { AB, Record } from "./types"; let x: AB = Record { id: 1, name: "x" }; x.name = 1;');
    assert.throws(() => compileProject(entry), /asignar/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
