import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, parseTypeScriptSource, resolveCompatibleProgram, resolveCompatibleSource,
  type CompatibleResolution, type BinderReference, type ReferenceRole } from '../src/index.js';

const path=resolve('virtual','references.csc');
const analyze=(source:string,strictLocal=false)=>resolveCompatibleSource(source,path,{strictLocal});
function uses(r:CompatibleResolution,name:string,role?:ReferenceRole):BinderReference[] {
  return r.references.filter(x=>x.name===name&&(!role||x.role===role));
}
function kinds(r:CompatibleResolution,ref:BinderReference) {
  return ref.declarationIndices.map(i=>r.symbols[ref.symbolId!].declarations[i].kind);
}
function freeze<T>(x:T):T {
  if(x&&typeof x==='object'&&!Object.isFrozen(x)) {
    for(const v of Object.values(x)) freeze(v);
    Object.freeze(x);
  }
  return x;
}
function tsCheck(source:string) {
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i4b-'));
  try {
    const input=join(dir,'reference.mts');writeFileSync(input,source);
    const child=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict',
      '--noEmit','--target','es2022','--module','nodenext','--pretty','false',input],
      {cwd:dir,encoding:'utf8',timeout:25000,env:{...process.env,FORCE_COLOR:'0'}});
    assert.ifError(child.error);return {status:child.status,output:child.stdout+child.stderr};
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it('I.4.B: selección por espacio, sombreado independiente, contribuciones e identidad AST',()=>{
  const source='// 😀\r\ntype X=number;const X=42;function f(){type X=string;const a=X;return a;} function g(){const X=true;let a:X=1;return X;}';
  const ast=freeze(parseTypeScriptSource(source,path));
  const r=resolveCompatibleProgram(ast,path,{strictLocal:true});
  assert.deepEqual(r.diagnostics,[]);
  const root=r.ownSymbol(r.rootScopeId,'X','type')!;
  const reads=uses(r,'X','read'),types=uses(r,'X','type');
  assert.equal(reads[0].symbolId,root.id);
  assert.deepEqual(kinds(r,reads[0]),['const']);
  assert.equal(types[0].symbolId,root.id);
  assert.deepEqual(kinds(r,types[0]),['type-alias']);
  assert.notEqual(reads[1].symbolId,root.id);
  assert.equal(reads[0].range.line,2);
  assert.equal(source.slice(reads[0].range.start,reads[0].range.end),'X');
  const fn=ast.body[2];assert.ok(fn.kind==='FunctionDeclaration');
  const decl=fn.body.body[1];assert.ok(decl.kind==='VariableDeclaration');
  const id=decl.declarations[0].init!;assert.equal(id.kind,'Identifier');
  assert.equal(r.referenceOf(id),reads[0]);assert.equal(r.symbolOfDeclaration(id),undefined);
  assert.equal(r.referenceOf(decl.declarations[0].id),undefined);
  const copy=structuredClone(ast),other=resolveCompatibleProgram(copy,path,{strictLocal:true});
  assert.equal(JSON.stringify(r),JSON.stringify(other));assert.equal(other.referenceOf(id),undefined);
  assert.ok(Object.isFrozen(r)&&Object.isFrozen(r.references)&&Object.isFrozen(reads[0].path)&&Object.isFrozen(reads[0].declarationIndices));
  const ts=tsCheck(source);assert.equal(ts.status,0,ts.output);
});

it('I.4.B: funciones, hoisting, parámetros no simples y arguments implícito',()=>{
  const r=analyze(`
    const outer=1;
    function f(a=outer){const next=()=>arguments;var outer=2;return outer+a;}
    function g(){return later;var later=1;}
    const callback=function Internal(){return Internal;};
    const ctor=class Self{method(){return Self;}};
    const outside=()=>arguments;
  `);
  assert.deepEqual(r.diagnostics,[]);
  assert.equal(uses(r,'outer')[0].symbolId,r.ownSymbol(r.rootScopeId,'outer','value')!.id);
  assert.notEqual(uses(r,'outer')[1].symbolId,uses(r,'outer')[0].symbolId);
  assert.equal(uses(r,'later')[0].status,'resolved');
  assert.equal(uses(r,'Internal')[0].status,'resolved');
  assert.equal(uses(r,'Self')[0].status,'resolved');
  assert.deepEqual(uses(r,'arguments').map(x=>x.status),['deferred-implicit','unresolved']);
});

