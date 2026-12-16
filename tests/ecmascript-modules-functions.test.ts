import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { parseEcmaSource, toCompilerDiagnostic, createCompiler, formatCraftScript, type EcmaExpression, type EcmaParameter } from '../src/index.js';

const path = resolve('virtual', 'i2d.mjs');
const parse = (source: string) => parseEcmaSource(source, path);

// Oráculo de sintaxis para fixtures conocidos: no carga módulos ni ejecuta código.
function reference(source: string, valid: boolean): void {
  const result = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: source, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, valid ? 0 : 1, source + '\n' + result.stderr);
}

function init(source: string): EcmaExpression {
  const node = parse('const r = ' + source + ';').body[0];
  assert.ok(node.kind === 'VariableDeclaration' && node.declarations[0].init);
  return node.declarations[0].init;
}

function paramName(p: EcmaParameter): string {
  const target = p.kind === 'AssignmentPattern' ? p.left : p.kind === 'RestElement' ? p.argument : p;
  assert.ok(target.kind === 'Identifier');
  return target.name;
}

it('I.2.D: imports de efecto lateral, default, namespace y nombres con alias y cadenas', () => {
  const source = 'import "side"; import D, {default as d, x as y, z, "a-b" as ab,} from "pkg"; import * as ns from "other"; import M,* as ms from "mix"; import {} from "empty";';
  reference(source, true);
  const nodes = parse(source).body;
  assert.equal(nodes.length, 5);
  for (const n of nodes) assert.ok(n.kind === 'ImportDeclaration');
  const [side, named, namespace, mixed, empty] = nodes;
  assert.ok(side.kind === 'ImportDeclaration' && named.kind === 'ImportDeclaration' &&
    namespace.kind === 'ImportDeclaration' && mixed.kind === 'ImportDeclaration' && empty.kind === 'ImportDeclaration');
  assert.equal(side.source.value, 'side');
  assert.equal(side.specifiers.length, 0);
  assert.deepEqual(named.specifiers.map(s => s.kind), ['ImportDefaultSpecifier', ...Array(4).fill('ImportSpecifier')]);
  assert.deepEqual(named.specifiers.map(s => s.local.name), ['D', 'd', 'y', 'z', 'ab']);
  const stringName = named.specifiers[4];
  assert.ok(stringName.kind === 'ImportSpecifier' && stringName.imported.kind === 'Literal');
  assert.equal(stringName.imported.value, 'a-b');
  assert.deepEqual(namespace.specifiers.map(s => s.kind), ['ImportNamespaceSpecifier']);
  assert.deepEqual(mixed.specifiers.map(s => s.kind), ['ImportDefaultSpecifier', 'ImportNamespaceSpecifier']);
  assert.equal(empty.specifiers.length, 0);
  assert.equal(source.slice(named.start, named.end), 'import D, {default as d, x as y, z, "a-b" as ab,} from "pkg";');
});

it('I.2.D: exportaciones locales, reexport, estrella y default distinguen módulo y declaración', () => {
  const source = 'const a=1; export {a, a as "a-b",}; export {default as d, "a-b" as b} from "m"; export * from "all"; export * as space from "ns"; export default async function(x=2){return await x;}';
  reference(source, true);
  const [, local, external, all, ns, def] = parse(source).body;
  assert.ok(local.kind === 'ExportNamedDeclaration' && external.kind === 'ExportNamedDeclaration');
  assert.equal(local.declaration, null);
  assert.equal(local.source, null);
  assert.equal(local.specifiers[1].exported.kind, 'Literal');
  assert.equal(external.source?.value, 'm');
  assert.equal(external.specifiers.length, 2);
  assert.ok(all.kind === 'ExportAllDeclaration' && ns.kind === 'ExportAllDeclaration');
  assert.equal(all.exported, null);
  assert.ok(ns.exported?.kind === 'Identifier' && ns.exported.name === 'space');
  assert.ok(def.kind === 'ExportDefaultDeclaration' && def.declaration.kind === 'FunctionDeclaration');
  assert.equal(def.declaration.id, null);
  assert.equal(def.declaration.async, true);
  assert.equal(def.declaration.generator, false);
  assert.equal(def.declaration.params[0].kind, 'AssignmentPattern');
  const named = parse('export default function* g(){yield 1;}').body[0];
  assert.ok(named.kind === 'ExportDefaultDeclaration' && named.declaration.kind === 'FunctionDeclaration');
  assert.equal(named.declaration.id?.name, 'g');
  assert.equal(named.declaration.generator, true);
  const expr = parse('export default (1, 2);').body[0];
  assert.ok(expr.kind === 'ExportDefaultDeclaration' && expr.declaration.kind === 'ParenthesizedExpression');
});

