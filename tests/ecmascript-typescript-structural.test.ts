import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic, type TsTypeAliasDeclaration } from '../src/index.js';

const path = resolve('virtual', 'structural.csc');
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
function alias(source: string): TsTypeAliasDeclaration {
  const first = parseTypeScriptSource(source, path).body[0];
  assert.ok(first.kind === 'TsTypeAliasDeclaration', source);
  return first;
}

it('I.3.B: alias exportado y objetos propios conservan miembros, readonly, opcionales, índices y rangos UTF-16', () => {
  const source = '// 😀\r\nexport type Shape = {\r\n  readonly name: string\r\n  readonly: boolean, "a b"?: { n: number };\r\n  42: -1; readonly [key: string]: number | undefined;\r\n};';
  const decl = alias(source);
  assert.equal(decl.exported, true);
  assert.equal(decl.line, 2);
  assert.equal(decl.column, 1);
  assert.equal(source.slice(decl.start, decl.end), source.slice(source.indexOf('export')));
  assert.equal(source.slice(decl.id.start, decl.id.end), 'Shape');
  assert.equal(decl.id.column, 13);
  assert.ok(decl.type.kind === 'TsObjectType');
  const [name, namedReadonly, optional, numeric, index] = decl.type.members;
  assert.ok(name.kind === 'TsPropertySignature' && name.key.kind === 'Identifier');
  assert.equal(name.key.name, 'name');
  assert.equal(name.readonly, true);
  assert.equal(name.optional, false);
  assert.equal(source.slice(name.start, name.end), 'readonly name: string');
  assert.equal(name.line, 3);
  assert.ok(namedReadonly.kind === 'TsPropertySignature' && namedReadonly.key.kind === 'Identifier');
  assert.equal(namedReadonly.key.name, 'readonly');
  assert.equal(namedReadonly.readonly, false);
  assert.ok(optional.kind === 'TsPropertySignature' && optional.key.kind === 'Literal');
  assert.equal(optional.key.value, 'a b');
  assert.equal(optional.optional, true);
  assert.ok(optional.type.kind === 'TsObjectType');
  assert.ok(numeric.kind === 'TsPropertySignature' && numeric.key.kind === 'Literal');
  assert.equal(numeric.key.value, 42);
  assert.ok(numeric.type.kind === 'TsLiteralType' && numeric.type.negative);
  assert.ok(index.kind === 'TsIndexSignature');
  assert.equal(index.parameter.name, 'key');
  assert.equal(index.readonly, true);
  assert.equal(index.keyType.kind, 'TsKeywordType');
  assert.equal(index.type.kind, 'TsUnionType');
  assert.equal(source.slice(index.start, index.end), 'readonly [key: string]: number | undefined');
  assert.equal(emitTypeScriptSource(source, path).code, '');
});

it('I.3.B: tuplas vacías y etiquetadas, opcionales, rest, readonly, arrays y precedencia de tipos', () => {
  const source = 'type T = readonly [{p: number}, label?: string, ...rest: (number | null)[],];';
  const decl = alias(source);
  assert.equal(decl.exported, false);
  assert.ok(decl.type.kind === 'TsReadonlyType' && decl.type.type.kind === 'TsTupleType');
  const tuple = decl.type.type;
  assert.equal(source.slice(tuple.start, tuple.end), '[{p: number}, label?: string, ...rest: (number | null)[],]');
  const [first, second, rest] = tuple.elements;
  assert.equal(first.label, null);
  assert.equal(first.type.kind, 'TsObjectType');
  assert.equal(second.label?.name, 'label');
  assert.equal(second.optional, true);
  assert.equal(second.rest, false);
  assert.equal(source.slice(second.start, second.end), 'label?: string');
  assert.equal(rest.label?.name, 'rest');
  assert.equal(rest.rest, true);
  assert.equal(rest.optional, false);
  assert.ok(rest.type.kind === 'TsArrayType' && rest.type.elementType.kind === 'TsParenthesizedType');
  assert.equal(rest.type.elementType.type.kind, 'TsUnionType');
  const empty = alias('type Empty=[];').type;
  assert.ok(empty.kind === 'TsTupleType');
  assert.deepEqual(empty.elements, []);
  const unlabelled = alias('type U = [number?, ...string[]];').type;
  assert.ok(unlabelled.kind === 'TsTupleType');
  assert.equal(unlabelled.elements[0].optional, true);
  assert.equal(unlabelled.elements[1].rest, true);
  const readonlyArray = alias('type A = readonly [number][];').type;
  assert.ok(readonlyArray.kind === 'TsReadonlyType' && readonlyArray.type.kind === 'TsArrayType');
  assert.equal(readonlyArray.type.elementType.kind, 'TsTupleType');
  const precedence = alias('type P = | {x:number} & {y:string} | [number][];').type;
  assert.ok(precedence.kind === 'TsUnionType');
  assert.deepEqual(precedence.types.map(t => t.kind), ['TsIntersectionType', 'TsArrayType']);
  assert.ok(alias('type Leading = & {x:number} & {y:number};').type.kind === 'TsIntersectionType');
});

