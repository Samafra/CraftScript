import assert from 'node:assert/strict';
import { it } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { createCompatibleCompiler, emitCompatibleDeclarations, parseCompatibleDeclarationSource } from '../src/index.js';

const emit=(source:string)=>emitCompatibleDeclarations(source,'virtual.csc').code;
it('I.6.D: superficie pública, dependencias privadas, literales y exportaciones indirectas',()=>{
  const code=emit('type Internal={n:number}; type Unused=string; const hidden=42; const unused=()=>{}; export function f(x:Internal):number{return x.n;} export {hidden as answer}; export let size=3; export default hidden;');
  assert.match(code,/type Internal=/);assert.doesNotMatch(code,/Unused|unused|return x/);
  assert.match(code,/declare const hidden: 42;/);assert.match(code,/export declare let size: number;/);
  assert.match(code,/export \{hidden as answer\}/);assert.match(code,/export \{ hidden as default \}/);
  assert.ok(parseCompatibleDeclarationSource(code,'api.d.mts').body.length>0);
  assert.equal(emit('function privateFn(){return 1;}'),'\nexport {};\n');
});
it('I.6.D: firmas genéricas, sobrecargas, parámetros por defecto y clases sin cuerpos',()=>{
  const code=emit('export function id<T>(v:T):T{return v;} export function f(x:number):number; export function f(x:string):string; export function f(x:any):any{return x;} export function defaults(a:number=1,b:string):string{return b;} export class Box<T>{constructor(public readonly value:T){} read():T{return this.value;}}');
  assert.match(code,/function id<T>\(v: T\): T;/);
  assert.equal((code.match(/function f\(/g)??[]).length,2);assert.doesNotMatch(code,/any|return/);
  assert.match(code,/defaults\(a: \(number\) \| undefined, b: string\): string/);
  assert.match(code,/public readonly value: T;/);assert.match(code,/constructor\(value: T\);/);
  assert.match(code,/read\(\): T;/);
  assert.match(emit('const base=40; export enum E{A=base+1,B,C="x"}'),/A = 41, B = 42, C = "x"/);
});
it('I.6.D: reexports, alias, import types y reescritura AST de specifiers',()=>{
  const source='import type {X} from "./dep.csc"; export type T=X; export type Q=import("./dep.csc").X; export {v} from "./dep.csc"; export type Text="./dep.csc";';
  const compiler=createCompatibleCompiler({host:{fileExists(){throw Error('IO');},readFile(){throw Error('IO');}}});
  const result=compiler.emitDeclarations(source,'main.csc',{rewriteModuleSpecifier:l=>l.value.replace(/\.csc$/,'.mjs')});
  assert.equal((result.code.match(/dep\.mjs/g)??[]).length,3);assert.match(result.code,/type Text="\.\/dep\.csc"/);
  assert.ok(Object.isFrozen(result));
});
it('I.6.D: límites sin any inventado, rango localizado y dependencias no emitibles',()=>{
  for(const source of ['export function f(x:number){return x;}','export const x={a:1};','export class C{f(){return 1;}}','export namespace N { export const x=42; }','const {x}={x:1}; export {x};']){
    assert.throws(()=>emit(source),/Declaraciones|Parser Error/,source);
  }
  assert.match(emit('export const x:any={a:1};'),/x: any/);
});
function fixture(callback:(dir:string,put:(path:string,source:string)=>void,cli:(...args:string[])=>SpawnSyncReturns<string>)=>void){
  const dir=mkdtempSync(join(tmpdir(),'craft-i6d-'));
  try{
    const put=(name:string,source:string)=>{const path=join(dir,name);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,source);};
    put('craftscript.json','{"profile":"compatible"}');
    const cli=(...args:string[])=>spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),resolve('src/cli.ts'),...args],{cwd:dir,encoding:'utf8',env:{...process.env,FORCE_COLOR:'0'},timeout:25000});
    callback(dir,put,cli);
  }finally{rmSync(dir,{recursive:true,force:true});}
}
it('I.6.D: build multiarchivo y consumo cruzado TypeScript, CraftScript y Node',()=>fixture((dir,put,cli)=>{
  put('src/types.csc','export interface Input { value:number }');
  put('src/impl.csc','export function twice(n:number):number{return n*2;}');
  put('src/main.csc','import type {Input} from "./types.csc"; import {twice} from "./impl.csc"; export function run(input:Input):number{return twice(input.value);} export type {Input} from "./types.csc";');
  const pkg='node_modules/example';
  put(pkg+'/package.json','{"type":"module","exports":{"types":"./main.d.mts","import":"./main.mjs"}}');
  const result=cli('build','src/main.csc','--declaration','-o',pkg);
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.ok(existsSync(join(dir,pkg,'types.d.mts')));assert.ok(!existsSync(join(dir,pkg,'types.mjs')));
  assert.match(readFileSync(join(dir,pkg,'main.d.mts'),'utf8'),/\.\/types\.mjs/);
  assert.doesNotMatch(readFileSync(join(dir,pkg,'main.d.mts'),'utf8'),/\.csc/);
  const good='import {run} from "example"; import type {Input} from "example"; const input:Input={value:21}; const n:number=run(input); console.log(n);';
  const bad='import {run} from "example";\nconst n:string=run({value:21});\nrun({value:"bad"});';
  for(const [name,source] of [['good',good],['bad',bad]]){
    put(name+'.csc',source);put(name+'.mts',source);
    const craft=cli('check',name+'.csc','--types','--external-declarations');
    assert.equal(craft.status,name==='good'?0:1,craft.stdout+craft.stderr);
    if(name==='bad')assert.deepEqual(JSON.parse(craft.stdout).diagnostics.map((d:{line:number})=>d.line),[2,3]);
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--pretty','false',join(dir,name+'.mts')],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.equal(ts.status===0,name==='good',ts.stdout+ts.stderr);
    if(name==='bad')assert.deepEqual([...ts.stdout.matchAll(/bad\.mts\((\d+),\d+\): error TS/g)].map(m=>Number(m[1])),[2,3]);
  }
  const run=cli('run','good.csc');assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
}));
it('I.6.D: opción explícita, no se escribe salida parcial ante contrato inválido o ajeno',()=>fixture((dir,put,cli)=>{
  put('main.csc','export const n={value:42};');
  assert.equal(cli('build','main.csc','--declaration','-o','bad').status,1);
  assert.ok(!existsSync(join(dir,'bad')));
  assert.equal(cli('build','main.csc','-o','normal').status,0);
  assert.ok(!existsSync(join(dir,'normal/main.d.mts')));
  put('main.csc','export const n=42;');put('owned/main.d.mts','// ajeno');
  assert.equal(cli('build','main.csc','--declaration','-o','owned').status,1);
  assert.equal(readFileSync(join(dir,'owned/main.d.mts'),'utf8'),'// ajeno');
  assert.ok(!existsSync(join(dir,'owned/main.mjs')));
  const renamed=cli('build','main.csc','--declaration','-o','renamed.mjs','--no-map');
  assert.equal(renamed.status,0,renamed.stdout+renamed.stderr);assert.ok(existsSync(join(dir,'renamed.d.mts')));
}));