it('I.2.D: atributos de importación/reexportación, import dinámico e import.meta sin resolver rutas', () => {
  const source = 'import data from "./data.json" with {type:"json", "extra":"value",}; export {default as data2} from "./data.json" with {type:"json"}; export * from "./x" with {}; const x=await import("./data.json", {with:{type:"json"}},); const url=import.meta.url;';
  reference(source, true);
  const [imp, re, all, variable, url] = parse(source).body;
  assert.ok(imp.kind === 'ImportDeclaration' && re.kind === 'ExportNamedDeclaration' && all.kind === 'ExportAllDeclaration');
  assert.deepEqual(imp.attributes.map(a => [a.key.kind, a.value.value]), [['Identifier', 'json'], ['Literal', 'value']]);
  assert.equal(re.attributes.length, 1);
  assert.equal(all.attributes.length, 0);
  assert.ok(variable.kind === 'VariableDeclaration' && url.kind === 'VariableDeclaration');
  const awaited = variable.declarations[0].init;
  assert.ok(awaited?.kind === 'AwaitExpression' && awaited.argument.kind === 'ImportExpression');
  assert.equal(awaited.argument.options?.kind, 'ObjectExpression');
  const meta = url.declarations[0].init;
  assert.ok(meta?.kind === 'MemberExpression' && meta.object.kind === 'MetaProperty');
  assert.equal(meta.object.meta.name, 'import');
  assert.equal(meta.object.property.name, 'meta');
  const dynamic = init('import("./m",)');
  assert.ok(dynamic.kind === 'ImportExpression' && dynamic.options === null);
});

it('I.2.D: funciones con parámetros por defecto/rest y callbacks conservan rangos y clases', () => {
  const source = 'export function transform(n=2, cb=(x)=>x*3, ...items){return items.map(cb);}';
  reference(source, true);
  const n = parse(source).body[0];
  assert.ok(n.kind === 'ExportNamedDeclaration' && n.declaration?.kind === 'FunctionDeclaration');
  const f = n.declaration;
  assert.deepEqual(f.params.map(p => p.kind), ['AssignmentPattern', 'AssignmentPattern', 'RestElement']);
  assert.deepEqual(f.params.map(paramName), ['n', 'cb', 'items']);
  assert.equal(f.async, false);
  assert.equal(f.generator, false);
  const cb = f.params[1];
  assert.ok(cb.kind === 'AssignmentPattern' && cb.right.kind === 'ArrowFunctionExpression');
  assert.equal(source.slice(cb.start, cb.end), 'cb=(x)=>x*3');
  assert.equal(source.slice(f.params[2].start, f.params[2].end), '...items');
  const exp = init('function named(x=/a[b/]/, ...xs){return xs;}');
  assert.ok(exp.kind === 'FunctionExpression' && exp.params[0].kind === 'AssignmentPattern' && exp.params[0].right.kind === 'Literal');
  assert.equal(exp.params[0].right.literalKind, 'regexp');
  assert.equal(exp.id?.name, 'named');
});

