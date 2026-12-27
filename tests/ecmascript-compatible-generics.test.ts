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
  assert.equal(type(p,'fixed','value').kind,'function');const inferred=type(p,'inferred','value');assert.ok(inferred.kind==='literal'&&inferred.value===42);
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
it('I.5.O: ciclos guardados y clases; modificadores y retornos sin anotación quedan diferidos',()=>{
  const p=project('type Cycle<T>={next:Cycle<T>};type R=Cycle<number>;type Cond<T>=T extends number?string:boolean;type C=Cond<number>;type StructCond<T>=T extends {id:number}?string:boolean;type SC=StructCond<{id:42}>;class K<T>{x!:T;}type Klass=K<number>;function constant<const T>(v:T):T{return v;}const c=constant<number>(1);function infer<T>(v:T){return v;}const i=infer<number>(1);');
  // I.5.N admite la condición estructural decidible además de la primitiva.
  keyword(p,'C','string');keyword(p,'SC','string');
  assert.equal(type(p,'R').kind,'recursive');assert.equal(type(p,'Klass').kind,'class-instance');
  for(const n of ['c','i'])assert.equal(type(p,n,'value').kind,'deferred',n);
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.F: presupuesto de expansión conserva diferimiento sin desbordar la pila',()=>{
  const source='type A0<T>=T;'+Array.from({length:145},(_,i)=>'type A'+(i+1)+'<T>=A'+i+'<T[]>;').join('')+'type Out=A145<number>;';
  const p=project(source),t=type(p,'Out');
  assert.ok(t.kind==='deferred'&&t.reason==='generic');
  assert.deepEqual(p.diagnostics,[]);
});

it('I.5.G: inferencia de identidad y ensanchamiento según TS 7.0.2',()=>{
  const source=[
    'declare function id<T>(v:T):T;',
    'declare function bounded<T extends number>(v:T):T;',
    'const fresh=id(42);let wide=id(42);let stable=id(42 as const);let bound=bounded(42);',
    'const seed=42;const fromConst=id(seed);',
    'const bad:string=id(42);',
    'bounded("text");',
  ].join('\n');
  const p=project(source),ts=oracle(source);
  assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);assert.equal(p.diagnostics.length,2);
  keyword(p,'wide','number','value');
  for(const name of ['fresh','stable','bound','fromConst']){
    const t=type(p,name,'value');assert.ok(t.kind==='literal'&&t.value===42,name);
  }
  assert.ok('operation' in p.diagnostics[1]&&p.diagnostics[1].operation==='argument');
});
it('I.5.G: candidatos repetidos, literales no frescos y restricciones primitivas',()=>{
  const source='declare function pair<T>(a:T,b:T):T;declare function bounded<T extends number>(a:T,b:T):T;const same=pair(1,1);const wide=pair(1,2);const text=pair("a","b");const bool=pair(true,false);const exact=pair(1 as const,2 as const);const boundedPair=bounded(1,2);const mixed=pair(1,"a");type Exact=1|2;';
  const p=project(source);
  const same=type(p,'same','value');assert.ok(same.kind==='literal'&&same.value===1);
  keyword(p,'wide','number','value');keyword(p,'text','string','value');keyword(p,'bool','boolean','value');
  for(const name of ['exact','boundedPair'])assert.equal(type(p,name,'value').id,type(p,'Exact').id);
  assert.equal(type(p,'mixed','value').kind,'deferred');assert.deepEqual(p.diagnostics,[]);
});
it('I.5.G: inferencia estructural desde arrays, tuplas, registros y rest',()=>{
  const source=[
    'declare function list<T>(x:T[]):T;',
    'declare function read<T>(x:{v:T}):T;',
    'declare function tuple<T,U>(x:[T,U]):[T,U];',
    'declare function rest<T>(...x:T[]):T[];',
    'declare function box<T>(x:T):{v:T};',
    'const item=list([1,2]);const member=read({v:42});const positions=tuple([1,"a"]);',
    'const values=rest(1,2);const record=box(42);',
    'type Pair=[number,string];type List=number[];type Record={v:number};',
  ].join('\n');
  const ts=oracle(source),p=project(source);assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
  for(const n of ['item','member'])keyword(p,n,'number','value');
  for(const [name,want] of [['positions','Pair'],['values','List'],['record','Record']])assert.equal(type(p,name,'value').id,type(p,want).id);
});
it('I.5.G: las restricciones primitivas conservan literales en formas contextualizables',()=>{
  const p=project('declare function list<T extends number>(x:T[]):T;declare function read<T extends number>(x:{v:T}):T;declare function tuple<T extends number>(x:[T]):T;const values=list([1,2]);const field=read({v:42});const position=tuple([42]);type Expected=1|2;');
  assert.deepEqual(p.diagnostics,[]);assert.equal(type(p,'values','value').id,type(p,'Expected').id);
  for(const n of ['field','position']){const t=type(p,n,'value');assert.ok(t.kind==='literal'&&t.value===42,n);}
});
it('I.5.G: default, cota y unknown sin evidencia; contexto no certificado',()=>{
  const source='declare function opt<T=number>(v?:T):T;declare function empty<T>():T;declare function bound<T extends number>():T;const d=opt();const u=empty();const b=bound();const contextual:string=opt();const target:string=empty();const present=opt("a");';
  const p=project(source),ts=oracle(source);assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
  keyword(p,'d','number','value');keyword(p,'u','unknown','value');keyword(p,'b','number','value');
  const actual=type(p,'present','value');assert.ok(actual.kind==='literal'&&actual.value==='a');
});
it('I.5.G: restricciones dependientes, import ESM y encadenamiento de inferencia',()=>{
  const p=project('import {id as f,link} from "./dep.csc";const n=f(f(42));const good=link(1 as number,42);const fail=link(1 as number,"x");',
    'export function id<T>(v:T):T{return v;}export declare function link<T,U extends T>(a:T,b:U):U;');
  for(const name of ['n','good']){const t=type(p,name,'value');assert.ok(t.kind==='literal'&&t.value===42,name);}
  assert.deepEqual(p.diagnostics.map(d=>'operation' in d?d.operation:undefined),['argument']);
});
it('I.5.G: se difieren contextos de retorno, uniones de patrones y flujo opaco; callback simple (I.5.O)',()=>{
  const source='declare function box<T>(v:T):{v:T};declare function id<T>(v:T):T;declare function apply<T>(fn:()=>T):T;declare function maybe<T>(v:T|null):T;const contextual:{v:42}=box(42);const shape:{v:42}=id({v:42});const cb=apply(()=>42);const union=maybe(42);function flow(v:number|string){external();const unknown=id(v);}';
  const p=project(source),ts=oracle(source.replace('external();',''));assert.equal(ts.status,0,ts.output);
  assert.deepEqual(p.diagnostics,[]);
  keyword(p,'cb','number','value');for(const n of ['union','unknown'])assert.equal(type(p,n,'value').kind,'deferred',n);
});
it('I.5.G: argumentos explícitos conservados y aridad tras especialización',()=>{
  const p=project('declare function id<T>(v:T):T;const explicit=id<number>(42);id(42,43);const absent=id();');
  keyword(p,'explicit','number','value');assert.equal(type(p,'absent','value').kind,'deferred');
  assert.deepEqual(p.diagnostics.map(d=>d.code),['COMPATIBLE_CALL_ARITY']);
});

