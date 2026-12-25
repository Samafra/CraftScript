import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler,type CompatibleTypeProject } from '../src/index.js';

const file=resolve('virtual','i5h','main.csc'),dep=resolve('virtual','i5h','dep.csc');
const compiler=createCompatibleCompiler({host:{fileExists(){throw Error('host');},readFile(){throw Error('host');}}});
const project=(source:string,dependency?:string)=>compiler.checkTypesProject(file,new Map([[file,source],...(dependency?[[dep,dependency] as const]:[])]));
function type(p:CompatibleTypeProject,name:string,space:'type'|'value'='value'){
  const s=p.moduleOf(file)!.symbols.find(s=>s.name===name&&s.space===space);assert.ok(s,name);return p.types[s.typeId];
}
function keyword(p:CompatibleTypeProject,name:string,want:string){
  const t=type(p,name);assert.ok(t.kind==='keyword'&&t.name===want,name);
}
function literal(p:CompatibleTypeProject,name:string,want:string|number){
  const t=type(p,name);assert.ok(t.kind==='literal'&&t.value===want,name);
}
function oracle(source:string){
  const dir=mkdtempSync(join(tmpdir(),'craft-i5h-'));
  try{
    const path=join(dir,'main.mts');writeFileSync(path,source);
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--pretty','false',path],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(ts.error);assert.ok(ts.status===0||ts.status===1,ts.stdout+ts.stderr);
    return {status:ts.status,lines:[...ts.stdout.matchAll(/\((\d+),\d+\): error TS\d+:/g)].map(m=>Number(m[1])),output:ts.stdout};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
it('I.5.H: funciones implementadas y ambientales, firma del cuerpo invisible frente a TS',()=>{
  const source=[
    'function f(x:number):number;',
    'function f(x:string):string;',
    'function f(x:any):any{return x;}',
    'declare function g(x:number):number;declare function g(x:string):string;',
    'const goodN=f(42);const goodS=f("x");const ambient=g("x");',
    'f(true);',
    'g(true);',
    'const wrong:string=f(42);',
    'f(1,2);',
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,1,ts.output);
  assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
  keyword(p,'goodN','number');keyword(p,'goodS','string');keyword(p,'ambient','string');
  const f=type(p,'f');assert.ok(f.kind==='overload'&&f.signatureTypeIds.length===2);
  assert.deepEqual(p.diagnostics.map(d=>d.code),['COMPATIBLE_NO_MATCHING_OVERLOAD','COMPATIBLE_NO_MATCHING_OVERLOAD','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_NO_MATCHING_OVERLOAD']);
});
it('I.5.H: orden textual y prioridad sintáctica de literal directo, no aliases',()=>{
  const source=[
    'type Key="a";',
    'declare function f(x:string):"wide";declare function f(x:"a"):"literal";',
    'declare function g(x:string):"wide";declare function g(x:Key):"alias";',
    'declare function h(x:string):"wide";declare function h(x:("a")):"parenthesized";',
    'declare function i(x:number|string):"wide";declare function i(x:number):"num";',
    'declare function j(x:string|null):"wide";declare function j(x:null):"null";',
    'const one=f("a");const two=g("a");const three=h("a");const four=i(1);const five=j(null);',
    'const a:"literal"=one;const b:"wide"=two;const c:"wide"=three;const d:"wide"=four;const e:"null"=five;',
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
  for(const [name,want] of [['one','literal'],['two','wide'],['three','wide'],['four','wide'],['five','null']])literal(p,name,want);
  const f=type(p,'f'),g=type(p,'g');assert.ok(f.kind==='overload'&&g.kind==='overload');
  assert.deepEqual(f.literalPriority,[false,true]);assert.deepEqual(g.literalPriority,[false,false]);
});
it('I.5.H: aridad, opcionales, rest y selección sin truncar argumentos',()=>{
  const source='declare function f(x:number):"one";declare function f(x:number,y:string):"two";declare function f(x:boolean,...y:number[]):"rest";const a=f(1);const b=f(1,"x");const c=f(true,1,2);f();f(1,true);declare function g(x:string,y?:number):"optional";declare function g(x:number):"number";const opt=g("x");const missing=g("x",undefined);';
  const p=project(source);
  for(const [n,v] of [['a','one'],['b','two'],['c','rest'],['opt','optional'],['missing','optional']])literal(p,n,v);
  assert.deepEqual(p.diagnostics.map(d=>d.code),Array(2).fill('COMPATIBLE_NO_MATCHING_OVERLOAD'));
});
it('I.5.H: interfaces con llamada, construcción y métodos sobrecargados',()=>{
  const source=[
    'interface Both{(n:number):number;(s:string):string;new(n:number):{n:number};new(s:string):{s:string};run(n:number):number;run(s:string):string;}',
    'declare const both:Both;',
    'const a=both(42);const b=both("x");const c=new both(42);const d=new both("x");const run=both.run("x");',
    'both(true);',
    'new both(true);',
    'both.run(true);',
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,1,ts.output);assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
  keyword(p,'a','number');keyword(p,'b','string');keyword(p,'run','string');
  for(const [name,prop] of [['c','n'],['d','s']]){const t=type(p,name);assert.ok(t.kind==='object'&&t.properties[0].name===prop);}
});
it('I.5.H: clases, constructores heredados, métodos de instancia y estáticos',()=>{
  const source=[
    'class Base{n:number=42;constructor(x:number);constructor(x:string);constructor(x:any){} run(x:number):number;run(x:string):string;run(x:any):any{return x;} static of(x:number):number;static of(x:string):string;static of(x:any):any{return x;}}',
    'class Child extends Base{extra:number=1;}',
    'const obj=new Base(42);const derived=new Child("x");const a=obj.run(42);const b=Base.of("x");',
    'new Base(true);',
    'new Child(true);',
    'obj.run(true);',
    'Base.of(true);',
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,1,ts.output);assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
  assert.equal(type(p,'obj').id,type(p,'Base','type').id);assert.equal(type(p,'derived').id,type(p,'Child','type').id);
  keyword(p,'a','number');keyword(p,'b','string');
});
it('I.5.H: imports renombrados y constructores ambientales',()=>{
  const p=project('import {f as x,C as Model} from "./dep.csc";const a=x(42);const b=x("x");const model=new Model("x");const m=model.run("x");new Model(false);',
    'export function f(x:number):number;export function f(x:string):string;export function f(x:any):any{return x;}export declare class C{constructor(x:number);constructor(x:string);run(x:number):number;run(x:string):string;}');
  keyword(p,'a','number');keyword(p,'b','string');keyword(p,'m','string');assert.equal(type(p,'model').kind,'class-instance');
  assert.deepEqual(p.diagnostics.map(d=>d.code),['COMPATIBLE_NO_MATCHING_OVERLOAD']);
});
it('I.5.H: incertidumbre estructural, genéricos, any, callbacks y flujo se difieren',()=>{
  const p=project('declare function f(x:{a:number}):number;declare function f(x:{a:number;b:string}):string;const a=f({a:1,b:"x"});const unique=f({a:1});declare function g<T>(x:T):T;declare function g(x:number):number;const generic=g(1);declare function h(x:number):number;declare function h(x:string):string;const any=h(1 as any);declare function cb(x:()=>number):number;declare function cb(x:()=>string):string;const callback=cb(()=>42);function flow(v:number|string){external();const uncertain=h(v);}');
  for(const n of ['a','generic','any','callback','uncertain'])assert.equal(type(p,n).kind,'deferred',n);
  keyword(p,'unique','number');assert.deepEqual(p.diagnostics,[]);
});
it('I.5.H: abstract, acceso a constructores y límites de familia',()=>{
  const p=project('abstract class Abstract{constructor(x:number);constructor(x:string);constructor(x:any){}}class Private{private constructor(x:number);private constructor(x:string);private constructor(x:any){}}new Abstract(1);new Private(1);'+Array.from({length:65},(_,i)=>'declare function huge(x:'+i+'):number;').join('')+'const deferred=huge(1);');
  assert.equal(type(p,'deferred').kind,'deferred');
  assert.deepEqual(p.diagnostics.map(d=>d.code),['COMPATIBLE_ABSTRACT_CONSTRUCT','COMPATIBLE_CONSTRUCTOR_ACCESS']);
});