it('I.3.B: comparación estricta de ejecución con TypeScript 7.0.2 para alias estructurales, tuplas y scopes', () => {
  const source = `
    export type OnlyType = { missing?: string };
    export type Shape = { readonly name: string, score: number; bonus?: number };
    export const Shape=7;
    type Row = readonly [name: string, score: number, bonus?: number];
    type Tree = {value:number; next?: Tree};
    type Dictionary = { readonly [name:string]: number };
    type Score = {score:number} & {bonus?:number};
    type Value = | {kind:"number"; value:number} | {kind:"text"; value:string};
    type Many = readonly (number | null)[];
    type Rest = [first:number, ...rest:number[]];
    let row:Row=["CraftScript",40,2];
    let tree:Tree={value:20,next:{value:22}};
    const dictionary:Dictionary={a:19,b:23};
    const values:Many=[1,null,2];
    const rest:Rest=[20,1,21];
    function fromRow([name,score,bonus]:Row):Shape {
      type Extra={ readonly name:string };
      const extra:Extra={name};
      return {name:extra.name, score:score+(bonus??0)};
    }
    const compute=({score,bonus}:Score):[number,string]=>[score+(bonus??0),"ok"];
    const tagged:Value={kind:"number",value:42};
    const v:{readonly x:number}={x:42};
    class Holder {
      data: { readonly value: number } = {value:42};
      read(): [number, boolean] {return [this.data.value,true];}
    }
    {
      type Shape = { x: number };
      const Shape:Shape={x:42};
      console.log(Shape.x);
    }
    const readonly: number = 1;
    const type: number = 2;
    console.log(JSON.stringify([fromRow(row),tree.value+(tree.next?.value??0),dictionary.a+dictionary.b,
      values,rest,compute({score:20,bonus:22}),tagged.value,v.x,new Holder().read(),Shape,readonly+type]));
  `;
  const dir = mkdtempSync(join(tmpdir(), 'craftscript-i3b-'));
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
    assert.deepEqual(emitted.map.sourcesContent, [source]);
    assert.doesNotMatch(emitted.code, /export type|type Shape\s*=/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('I.3.B: borrado de alias en listas de sentencias, sin mappings ficticios ni activar directivas', () => {
  const source = `type Top = number;
    function empty(){type Hidden=number;}
    function f(a=42) {type L=number; "use strict"; "custom"; return a;}
    class C { static {type Info={ok:boolean}; this.value=42;} }
    switch(1){case 1: type Local=[number]; break;}
    {type Block=string;}
    console.log(JSON.stringify([f(),C.value,empty()]));
  `;
  const emitted = emitTypeScriptSource(source, path);
  const before = structuredClone(emitted.ast);
  assert.equal(emitEcmaProgram(emitted.ast, source, path).code, emitted.code);
  assert.deepEqual(emitted.ast, before);
  assert.match(emitted.code, /function empty\(\) \{\}/);
  assert.match(emitted.code, /\("use strict"\);/);
  assert.equal(execute(emitted.code), '[42,42,null]');
  assert.equal(emitEcmaSource(emitted.code, path).code, emitted.code);
  const erased = emitTypeScriptSource('export type Only = {x:number};', path);
  assert.equal(erased.code, '');
  assert.equal(erased.map.mappings, '');
  assert.deepEqual(erased.map.sourcesContent, ['export type Only = {x:number};']);
  assert.throws(() => parseTypeScriptSource('function f(a=1){"use strict";type T=number;}', path), /use strict/);
});

it('I.3.B: type/readonly son contextuales y los AST de JavaScript existentes permanecen iguales', () => {
  const sources = [
    'const type=1, readonly=2; const o={type, readonly};',
    'let type=0, T=0; type\nT=2;',
    'type: for(;;){break type;}',
    'const f=({type:readonly})=>readonly;',
    'const x = true ? (a) : {type: 2, readonly: 1};',
    'const x = true ? async(a) : y=>y;',
    'const values=[1,2,...others]; const obj={readonly: values};',
  ];
  for (const source of sources) {
    assert.deepEqual(parseTypeScriptSource(source,path),parseEcmaSource(source,path),source);
    assert.equal(emitTypeScriptSource(source,path).code,emitEcmaSource(source,path).code,source);
  }
  assert.equal(execute(emitTypeScriptSource('const f=(x:{n:number}):[number]=>[x.n]; console.log(f({n:42})[0]);', path).code), '42');
  const aliasSource = 'type T={x:number};';
  assert.throws(() => parseEcmaSource(aliasSource,path), /Parser Error/);
  assert.throws(() => emitEcmaSource(aliasSource,path), /Parser Error/);
});

it('I.3.B: el linker de valores ignora alias exportados y conserva el valor homónimo y stars', () => {
  const compiler = createCompatibleCompiler();
  const dep = resolve('virtual','dep.csc'), empty = resolve('virtual','empty.csc'), bridge = resolve('virtual','bridge.mjs');
  const sources = new Map([
    [dep,'export type Only={n:number}; export type Same=number; export const Same=42;'],
    [empty,'export type Empty=[number];'],
    [bridge,'export * from "./dep.csc"; export * from "./empty.csc";'],
    [path,'import {Same} from "./bridge.mjs"; import "./empty.csc"; type Local=Unknown; export const result:Local=Same;'],
  ]);
  const project = compiler.compileProject(path,sources);
  assert.deepEqual([...project.modules.get(dep)!.exports.keys()],['Same']);
  assert.deepEqual([...project.modules.get(empty)!.exports.keys()],[]);
  assert.equal(project.modules.get(empty)!.code,'');
  assert.deepEqual(project.resolveExport(bridge,'Only'),{kind:'missing'});
  assert.deepEqual(project.resolveExport(bridge,'Same'),{kind:'resolved', filePath:dep,bindingName:'Same'});
  assert.throws(() => compiler.checkProject(path,new Map([...sources,[path,'import {Only} from "./bridge.mjs"; console.log(Only);']])),
    error=>toCompilerDiagnostic(error).code==='MODULE_LINK_ERROR');
  assert.throws(() => compiler.compileSource('type X=number; export {X};',path),
    error=>toCompilerDiagnostic(error).code==='PARSER_ERROR');
  assert.equal(compiler.compileSource('type X=number; const X=42; export {X};',path).exports.has('X'),true);
  assert.throws(() => compiler.parseSource('export type A=number;',bridge),/Parser Error/);
  assert.throws(() => compiler.checkProject(path,new Map([...sources,[bridge,'export type A=number;']])),
    error=>toCompilerDiagnostic(error).code==='PARSER_ERROR' && toCompilerDiagnostic(error).filePath===bridge);
  // No se simula aún la resolución de nombres ni la comprobación de
  // tipos: los errores semánticos se reservan al binder/checker.
  assert.equal(compiler.compileSource('type T={a:number}; const x:T={a:"texto"};',path).code,
    'const x = { a: "texto" };\n');
});

it('I.3.B: diagnósticos de alias, objetos, tuplas y sintaxis reservada a fases siguientes', () => {
  const rejected = [
    'type A = ;','type A number;','type A = {x:;};','type A = {x:number y:string};',
    'type A = {x?:};','type A = { readonly x:number, , y:string };','type A={x=1};',
    'type A = { [key:string] number };','type A={ [key:]:number };','type A={[key: string:number};',
    'type A = [number,,string];','type A = [number string];','type A = [x:];',
    'type A = [x:number?];','type A = [...xs?:number[]];','type A = [number;',
    'type A = readonly number;','type A = readonly {x:number};',
    'type A=number & | string;', 'if(true) type A=number;', 'export type {A};',
    'type A<T>=T;', 'type A=(n:number)=>number;', 'type A={f(n:number):number};',
    'interface A {x:number}', 'import type {A} from "./dep.csc";',
    'const a:{x:number}={x:42}; const a:number=1;',
  ];
  for (const source of rejected) {
    assert.throws(() => parseTypeScriptSource(source,path),error=>{
      const d=toCompilerDiagnostic(error);
      return d.code==='PARSER_ERROR' && d.filePath===path && d.line!>=1 && d.column!>=1;
    },source);
  }
});

it('I.3.B: anidamiento de tipos compuesto y arrays masivos fallan con diagnóstico en vez de RangeError', () => {
  for (const type of [
    '{x:'.repeat(129)+'number'+'}'.repeat(129),
    '['.repeat(129)+'number'+']'.repeat(129),
    'number'+'[]'.repeat(5000),
    '('.repeat(70)+'number'+'[]'.repeat(70)+')'.repeat(70),
    'readonly '.repeat(129)+'number[]',
  ]) {
    assert.throws(()=>parseTypeScriptSource('type Deep = '+type+';',path),error=>{
      const d=toCompilerDiagnostic(error);
      return d.code==='PARSER_ERROR' && d.filePath===path && /Anidamiento excesivo/.test(d.message);
    });
  }
});
