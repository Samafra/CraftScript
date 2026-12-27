import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic } from '../src/index.js';

const path=resolve('virtual','legacy.csc');
function execute(source:string):string {
  const child=spawnSync(process.execPath,['--input-type=module','-'],{input:source,encoding:'utf8',timeout:10000,env:{...process.env,FORCE_COLOR:'0'}});
  assert.ifError(child.error);assert.equal(child.status,0,child.stderr+'\n'+source);
  return child.stdout.trim();
}
function reference(source:string):string {
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i3m-'));
  try {
    const input=join(dir,'reference.mts');writeFileSync(input,source);
    const child=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--verbatimModuleSyntax',
      '--target','es2022','--module','nodenext','--pretty','false',input],
      {cwd:dir,encoding:'utf8',timeout:25000,env:{...process.env,FORCE_COLOR:'0'}});
    assert.ifError(child.error);assert.equal(child.status,0,child.stdout+child.stderr);
    return execute(readFileSync(join(dir,'reference.mjs'),'utf8'));
  } finally {rmSync(dir,{recursive:true,force:true});}
}
function differential(src:string):void {
  const out=emitTypeScriptSource(src,path);
  assert.equal(execute(out.code),reference(src));
  assert.equal(emitEcmaSource(out.code,path).code,out.code);
  assert.deepEqual(out.map.sourcesContent,[src]);
  const copy=structuredClone(out.ast);
  assert.equal(emitEcmaProgram(copy,src,path).code,out.code);
  assert.deepEqual(copy,out.ast);
}
function reject(src:string,message:RegExp):void {
  assert.throws(()=>parseTypeScriptSource(src,path),error=>{
    assert.equal(toCompilerDiagnostic(error).code,'PARSER_ERROR',src);
    assert.match(String(error),message,src);return true;
  },src);
}

it('I.3.M: AST y rangos de alias interno, externo de tipo y export assignment ambiental',()=>{
  const text='// 😀\r\nnamespace N {export const x=42;} export import A=N.x; import type Q = require("missing"); declare module "vendor" { import Lib = require("missing"); function f():void; export = f; }';
  const [,alias,typeAlias,ambient]=parseTypeScriptSource(text,path).body;
  assert.ok(alias.kind==='TsImportEqualsDeclaration'&&alias.exported&&!alias.ambient&&!alias.typeOnly);
  assert.equal(alias.line,2);assert.equal(text.slice(alias.start,alias.end),'export import A=N.x;');
  assert.ok(alias.target.kind==='TsEntityNameReference');
  assert.deepEqual(alias.target.name.map(n=>n.name),['N','x']);
  assert.ok(typeAlias.kind==='TsImportEqualsDeclaration'&&typeAlias.typeOnly&&typeAlias.target.kind==='TsExternalModuleReference');
  assert.equal(text.slice(typeAlias.target.start,typeAlias.target.end),'require("missing")');
  assert.ok(ambient.kind==='TsAmbientModuleDeclaration' && ambient.body);
  const [imp,,exp]=ambient.body.body;
  assert.ok(imp.kind==='TsImportEqualsDeclaration'&&imp.ambient);
  assert.ok(exp.kind==='TsExportAssignment'&&exp.ambient);
  assert.equal(text.slice(exp.start,exp.end),'export = f;');
  assert.equal(exp.target.name[0].name,'f');
  assert.throws(()=>parseEcmaSource(text,path));
});

it('I.3.M: comparación TS de alias internos, export, instantáneas y alias encadenados',()=>{
  differential(`
    namespace N {export namespace X {export let value=21; export function doble(){return value*2;} export class C {} }}
    import Local=N.X;
    export import Public=N.X;
    import Snapshot=Local.value;
    import F=Local.doble;
    import C=Public.C;
    import Root=N;
    enum E { A=42 }
    import EE=E;
    export { Snapshot as Antiguo };
    Local.value=42;
    console.log(JSON.stringify([Public.value,Snapshot,F(),new C() instanceof N.X.C,Root.X.value,EE.A]));
  `);
});

