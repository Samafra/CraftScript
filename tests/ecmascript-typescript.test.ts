import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic } from '../src/index.js';

const path = resolve('virtual', 'types.csc');
const tsc = resolve('node_modules/typescript/bin/tsc');
const env = { ...process.env, FORCE_COLOR: '0' };
function execute(source: string) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: source, encoding: 'utf8', env, timeout: 10000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr + '\n' + source);
  return child.stdout.trim();
}

it('I.3.A: AST propio de anotaciones, precedencia, nombres cualificados y rangos UTF-16', () => {
  const source = '// 😀\r\nlet a: (A & B | "sí" | -2n)[][]; const b: N.T = 0;';
  const ast = parseTypeScriptSource(source, path);
  const a = ast.body[0], b = ast.body[1];
  assert.ok(a.kind === 'VariableDeclaration' && b.kind === 'VariableDeclaration');
  const annotation = a.declarations[0].typeAnnotation!;
  assert.equal(source.slice(annotation.start, annotation.end), ': (A & B | "sí" | -2n)[][]');
  assert.equal(annotation.line, 2);
  assert.equal(annotation.column, 6);
  const outer = annotation.type;
  assert.ok(outer.kind === 'TsArrayType' && outer.elementType.kind === 'TsArrayType');
  const group = outer.elementType.elementType;
  assert.ok(group.kind === 'TsParenthesizedType' && group.type.kind === 'TsUnionType');
  const [intersection, literal, negative] = group.type.types;
  assert.ok(intersection.kind === 'TsIntersectionType');
  assert.deepEqual(intersection.types.map(t => t.kind === 'TsTypeReference' && t.name[0].name), ['A', 'B']);
  assert.ok(literal.kind === 'TsLiteralType' && literal.literal.value === 'sí');
  assert.ok(negative.kind === 'TsLiteralType' && negative.negative && negative.literal.value === '2');
  const reference = b.declarations[0].typeAnnotation?.type;
  assert.ok(reference?.kind === 'TsTypeReference');
  assert.deepEqual(reference.name.map(n => n.name), ['N', 'T']);
  assert.equal(source.slice(b.declarations[0].id.start, b.declarations[0].id.end), 'b');
  assert.equal(b.declarations[0].init?.kind, 'Literal');
});

it('I.3.A: parámetros simples, opcionales, default, rest, patrones y retornos preservan el AST de ejecución', () => {
  const source = 'function f(a:number=1,b?:number,...ns:number[]):number{return a;}\nconst g=([x]:number[], y?:string):number=>x;';
  const { ast, code, map } = emitTypeScriptSource(source, path);
  const f = ast.body[0], declaration = ast.body[1];
  assert.ok(f.kind === 'FunctionDeclaration' && declaration.kind === 'VariableDeclaration');
  assert.equal(f.params[0].kind, 'AssignmentPattern');
  assert.equal(f.params[0].typeAnnotation?.type.kind, 'TsKeywordType');
  assert.equal(f.params[1].optional, true);
  assert.equal(f.params[2].kind, 'RestElement');
  assert.equal(f.params[2].typeAnnotation?.type.kind, 'TsArrayType');
  assert.equal(f.returnType?.type.kind, 'TsKeywordType');
  const g = declaration.declarations[0].init;
  assert.ok(g?.kind === 'ArrowFunctionExpression');
  assert.equal(g.params[0].kind, 'ArrayPattern');
  assert.equal(g.params[0].typeAnnotation?.type.kind, 'TsArrayType');
  assert.equal(g.params[1].optional, true);
  assert.equal(g.returnType?.type.kind, 'TsKeywordType');
  assert.equal(source.slice(g.params[1].start, g.params[1].end), 'y');
  const copy = structuredClone(ast);
  assert.equal(emitEcmaProgram(ast, source, path).code, code);
  assert.deepEqual(ast, copy);
  assert.deepEqual(map.sourcesContent, [source]);
  assert.ok(map.mappings);
  assert.equal(emitEcmaSource(code, path).code, code);
});

