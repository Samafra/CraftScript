import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { it } from 'node:test';
import { analyzeCompatibleTypes,createCompatibleCompiler,type CompatibleTypeProject } from '../src/index.js';

const file=resolve('virtual','i5i','main.csc'),dep=resolve('virtual','i5i','dep.csc');
const compiler=createCompatibleCompiler({host:{fileExists(){throw Error('host');},readFile(){throw Error('host');}}});
const project=(source:string,dependency?:string)=>compiler.checkTypesProject(file,new Map([[file,source],...(dependency?[[dep,dependency] as const]:[])]));
function type(p:CompatibleTypeProject,name:string){
  const s=p.moduleOf(file)!.symbols.find(s=>s.name===name&&s.space==='value');assert.ok(s,name);return p.types[s.typeId];
}
function keyword(p:CompatibleTypeProject,name:string,want:string){
  const t=type(p,name);assert.ok(t.kind==='keyword'&&t.name===want,name+' '+JSON.stringify(t));
}
function signature(p:CompatibleTypeProject,name:string){
  const t=type(p,name);assert.equal(t.kind,'function',name);if(t.kind!=='function')throw Error(name);return t;
}
function oracle(source:string){
  const dir=mkdtempSync(join(tmpdir(),'craft-i5i-'));
  try{
    const path=join(dir,'main.mts');writeFileSync(path,source);
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--pretty','false',path],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(ts.error);assert.ok(ts.status===0||ts.status===1,ts.stdout+ts.stderr);
    return {status:ts.status,lines:[...new Set([...ts.stdout.matchAll(/\((\d+),\d+\): error TS\d+:/g)].map(m=>Number(m[1])))],output:ts.stdout};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
it('I.5.I: parámetros contextuales de flechas, funciones y opcionales',()=>{
  const source=[
    'type NumberFn=(value:number)=>number;',
    'const arrow:NumberFn=arrowInput=>arrowInput;',
    'const ordinary:(value:string)=>string=function(ordinaryInput){return ordinaryInput;};',
    'const named:NumberFn=function local(namedInput){return namedInput;};',
    'const optional:(value?:number)=>number|undefined=optionalInput=>optionalInput;',
    'const nullable:((value:string)=>string)|null=nullableInput=>nullableInput;'
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
  for(const n of ['arrowInput','namedInput'])keyword(p,n,'number');
  for(const n of ['ordinaryInput','nullableInput'])keyword(p,n,'string');
  const optional=type(p,'optionalInput');assert.equal(optional.kind,'union');
  if(optional.kind==='union')assert.deepEqual(optional.members.map(id=>p.types[id]).map(t=>t.kind==='keyword'?t.name:'?').sort(),['number','undefined']);
});
it('I.5.I: contratos únicos de llamadas, constructores, rest y especialización explícita',()=>{
  const source=[
    'type F=(x:number)=>number;',
    'declare function apply(fn:F):number;',
    'declare const Build:new(fn:F)=>{value:number};',
    'declare function many(...fns:F[]):number;',
    'declare function instantiate<T>(fn:(input:T)=>T):T;',
    'const direct=apply(callInput=>callInput);',
    'const constructed=new Build(ctorInput=>ctorInput);',
    'const rest=many(firstInput=>firstInput,secondInput=>secondInput);',
    'const explicit=instantiate<string>(genericInput=>genericInput);'
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
  for(const n of ['callInput','ctorInput','firstInput','secondInput','direct','rest'])keyword(p,n,'number');
  for(const n of ['genericInput','explicit'])keyword(p,n,'string');
  assert.equal(type(p,'constructed').kind,'object');
});
it('I.5.I: miembros, objetos anidados, arrays, tuplas y brazos condicionales',()=>{
  const source=[
    'type F=(value:number)=>number;',
    'const config:{nested:{run:F};method(value:string):string}={nested:{run:objectInput=>objectInput},method(methodInput){return methodInput;}};',
    'const array:F[]=[arrayInput=>arrayInput];',
    'const tuple:[F,(x:string)=>string]=[tupleNumber=>tupleNumber,tupleString=>tupleString];',
    'declare const choice:boolean;',
    'const branch:F=choice?(leftInput=>leftInput):(rightInput=>rightInput);',
    'class Model{field:F=fieldInput=>fieldInput;}'
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
  for(const n of ['objectInput','arrayInput','tupleNumber','leftInput','rightInput','fieldInput'])keyword(p,n,'number');
  for(const n of ['methodInput','tupleString'])keyword(p,n,'string');
});
it('I.5.I: asignación, retorno anotado, destino de orden superior, default anotado y aserción',()=>{
  const source=[
    'type F=(value:number)=>number;',
    'let mutable:F=initialInput=>initialInput;',
    'mutable=assignedInput=>assignedInput;',
    'function factory():F{return returnedInput=>returnedInput;}',
    'const higher:(value:number)=>(text:string)=>string=outerInput=>innerInput=>innerInput;',
    'function defaults(fn:F=defaultInput=>defaultInput):F{return fn;}',
    'const asserted=(assertInput=>assertInput) as F;'
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
  for(const n of ['initialInput','assignedInput','returnedInput','outerInput','defaultInput','assertInput'])keyword(p,n,'number');
  keyword(p,'innerInput','string');
});
it('I.5.I: diagnósticos de retornos incompatibles frente a TS en siete posiciones',()=>{
  const source=[
    'type F=(x:string)=>number;',
    'const bad:F=initBad=>initBad;',
    'declare function apply(fn:F):number;',
    'apply(callBad=>callBad);',
    'declare const Build:new(fn:F)=>{};',
    'new Build(ctorBad=>ctorBad);',
    'let mutable:F=()=>42;',
    'mutable=assignBad=>assignBad;',
    'const sat=(satBad=>satBad) satisfies F;',
    'function factory():F{return returnBad=>returnBad;}',
    'const property:(x:{value:number})=>string=memberBad=>memberBad.value;'
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,1,ts.output);
  assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
  assert.deepEqual(p.diagnostics.map(d=>'operation' in d?d.operation:null),['initializer','argument','argument','assignment','satisfies','return','initializer']);
  assert.ok(p.diagnostics.every(d=>d.code==='COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
});
it('I.5.I: satisfies conserva firma propia, literales de retorno y boolean contextual',()=>{
  const source=[
    'const exact=(literalInput=>1) satisfies ((x:number)=>1|2);',
    'const wide=(wideInput=>1) satisfies ((x:number)=>number);',
    'const bool=(boolInput=>true) satisfies ((x:number)=>boolean);',
    'const ignored=(voidInput=>42) satisfies ((x:number)=>void);',
    'const read=(memberInput=>memberInput.value) satisfies ((x:{value:number})=>number);',
    'const value=exact(1);const numeric=ignored(1);const yes=bool(1);const result=read({value:42});',
    'const preserved:1=value;const checked:true=yes;'
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
  for(const [name,want] of [['exact',1],['bool',true]] as const){
    const t=p.types[signature(p,name).returnTypeId];assert.ok(t.kind==='literal'&&t.value===want,name);
  }
  for(const n of ['wide','ignored','read'])assert.equal(p.types[signature(p,n).returnTypeId].id,type(p,'numeric').id,n);
  keyword(p,'numeric','number');keyword(p,'result','number');
});
it('I.5.I: anotaciones explícitas prevalecen; firmas ambiguas, patrones y genéricos inferidos se difieren',()=>{
  const source=[
    'const explicit:(n:number)=>number=(explicitInput:number)=>explicitInput;',
    'type Ambiguous=((x:number)=>number)|((x:string)=>string);',
    'const ambiguous:Ambiguous=ambiguousInput=>ambiguousInput;',
    'declare function overload(fn:(x:number)=>number):number;declare function overload(fn:(x:string)=>string):string;',
    'const overloadResult=overload(overloadInput=>overloadInput);',
    'declare function generic<T>(fn:(x:T)=>T):T;',
    'const genericResult=generic(genericInput=>genericInput);',
    'type F=(x:number)=>number;',
    'const defaulted:F=(defaultedInput=1)=>defaultedInput;',
    'const outside=outsideInput=>outsideInput;',
    'const recursive=()=>recursive;'
  ].join('\n');
  const p=project(source);
  keyword(p,'explicitInput','number');
  for(const n of ['ambiguousInput','overloadInput','overloadResult','genericInput','genericResult','defaultedInput','outsideInput','recursive'])
    assert.equal(type(p,n).kind,'deferred',n);
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.I: imports, identidad léxica y determinismo sin mutación',()=>{
  const source='import {apply as remote} from "./dep.csc";import type {F} from "./dep.csc";const result=remote(importInput=>importInput);const local:F=localInput=>localInput;function independent(localInput:string):string{return localInput;}';
  const p=project(source,'export type F=(n:number)=>number;export function apply(fn:F):number{return fn(42);}');
  keyword(p,'importInput','number');keyword(p,'result','number');
  const local=p.moduleOf(file)!.symbols.filter(s=>s.name==='localInput'&&s.space==='value');
  assert.equal(local.length,2);
  assert.deepEqual(local.map(s=>p.types[s.typeId]).map(t=>t.kind==='keyword'?t.name:'?').sort(),['number','string']);
  assert.deepEqual(p.diagnostics,[]);
  const before=JSON.stringify(p);assert.equal(JSON.stringify(analyzeCompatibleTypes(p.semanticProject)),before);assert.equal(JSON.stringify(p),before);
});
it('I.5.I: retornos estructurales contextuales no publican un widening incorrecto',()=>{
  const source='const tuple=(()=>[1]) satisfies (()=>[1]);const record=(()=>({id:1})) satisfies (()=>{id:1});declare const condition:boolean;const branch=(()=>condition?[1]:[1]) satisfies (()=>[1]);const good:[1]=tuple();const obj:{id:1}=record();const selected:[1]=branch();';
  const p=project(source),ts=oracle(source);assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
  for(const name of ['tuple','record','branch'])assert.equal(type(p,name).kind,'deferred',name);
});
