import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { it } from 'node:test';
import { createCompatibleCompiler, parseCompatibleDeclarationSource, resolveCompatibleModule,
  type CompatibleCompilerHost } from '../src/index.js';

const root=resolve('virtual','i6b'), file=(name:string)=>join(root,name);
const entry=file('src/main.csc');
const pkg='node_modules/contracts/';
const manifest=JSON.stringify({type:'module',exports:{'.':{types:'./index.d.mts',import:'./index.mjs'}}});
const sources:Record<string,string>={
  'src/main.csc': 'import { answer, twice, Box } from "contracts";\nimport type { Count } from "contracts";\nconst n:Count=twice(answer);\nconst b=new Box(n);\nconst m:number=b.value;\ntype Q=import("contracts").Count;\nconst q:Q=42;\ntype Literal=typeof import("contracts").answer;',
  [pkg+'package.json']:manifest,
  [pkg+'index.d.mts']:'export { answer, wide, twice, Box } from "./values.mjs";\nexport { Count } from "./types.mjs";',
  [pkg+'values.d.mts']:'import { Count } from "./types.mjs";\nexport const answer:42;\nexport const wide:number;\nexport function twice(n:Count):Count;\nexport class Box { constructor(value:Count); readonly value:Count; }',
  [pkg+'types.d.mts']:'type Count=number; export { Count };',
  [pkg+'index.mjs']:'throw Error("La implementación no se debe leer");',
};
function virtual(extra:Record<string,string>={}, canonicalPath?:CompatibleCompilerHost['canonicalPath']) {
  const values=new Map(Object.entries({...sources,...extra}).map(([name,value])=>[file(name),value]));
  const reads:string[]=[];
  const host:CompatibleCompilerHost={fileExists:path=>values.has(path),readFile(path) {
    reads.push(path);assert.ok(values.has(path),path);assert.ok(!path.endsWith('.mjs'),'no leer implementación');return values.get(path)!;
  },...(canonicalPath?{canonicalPath}:{})};
  return {values,reads,host,compiler:createCompatibleCompiler({host})};
}
it('I.6.B: parser de declaraciones independiente, firmas implícitas y fronteras localizadas',()=>{
  const text='export function f(x:number):number;\r\nexport class C { readonly n:number; }\r\nexport default function factory():C;';
  const ast=parseCompatibleDeclarationSource(text,file('api.d.ts'));
  assert.deepEqual(ast.body.map(n=>n.kind),['TsAmbientFunctionDeclaration','TsAmbientClassDeclaration','TsAmbientFunctionDeclaration']);
  assert.equal(ast.body[1].line,2);
  assert.throws(()=>parseCompatibleDeclarationSource('export function f(){return 1;}',file('bad.d.ts')),/\[Parser Error\]/);
  assert.throws(()=>parseCompatibleDeclarationSource('export const n:number=1;',file('bad.d.ts')),/Parser Error/);
  assert.throws(()=>parseCompatibleDeclarationSource('declare const n:number;',file('global.d.ts')),/módulo explícito/);
  assert.throws(()=>parseCompatibleDeclarationSource('export {}; declare global { interface X {} }',file('global.d.ts')),/ampliación global/);
  assert.throws(()=>parseCompatibleDeclarationSource('/// <reference types="node" />\nexport {};',file('ref.d.ts')),/referencias triples/);
});
it('I.6.B: paquetes y reexports transitivos alimentan tipos de valores, clases e import type',()=>{
  const {compiler,reads}=virtual();
  const old=compiler.checkTypesProject(entry);
  assert.equal(old.modules.length,1);assert.deepEqual(reads,[entry]);
  reads.length=0;
  const p=compiler.checkTypesProject(entry,undefined,{externalDeclarations:true,strictLocal:true});
  assert.deepEqual(p.diagnostics,[]);
  assert.equal(p.modules.length,4);assert.equal(p.semanticProject.modules.filter(m=>m.declarationFile).length,3);
  const main=p.moduleOf(entry)!;
  const n=main.symbols.find(s=>s.name==='n'&&s.space==='value')!;
  assert.equal(p.types[n.typeId].kind,'keyword');
  const literal=main.symbols.find(s=>s.name==='Literal'&&s.space==='type')!;
  assert.equal((p.types[literal.typeId] as {value?:unknown}).value,42);
  const req=p.semanticProject.moduleOf(entry)!.requests[0];
  assert.equal(req.target,file(pkg+'index.d.mts'));
  assert.equal(req.moduleResolution?.mode,'types');assert.ok(Object.isFrozen(req.moduleResolution));
  assert.equal(p.semanticProject.resolveExport(file(pkg+'index.d.mts'),'Count').target?.filePath,file(pkg+'types.d.mts'));
  assert.equal(p.semanticProject.moduleOf(file(pkg+'index.d.mts'))!.requests[0].moduleResolution?.reason,'declaration-substitution');
  assert.equal(reads.filter(r=>r.endsWith('index.d.mts')).length,1);
  assert.equal(compiler.compileProject(entry).modules.size,1);
  assert.equal(compiler.checkProject(entry).modules.get(entry)!.requests[0].target,null);
});
it('I.6.B: tipos reales rechazan asignaciones y argumentos incompatibles',()=>{
  const {compiler}=virtual({'src/main.csc':'import {twice,Box,answer,wide} from "contracts";\nimport type {Count} from "contracts";\nconst wrong:string=answer;\ntwice("bad");\nconst b=new Box(42);\nconst x:Count="bad";\nconst y:string=wide;\nnew Box("bad");'});
  const p=compiler.checkTypesProject(entry,undefined,{externalDeclarations:true});
  const errors=p.diagnostics.filter(d=>d.phase==='TypeChecker');
  assert.deepEqual(errors.map(d=>d.line),[3,4,6,7,8],JSON.stringify(p.diagnostics));
  assert.ok(errors.every(d=>d.filePath===entry));
  assert.equal(compiler.checkTypesProject(entry).diagnostics.length,0);
});
it('I.6.B: resolución relativa explícita, sustitución y overrides de declaración',()=>{
  const {host,compiler}=virtual({'src/main.csc':'import type {X} from "./local.d.ts";\nimport {v} from "./other.js";\nconst x:X=v;'});
  const overrides=new Map([[file('src/local.d.ts'),'export type X=42;'],[file('src/other.d.ts'),'export declare const v:42;']]);
  const p=compiler.checkTypesProject(entry,overrides,{externalDeclarations:true});
  assert.deepEqual(p.diagnostics,[]);
  assert.equal(p.modules.length,3);
  assert.equal(p.semanticProject.moduleOf(entry)!.requests[1].moduleResolution?.reason,'declaration-substitution');
  assert.equal(resolveCompatibleModule(entry,'./local.d.ts',{host,mode:'runtime'}).status,'deferred');
  const external=virtual({'node_modules/js-only/package.json':'{"exports":"./index.js"}',
    'node_modules/js-only/index.d.ts':'export type T=number;',
    'node_modules/legacy/package.json':'{"main":"index.cjs"}',
    'node_modules/legacy/index.d.cts':'export type U=string;'});
  assert.equal(resolveCompatibleModule(entry,'js-only',{host:external.host,mode:'types'}).target,file('node_modules/js-only/index.d.ts'));
  assert.equal(resolveCompatibleModule(entry,'legacy',{host:external.host,mode:'types'}).target,file('node_modules/legacy/index.d.cts'));
});
it('I.6.B: diagnósticos de contrato explícito, falta de @types diferida e identidad física',()=>{
  const {compiler}=virtual({'src/main.csc':'import type {A} from "./absent.d.ts";\nimport type {B} from "contracts/private";\nimport type {C} from "missing-package";\nimport type {D} from "bad";',
    'node_modules/bad/package.json':'{invalid'});
  const p=compiler.resolveProject(entry,undefined,{externalDeclarations:true});
  assert.deepEqual(p.diagnostics.map(d=>[d.code,d.line]),[['SEMANTIC_DECLARATION_RESOLUTION',1],['SEMANTIC_DECLARATION_RESOLUTION',2],['SEMANTIC_DECLARATION_RESOLUTION',4]]);
  assert.deepEqual(p.modules[0].imports.map(i=>i.resolution.status),['missing-module','missing-module','deferred-external','missing-module']);
  const aliased=virtual({'src/main.csc':'import type {Count} from "contracts"; import type {Count as X} from "./alias.d.ts";',
    'src/alias.d.ts':'export type Count=number;'},path=>path===file('src/alias.d.ts')?file(pkg+'index.d.mts'):path);
  assert.throws(()=>aliased.compiler.resolveProject(entry,undefined,{externalDeclarations:true}),/mismo archivo físico/);
});
it('I.6.B: CLI optativa y contrato de paquete contrastado con TypeScript y Node',()=>{
  const dir=mkdtempSync(join(tmpdir(),'craft-i6b-'));
  try{
    function put(name:string,text:string){const path=join(dir,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,text);}
    put('craftscript.json','{"profile":"compatible"}');
    put(pkg+'package.json',manifest);
    put(pkg+'index.d.mts','export function twice(n:number):number;');
    put(pkg+'index.mjs','export const twice=n=>n*2;');
    const good='import {twice} from "contracts"; const n:number=twice(21); console.log(n);';
    const bad='import {twice} from "contracts";\nconst n:string=twice(21);\ntwice("x");';
    put('good.csc',good);put('bad.csc',bad);put('good.mts',good);put('bad.mts',bad);
    const env={...process.env,FORCE_COLOR:'0'};
    const craft=(...args:string[])=>spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),resolve('src/cli.ts'),...args],{cwd:dir,env,encoding:'utf8',timeout:20000});
    const positive=craft('check','good.csc','--types','--external-declarations');
    assert.equal(positive.status,0,positive.stdout+positive.stderr);
    const negative=craft('check','bad.csc','--types','--external-declarations');
    assert.equal(negative.status,1,negative.stdout+negative.stderr);
    assert.deepEqual(JSON.parse(negative.stdout).diagnostics.map((d:{line:number})=>d.line),[2,3]);
    assert.equal(craft('check','bad.csc','--types').status,0);
    assert.equal(craft('check','good.csc','--external-declarations').status,1);
    const run=craft('run','good.csc');assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
    for(const name of ['good','bad']){
      const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit',
        '--target','es2022','--module','nodenext','--pretty','false',join(dir,name+'.mts')],{cwd:dir,encoding:'utf8',timeout:25000});
      assert.ifError(ts.error);
      if(name==='good') assert.equal(ts.status,0,ts.stdout+ts.stderr);
      else {assert.notEqual(ts.status,0);assert.deepEqual([...ts.stdout.matchAll(/bad\.mts\((\d+),\d+\): error TS/g)].map(m=>Number(m[1])),[2,3]);}
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