it('I.3.A: el borrado de tipos coincide en ejecución con TypeScript 7.0.2 (sin checker en CraftScript)', () => {
  // El oráculo se usa exclusivamente en tests; sus programas positivos
  // también pasan el checker de referencia. Los nombres de tipos no son
  // dependencias runtime y no se evalúan durante la emisión propia.
  const source = `
    let x:number = 1, y: string = "hola";
    var a: (number | null)[][] = [[1,null,3]];
    const [n]: number[] = [21];
    const literal: "ok" | -1 = "ok";
    function f(a:number=20,b?:number,...ns:number[]):number {
      return a+(b??0)+ns.reduce((s:number,k:number):number=>s+k,0);
    }
    const g = function (n:number):number {return n*2;};
    const h = (n:number=20,m?:number):number=>n+(m??0);
    const rest = (...xs:number[]):number=>xs.length;
    const pattern = ([k]:number[] = [2]):number=>k;
    const asyncArrow = async (n:number)=>await n*2;
    const obj = {m(n:number):number{return n+1;}, get value():number{return 42;}};
    class C {
      #x:number=42; static count:number=1; field: number | undefined;
      constructor(n:number){this.#x=n;}
      get value():number{return this.#x;}
      set value(n:number){this.#x=n;}
      m(n:number):number{return this.#x+n;}
    }
    const c = new C(20); c.value++;
    for(let i:number=0;i<2;i++) x++;
    const ternary = true ? (n) : (k:number):number=>k;
    const nested = true ? ((k:number):number=>k+1) : ((k:number):number=>k);
    const empty = ():number=>42;
    console.log(JSON.stringify([x,y,a,n,literal,f(undefined,1,1),g(n),h(),rest(1,2),pattern(),await asyncArrow(n),obj.m(n),obj.value,c.m(n),C.count,Object.hasOwn(c,"field"),ternary,nested(n),empty(),f.length,h.length]));
  `;
  const dir = mkdtempSync(join(tmpdir(), 'craftscript-i3a-'));
  try {
    const input = join(dir, 'reference.mts');
    writeFileSync(input, source);
    const child = spawnSync(process.execPath, [tsc, '--ignoreConfig', '--strict',
      '--target', 'es2022', '--module', 'nodenext', '--pretty', 'false', input],
    { cwd: dir, encoding: 'utf8', env, timeout: 25000 });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stdout + child.stderr);
    const expected = execute(readFileSync(join(dir, 'reference.mjs'), 'utf8'));
    const emitted = emitTypeScriptSource(source, path);
    assert.equal(execute(emitted.code), expected);
    assert.equal(emitEcmaSource(emitted.code, path).code, emitted.code);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('I.3.A: el modo compatible no confunde ternarios, llamadas, etiquetas ni propiedades con anotaciones', () => {
  const sources = [
    'const r = true ? (1) : x => x;',
    'const r = true ? async(1) : x => x;',
    'const r = async(x?1:2);',
    'const r = (x ? y : z);',
    'const r = async({a: 1}, ...xs);',
    'outer: for(;;){break outer;}',
    'const o = {x: 2, ["a"]: 3};',
    'const f = (a={x:1},...xs)=>a.x;',
    'const f = function(a){return /x/.test(a);};',
    'const r = async (a = x=>x)=>a(1);',
  ];
  for (const source of sources) {
    assert.deepEqual(parseTypeScriptSource(source, path), parseEcmaSource(source, path), source);
  }
  assert.equal(execute(emitTypeScriptSource('const f = true ? (x:number):number=>x : null; console.log(f(42));', path).code), '42');
  assert.equal(execute(emitTypeScriptSource('const f = true ? ():number=>42 : null; console.log(f());', path).code), '42');
});

it('I.3.A: diagnósticos de anotaciones incompletas, bindings inválidos y sintaxis aún no implementada', () => {
  const rejected = [
    'const n: = 42;', 'let n: number | ;', 'let n: (number;', 'let n: number[0];',
    'function f(n?:number=1){}', 'function f(...n?:number[]){}',
    'function f(...n:number[], m:number){}', 'const f=(n:number=1,n:number)=>n;',
    'const f=(n?:number=1)=>n;', 'const f=(a+b:number)=>a;',
    'const f=(n:number);', 'async(n:number);', 'f(n:number);',
    'const n:number=1; const n:string="x";', 'class X{constructor():number{}}',
    'class X{set x(v:number):void{}}', 'for(const n:number of xs){}',
    'type NumberLike = number;', 'interface T{}', 'const a: Array<number> = [];',
    'const a: {x:number} = {x:1};', 'const n = 1 as number;',
    'let n: ' + '('.repeat(129) + 'number' + ')'.repeat(129) + ';',
  ];
  for (const source of rejected) {
    assert.throws(() => parseTypeScriptSource(source, path), error => {
      const d = toCompilerDiagnostic(error);
      return d.code === 'PARSER_ERROR' && d.filePath === path && d.line! >= 1 && d.column! >= 1;
    }, source);
  }
});

it('I.3.A: el compilador compatible activa anotaciones solo en CSC; no confunde parser con checker', () => {
  const mjs = resolve('virtual', 'dep.mjs');
  const source = 'export const n:number="sin checker";';
  const compiler = createCompatibleCompiler();
  assert.throws(() => parseEcmaSource(source, path), /Parser Error/);
  assert.throws(() => emitEcmaSource(source, path), /Parser Error/);
  assert.throws(() => compiler.parseSource(source, mjs), /Parser Error/);
  assert.deepEqual(compiler.parseSource(source, path), parseTypeScriptSource(source, path));
  assert.equal(compiler.compileSource(source, path).code, 'export const n = "sin checker";\n');
  const entry = 'import {n} from "./dep.mjs"; export const result:number=n;';
  assert.throws(() => compiler.transformSource(entry, path, new Map([[mjs, source]])), error => {
    const d = toCompilerDiagnostic(error);
    return d.code === 'PARSER_ERROR' && d.filePath === mjs;
  });
  const result = compiler.transformSource(entry, path, new Map([[mjs, 'export const n=42;']]));
  assert.deepEqual(result.dependencies, [mjs]);
  assert.deepEqual(result.map.sourcesContent, [entry]);
  assert.match(result.code, /export const result = n/);
});