it('I.3.M: aliases dentro de namespaces fusionados y exportados son propiedades vivas',()=>{
  differential(`
    namespace N {export namespace X {export const value=42;}}
    namespace M {
      import Private=N.X;
      export import Pub=N.X;
      export const initial=Private.value;
      export function current(){return Pub.value;}
    }
    namespace M {
      export import Next=M.Pub;
      export function result(){return Next.value;}
      export namespace Nested {export import X=M.Pub;}
    }
    console.log(JSON.stringify([M.initial,M.current(),M.result(),M.Nested.X.value,Object.keys(M)]));
  `);
  // TS 7.0.2 deja un identificador libre al bajar este RHS no
  // cualificado entre cuerpos fusionados; conservar la propiedad viva.
  const unqualified='namespace N{export const x=42;} namespace M{export import A=N;} namespace M{export import B=A;} console.log(M.B.x);';
  assert.equal(execute(emitTypeScriptSource(unqualified,path).code),'42');
});

it('I.3.M: cláusulas ambientales y alias externos de tipo no enlazan ni emiten require',()=>{
  const src=`
    import type External=require("missing");
    export import type PublicType=require("./missing.csc");
    declare module "vendor" {
      import Dep=require("unknown");
      interface Data { value:number }
      function create():Data;
      export = create;
    }
    declare namespace Ambient { import E=External.N; export import A=E; }
    export const result=42;
  `;
  const out=createCompatibleCompiler().compileSource(src,path);
  assert.deepEqual([...out.exports.keys()],['result']);
  assert.doesNotMatch(out.code,/require|vendor|Ambient|External|missing|PublicType/);
  assert.equal(execute(out.code+'\nconsole.log(result);'),'42');
  assert.deepEqual(out.map.sourcesContent,[src]);
});

it('I.3.M: no confunde el binding type, import normal o llamadas y propiedades require',()=>{
  const src='namespace N{export const x=42;} import type=N; const require={x:1}; console.log(type.x+require.x);';
  assert.equal(execute(emitTypeScriptSource(src,path).code),'43');
  const normal='import type from "x"; export {type};';
  const [imp]=parseTypeScriptSource(normal,path).body;
  assert.ok(imp.kind==='ImportDeclaration'&&!imp.typeOnly);
  assert.equal(emitTypeScriptSource(normal,path).code,emitEcmaSource(normal,path).code);
});

it('I.3.M: rechaza pérdidas semánticas CJS, alias ambiguos, colisiones y ciclos',()=>{
  for(const [src,msg] of [
    ['import X=require("pkg");',/CommonJS/],
    ['export import X=require("pkg");',/CommonJS/],
    ['export = 42;',/CommonJS/],
    ['export as namespace Global;',/\.d\.ts/],
    ['import type X=N.T;',/import type =/],
    ['namespace N{export type T=number;} import T=N.T;',/sin binder/],
    ['namespace N{export const n=1;export interface T{}} import T=N.T;',/sin binder/],
    ['import {N} from "./dep.csc"; import A=N.X;',/sin binder/],
    ['namespace N{export const x=1;} import X=N.x.y;',/propiedad de valor/],
    ['namespace N{export const x=1;} import X=N; const X=1;',/duplicada/],
    ['namespace N{export const x=1;} namespace M{ {var N=1;} import X=N.x; }',/namespace o enum/],
    ['import A=B;import B=A;',/cíclico/],
    ['namespace N{import X=require("pkg");}',/nivel de módulo/],
    ['declare module "vendor"{function f():void;export = f;export = f;}',/único export/],
    ['declare module "vendor"{export const x:number;export = x;}',/otras exportaciones/],
    ['declare namespace N{export = X;}',/nombre literal/],
    ['import type X=require(foo);',/cadena|literal|string/i],
  ] as const) reject(src,msg);
});

it('I.3.M: auditoría de fronteras sintácticas mantiene perfiles y diagnósticos',()=>{
  for(const src of ['const enum E{A}','@decorator class C{}','const el=<div/>;','using resource=acquire();',
    'namespace N{export const {x}={x:1};}','function f(x:number):number;']) {
    assert.throws(()=>parseTypeScriptSource(src,path),error=>['PARSER_ERROR','LEXER_ERROR'].includes(toCompilerDiagnostic(error).code),src);
  }
  for(const src of ['import A=N.X;','import type A=require("m");','export = A;','declare module "m"{export = A;}']) {
    assert.throws(()=>parseEcmaSource(src,path),error=>toCompilerDiagnostic(error).code==='PARSER_ERROR',src);
  }
});
