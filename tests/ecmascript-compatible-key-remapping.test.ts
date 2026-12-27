import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { it } from 'node:test';
import { analyzeCompatibleTypes,createCompatibleCompiler,type CompatibleTypeProject } from '../src/index.js';

const file=resolve('virtual','i5m','main.csc'),dep=resolve('virtual','i5m','dep.csc');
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
  const dir=mkdtempSync(join(tmpdir(),'craft-i5m-'));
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
it('I.5.M: cambios de nombre, múltiples salidas y claves numéricas',()=>{
  const source='type Named={[K in "a" as "b"|2|"3"]:K};type Filtered={[K in "a"|"b" as never]:K};type Alias=Named;type Names=keyof Named;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  assert.deepEqual(shape(p,'Named'),[['2',true,false,false,'string:a'],['3',false,false,false,'string:a'],['b',false,false,false,'string:a']]);
  assert.deepEqual(shape(p,'Filtered'),[]);assert.equal(type(p,'Alias').id,type(p,'Named').id);
  members(p,'Names',['number:2','string:3','string:b']);
  equalOracle(source,[['Named','{b:"a";2:"a";"3":"a"}'],['Filtered','{}'],['Names','2|"3"|"b"']]);
});
it('I.5.M: filtrado dependiente, conservación de modificadores y reenvío',()=>{
  const source='type Drop<T,X extends keyof T>={[K in keyof T as K extends X?never:K]:T[K]};type Forward<U,X extends keyof U>=Drop<U,X>;type Input={readonly id:42;label?:string;secret:boolean;other:number};type Out=Forward<Input,"secret"|"other">;type Keys=keyof Out;type Label=Out["label"];';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  assert.deepEqual(shape(p,'Out'),[['id',false,true,false,'number:42'],['label',false,false,true,'string']]);members(p,'Keys',['string:id','string:label']);members(p,'Label',['string','undefined']);
  equalOracle(source,[['Out','Omit<Input,"secret"|"other">'],['Keys','"id"|"label"']]);
});
it('I.5.M: prefijos, sufijos, intersección string y combinaciones finitas',()=>{
  const source='type Prefix<T>={[K in keyof T as `get_${K & string}_v`]:T[K]};type Out=Prefix<{readonly id:42;label?:string;0:boolean}>;type Comb={[K in "a"|"b" as `${K}_${1|2}`]:K};type Names=keyof Comb;type Text=`v${true|false}_${123n}_${null}`;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  assert.deepEqual(shape(p,'Out'),[['get_id_v',false,true,false,'number:42'],['get_label_v',false,false,true,'string']]);
  members(p,'Names',['string:a_1','string:a_2','string:b_1','string:b_2']);members(p,'Text',['string:vtrue_123_null','string:vfalse_123_null']);
  equalOracle(source,[['Out','{readonly get_id_v:42;get_label_v?:string}'],['Comb','{a_1:"a";a_2:"a";b_1:"b";b_2:"b"}'],['Text','"vtrue_123_null"|"vfalse_123_null"']]);
});
it('I.5.M: colisiones homogéneas reúnen valores sin perder el origen',()=>{
  const source='type Merge={[K in "a"|"b" as "same"]:K};type A=Merge["same"];type From<T>={[K in keyof T as "same"]:T[K]};type Out=From<{readonly a?:42;readonly b?:string}>;type B=Out["same"];type Read={[K in "a"|"b" as "x"|"y"]:K};';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'A',['string:a','string:b']);members(p,'B',['number:42','string','undefined']);
  assert.deepEqual(shape(p,'Out'),[['same',false,true,true,'union']]);
  equalOracle(source,[['Merge','{same:"a"|"b"}'],['Out','{readonly same?:42|string}'],['Read','{x:"a"|"b";y:"a"|"b"}']]);
});
it('I.5.M: selección condicional distribuye la variable léxica y conserva never',()=>{
  const source='type Only<T> = T extends string ? T : never;type Forward<U>=Only<U>;type A=Forward<"a"|42|"b">;type B=Only<never>;type C<T>=T extends true?T:never;type D=C<boolean>;type Direct={ [K in "a"|"b" as Only<K>]:K };';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'A',['string:a','string:b']);members(p,'B',['never']);members(p,'D',['boolean:true']);
  assert.deepEqual(shape(p,'Direct'),[['a',false,false,false,'string:a'],['b',false,false,false,'string:b']]);
  equalOracle(source,[['A','"a"|"b"'],['B','never'],['D','true'],['Direct','{a:"a";b:"b"}']]);
});
it('I.5.M: anidamiento e importación con la clave exterior intacta',()=>{
  const depSource='export type Nested<T extends string>={[K in T as `out_${K}`]:{[Q in "inner" as `${K}_${Q}`]:Q}};';
  const source='import type {Nested} from "./dep.csc";type Out=Nested<"x"|"y">;type A=Out["out_x"]["x_inner"];type B=Out["out_y"]["y_inner"];';
  const p=project(source,depSource);assert.deepEqual(p.diagnostics,[]);members(p,'A',['string:inner']);members(p,'B',['string:inner']);
  equalOracle(depSource+source.slice(source.indexOf('type Out')),[['Out','{out_x:{x_inner:"inner"};out_y:{y_inner:"inner"}}']]);
});
it('I.5.M: diagnósticos diferenciales del registro renombrado',()=>{
  const source=[
    'type Map<T>={[K in keyof T as K extends "skip"?never:`new_${K & string}`]:T[K]};',
    'type Out=Map<{id:number;skip:boolean;label?:string}>;',
    'const good:Out={new_id:42};',
    'const bad:Out={};',
    'const wrong:Out={new_id:"x"};',
    'type Missing=Out["new_skip"];'
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,1,ts.output);
  assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
});
it('I.5.M: formas abiertas, colisiones ambiguas y límites siguen diferidos',()=>{
  const source='type Open={[K in "a" as string]:K};type Mixed={[K in "a" as 0|"0"]:K};type Bad={[K in "a" as true]:K};type C<T>={[K in keyof T as "same"]:T[K]};type Conflict=C<{readonly a:number;b:string}>;type OptConflict=C<{a?:number;b:string}>;type Infinite=`x${string}`;type Huge={[K in "a" as `${'+Array.from({length:17},(_,i)=>JSON.stringify('k'+i)).join('|')+'}_${'+Array.from({length:17},(_,i)=>i).join('|')+'}`]:K};';
  const p=project(source);
  for(const name of ['Open','Mixed','Bad','Conflict','OptConflict','Huge'])assert.equal(type(p,name).kind,'deferred',name);
  assert.equal(type(p,'Infinite').kind,'template-literal');
});
it('I.5.M: nodos simbólicos y aristas del DAG cerradas e inmutables',()=>{
  const source='type Picked<T,X>={[K in keyof T as K extends X?never:`s_${K & string}`]:T[K]};type Out=Picked<{a:42;b:string},"b">;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);assert.deepEqual(shape(p,'Out'),[['s_a',false,false,false,'number:42']]);
  const m=p.types[template(p,'Picked').bodyTypeId];assert.ok(m.kind==='mapped'&&m.nameTypeId!==undefined);
  assert.ok(p.types.some(t=>t.kind==='key-conditional'));assert.ok(p.types.some(t=>t.kind==='template-literal'));
  for(const node of p.types){
    const edges=node.kind==='mapped'?[node.parameterTypeId,node.constraintTypeId,node.valueTypeId,...(node.sourceTypeId===undefined?[]:[node.sourceTypeId]),...(node.nameTypeId===undefined?[]:[node.nameTypeId])]:
      node.kind==='key-conditional'?[node.checkTypeId,node.extendsTypeId,node.trueTypeId,node.falseTypeId,...(node.parameterTypeId===undefined?[]:[node.parameterTypeId])]:
      node.kind==='template-literal'?node.substitutions:[];
    for(const id of edges)assert.ok(id<node.id&&p.types[id]?.id===id);
    assert.ok(Object.isFrozen(node));
  }
  const before=JSON.stringify(p);assert.equal(p.isAssignable(m.id,type(p,'Out').id),'deferred');assert.equal(JSON.stringify(p),before);assert.equal(JSON.stringify(analyzeCompatibleTypes(p.semanticProject)),before);
});

it('I.5.M: reenvío de condiciones distributivas sin capturar otros argumentos',()=>{
  const source='type F<T,U>=T extends "a"?U:never;type G<X>=F<X,X>;type R=G<"a"|"b">;type M<T,U>={[K in keyof T as K extends U?K:never]:T[K]};type Out=M<{a:42;b:string},"a">;type A=Out["a"];';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);members(p,'R',['string:a','string:b']);members(p,'A',['number:42']);
  equalOracle(source,[['R','"a"|"b"'],['Out','{a:42}']]);
});
