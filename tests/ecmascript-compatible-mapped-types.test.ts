import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { it } from 'node:test';
import { analyzeCompatibleTypes,createCompatibleCompiler,type CompatibleTypeProject } from '../src/index.js';

const file=resolve('virtual','i5l','main.csc'),dep=resolve('virtual','i5l','dep.csc');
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
  const dir=mkdtempSync(join(tmpdir(),'craft-i5l-'));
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

function shape(p:CompatibleTypeProject,name:string){
  const t=type(p,name);assert.equal(t.kind,'object',name);if(t.kind!=='object')throw Error(name);
  return t.properties.map(prop=>[prop.name,prop.numericKey??false,prop.readonly,prop.optional,atom(p,prop.typeId)]);
}
it('I.5.L: proyección finita, identidad numérica, never y K ligado por clave',()=>{
  const source='type Map={[K in "a"|0|"1"]:K};type Empty={[K in never]:number};type Readable={+readonly [K in "x"|"y"]+?:K};type Aliased=Map;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  assert.deepEqual(shape(p,'Map'),[['0',true,false,false,'number:0'],['1',false,false,false,'string:1'],['a',false,false,false,'string:a']]);
  assert.deepEqual(shape(p,'Empty'),[]);assert.deepEqual(shape(p,'Readable'),[['x',false,true,true,'string:x'],['y',false,true,true,'string:y']]);
  assert.equal(type(p,'Map').id,type(p,'Aliased').id);
  equalOracle(source,[['Map','{a:"a";0:0;"1":"1"}'],['Empty','{}'],['Readable','{readonly x?:"x";readonly y?:"y"}']]);
});
it('I.5.L: Partial, Required, Readonly y Mutable conservan o cambian modificadores',()=>{
  const source='type Input={readonly a?:string;b:number|undefined;readonly 0:boolean};type P<T>={[K in keyof T]?:T[K]};type R<T>={[K in keyof T]-?:T[K]};type RO<T>={readonly [K in keyof T]:T[K]};type M<T>={-readonly [K in keyof T]:T[K]};type Part=P<Input>;type Req=R<Input>;type Read=RO<Input>;type Mut=M<Input>;type A=Req["a"];type B=Req["b"];type C=Part["0"];';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  assert.deepEqual(shape(p,'Part'),[['0',true,true,true,'boolean'],['a',false,true,true,'string'],['b',false,false,true,'union']]);
  assert.deepEqual(shape(p,'Req'),[['0',true,true,false,'boolean'],['a',false,true,false,'string'],['b',false,false,false,'union']]);
  assert.deepEqual(shape(p,'Read'),[['0',true,true,false,'boolean'],['a',false,true,true,'string'],['b',false,true,false,'union']]);
  assert.deepEqual(shape(p,'Mut'),[['0',true,false,false,'boolean'],['a',false,false,true,'string'],['b',false,false,false,'union']]);
  members(p,'A',['string']);members(p,'B',['number','undefined']);members(p,'C',['boolean','undefined']);
  equalOracle(source,[['Part','Partial<Input>'],['Req','Required<Input>'],['Read','Readonly<Input>'],['Mut','{a?:string;b:number|undefined;0:boolean}']]);
});
it('I.5.L: Record, Pick, argumentos por defecto y reenvío de plantillas',()=>{
  const source='type Rec<K extends string|number,V>={[P in K]:V};type Picked<T,K extends keyof T=keyof T>={[P in K]:T[P]};type Forward<U,V extends keyof U>=Picked<U,V>;type In={readonly id:42;label?:string;other:boolean};type Entry=Rec<"a"|"b",42>;type Sel=Forward<In,"id"|"label">;type All=Picked<In>;type A=Sel["label"];';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  assert.deepEqual(shape(p,'Entry'),[['a',false,false,false,'number:42'],['b',false,false,false,'number:42']]);
  assert.deepEqual(shape(p,'Sel'),[['id',false,true,false,'number:42'],['label',false,false,true,'string']]);
  assert.equal(type(p,'All').id,type(p,'In').id);members(p,'A',['string','undefined']);
  equalOracle(source,[['Entry','Record<"a"|"b",42>'],['Sel','Pick<In,"id"|"label">'],['All','In']]);
});
it('I.5.L: mapas anidados, parámetro sombreado e importación',()=>{
  const source='import type {Pairs} from "./dep.csc";type Result=Pairs<"left"|"right">;type A=Result["left"]["inner"];type B=Result["right"]["outer"];type Shadow={[K in "outer"]:{[K in "inner"]:K}};type C=Shadow["outer"]["inner"];';
  const dependency='export type Pairs<K extends string>={[P in K]:{[Q in "inner"|"outer"]:P|Q}};';
  const p=project(source,dependency);assert.deepEqual(p.diagnostics,[]);
  members(p,'A',['string:left','string:inner']);members(p,'B',['string:right','string:outer']);members(p,'C',['string:inner']);
  equalOracle(dependency+source.slice(source.indexOf('type Result')),[['A','"left"|"inner"'],['B','"right"|"outer"'],['C','"inner"']]);
});
it('I.5.L: diagnóstico diferencial de propiedades requeridas, valores y restricciones',()=>{
  const source=[
    'type Rec<K extends string,V>={[P in K]:V};',
    'type P<T>={[K in keyof T]?:T[K]};',
    'type R<T>={[K in keyof T]-?:T[K]};',
    'type Picked<T,K extends keyof T>={[K2 in K]:T[K2]};',
    'const good:P<{id:number}>={};',
    'const missing:Rec<"a"|"b",number>={a:1};',
    'const wrong:Rec<"x",number>={x:"bad"};',
    'const required:R<{id?:number}>={};',
    'type Bad=Picked<{id:number},"missing">;',
    'type BadKey=Rec<42,number>;'
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,1,ts.output);
  assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
  assert.ok(p.diagnostics.every(d=>d.code==='COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
});
it('I.5.L: nodos cerrados, diferimiento de dominios abiertos y formas especiales',()=>{
  const source='type P<T>={[K in keyof T]?:T[K]};type Open={[K in string]:number};type Rename={[K in "a" as "b"]:K};type Collision={[K in 0|"0"]:K};type ArrayMap=P<string[]>;type UnionMap=P<{a:number}|{b:string}>;type Huge={[K in '+Array.from({length:257},(_,i)=>JSON.stringify('k'+i)).join('|')+']:K};type Result=P<{a:42}>;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  for(const name of ['Open','Collision','ArrayMap','UnionMap','Huge'])assert.equal(type(p,name).kind,'deferred',name);
  assert.deepEqual(shape(p,'Rename'),[['b',false,false,false,'string:a']]);
  const t=template(p,'P'),m=p.types[t.bodyTypeId];assert.ok(m.kind==='mapped');
  if(m.kind!=='mapped')throw Error('mapped');
  assert.equal(m.sourceTypeId,t.parameterTypeIds[0]);assert.equal(m.optionalModifier,'add');
  for(const node of p.types)if(node.kind==='mapped'){
    for(const id of [node.parameterTypeId,node.constraintTypeId,node.valueTypeId,...(node.sourceTypeId===undefined?[]:[node.sourceTypeId])])assert.ok(id<node.id&&p.types[id]?.id===id);
    assert.ok(Object.isFrozen(node));
  }
  const before=JSON.stringify(p);assert.equal(p.isAssignable(m.id,type(p,'Result').id),'deferred');assert.equal(JSON.stringify(p),before);assert.equal(JSON.stringify(analyzeCompatibleTypes(p.semanticProject)),before);
});
it('I.5.L: -? elimina undefined de opcionales, no de obligatorios ni claves independientes',()=>{
  const source='type M<T>={[K in keyof T]-?:string|undefined};type X=M<{a?:number;b:number}>;type Independent={ [K in "x"]-?: string|undefined };type A=X["a"];type B=X["b"];type C=Independent["x"];';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);members(p,'A',['string']);members(p,'B',['string','undefined']);members(p,'C',['string','undefined']);
  equalOracle(source,[['X','{a:string;b:string|undefined}'],['C','string|undefined']]);
});

it('I.5.L: -? espera la sustitución completa de valores opcionales dependientes',()=>{
  const source='type M<T>={[K in keyof {a?:T}]-?:{a?:T}[K]};type R=M<string|undefined>;type X=R["a"];type Forward<U>=M<U>;type Y=Forward<42|undefined>["a"];';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);members(p,'X',['string']);members(p,'Y',['number:42']);
  equalOracle(source,[['R','{a:string}'],['Y','42']]);
});
