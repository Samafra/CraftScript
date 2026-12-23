import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler,type CompatibleTypeProject } from '../src/index.js';

const file=resolve('virtual','i5f','main.csc'),dep=resolve('virtual','i5f','dep.csc');
const compiler=createCompatibleCompiler({host:{fileExists(){throw Error('host');},readFile(){throw Error('host');}}});
const project=(source:string,dependency?:string)=>compiler.checkTypesProject(file,new Map([[file,source],...(dependency?[[dep,dependency] as const]:[])]));
function type(p:CompatibleTypeProject,name:string,space:'type'|'value'='type'){
  const s=p.moduleOf(file)!.symbols.find(s=>s.name===name&&s.space===space);assert.ok(s,name);return p.types[s.typeId];
}
function keyword(p:CompatibleTypeProject,name:string,expected:string,space:'type'|'value'='type'){
  const t=type(p,name,space);assert.ok(t.kind==='keyword'&&t.name===expected,name);
}
function oracle(source:string){
  const dir=mkdtempSync(join(tmpdir(),'craft-i5f-'));
  try{
    const path=join(dir,'main.mts');writeFileSync(path,source);
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--pretty','false',path],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(ts.error);assert.ok(ts.status===0||ts.status===1,ts.stdout+ts.stderr);
    return {status:ts.status,lines:[...ts.stdout.matchAll(/\((\d+),\d+\): error TS\d+:/g)].map(m=>Number(m[1])),output:ts.stdout};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
it('I.5.F: alias, interfaces, defaults y restricciones frente a TS 7.0.2',()=>{
  const source=[
    'type Box<T extends number=number>={value:T};',
    'interface Pair<T,U=T>{a:T;b:U;}',
    'interface Other<T> extends Pair<T>{c:T[];}',
    'const good:Box={value:42};const same:Box<number>=good;',
    'const bad:Box={value:"text"};',
    'type Wrong=Box<string>;',
    'type Missing=Pair;',
    'type Many=Pair<number,string,boolean>;',
    'const goodPair:Other<number>={a:1,b:2,c:[3]};',
    'const badPair:Other<number>={a:1,b:"x",c:[3]};',
    'type BadDefault<T extends number=string>=T;',
    'type Link<T,U extends T>=U;type GoodLink=Link<number,42>;',
    'type BadLink=Link<number,string>;',
  ].join('\n');
  const p=project(source),ts=oracle(source);
  assert.equal(ts.status,1,ts.output);assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
  assert.equal(p.diagnostics.length,7);
});
it('I.5.F: sustitución explícita de llamadas y especialización de valores frente a TS',()=>{
  const source=[
    'function id<T>(v:T):T{return v;}',
    'declare function select<T extends number>(v:T):T;',
    'const n=id<number>(42);const s=id<string>("x");const fixed=id<number>;',
    'const z=fixed(42);',
    'const bad:string=id<number>(42);',
    'id<number>("x");',
    'select<string>("x");',
    'id<number,string>(1);',
    'id<number>();',
    'const inferred=id(42);',
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,1,ts.output);
  assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);assert.equal(p.diagnostics.length,5);
  for(const name of ['n','z'])keyword(p,name,'number','value');keyword(p,'s','string','value');
  assert.equal(type(p,'fixed','value').kind,'function');assert.equal(type(p,'inferred','value').kind,'deferred');
});
it('I.5.F: composición de arrays, tuplas, readonly, uniones y registros',()=>{
  const source='type Box<T>={readonly v:readonly T[];p:[T,T?];x:T|null;fn:(x:T)=>T};type Wrap<U>=Box<U>;type N=Wrap<number>;type Expected={readonly v:readonly number[];p:[number,number?];x:number|null;fn:(x:number)=>number};';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);assert.equal(type(p,'N').id,type(p,'Expected').id);
});
it('I.5.F: imports ESM, alias de parámetros y tipos por import()',()=>{
  const p=project('import {id as f} from "./dep.csc";import type {Box as B} from "./dep.csc";type A=B<number>;type Q=import("./dep.csc").Box<number>;const n=f<number>(42);type Expected={v:number};',
    'export type Box<T>={v:T};export function id<T>(x:T):T{return x;}');
  assert.deepEqual(p.diagnostics,[]);assert.equal(type(p,'A').id,type(p,'Expected').id);assert.equal(type(p,'Q').id,type(p,'A').id);keyword(p,'n','number','value');
});
it('I.5.F: restricciones de parámetros encadenadas y defaults dependientes',()=>{
  const source='type A<T extends number,U extends T=T>={t:T;u:U};type B<X extends number>=A<X>;type N=B<42>;type E={t:42;u:42};';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);assert.equal(type(p,'N').id,type(p,'E').id);
});
it('I.5.F: firmas genéricas como tipo, sin inferir su asignabilidad polimórfica',()=>{
  const p=project('type F=<T>(x:T)=>T;type G=<U>(x:U)=>U;declare const make:F;const plain=make<number>;const n=plain(42);');
  const a=type(p,'F'),b=type(p,'G');assert.equal(a.kind,'generic');assert.equal(b.kind,'generic');
  assert.equal(p.isAssignable(a.id,b.id),'deferred');
  // Un valor mutable/ambiental puede tener un contrato genérico, pero
  // su especialización no se afirma tras un estado de flujo desconocido.
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.F: ciclos, condicionales, clases, modificadores e inferencia quedan diferidos',()=>{
  const p=project('type Cycle<T>={next:Cycle<T>};type R=Cycle<number>;type Cond<T>=T extends number?string:boolean;type C=Cond<number>;class K<T>{x!:T;}type Klass=K<number>;function constant<const T>(v:T):T{return v;}const c=constant<number>(1);function infer<T>(v:T){return v;}const i=infer<number>(1);');
  for(const n of ['R','C','Klass'])assert.equal(type(p,n).kind,'deferred',n);
  for(const n of ['c','i'])assert.equal(type(p,n,'value').kind,'deferred',n);
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.F: presupuesto de expansión conserva diferimiento sin desbordar la pila',()=>{
  const source='type A0<T>=T;'+Array.from({length:145},(_,i)=>'type A'+(i+1)+'<T>=A'+i+'<T[]>;').join('')+'type Out=A145<number>;';
  const p=project(source),t=type(p,'Out');
  assert.ok(t.kind==='deferred'&&t.reason==='generic');
  assert.deepEqual(p.diagnostics,[]);
});
