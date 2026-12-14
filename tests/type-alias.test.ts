import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { Parser } from '../src/parser/parser.js';
import { TypeChecker } from '../src/checker/checker.js';
import { compileProject } from '../src/compiler.js';
import { Emitter } from '../src/codegen/emitter.js';
import { SemanticAnalyzer } from '../src/checker/analyzer.js';
import { formatCraftScript } from '../src/formatter/formatter.js';
import { CraftError } from '../src/utils/errors.js';

const parse = (source: string) => new Parser(new Lexer(source).tokenize()).parse();
const check = (source: string) => new TypeChecker().check(parse(source));
const typeError = (source: string, message: RegExp) =>
  assert.throws(() => check(source), (error: unknown) =>
    error instanceof CraftError && error.phase === 'TypeChecker' && message.test(error.message), source);

it('G.1: reconoce alias simples, genéricos, exportados y conserva type como identificador', () => {
  const source = 'export type Pair<A, B> = (A | B)[]; type Id = number; let type = 1; print(type);';
  const ast = parse(source);
  const exported = ast.body[0];
  assert.ok(exported.kind === 'Export' && exported.declaration.kind === 'TypeAlias');
  assert.deepEqual(exported.declaration.typeParams?.map(p => p.name), ['A', 'B']);
  assert.equal(exported.declaration.target.kind, 'ArrayType');
  assert.equal(ast.body[1].kind, 'TypeAlias');
  assert.equal(check(source).get('Pair')?.typeAlias?.typeParams.length, 2);
  assert.doesNotThrow(() => check('struct Item { type: number; } let item = Item { type: 1 }; print(item.type);'));
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  assert.deepEqual(parse(formatted).body.map(s => s.kind), ast.body.map(s => s.kind));
  for (const invalid of ['type A number;', 'type A = number', 'fn f(): void { type A = number; }']) {
    assert.throws(() => parse(invalid), (e: unknown) => e instanceof CraftError && e.phase === 'Parser');
  }
});

it('G.1: expansión transparente de primitivos, uniones, arreglos, funciones y Promise', () => {
  const source = [
    'type NumberAlias = Next;',
    'type Next = number;',
    'type Maybe<T> = T | null;',
    'type List<T> = T[];',
    'type Callback = (NumberAlias) => number;',
    'type AsyncResult<T> = Promise<T>;',
    'type Result = AsyncResult<number>;',
    'type VoidResult = void;',
    'fn identity<Next>(value: NumberAlias): NumberAlias { return value; }',
    'fn first<T>(value: List<T>): T { return value[0]; }',
    'fn unwrap(value: Maybe<string>): number { if (value == null) { return 0; } return value.length; }',
    'async fn calculate(): Result { return 42; }',
    'fn done(): VoidResult { print("done"); }',
    'let cb: Callback = (n: number) => n + 1;',
    'let values: List<NumberAlias> = [1, 2];',
    'let n: NumberAlias = cb(first(values));',
    'print(identity<string>(n)); print(unwrap("ok"));',
  ].join('\n');
  const ast = parse(source);
  const checker = new TypeChecker();
  checker.check(ast);
  const js = new Emitter(checker.nodeTypes).emit(ast);
  assert.doesNotMatch(js, /\btype (NumberAlias|Maybe|Callback)\b/);
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', js], {
    encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), '2\n2');
  typeError('type Name = string; let n: Name = 42;', /asignar/i);
  typeError('type Values = number[]; let a: Values = [1]; a.push("bad");', /incompatible/i);
  typeError('type Maybe<T> = T | null; let n: Maybe<string> = null; print(n.length);', /null/i);
  typeError('type Stop = void; let a: Stop = 1;', /void/i);
});

it('G.1: alias adelantados de structs e interfaces genéricos conservan miembros y comprobaciones', () => {
  const prelude = `
    type Alias<T> = Box<T>;
    type NumericBox = Alias<number>;
    type View<T> = Reader<T>;
    struct Holder { box: NumericBox; }
    struct Box<T> {
      value: T;
      fn get(): T { return this.value; }
    }
    interface Reader<T> { value: T; fn get(): T; }
    struct Wrong { value: string; fn get(): string { return this.value; } }
  `;
  assert.doesNotThrow(() => check(prelude + `
    let x: NumericBox = Box<number> { value: 42 };
    let holder = Holder { box: x };
    let view: View<number> = holder.box;
    let numberValue: number = view.get();
    print(numberValue);
  `));
  typeError(prelude + 'let v: View<number> = Wrong { value: "bad" };', /asignar/i);
  typeError(prelude + 'let x: NumericBox = Box<number> { value: 1 }; print(x.missing);', /missing/i);
  typeError(prelude + 'let x = NumericBox { value: 1 };', /constructor/i);
});