it('I.2.D: declaración, expresión y flechas async, generadores sync/async y restauración de contexto', () => {
  const source = 'async function load(x=1){return await import(x);} function* values(){yield; yield 2; yield* [3];} async function* stream(){yield await load(); yield* values();} const f=async function(x){return await x;}; const g=function*(){yield /r/;}; const a=async (x=2,...xs)=>await load(x); const b=async x=>x; await b(1);';
  reference(source, true);
  const [load, values, stream, f, g, a, b, top] = parse(source).body;
  assert.ok(load.kind === 'FunctionDeclaration' && values.kind === 'FunctionDeclaration' && stream.kind === 'FunctionDeclaration');
  assert.deepEqual([load.async, load.generator, values.async, values.generator, stream.async, stream.generator], [true,false,false,true,true,true]);
  const ys = values.body.body.map(s => s.kind === 'ExpressionStatement' ? s.expression : null);
  assert.ok(ys[0]?.kind === 'YieldExpression' && ys[0].argument === null && !ys[0].delegate);
  assert.ok(ys[1]?.kind === 'YieldExpression' && !ys[1].delegate && ys[1].argument?.kind === 'Literal');
  assert.ok(ys[2]?.kind === 'YieldExpression' && ys[2].delegate && ys[2].argument?.kind === 'ArrayExpression');
  assert.ok(f.kind === 'VariableDeclaration' && g.kind === 'VariableDeclaration' && a.kind === 'VariableDeclaration' && b.kind === 'VariableDeclaration');
  const functions = [f,g,a,b].map(n => n.declarations[0].init);
  assert.ok(functions[0]?.kind === 'FunctionExpression' && functions[0].async);
  assert.ok(functions[1]?.kind === 'FunctionExpression' && functions[1].generator);
  assert.ok(functions[2]?.kind === 'ArrowFunctionExpression' && functions[2].async && functions[2].body.kind === 'AwaitExpression');
  assert.ok(functions[3]?.kind === 'ArrowFunctionExpression' && functions[3].async);
  assert.ok(top.kind === 'ExpressionStatement' && top.expression.kind === 'AwaitExpression');
  reference('async function f(){ const g=async()=>await 1; function h(x=()=>1){return x;} await g(); }', true);
  parse('async function f(){ const g=async()=>await 1; function h(x=()=>1){return x;} await g(); }');
});

it('I.2.D: cobertura distingue flechas, expresiones agrupadas, llamadas async y ASI', () => {
  const cases: [string, string][] = [
    ['(a=(x,y)=>x+y,...args)=>a(...args)', 'ArrowFunctionExpression'],
    ['async (a=/x/, ...args)=>a', 'ArrowFunctionExpression'],
    ['(a=1,b=2,) => a+b', 'ArrowFunctionExpression'],
    ['async(x=1,...args,)', 'CallExpression'],
    ['async => async', 'ArrowFunctionExpression'],
    ['async(/* nota */ x)', 'CallExpression'],
    ['(a=1,b=2)', 'ParenthesizedExpression'],
    ['(async (a=1)=>a)(2)', 'CallExpression'],
    ['(a=(b=(c=3)))', 'ParenthesizedExpression'],
    ['(a=(b)=>b) => a', 'ArrowFunctionExpression'],
    ['(a=async()=>await 1)=>a', 'ArrowFunctionExpression'],
  ];
  for (const [source, kind] of cases) {
    reference('const r=' + source + ';', true);
    assert.equal(init(source).kind, kind, source);
  }
  const lines = 'async\nfunction f(){}\nasync\n(1);';
  reference(lines, true);
  assert.deepEqual(parse(lines).body.map(n=>n.kind), ['ExpressionStatement','FunctionDeclaration','ExpressionStatement']);
  const split = 'const f=async\n x=>x;';
  reference(split, true);
  assert.deepEqual(parse(split).body.map(n=>n.kind), ['VariableDeclaration','ExpressionStatement']);
  const nested = '('.repeat(36) + 'x' + ')'.repeat(36);
  assert.equal(init(nested).kind, 'ParenthesizedExpression');
});

