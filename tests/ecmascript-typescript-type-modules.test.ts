import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic } from '../src/index.js';

const path=resolve('virtual','main.csc');
const compiler=createCompatibleCompiler();
const env={...process.env,FORCE_COLOR:'0'};
const tsc=resolve('node_modules/typescript/bin/tsc');
const node=(args:string[],cwd:string)=>{
  const child=spawnSync(process.execPath,args,{cwd,encoding:'utf8',env,timeout:25000});
  assert.ifError(child.error);assert.equal(child.status,0,child.stdout+child.stderr);
  return child.stdout.trim();
};

it('I.3.H: cláusulas exclusivamente de tipo conservan AST, atributos y rangos sin emitir',()=>{
  const text='// 😀\r\nimport type D from "./d.csc"; import type * as NS from "./n.csc"; import type {T as A} from "./a.csc" with {"resolution-mode":"import"}; export type {A as default}; export type {X as Y} from "./x.csc"; export type * from "./s.csc"; export type * as Z from "./z.csc";';
  const [d,n,a,local,reexport,star,ns]=parseTypeScriptSource(text,path).body;
  assert.ok(d.kind==='ImportDeclaration' && d.typeOnly && d.specifiers[0].kind==='ImportDefaultSpecifier');
  assert.equal(d.line,2);
  assert.equal(text.slice(d.start,d.end),'import type D from "./d.csc";');
  assert.ok(n.kind==='ImportDeclaration' && n.typeOnly && n.specifiers[0].kind==='ImportNamespaceSpecifier');
  assert.ok(a.kind==='ImportDeclaration' && a.typeOnly && a.attributes.length===1);
  assert.ok(local.kind==='ExportNamedDeclaration' && local.typeOnly && !local.source);
  assert.ok(reexport.kind==='ExportNamedDeclaration' && reexport.typeOnly && reexport.source?.value==='./x.csc');
  assert.ok(star.kind==='ExportAllDeclaration' && star.typeOnly && star.exported===null);
  assert.ok(ns.kind==='ExportAllDeclaration' && ns.typeOnly && ns.exported?.kind==='Identifier');
  const output=emitTypeScriptSource(text,path);
  assert.equal(output.code,'');
  assert.deepEqual(output.map.sourcesContent,[text]);
});

it('I.3.H: type/as contextuales, aliases y rangos de specifiers mixtos',()=>{
  const src='import type from "default"; import type from from "other"; import {type T as X, type as Y, type as as Z, type as as, type as W} from "m"; export {type T as A, type as B, type as as C, type as as, type} from "m";';
  const [d,t,i,e]=parseTypeScriptSource(src,path).body;
  assert.ok(d.kind==='ImportDeclaration' && !d.typeOnly && d.specifiers[0].local.name==='type');
  assert.ok(t.kind==='ImportDeclaration' && t.typeOnly && t.specifiers[0].local.name==='from');
  assert.ok(i.kind==='ImportDeclaration' && e.kind==='ExportNamedDeclaration');
  for(const s of [i.specifiers,e.specifiers]){
    assert.deepEqual(s.map(n=>!!n.typeOnly),[true,false,true,false,false]);
    assert.equal(src.slice(s[0].start,s[0].end),s===i.specifiers?'type T as X':'type T as A');
  }
  assert.equal(emitTypeScriptSource(src,path).code,'import type from "default";\nimport { type as Y, type as as, type as W } from "m";\nexport { type as B, type as as, type } from "m";\n');
  const single=parseTypeScriptSource('import {type as} from "m"; export {type as} from "m";',path).body;
  assert.ok(single[0].kind==='ImportDeclaration' && single[0].specifiers[0].typeOnly);
  assert.ok(single[1].kind==='ExportNamedDeclaration' && single[1].specifiers[0].typeOnly);
  const ordinary='import type from "m"; import {type as t} from "n"; export {type,t as as};';
  assert.deepEqual(parseTypeScriptSource(ordinary,path),parseEcmaSource(ordinary,path));
});

it('I.3.H: el grafo no carga cláusulas de tipo ni verifica sus nombres; namespace de valores intacto',()=>{
  const dep=resolve('virtual','dep.csc');
  const source='import type {Only} from "./missing.csc"; import {type Missing, value} from "./dep.csc"; export type {Only as value}; export type * from "./missing2.csc"; export type * as X from "./missing3.csc"; export {type Missing, value};';
  const graph=compiler.compileProject(path,new Map([[path,source],[dep,'export const value=42;']]));
  assert.equal(graph.modules.size,2);
  const main=graph.modules.get(path)!;
  assert.deepEqual(main.requests.map(r=>r.specifier),['./dep.csc']);
  assert.deepEqual([...main.exports.keys()],['value']);
  assert.deepEqual(graph.resolveExport(path,'Only'),{kind:'missing'});
  assert.deepEqual(graph.resolveExport(path,'X'),{kind:'missing'});
  assert.doesNotMatch(main.code,/missing|Missing|Only/);
  const copy=structuredClone(main.ast);
  assert.equal(emitEcmaProgram(main.ast,source,path).code,main.code);
  assert.deepEqual(main.ast,copy);
  assert.deepEqual(main.map.sourcesContent,[source]);
  assert.throws(()=>compiler.compileProject(path,new Map([[path,'import {Only} from "./dep.csc"; export {Only};'],[dep,'export type Only=number;']])),/ModuleLinker Error/);
});