it('G.1: rechaza alias desconocidos, ciclos, colisiones y aridad errónea aunque no se usen', () => {
  for (const [source, error] of [
    ['type A = Missing;', /no está declarado/i],
    ['type A = A;', /circular/i],
    ['type A = B[]; type B = A | null;', /circular/i],
    ['type A<T> = A<T[]>;', /circular/i],
    ['type F<T, T> = T;', /duplicado/i],
    ['type N = number; type N = string;', /declarado/i],
    ['type N = number; let N = 1;', /declarado/i],
    ['type N = number; type M = N<string>;', /argumento/i],
    ['type N<T> = T; type M = N;', /argumento/i],
    ['type N<T> = T; type M = N<number, string>;', /argumento/i],
    ['type N<T> = T; type M = N<void>;', /void/i],
    ['type N = number | void;', /void/i],
    ['type Promise = string;', /incorporado/i],
    ['type N = number; print(N);', /valor/i],
  ] as const) typeError(source, error);
});

it('G.1: export/import de alias, borrado de bindings, efectos laterales y navegación LSP', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-alias-'));
  try {
    const library = join(root, 'types.csc');
    const entry = join(root, 'main.csc');
    writeFileSync(library, 'export type LongNumber = number;\nexport type List<T> = T[];\nexport fn one(): number { return 1; }\nprint("loaded");\nexport type NumericBox = Box<number>;\nexport struct Box<T> { value: T; }');
    const text = 'import { LongNumber as N, List, one } from "./types";\ntype Forward = List<N>;\nlet value: Forward = [one()];\nprint(value[0]);';
    writeFileSync(entry, text);
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    let project = compileProject(entry);
    let main = project.modules.get(entry)!;
    const libraryModule = project.modules.get(library)!;
    assert.equal(libraryModule.exports.get('LongNumber')?.typeAlias?.name, 'LongNumber');
    assert.match(main.jsCode, /import \{ one \} from "\.\/types\.js"/);
    assert.doesNotMatch(libraryModule.jsCode, /LongNumber|\btype List\b/);
    const analyzer = new SemanticAnalyzer(project.modules);
    const aliasColumn = text.split('\n')[1].indexOf('<N>') + 2;
    const def = analyzer.getDefinition(entry, 2, aliasColumn);
    assert.deepEqual(def, { filePath: library, line: 1, column: 13, length: 'LongNumber'.length });
    assert.match(analyzer.getHover(entry, 2, aliasColumn)?.contents ?? '', /\(type\) N: number/);
    assert.equal(analyzer.prepareRename(entry, 2, aliasColumn), null);
    assert.ok(analyzer.getCompletions(entry, 1, 1, text).some(item => item.label === 'N' && item.kind === 'type'));
    // Incluso un alias de struct es estático y no exporta un constructor.
    writeFileSync(entry, 'import { NumericBox, Box } from "./types"; let box: NumericBox = Box<number> { value: 42 }; print(box.value);');
    const structProject = compileProject(entry);
    assert.match(structProject.modules.get(entry)!.jsCode, /import \{ Box \} from "\.\/types\.js"/);
    writeFileSync(entry, 'import { NumericBox } from "./types"; let x = NumericBox { value: 1 };');
    assert.throws(() => compileProject(entry), /no es un constructor/);
    // Los imports puramente de tipo siguen evaluando el módulo en ESM.
    writeFileSync(entry, 'import { LongNumber as N } from "./types";\nlet value: N = 42; print(value);');
    project = compileProject(entry);
    main = project.modules.get(entry)!;
    assert.match(main.jsCode, /import "\.\/types\.js"/);
    for (const mod of project.modules.values()) writeFileSync(mod.filePath.replace(/\.csc$/, '.js'), mod.jsCode);
    const run = spawnSync(process.execPath, [join(root, 'main.js')], {
      encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), 'loaded\n42');
    // Las firmas de módulos JS declarados pueden usar alias importados.
    writeFileSync(entry, 'import { LongNumber as N } from "./types";\ndeclare module "native" { fn read(): N; }\nimport { read } from "native"; let value: N = read();');
    assert.doesNotThrow(() => compileProject(entry));
    writeFileSync(entry, 'import { LongNumber as N } from "./types"; print(N);');
    assert.throws(() => compileProject(entry), /no puede usarse como valor/);
    writeFileSync(entry, 'import { LongNumber as N } from "./types"; let value: N = "no";');
    assert.throws(() => compileProject(entry), /asignar/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
