import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic } from '../src/index.js';

const path=resolve('virtual','namespaces.csc');
function execute(source:string):string {
  const child=spawnSync(process.execPath,['--input-type=module','-'],{input:source,encoding:'utf8',timeout:10000,env:{...process.env,FORCE_COLOR:'0'}});
  assert.ifError(child.error);assert.equal(child.status,0,child.stderr+'\n'+source);
  return child.stdout.trim();
}
function reference(source:string):string {
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i3l-'));
  try {
    const input=join(dir,'reference.mts');writeFileSync(input,source);
    const child=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict',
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

it('I.3.L: AST de namespaces punteados, module contextual y rangos ambientales',()=>{
  const src='// 😀\r\nexport namespace A.B { export const x=42; } declare module "vendor" { export const n:number; } declare global { interface Window { x:number } } module M { export type T=number }';
  const [a,vendor,global,m]=parseTypeScriptSource(src,path).body;
  assert.ok(a.kind==='TsNamespaceDeclaration'&&a.exported&&!a.ambient);
  assert.equal(a.line,2);assert.equal(src.slice(a.start,a.end),'export namespace A.B { export const x=42; }');
  assert.ok(a.body.kind==='TsNamespaceDeclaration'&&a.body.id.name==='B'&&a.body.exported);
  assert.ok(a.body.body.kind==='BlockStatement');
  assert.ok(vendor.kind==='TsAmbientModuleDeclaration'&&vendor.name?.value==='vendor'&&vendor.body?.body[0].kind==='TsAmbientVariableDeclaration');
  assert.ok(global.kind==='TsAmbientModuleDeclaration'&&global.global&&global.name===null);
  assert.ok(m.kind==='TsNamespaceDeclaration'&&m.keyword==='module');
  assert.throws(()=>parseEcmaSource(src,path));
  assert.equal(execute(emitTypeScriptSource('const namespace=1,module=2;console.log(namespace+module);',path).code),'3');
  assert.equal(execute(emitTypeScriptSource('module Legacy {export const x=42;} console.log(Legacy.x);',path).code),'42');
});

it('I.3.L: comparación TS de propiedades vivas, fusiones, closures y tipos',()=>{
  differential(`
    export namespace N {
      export interface Data {n:number}
      export type Num=number;
      export const x=21; export let y=1; export var z=2;
      export let unset:number;
      const privateData=5;
      export function f(a=1){y+=a;return x+y+z+privateData;}
      export function future(){return later;}
      export class C { static n=x; method(){return y;} }
      export enum E { A=1,B }
      export namespace Inner {export const k=3;export function g(){return x+k;}}
    }
    export namespace N {
      export let later=7; export function update(){y++;unset=42;return f()+Inner.g()+E.B;}
      export namespace Inner {export function h(){return k+y;}}
    }
    const before=Object.keys(N);
    N.y=10;
    console.log(JSON.stringify([N.update(),new N.C().method(),N.future(),N.Inner.h(),N.unset,before,N.E[2]]));
  `);
});

it('I.3.L: comparación TS de namespace anidado, alias único y ámbitos de referencia',()=>{
  differential(`
    const __craft_ns_0=100;
    namespace A.B { export let x=2; export function f(){return {x};} export function write(){({x}={x:5});} }
    namespace A {export namespace B {export function shadow(x:number){return x;} export function read(){return x;}
      export function variants(){ const before=x; {let x=9; if(x!==9)throw Error();} const o={x, [x]:x, method(x:number){return x;}};
        const arrow=(x=3)=>x; const get=()=>x; const scoped=()=>{var x=8;return x;};
        let sum=0; for(let x=0;x<2;x++)sum+=x; try{throw 4;}catch(x){sum+=x as number;}
        class C { static n=x; method(x:number){return x;} }
        return [before,o.x,o[before],o.method(11),arrow(),get(),scoped(),sum,C.n,new C().method(6)];
      }
    }}
    namespace Alias {export const result=A.B.read();}
    A.B.write(); console.log(JSON.stringify([A.B.f(),A.B.shadow(4),A.B.variants(),Alias.result,__craft_ns_0]));
  `);
});

it('I.3.L: namespaces de tipos y módulos ambientales no crean solicitudes ni valores ESM',()=>{
  const src=`
    export namespace Types { export interface Data {value:number} export namespace More {export type T=string} }
    export namespace Empty {}
    declare namespace Ambient { const n:number; function f(x:number):number; namespace Inner {class C {x:number}} }
    declare module "vendor" { import type {Other} from "./absent.csc"; export interface Data {n:number} export function f(x:Other):number; export {Other}; }
    declare module "untouched";
    declare global { interface Window {craft:number} }
    export namespace Runtime { export const n=42; }
    export const v:Types.Data={value:Runtime.n};
  `;
  const out=createCompatibleCompiler().compileSource(src,path);
  assert.deepEqual([...out.exports.keys()],['Runtime','v']);
  assert.doesNotMatch(out.code,/Ambient|Types|Empty|vendor|untouched|absent|Window/);
  assert.match(out.code,/export var Runtime;/);
  assert.deepEqual(out.map.sourcesContent,[src]);
  assert.equal(execute(out.code+'\nconsole.log(v.value);'),'42');
});

it('I.3.L: declaraciones privadas no se exportan y fusión de namespace local reutiliza el objeto',()=>{
  differential(`
    namespace N {const hidden=6; export function first(){return hidden;} export namespace Child {export const a=3;}}
    namespace N {const hidden=7; export function second(){return hidden;} export namespace Child {export const b=a+1;}}
    namespace N {export type T=number;}
    console.log(JSON.stringify([Object.keys(N),N.first(),N.second(),N.Child]));
  `);
});

it('I.3.L: diagnósticos acotados, sin aceptar transformaciones aún pendientes',()=>{
  for(const src of [
    'namespace N { export const {x}={x:1}; }',
    'class N{} namespace N {export const x=1;}',
    'namespace N {export const x=1;} enum N {A}',
    'export namespace N {export const x=1;} namespace N {export const y=2;}',
    'namespace N {export const x=1;} namespace N {export function x(){}}',
    'namespace N {import {x} from "x";}',
    'namespace N {export {x};}',
    'namespace N {export default 1;}',
    'function f(){namespace N {export const x=1;}}',
    'declare module "vendor" {console.log(1);}',
    'namespace N{export const enum E{A}}',
    'namespace N{export function f(x:number):number;}',
    'declare module "vendor" {enum E {A=f()}}',
  ]) assert.throws(()=>parseTypeScriptSource(src,path),error=>{
    assert.equal(toCompilerDiagnostic(error).code,'PARSER_ERROR',src);return true;
  },src);
});

it('I.3.L: cuerpos vacíos o ambientales y variables sin inicializador preservan la instanciación',()=>{
  differential(`
    namespace Pure { export interface I{} }
    namespace AmbientOnly { declare namespace A{ const x:number; } }
    namespace Uninitialized { export let x:number; }
    namespace N { export let fn=({fn(){return this;}}).fn; export function local(){return (fn() as unknown)===N;} }
    namespace N { export function merged(){return (fn() as unknown)===N;} }
    console.log(JSON.stringify([Object.keys(AmbientOnly),Object.keys(Uninitialized),N.local(),N.merged()]));
  `);
});