it('I.3.H: listas inline vacías conservan solicitudes y efectos con verbatimModuleSyntax',()=>{
  const dep=resolve('virtual','side.csc'), only=resolve('virtual','types.csc');
  const source='import {type T} from "./side.csc"; export {type T} from "./side.csc"; export {type T}; import type {T} from "./types.csc";';
  const graph=compiler.compileProject(path,new Map([[path,source],[dep,'export type T=number; console.log("efecto");'],[only,'no se debe analizar !!!']]));
  const main=graph.modules.get(path)!;
  assert.equal(graph.modules.size,2);
  assert.deepEqual(main.requests.map(r=>r.specifier),['./side.csc','./side.csc']);
  assert.equal(main.code,'import {} from "./side.csc";\nexport {} from "./side.csc";\nexport {};\n');
  assert.equal(main.exports.size,0);
  assert.throws(()=>compiler.compileProject(path,new Map([[path,'import {type T} from "./missing.csc";']])),/ModuleLinker Error/);
});

it('I.3.H: TypeScript estricto y verbatimModuleSyntax coinciden en imports mixtos, reexports y efectos',()=>{
  const sources:Record<string,string>={
    main:'import type {T} from "./types.csc"; import {type T as Alias, value as n} from "./dep.csc"; import {type T as Side} from "./side.csc"; export type * from "./types.csc"; export type * as Tipos from "./types.csc"; export {type Alias, n}; export {type T as Otro} from "./side.csc"; const r:T=n*2; console.log(r);',
    dep:'export type T=number; export const value=21; console.log("dep");',
    side:'export type T=number; console.log("side");',
    types:'export type T=number; console.log("NO EJECUTAR");',
  };
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i3h-'));
  try{
    for(const [name,source] of Object.entries(sources))writeFileSync(join(dir,name+'.mts'),source.replaceAll('.csc"','.mjs"'));
    node([tsc,'--ignoreConfig','--strict','--verbatimModuleSyntax','--target','es2022','--module','nodenext','--pretty','false',join(dir,'main.mts')],dir);
    const expected=node([join(dir,'main.mjs')],dir);
    assert.equal(expected,'dep\nside\n42');
    const paths=new Map(Object.entries(sources).map(([name,source])=>[resolve(dir,name+'.csc'),source]));
    const graph=compiler.compileProject(resolve(dir,'main.csc'),paths);
    assert.equal(graph.modules.size,3);
    for(const mod of graph.modules.values()){
      const code=emitEcmaProgram(mod.ast,paths.get(mod.filePath)!,mod.filePath,{rewriteModuleSpecifier(s){return s.value.replace('.csc','.craft.mjs');}}).code;
      writeFileSync(mod.filePath.replace('.csc','.craft.mjs'),code);
    }
    assert.equal(node([join(dir,'main.craft.mjs')],dir),expected);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('I.3.H: exportaciones y bindings de valor conservan sus diagnósticos; tipos se reservan al binder',()=>{
  for(const source of [
    'import type {T} from "x"; export {T};',
    'export type {T}; export {T};',
    'const n=1; export {n}; export {n};',
    'import {n,n} from "x";',
    'import {type T,n} from "x"; const n=1;'
  ])assert.throws(()=>parseTypeScriptSource(source,path),/Parser Error/);
  const src='import type {X} from "x"; const X=42; export type {X}; export {X};';
  assert.equal(emitTypeScriptSource(src,path).code,'const X = 42;\nexport { X };\n');
});

it('I.3.H: sintaxis incompleta, ECMAScript/MJS estrictos y barreras de directivas',()=>{
  for(const source of ['import type {T as} from "m";','import type * from "m";','import type {T} from ;','export type * as from "m";','export type {T as};','export type *;','import {type T as} from "m";','export {type T as} from "m";','function f(){import type T from "m";}']){
    assert.throws(()=>parseTypeScriptSource(source,path),error=>{
      const d=toCompilerDiagnostic(error);
      return d.code==='PARSER_ERROR' && d.filePath===path && d.line!>=1 && d.column!>=1;
    },source);
  }
  for(const source of ['import type T from "m";','import {type T} from "m";','export type {T};','export {type T} from "m";','export type * from "m";']){
    assert.throws(()=>parseEcmaSource(source,path),/Parser Error/);
    assert.throws(()=>compiler.parseSource(source,resolve('virtual','strict.mjs')),/Parser Error/);
  }
  const output=emitTypeScriptSource('import type T from "m"; "use strict"; export type {T};',path);
  assert.equal(output.code,'("use strict");\n');
  assert.equal(emitEcmaSource(output.code,path).code,output.code);
});
