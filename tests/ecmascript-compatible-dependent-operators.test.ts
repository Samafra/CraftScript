import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { it } from 'node:test';
import { analyzeCompatibleTypes,createCompatibleCompiler,type CompatibleTypeProject } from '../src/index.js';

const file=resolve('virtual','i5k','main.csc'),dep=resolve('virtual','i5k','dep.csc');
const compiler=createCompatibleCompiler({host:{fileExists(){throw Error('host');},readFile(){throw Error('host');}}});
const project=(source:string,dependency?:string)=>compiler.checkTypesProject(file,new Map([[file,source],...(dependency?[[dep,dependency] as const]:[])]));
function type(p:CompatibleTypeProject,name:string,space:'type'|'value'='type'){
  const s=p.moduleOf(file)!.symbols.find(s=>s.name===name&&s.space===space);assert.ok(s,name);return p.types[s.typeId];
}
function template(p:CompatibleTypeProject,name:string,space:'type'|'value'='type'){
  const t=type(p,name,space);assert.equal(t.kind,'generic',name);if(t.kind!=='generic')throw Error(name);return t;
}
function atom(p:CompatibleTypeProject,id:number):string{
  const t=p.types[id];return t.kind==='keyword'?t.name:t.kind==='literal'?t.literalKind+':'+String(t.value):t.kind;
}
function members(p:CompatibleTypeProject,name:string,want:string[],space:'type'|'value'='type'){
  const t=type(p,name,space);const actual=t.kind==='union'?t.members.map(id=>atom(p,id)):[atom(p,t.id)];
  assert.deepEqual(actual.sort(),[...want].sort(),name);
}
function oracle(source:string){
  const dir=mkdtempSync(join(tmpdir(),'craft-i5k-'));
  try{
    const path=join(dir,'main.mts');writeFileSync(path,source);
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--pretty','false',path],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(ts.error);assert.ok(ts.status===0||ts.status===1,ts.stdout+ts.stderr);
    return {status:ts.status,lines:[...new Set([...ts.stdout.matchAll(/\((\d+),\d+\): error TS\d+:/g)].map(m=>Number(m[1])))],output:ts.stdout};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
const equality='type Eq<A,B>=(<T>()=>T extends A?1:2) extends (<T>()=>T extends B?1:2)?true:false;type Assert<T extends true>=T;';
function equalOracle(source:string,pairs:readonly (readonly [string,string])[]){
  const ts=oracle(source+'\n'+equality+'\n'+pairs.map(([a,b],i)=>'type Proof'+i+'=Assert<Eq<'+a+','+b+'>>;').join('\n'));
  assert.equal(ts.status,0,ts.output);
}

it('I.5.K: nodos dependientes canónicos y sustitución de keyof sin perder identidad numérica',()=>{
  const source='type Keys<T>=keyof T;type Lookup<T,K extends keyof T>=T[K];type ResolvedKeys=Keys<{id:number;label?:string;0:boolean;"1":bigint}>;type Other=Keys<{0:boolean;"1":bigint;label?:string;id:number}>;type V=Lookup<{id:42},"id">;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  const keys=template(p,'Keys'),lookup=template(p,'Lookup');
  const op=p.types[keys.bodyTypeId],access=p.types[lookup.bodyTypeId],param=p.types[lookup.parameterTypeIds[1]];
  assert.ok(op.kind==='keyof'&&op.operandTypeId===keys.parameterTypeIds[0]);
  assert.ok(access.kind==='indexed-access'&&access.objectTypeId===lookup.parameterTypeIds[0]&&access.indexTypeId===lookup.parameterTypeIds[1]);
  assert.ok(param.kind==='type-parameter'&&param.constraintTypeId!==undefined);
  if(param.kind==='type-parameter'&&param.constraintTypeId!==undefined){
    const c=p.types[param.constraintTypeId];assert.ok(c.kind==='keyof'&&c.operandTypeId===lookup.parameterTypeIds[0]);
  }
  members(p,'ResolvedKeys',['string:id','string:label','number:0','string:1']);members(p,'V',['number:42']);
  assert.equal(type(p,'ResolvedKeys').id,type(p,'Other').id);
  equalOracle(source,[['ResolvedKeys','"id"|"label"|0|"1"'],['V','42']]);
});
it('I.5.K: default dependiente, unión de claves, opcionales y especialización a una forma más precisa',()=>{
  const source='type Values<T,K extends keyof T=keyof T>=T[K];type All=Values<{id:42;label?:string;0:boolean}>;type Choice=Values<{id:42;label?:string;0:boolean},"id"|"label">;type Bounded<T extends {id:number}>=T["id"];type Precise=Bounded<{id:42;extra:string}>;type K<T extends {id:number}>=keyof T;type Extra=K<{id:number;extra:true}>;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'All',['number:42','string','undefined','boolean']);members(p,'Choice',['number:42','string','undefined']);members(p,'Precise',['number:42']);members(p,'Extra',['string:id','string:extra']);
  equalOracle(source,[['All','42|string|undefined|boolean'],['Choice','42|string|undefined'],['Precise','42'],['Extra','"id"|"extra"']]);
});
it('I.5.K: composición de aliases genéricos, interfaces y claves de proyecciones anidadas',()=>{
  const source='type Keys<T>=keyof T;type Get<T,K extends Keys<T>>=T[K];type Forward<U,V extends Keys<U>>=Get<U,V>;interface Field<T,K extends keyof T>{key:K;value:T[K];}type F=Forward<{id:number},"id">;type Nested<T,K extends keyof T>=keyof T[K];type N=Nested<{nested:{a:number;b:string}},"nested">;type Chain<T extends {nested:{x:number}}>=T["nested"]["x"];type C=Chain<{nested:{x:42;y:string}}>;type Cell=Field<{id:42},"id">;type Value=Cell["value"];';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'F',['number']);members(p,'N',['string:a','string:b']);members(p,'C',['number:42']);members(p,'Value',['number:42']);
  equalOracle(source,[['F','number'],['N','"a"|"b"'],['C','42'],['Value','42']]);
});
it('I.5.K: contratos de arrays, tuplas, unión e intersección se resuelven tras sustituir',()=>{
  const source='type Item<T extends readonly unknown[]>=T[number];type Tuple=Item<readonly [number,string?]>;type ArrayValue=Item<readonly boolean[]>;type Common<T,U>=keyof(T|U);type Mutual=Common<{a:number;b:string},{a:string;c:42}>;type Join<T,U>=keyof(T&U);type Joined=Join<{a:number},{b:string}>;type Access<T>=T[keyof T];type Both=Access<{a:number;b?:string}>;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'Tuple',['number','string','undefined']);members(p,'ArrayValue',['boolean']);members(p,'Mutual',['string:a']);members(p,'Joined',['string:a','string:b']);members(p,'Both',['number','string','undefined']);
  equalOracle(source,[['Tuple','number|string|undefined'],['ArrayValue','boolean'],['Mutual','"a"'],['Joined','"a"|"b"'],['Both','number|string|undefined']]);
});
it('I.5.K: argumentos explícitos e inferidos con restricción keyof, instanciación y keyof como parámetro',()=>{
  const source=[
    'function get<T,K extends keyof T>(obj:T,key:K):T[K]{return obj[key];}',
    'declare function read<T>(obj:T,key:keyof T):T[keyof T];',
    'const inferred=get({id:42},"id");',
    'const constInferred=get({id:42} as const,"id");',
    'const explicit=get<{id:42},"id">({id:42},"id");',
    'const selected=get<{id:number;label?:string},"label">({id:42},"label");',
    'const specialized=get<{id:42},"id">;',
    'const result=specialized({id:42},"id");',
    'const whole=read({id:42,label:"x"},"id");',
    'type Inferred=typeof inferred;'
  ].join('\n');
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'inferred',['number'],'value');members(p,'constInferred',['number:42'],'value');members(p,'explicit',['number:42'],'value');members(p,'selected',['string','undefined'],'value');members(p,'result',['number:42'],'value');members(p,'whole',['number','string'],'value');
  const sig=type(p,'specialized','value');assert.ok(sig.kind==='function'&&atom(p,sig.returnTypeId)==='number:42');
  const ts=oracle(source+'\n'+equality+'\ntype A=Assert<Eq<typeof inferred,number>>;type B=Assert<Eq<typeof explicit,42>>;type ConstProof=Assert<Eq<typeof constInferred,42>>;type C=Assert<Eq<typeof selected,string|undefined>>;type D=Assert<Eq<typeof result,42>>;type E=Assert<Eq<typeof whole,number|string>>;');assert.equal(ts.status,0,ts.output);
});
it('I.5.K: claves inválidas y restricciones de argumentos explícitos e inferidos frente a TS',()=>{
  const source=[
    'type Get<T,K extends keyof T>=T[K];',
    'type Bad=Get<{id:number},"missing">;',
    'type Numeric=Get<{0:number},"0">;',
    'type Bounded<T extends {id:number}>=T["id"];',
    'type Missing=Bounded<{label:string}>;',
    'declare function get<T,K extends keyof T>(obj:T,key:K):T[K];',
    'get<{id:number},"missing">({id:42},"missing");',
    'get({id:42},"missing");',
    'declare function read<T>(obj:T,key:keyof T):T[keyof T];',
    'read({id:42},"missing");',
    'const wrong: Get<{id:42},"id">="bad";'
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,1,ts.output);
  assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
  assert.deepEqual(p.diagnostics.map(d=>'operation' in d?d.operation:null),['type-argument','type-argument','type-argument','type-argument','argument','argument','initializer']);
  assert.ok(p.diagnostics.every(d=>d.code==='COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
});
it('I.5.K: cota keyof compatible con PropertyKey sin sumar claves al resultado',()=>{
  const source='type Property<K extends string|number|symbol>=K;type Forward<T>=Property<keyof T>;type R=Forward<{name:string;0:boolean}>;type Any=Forward<any>;type Never=Forward<never>;type Unknown=Forward<unknown>;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'R',['string:name','number:0']);members(p,'Any',['string','number','symbol']);members(p,'Never',['string','number','symbol']);members(p,'Unknown',['never']);
  equalOracle(source,[['R','"name"|0'],['Any','string|number|symbol'],['Never','string|number|symbol'],['Unknown','never']]);
});
it('I.5.K: formas sin contrato demostrable, librerías y evidencia insuficiente siguen diferidas',()=>{
  const source='type Unsafe<T,K>=T[K];type UnknownProperty<T>=T["x"];type Keys<T>=keyof T;type Lib=Keys<string[]>;type TooBroad<T extends {id:number},K extends string>=T[K];type UnknownShape=TooBroad<{id:number},"id">;declare function only<T>(key:keyof T):T;const absent=only("id");declare function write<T,K extends keyof T>(obj:T,key:K,value:T[K]):void;const reverse=write({id:42},"id",42);type Huge=Keys<{'+Array.from({length:257},(_,i)=>'p'+i+':number').join(';')+'}>;';
  const p=project(source);
  for(const name of ['Unsafe','UnknownProperty','Lib','TooBroad','UnknownShape','Huge'])assert.equal(type(p,name).kind,'deferred',name);
  for(const name of ['absent','reverse'])assert.equal(type(p,name,'value').kind,'deferred',name);
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.K: importaciones, identidades de parámetro y resultados canónicos sin mutar el grafo',()=>{
  const source='import type {Keys,Get} from "./dep.csc";type Local<T>=keyof T;type Remote=Keys<{id:42}>;type Home=Local<{id:42}>;type V=Get<{id:42},"id">;type W={id:42}["id"];';
  const p=project(source,'export type Keys<T>=keyof T;export type Get<T,K extends keyof T>=T[K];');assert.deepEqual(p.diagnostics,[]);
  assert.notEqual(template(p,'Local').parameterTypeIds[0],template(p,'Keys').parameterTypeIds[0]);
  assert.equal(type(p,'Remote').id,type(p,'Home').id);assert.equal(type(p,'V').id,type(p,'W').id);
  const local=template(p,'Local'),remote=template(p,'Keys'),before=JSON.stringify(p);
  assert.equal(p.isAssignable(local.bodyTypeId,remote.bodyTypeId),'deferred');
  assert.equal(p.isAssignable(local.bodyTypeId,local.bodyTypeId),'yes');
  assert.equal(JSON.stringify(p),before);assert.equal(JSON.stringify(analyzeCompatibleTypes(p.semanticProject)),before);
});