it('I.5.O: recursión guardada, acceso a miembros y relaciones estructurales frente a TS',()=>{
  const source=[
    'type Link<T>={value:T;next:Link<T>};type Y=Link<42>["next"]["value"];',
    'interface Tree<T>{value:T;children:Tree<T>[];}type Children=Tree<42>["children"][number]["value"];',
    'type Node={value:number;next?:Node};type Other={value:number;next?:Other};type Bad={value:string;next?:Bad};',
    'const good:Node={value:42,next:{value:1}};',
    'const bad:Node={value:42,next:{value:"x"}};',
    'declare const node:Node;const same:Other=node;',
  ].join('\n');
  const p=project(source),ts=oracle(source);
  assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
  for(const name of ['Y','Children']){const t=type(p,name);assert.ok(t.kind==='literal'&&t.value===42);}
  const before=JSON.stringify(p);
  assert.equal(p.isAssignable(type(p,'Node').id,type(p,'Other').id),'yes');
  assert.equal(p.isAssignable(type(p,'Node').id,type(p,'Bad').id),'no');
  assert.equal(JSON.stringify(p),before);
});
it('I.5.O: recursión no regular, no guardada y mutuamente dependiente se difiere',()=>{
  const p=project('type Loop<T>={next:Loop<T[]>};type X=Loop<number>;type BadCycle<T>=BadCycle<T>;type Z=BadCycle<number>;type A=B;type B=A;');
  for(const name of ['X','Z','A','B'])assert.equal(type(p,name).kind,'deferred',name);
});
it('I.5.O: especialización de clases, constructores, miembros y herencia frente a TS',()=>{
  const source=[
    'class Box<T>{constructor(public value:T){} get():T{return this.value;}}',
    'type A=Box<number>;type Prop=A["value"];const b=new Box(42);const explicit=new Box<"x">("x");const val=b.get();',
    'class Derived<T> extends Box<T>{}const d=new Derived(42);',
    'class Fixed extends Box<number>{}const fd=new Fixed(42);',
    'class B<T extends number=number>{constructor(public data:T){}}',
    'const wrong=new B<42>(43);',
    'const invalid=new B<string>("x");',
    'const fail:string=b.get();',
  ].join('\n');
  const p=project(source),ts=oracle(source);
  assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
  keyword(p,'Prop','number');keyword(p,'val','number','value');
  assert.equal(type(p,'A').id,type(p,'b','value').id);
  for(const name of ['explicit','d','fd'])assert.equal(type(p,name,'value').kind,'class-instance');
  const t=type(p,'explicit','value');assert.ok(t.kind==='class-instance'&&t.typeArgumentIds);
  const arg=p.types[t.typeArgumentIds[0]];assert.ok(arg.kind==='literal'&&arg.value==='x');
  for(const [id,t] of p.types.entries()){
    assert.equal(t.id,id);
    if(t.kind==='class-constructor'){assert.equal(p.types[t.instanceTypeId].kind,'class-instance');assert.ok(t.instanceTypeId<id);const s=p.types[t.constructSignatureId];if(s.kind==='constructor')assert.equal(s.returnTypeId,t.instanceTypeId);}
    if(t.kind==='class-instance'||t.kind==='class-constructor'){for(const a of t.typeArgumentIds??[])assert.ok(a<id);if(t.baseTypeId!==undefined)assert.equal(p.types[t.baseTypeId].kind,t.kind);}
  }
  assert.equal(JSON.stringify(project(source)),JSON.stringify(p));
});
it('I.5.O: inferencia desde instancias y retornos de callbacks simples',()=>{
  const source=[
    'class Box<T>{constructor(public value:T){}}',
    'function unwrap<T>(x:Box<T>):T{return x.value;}const unwrapped=unwrap(new Box(42));',
    'declare function callback<T>(fn:(x:number)=>T):T;',
    'function annotated(x:number):"yes"{return "yes";}const result=callback(annotated);',
  ].join('\n');
  const p=project(source),ts=oracle(source);
  assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
  keyword(p,'unwrapped','number','value');
  const t=type(p,'result','value');assert.ok(t.kind==='literal'&&t.value==='yes');
});