it('I.4.B: namespaces fusionados y enum; la raíz conserva su identidad en I.4.C',()=>{
  const r=analyze(`
    namespace N {const hidden=1;export const shared=42;export interface T{}}
    namespace N {export function f(){return shared+hidden;}}
    namespace N {const hidden=2;export function g(){return hidden;}}
    enum E {A=1,B=A+1}
    const result=N.f();type Q=N.T;
  `);
  assert.equal(uses(r,'shared')[0].status,'resolved');
  assert.equal(r.scopes[r.symbols[uses(r,'shared')[0].symbolId!].scopeId].kind,'namespace-exports');
  assert.deepEqual(uses(r,'hidden').map(x=>x.status),['unresolved','resolved']);
  assert.deepEqual(kinds(r,uses(r,'A')[0]),['enum-member']);
  const q=uses(r,'N','namespace-qualifier')[0];
  assert.deepEqual(q.path,['N','T']);assert.equal(q.qualifiedTailDeferred,false);
  assert.equal(q.target.status,'resolved');
  assert.equal(q.matchedSpace,'namespace');assert.equal(q.status,'resolved');
  assert.deepEqual(uses(r,'T'),[]);assert.deepEqual(uses(r,'f'),[]);
});

it('I.4.B: genéricos, mapped e infer solo visible en rama verdadera',()=>{
  const r=analyze('type R=string;type M<T>={[K in keyof T as K]:T[K]};type C<T>=T extends [infer R,R]?R:R;');
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(uses(r,'K').map(x=>kinds(r,x)),[['mapped-parameter'],['mapped-parameter']]);
  assert.ok(uses(r,'T').every(x=>kinds(r,x)[0]==='type-parameter'));
  assert.deepEqual(uses(r,'R').map(x=>kinds(r,x)),[['type-alias'],['infer-parameter'],['type-alias']]);
});

it('I.4.B: nombres de propiedad, etiquetas, shorthand, escrituras y claves computadas',()=>{
  const r=analyze(`
    let x=1;const key="a";const obj={x,plain:x,[key]:x,method(){return x;}};
    ({plain:x,[key]:x}=obj);x+=1;x++;obj[key]=x;
    label:{break label;} type Tuple=[tag:number];
    type Shape={plain:number;[key]:number};class C{#secret=1; get prop(){return this.#secret;}}
    for(x of [1]){x=x+1;}
  `,true);
  assert.deepEqual(r.diagnostics,[]);
  for(const name of ['plain','method','label','tag','secret','prop']) assert.deepEqual(uses(r,name),[]);
  assert.equal(uses(r,'x','write').length,4);
  assert.equal(uses(r,'x','read-write').length,2);
  assert.equal(uses(r,'obj','write').length,0);
  assert.equal(uses(r,'key','computed-type-key').length,1);
  assert.ok(uses(r,'key').every(x=>x.status==='resolved'));
});

it('I.4.B: aliases, import type, typeof y exports sin consultar módulos',()=>{
  const compiler=createCompatibleCompiler({host:{fileExists(){throw Error('host inesperado');},readFile(){throw Error('host inesperado');}}});
  const r=compiler.resolveSource(`
    import type {T} from "missing";import {V} from "missing";import * as NS from "missing";
    type Q=typeof T;type U=T;type W=NS.Member;type Remote=import("missing").External;
    const value=V;const bad=T;export type {V};export {V as renamed};
    export {External as Other} from "missing"; export * from "missing";
  `,path);
  assert.deepEqual(uses(r,'T').map(x=>[x.role,x.status]),
    [['type-query','deferred-alias'],['type','deferred-alias'],['read','wrong-space']]);
  assert.ok(uses(r,'V').every(x=>x.status==='deferred-alias'));
  assert.deepEqual(uses(r,'NS')[0].path,['NS','Member']);
  for(const name of ['Member','External','Other','renamed']) assert.deepEqual(uses(r,name),[]);
  assert.deepEqual(r.diagnostics.map(d=>d.code),['BINDER_REFERENCE_WRONG_SPACE']);
});