it('I.2.D: rechazos sintácticos de módulos con diagnóstico localizado (referencia Node)', () => {
  const invalid = [
    'import {default} from "m";', String.raw`import {"\uD800" as x} from "m";`, 'import {"x"} from "m";', 'import {x as default} from "m";',
    'import x,{y as x} from "m";', 'import * from "m";', 'import d, from "m";',
    'import x from 42;', 'if(x){import "m";}', 'function f(){export const n=1;}',
    'export * as ns "m";', 'export {"x" as x};', 'export {default};',
    'export default 1,2;', 'export default function(',
    'import "m" with {type:42};', 'import "m" with {type:"json", "type":"json"};',
    'import();', 'import(...args);', 'import("x", a, b);', 'import.foo;',
    'import.meta=1;', 'import?.("x");', 'import`x`;',
  ];
  for (const source of invalid) {
    reference(source, false);
    assert.throws(() => parse(source), e => {
      const d = toCompilerDiagnostic(e);
      return d.code === 'PARSER_ERROR' && d.filePath === path && d.line! >= 1 && d.column! >= 1;
    }, source);
  }
});

it('I.2.D: rechaza rest/default defectuosos, flechas ambiguas y suspensión fuera de contexto', () => {
  const invalid = [
    'function f(...a,b){}', 'function f(...a,){}', 'function f(...a=1){}',
    'function f(a,a=1){}', 'function f(a=1){"use strict";}', 'function f(...a){"use strict";}',
    'const f=(...a,)=>a;', 'const f=(...a,b)=>a;', 'const f=(a+=1)=>a;',
    'const f=((a))=>a;', 'const f=(a.b)=>a;', 'const f=(a=1,a)=>a;',
    'const f=async (a=1)\n=>a;', 'const f=async\n(a)=>a;',
    'const f=1+(x)=>x;', 'const f=1+async(x)=>x;',
    'const f=()=>{}+1;', 'const f=(a=1)=>{"use strict";}',
    'function f(){await x;}', 'async function f(a=await x){}',
    'function* f(a=yield x){}', 'yield 1;', 'async function f(){function g(){await x;}}',
    'function* f(){const g=()=>yield x;}', 'const f=async (a=await x)=>a;',
    'const f=(a=await x)=>a;', 'function* f(){const g=(a=yield x)=>a;}',
    'await x ** y;', 'async function f(){await x ** y;}',
    'function* f(){yield*;}', 'function* f(){yield\n* x;}',
  ];
  for (const source of invalid) {
    reference(source, false);
    assert.throws(() => parse(source), e => toCompilerDiagnostic(e).code === 'PARSER_ERROR', source);
  }
});

it('I.2.D: los nodos nuevos conservan rangos y quedan separados de resolución y ejecución', () => {
  const source = '/* módulo */\r\nimport {a as 𐐀x} from "inexistente";\nexport default async (a=2, ...xs)=>await import("missing");';
  reference(source, true);
  const ast = parse(source);
  const visit = (value: unknown, parent?: { start: number; end: number }) => {
    if (Array.isArray(value)) { value.forEach(v => visit(v, parent)); return; }
    if (!value || typeof value !== 'object') return;
    if ('kind' in value && 'start' in value && 'end' in value) {
      const n = value as { kind: string; start: number; end: number; raw?: string };
      assert.ok(n.start <= n.end && n.end <= source.length, n.kind);
      if (parent) assert.ok(n.start >= parent.start && n.end <= parent.end, n.kind);
      if (n.kind === 'Identifier' || n.kind === 'Literal') assert.equal(source.slice(n.start,n.end), n.raw);
      parent = n;
    }
    Object.values(value).forEach(v=>visit(v,parent));
  };
  visit(ast);
  const noRun = '__craft_i2d_no_run__';
  assert.equal(Object.hasOwn(globalThis, noRun), false);
  parse('import "not-installed"; await import("not-installed"); globalThis.' + noRun + '=true;');
  assert.equal(Object.hasOwn(globalThis, noRun), false);
});

it('I.2.D: el ejemplo CSC nativo conserva su integración y formatea de forma idempotente', () => {
  const file = resolve('examples/parser-modulos-funciones/main.csc');
  const source = readFileSync(file, 'utf8');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  for (const text of [source, formatted]) {
    const mod = createCompiler().compileSource(text, file);
    assert.match(mod.jsCode, /from "craftscript"/);
    assert.match(mod.jsCode, /parseEcmaSource\(/);
  }
});
