import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { it } from 'node:test';
import { analyzeCompatibleTypes,createCompatibleCompiler,type CompatibleTypeProject } from '../src/index.js';

const file=resolve('virtual','i5n','main.csc'),dep=resolve('virtual','i5n','dep.csc');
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
  const dir=mkdtempSync(join(tmpdir(),'craft-i5n-'));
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
it('I.5.N: condicionales estructurales distributivos y no distributivos',()=>{
  const source='type Filter<T>=T extends {id:number}?T:never;type Good=Filter<{id:42}|{name:string}>;type Choice=Filter<{id:string}>;type Whole<T>=[T] extends [{id:number}]?"yes":"no";type A=Whole<{id:42}|{name:string}>;type B=Whole<{id:42}>;type Arr<T>=T extends readonly number[]?true:false;type C=Arr<readonly [1,2]>;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  assert.deepEqual(shape(p,'Good'),[['id',false,false,false,'number:42']]);members(p,'Choice',['never']);members(p,'A',['string:no']);members(p,'B',['string:yes']);members(p,'C',['boolean:true']);
  equalOracle(source,[['Good','{id:42}'],['Choice','never'],['A','"no"'],['B','"yes"'],['C','true']]);
});
it('I.5.N: infer extrae elementos, tuplas fijas y propiedades',()=>{
  const source='type Item<T>=T extends readonly (infer U)[]?U:never;type A=Item<readonly [42,"a"]>;type B=Item<number[]>;type None=Item<never>;type Entry<T>=T extends {id:infer I;value:infer V}?[I,V]:never;type C=Entry<{id:42;value:string;extra:boolean}>;type Pair<T>=T extends readonly [infer X,infer Y]?X|Y:never;type D=Pair<readonly [42,"b"]>;type E=Entry<{id:number}>;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);members(p,'A',['number:42','string:a']);members(p,'B',['number']);members(p,'None',['never']);members(p,'D',['number:42','string:b']);members(p,'E',['never']);
  const c=type(p,'C');assert.ok(c.kind==='tuple');if(c.kind==='tuple')assert.deepEqual(c.elements.map(e=>atom(p,e.typeId)),['number:42','string']);
  equalOracle(source,[['A','42|"a"'],['B','number'],['None','never'],['C','[42,string]'],['D','42|"b"'],['E','never']]);
});
it('I.5.N: infer en retornos, parámetros y constructores de firmas simples',()=>{
  const source='type Ret<T>=T extends (...args:any[])=>infer R?R:never;type Params<T>=T extends (...args:infer P)=>any?P:never;type Inst<T>=T extends new (...args:any[])=>infer R?R:never;type A=Ret<(x:number,y:string)=>42>;type B=Params<(x:number,y?:string)=>boolean>;type C=Inst<new (x:number)=>{id:42}>;type Arg<T>=T extends (x:infer P)=>number?P:never;type D=Arg<(x:42)=>number>;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);members(p,'A',['number:42']);members(p,'D',['number:42']);
  assert.deepEqual(shape(p,'C'),[['id',false,false,false,'number:42']]);
  const b=type(p,'B');assert.ok(b.kind==='tuple');if(b.kind==='tuple')assert.deepEqual(b.elements.map(e=>[atom(p,e.typeId),e.optional]),[['number',false],['string',true]]);
  equalOracle(source,[['A','42'],['B','[number,string?]'],['C','{id:42}'],['D','42']]);
});
it('I.5.N: infer restringido, reenvío léxico e importaciones',()=>{
  const source='import type {Select} from "./dep.csc";type Forward<T,U>=Select<T,U>;type A=Forward<{id:42},number>;type B=Forward<{id:"x"},number>;type C=Forward<{id:"x"},string>;';
  const depSource='export type Select<T,U>=T extends {id:infer R extends U}?R:never;';
  const p=project(source,depSource);assert.deepEqual(p.diagnostics,[]);members(p,'A',['number:42']);members(p,'B',['never']);members(p,'C',['string:x']);
  equalOracle(depSource+source.slice(source.indexOf('type Forward')),[['A','42'],['B','never'],['C','"x"']]);
});
it('I.5.N: captura de plantilla, número, booleano y prefijo abierto',()=>{
  const source='type Strip<T>=T extends `id_${infer R}_end`?R:never;type Num<T>=T extends `n_${infer R extends number}`?R:never;type Bool<T>=T extends `b_${infer R extends boolean}`?R:never;type A=Strip<"id_a_end"|"bad"|"id_b_end">;type B=Num<"n_42">;type C=Num<"n_abc">;type D=Bool<"b_true">;type Pattern=`id_${string}`;type E="id_x" extends Pattern?true:false;type F="xyz" extends Pattern?true:false;type All<T>=T extends `${infer S}`?S:never;type G=All<string>;type W=Num<"n_ ">;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);members(p,'A',['string:a','string:b']);members(p,'B',['number:42']);members(p,'C',['never']);members(p,'D',['boolean:true']);members(p,'E',['boolean:true']);members(p,'F',['boolean:false']);members(p,'G',['never']);members(p,'W',['number']);
  equalOracle(source,[['A','"a"|"b"'],['B','42'],['C','never'],['D','true'],['E','true'],['F','false'],['G','never'],['W','number']]);
});
it('I.5.N: intrínsecos de cadenas finitas y remapeo de nombres',()=>{
  const source='type Names<T>={[K in keyof T as `get${Capitalize<K & string>}`]:T[K]};type A=Names<{id:42;name?:string}>;type B=Uppercase<"a"|"ß">;type C=Lowercase<"X">;type D=Uncapitalize<"Hello">;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);assert.deepEqual(shape(p,'A'),[['getId',false,false,false,'number:42'],['getName',false,false,true,'string']]);members(p,'B',['string:A','string:SS']);members(p,'C',['string:x']);members(p,'D',['string:hello']);
  equalOracle(source,[['A','{getId:42;getName?:string}'],['B','"A"|"SS"'],['C','"x"'],['D','"hello"']]);
  const shadow=project('type Uppercase<T>=T;type R=Uppercase<"a">;');members(shadow,'R',['string:a']);
});
it('I.5.N: incompatibilidades de resultados inferidos y patrones de texto',()=>{
  const source=[
    'type Value<T>=T extends {value:infer V}?V:never;',
    'const good:Value<{value:42}>=42;',
    'const bad:Value<{value:42}>=43;',
    'const txt:`id_${string}`="wrong";',
    'const ok:`id_${string}`="id_x";'
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,1,ts.output);assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
});
it('I.5.N: conserva diferimiento de any, patrones ambiguos y firmas complejas',()=>{
  const source='type R<T>=T extends (...args:infer P)=>any?P:never;type A=R<(...args:number[])=>number>;type C<T>=T extends {a:infer U;b:infer U}?U:never;type B=C<{a:number;b:string}>;type D<T>=T extends `${infer A}_${infer B}`?A|B:never;type X=D<"a_b">;type Q<T>=T extends number?1:2;type Y=Q<any>;type Open=Uppercase<string>;';
  const p=project(source);for(const name of ['A','B','X','Y','Open'])assert.equal(type(p,name).kind,'deferred',name);
});
it('I.5.N: grafo de inferencias, ligaduras y cotas congeladas',()=>{
  const source='type C<T,U>=T extends {id:infer R extends U}?R:never;type Result=C<{id:42},number>;type S<T>=Uppercase<T & string>;type A=S<"a">;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);members(p,'Result',['number:42']);members(p,'A',['string:A']);
  const t=p.types[template(p,'C').bodyTypeId];assert.ok(t.kind==='key-conditional'&&t.inferBindings?.length===1);
  if(t.kind==='key-conditional'){
    assert.ok(Object.isFrozen(t.inferBindings));
    for(const b of t.inferBindings??[]){assert.ok(Object.isFrozen(b));assert.ok(b.parameterTypeId<t.id);assert.ok(b.constraintTypeId!==undefined&&b.constraintTypeId<t.id);}
  }
  assert.ok(p.types.some(t=>t.kind==='string-intrinsic'));const before=JSON.stringify(p);
  assert.equal(JSON.stringify(analyzeCompatibleTypes(p.semanticProject)),before);
});