it('I.4.B: predicados apuntan a parámetros de la propia firma',()=>{
  const r=analyze(`
    const outer=42;
    function guard(x:unknown):x is number{return true;}
    type Guard=(p:unknown)=>p is number;
    function invalid(x:unknown):outer is number{return true;}
    interface Shape{test():this is Shape}
  `);
  assert.deepEqual(kinds(r,uses(r,'x','predicate')[0]),['parameter']);
  assert.deepEqual(kinds(r,uses(r,'p','predicate')[0]),['signature-parameter']);
  assert.deepEqual(r.diagnostics.map(d=>d.code),['BINDER_INVALID_PREDICATE_PARAMETER']);
  assert.equal(uses(r,'outer','predicate')[0].symbolId,null);
  assert.deepEqual(uses(r,'this'),[]);
  const ts=tsCheck('const outer=42; function invalid(x:unknown):outer is number{return true;}');
  assert.notEqual(ts.status,0);assert.match(ts.output,/TS1225/);
});

it('I.4.B: diagnóstico opt-in mundo cerrado, globales pendientes y pipeline sin cambios',()=>{
  const source='type O=number;const v=1;const n=O;type X=v;console.log(missing);';
  const r=analyze(source),strict=analyze(source,true);
  assert.deepEqual(r.diagnostics,[]);
  assert.equal(uses(r,'O')[0].status,'wrong-space');
  assert.equal(uses(r,'v')[0].status,'wrong-space');
  assert.ok(strict.references.every((r,i)=>i===r.id&&(i===0||strict.references[i-1].range.start<=r.range.start)));
  for(const d of strict.diagnostics) if('referenceId' in d) {
    assert.deepEqual(strict.references[d.referenceId].range,d.range);
  }
  assert.deepEqual(strict.diagnostics.map(d=>d.code),[
    'BINDER_REFERENCE_WRONG_SPACE','BINDER_REFERENCE_WRONG_SPACE',
    'BINDER_UNRESOLVED_REFERENCE','BINDER_UNRESOLVED_REFERENCE']);
  assert.doesNotThrow(()=>createCompatibleCompiler().compileSource(source,path));
  assert.equal(resolveCompatibleSource('let x=1;x++;',resolve('virtual.mjs'),{strictLocal:true}).diagnostics.length,0);
  assert.throws(()=>resolveCompatibleSource('let x:number=1;',resolve('virtual.mjs')));
});

it('I.4.B: claves y herencia ambientales no son ejecuciones de alias type-only',()=>{
  const r=analyze(`
    import type {sym,C} from "missing";
    type T={[sym]:number};declare class D extends C {[sym]:number}
    abstract class E {abstract [sym]:number}
    class X {declare [sym]:number}
    class Runtime extends C {}
    const obj={[sym]:1};
  `);
  assert.deepEqual(uses(r,'sym','computed-type-key').map(x=>x.status),Array(4).fill('deferred-alias'));
  assert.equal(uses(r,'C','heritage-value')[0].status,'deferred-alias');
  assert.equal(uses(r,'C','read')[0].status,'wrong-space');
  assert.equal(uses(r,'sym','read')[0].status,'wrong-space');
  assert.deepEqual(r.diagnostics.map(d=>d.code),Array(2).fill('BINDER_REFERENCE_WRONG_SPACE'));
});

it('I.4.B: IDs y diagnósticos ordenados por origen aun con anotaciones después del init en el AST',()=>{
  const r=analyze('const x:MissingType=missingValue;',true);
  assert.deepEqual(r.references.map(x=>[x.name,x.id]),[['MissingType',0],['missingValue',1]]);
  assert.deepEqual(r.diagnostics.map(d=>'referenceId' in d?d.referenceId:null),[0,1]);
  const ast=parseTypeScriptSource('type X=number;const X=1;const y:X=X;',path);
  const resolved=resolveCompatibleProgram(ast,path,{strictLocal:true});
  assert.deepEqual(resolved.references.map(x=>x.matchedSpace),['type','value']);
});
