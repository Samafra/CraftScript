import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { bindCompatibleProgram, bindCompatibleSource, createCompatibleCompiler, parseTypeScriptSource,
  type BinderScope, type BinderScopeKind, type BinderSpace, type CompatibleBinding } from '../src/index.js';

const path=resolve('virtual','binder.csc');
const bind=(source:string)=>bindCompatibleSource(source,path);
const own=(r:CompatibleBinding,s:BinderScope|number,name:string,space:BinderSpace='value')=>
  r.ownSymbol(typeof s==='number'?s:s.id,name,space);
const scopes=(r:CompatibleBinding,kind:BinderScopeKind)=>r.scopes.filter(s=>s.kind===kind);
function scopeWith(r:CompatibleBinding,kind:BinderScopeKind,name:string,space:BinderSpace='value'):BinderScope {
  const found=scopes(r,kind).find(s=>own(r,s,name,space));
  assert.ok(found,kind+':'+name);return found;
}
function freezeTree<T>(x:T):T {
  if(x&&typeof x==='object'&&!Object.isFrozen(x)) {
    for(const v of Object.values(x)) freezeTree(v);
    Object.freeze(x);
  }
  return x;
}
function tsCheck(source:string) {
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i4a-'));
  try {
    const input=join(dir,'reference.mts');writeFileSync(input,source);
    const child=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict',
      '--noEmit','--target','es2022','--module','nodenext','--pretty','false',input],
      {cwd:dir,encoding:'utf8',timeout:25000,env:{...process.env,FORCE_COLOR:'0'}});
    assert.ifError(child.error);return {status:child.status,output:child.stdout+child.stderr};
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it('I.4.A: espacios de nombres, contribuciones, identidad y determinismo sin mutación AST',()=>{
  const text='// 😀\r\ntype Score=number; const Score=42; interface Shape{a:number} interface Shape{b:number} class Shape{} namespace Types{export type T=number} namespace Values{export const x=1;} enum E{A=1}';
  const ast=freezeTree(parseTypeScriptSource(text,path));
  const result=bindCompatibleProgram(ast,path);
  assert.deepEqual(result.diagnostics,[]);
  const root=result.rootScopeId;
  const score=own(result,root,'Score','type')!;
  assert.ok(score);assert.equal(score.id,own(result,root,'Score')?.id);
  assert.deepEqual(score.spaces,['value','type']);
  assert.deepEqual(score.declarations.map(d=>[d.kind,d.spaces]),[['type-alias',['type']],['const',['value']]]);
  assert.equal(score.declarations[0].range.line,2);
  assert.equal(text.slice(score.declarations[0].range.start,score.declarations[0].range.end),'Score');
  const first=ast.body[0];assert.ok(first.kind==='TsTypeAliasDeclaration');
  assert.equal(result.symbolOfDeclaration(first.id),score.id);
  assert.equal(result.scopeOf(first.id),root);
  assert.equal(result.scopeOf(first),scopes(result,'type-declaration')[0].id);
  assert.deepEqual(own(result,root,'Shape','type')?.declarations.map(d=>d.kind),['interface','interface','class']);
  assert.deepEqual(own(result,root,'Types','namespace')?.spaces,['namespace']);
  assert.equal(own(result,root,'Types'),undefined);
  assert.deepEqual(own(result,root,'Values','namespace')?.spaces,['value','namespace']);
  assert.deepEqual(own(result,root,'E','type')?.spaces,['value','type','namespace']);
  const copy=structuredClone(ast);
  const second=bindCompatibleProgram(copy,path);
  assert.equal(JSON.stringify(result),JSON.stringify(second));
  assert.equal(second.symbolOfDeclaration(first.id),undefined);
  assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.scopes)&&Object.isFrozen(score.declarations[0].range));
  assert.deepEqual(copy,ast);
  const ts=tsCheck(text);assert.equal(ts.status,0,ts.output);
});

it('I.4.A: var, lexical, parámetros simples/no simples, patrones, for, switch y catch',()=>{
  const source=`
    const outer=1;
    function simple(a:number){
      var a;
      {var hoisted=2;let local=3;const {key:renamed, other=0, ...rest}={key:1,other:2};}
      for(let i=0;i<1;i++){var loopVar=i;}
      switch(a){case 0:let shared=1;break;default:const another=2;}
      try{}catch({message}){var caught=message;let within=message;}
      return outer+a;
    }
    function complex(a:number=1){var a;{var bodyOnly=2;}return a;}
    function rest(...p:number[]){var p;return p;}
    function destruct({v}:{v:number}){var v;return v;}
    function computed({[outer]:q}:any){var q;return q;}
  `;
  const r=bind(source);
  assert.deepEqual(r.diagnostics,[]);
  const simple=scopes(r,'parameters').find(s=>own(r,s,'hoisted'))!;
  assert.ok(simple);
  assert.deepEqual(own(r,simple,'a')?.declarations.map(d=>d.kind),['parameter','var']);
  for(const name of ['hoisted','loopVar','caught']) assert.ok(own(r,simple,name),name);
  assert.equal(own(r,r.rootScopeId,'hoisted'),undefined);
  const block=scopeWith(r,'block','local');
  for(const name of ['renamed','other','rest']) assert.ok(own(r,block,name),name);
  assert.equal(own(r,block,'key'),undefined);
  assert.ok(own(r,scopeWith(r,'loop','i'),'i'));
  const switchScope=scopeWith(r,'switch','shared');assert.ok(own(r,switchScope,'another'));
  const catchScope=scopeWith(r,'catch','message');
  assert.equal(own(r,catchScope,'caught'),undefined);
  assert.equal(own(r,scopeWith(r,'block','within'),'within')?.declarations[0].kind,'let');
  const complex=scopeWith(r,'function-body','bodyOnly');
  const params=r.scopes[complex.parentId!];
  assert.equal(complex.varScopeId,complex.id);
  assert.notEqual(own(r,params,'a')?.id,own(r,complex,'a')?.id);
  assert.equal(own(r,complex,'a')?.declarations[0].kind,'var');
  for(const name of ['p','v']) {
    const pscope=scopeWith(r,'parameters',name);
    assert.deepEqual(own(r,pscope,name)?.declarations.map(d=>d.kind),['parameter','var']);
  }
  const computed=scopeWith(r,'function-body','q');
  assert.notEqual(own(r,computed,'q')?.id,own(r,computed.parentId!,'q')?.id);
});

it('I.4.A: funciones/clases internas y estáticas, firmas y ausencia de falsos nombres',()=>{
  const source=`
    const callback=function Internal<T>(x:T):T{return x;};
    const ctor=class Self<T>{field:T; constructor(public readonly arg:T){} method<U>(x:U){return x;} static {var secret=1;}};
    class Outer<T>{ #privateField=0; method(x:T){const obj={key:x};label:{break label;} return obj.key;}}
    type Fn=<T>(arg:T)=>T;
    type Tuple=[label:number];
  `;
  const r=bind(source);
  assert.deepEqual(r.diagnostics,[]);
  const fn=scopeWith(r,'function','Internal');
  assert.ok(own(r,fn,'T','type'));
  assert.equal(own(r,r.rootScopeId,'Internal'),undefined);
  const klass=scopeWith(r,'class','Self','type');
  assert.ok(own(r,klass,'Self'));
  assert.ok(own(r,klass,'T','type'));
  assert.equal(own(r,r.rootScopeId,'Self'),undefined);
  assert.equal(own(r,klass,'field'),undefined);
  assert.equal(own(r,scopeWith(r,'parameters','arg'),'arg')?.declarations[0].parameterProperty,true);
  const staticScope=scopeWith(r,'static-block','secret');
  assert.equal(staticScope.varScopeId,staticScope.id);
  assert.equal(own(r,klass,'secret'),undefined);
  assert.ok(own(r,scopeWith(r,'signature','arg'),'arg'));
  for(const n of ['field','method','key','label','privateField']) assert.ok(!r.symbols.some(s=>s.name===n),n);
  assert.ok(own(r,r.rootScopeId,'Outer','type'));
});

it('I.4.A: espacios compartidos y privados de namespaces/enum y aislamiento ambiental',()=>{
  const source=`
    namespace N {const hidden=1;export interface I{a:number} export namespace X{export const a=1;}}
    namespace N {const hidden=2;export interface I{b:number} export namespace X{export const b=2;}}
    enum E{Start=1} enum E{Done=2}
    declare namespace Ambient {const value:number;interface Info{n:number} import Private=N.X; export import Public=N.X;}
    declare namespace OnlyTypes {interface Info{n:number}}
    declare module "vendor" {interface Data{};function f():void;export = f;}
    declare global {interface Window{extra:number}}
  `;
  const r=bind(source),root=r.rootScopeId;
  assert.deepEqual(r.diagnostics,[]);
  const n=own(r,root,'N','namespace')!;
  assert.ok(n);assert.equal(n.declarations.length,2);
  const bodies=scopes(r,'namespace-body').filter(s=>s.ownerSymbolId===n.id);
  assert.equal(bodies.length,2);
  assert.equal(bodies[0].sharedScopeId,bodies[1].sharedScopeId);
  assert.notEqual(own(r,bodies[0],'hidden')?.id,own(r,bodies[1],'hidden')?.id);
  const table=r.scopes[bodies[0].sharedScopeId!];
  assert.equal(table.origins.length,2);
  assert.equal(own(r,table,'hidden'),undefined);
  assert.equal(own(r,table,'I','type')?.declarations.length,2);
  const x=own(r,table,'X','namespace')!;
  const children=scopes(r,'namespace-body').filter(s=>s.ownerSymbolId===x.id);
  assert.equal(children.length,2);
  assert.notEqual(children[0].parentId,children[1].parentId);
  const childTable=children[0].sharedScopeId!;
  assert.ok(own(r,childTable,'a'));assert.ok(own(r,childTable,'b'));
  const e=own(r,root,'E')!;
  const enumTable=scopes(r,'enum-members').find(s=>s.ownerSymbolId===e.id)!;
  assert.ok(own(r,enumTable,'Start','type'));assert.ok(own(r,enumTable,'Done'));
  assert.equal(enumTable.origins.length,2);
  const ambient=own(r,root,'Ambient','namespace')!;
  assert.ok(ambient.spaces.includes('value'));
  const ambientTable=scopes(r,'namespace-exports').find(s=>s.ownerSymbolId===ambient.id)!;
  assert.equal(own(r,ambientTable,'value')?.declarations[0].implicitExport,true);
  assert.equal(own(r,ambientTable,'value')?.declarations[0].ambient,true);
  const ambientBody=scopes(r,'namespace-body').find(s=>s.ownerSymbolId===ambient.id)!;
  assert.ok(own(r,ambientBody,'Private'));assert.equal(own(r,ambientTable,'Private'),undefined);
  assert.ok(own(r,ambientTable,'Public'));
  assert.deepEqual(own(r,root,'OnlyTypes','namespace')?.spaces,['namespace']);
  assert.equal(own(r,root,'Window','type'),undefined);
  assert.ok(own(r,scopeWith(r,'ambient-global','Window','type'),'Window','type'));
  assert.ok(own(r,scopeWith(r,'ambient-module','f'),'f'));
  assert.equal(r.exportClauses.find(c=>c.kind==='export-assignment')?.localName,'f');
});

it('I.4.A: genéricos, mapped, infer, predicados y firmas no contaminan ámbitos externos',()=>{
  const ast=parseTypeScriptSource(`
    type Map<T> = {[K in keyof T as K]:T[K]};
    type Extract<T> = T extends [infer R,infer R] ? R : never;
    type Callback=<T>(x:T)=>T;
    interface Shape<T>{method<U>(x:U):T;[name:string]:unknown}
  `,path);
  const r=bindCompatibleProgram(ast,path);
  assert.deepEqual(r.diagnostics,[]);
  const mapped=scopeWith(r,'mapped-type','K','type');
  const infer=scopeWith(r,'conditional-infer','R','type');
  assert.equal(own(r,infer,'R','type')?.declarations.length,2);
  assert.equal(own(r,r.rootScopeId,'T','type'),undefined);
  assert.equal(own(r,r.rootScopeId,'R','type'),undefined);
  assert.equal(own(r,mapped,'T','type'),undefined); // consulta propia, no busca padres
  const map=ast.body[0];assert.ok(map.kind==='TsTypeAliasDeclaration'&&map.type.kind==='TsMappedType');
  assert.equal(r.scopeOf(map.type.constraint),mapped.parentId);
  assert.equal(r.scopeOf(map.type.type!),mapped.id);
  const cond=ast.body[1];assert.ok(cond.kind==='TsTypeAliasDeclaration'&&cond.type.kind==='TsConditionalType');
  assert.equal(r.scopeOf(cond.type.trueType),infer.id);
  assert.equal(r.scopeOf(cond.type.falseType),infer.parentId);
  assert.ok(cond.type.trueType.kind==='TsTypeReference');
  assert.equal(r.symbolOfDeclaration(cond.type.trueType.name[0]),undefined);
  assert.ok(own(r,scopeWith(r,'signature','U','type'),'U','type'));
  assert.ok(own(r,scopeWith(r,'signature','name'),'name'));
});

it('I.4.A: aliases de import sin resolución y cláusulas export conservadas',()=>{
  const text=`
    import type {X as TX} from "missing";
    import d,{type T,value as V} from "missing";
    import * as ns from "missing";
    import type * as tns from "missing";
    import type Legacy=require("missing");
    export type {TX};export {V as renamed};export * as space from "missing";export type * from "missing";
    export default 42;
  `;
  const compiler=createCompatibleCompiler({host:{fileExists(){throw Error('host inesperado');},readFile(){throw Error('host inesperado');}}});
  const r=compiler.bindSource(text,path),root=r.rootScopeId;
  assert.deepEqual(r.diagnostics,[]);
  assert.equal(own(r,root,'TX'),undefined);
  assert.deepEqual(own(r,root,'TX','type')?.declarations[0].alias,{kind:'esm',source:'missing',imported:'X',typeOnly:true});
  assert.deepEqual(own(r,root,'V')?.spaces,['value','type','namespace']);
  assert.deepEqual(own(r,root,'ns')?.spaces,['value','namespace']);
  assert.deepEqual(own(r,root,'tns','namespace')?.spaces,['namespace']);
  assert.equal(own(r,root,'Legacy','type')?.declarations[0].alias?.kind,'require');
  assert.deepEqual(r.exportClauses.map(c=>[c.kind,c.exportedName,c.typeOnly]),
    [['specifier','TX',true],['specifier','renamed',false],['namespace-star','space',false],['star',null,true]]);
  assert.equal(own(r,root,'default'),undefined);
  assert.ok(r.symbols.some(s=>s.synthetic&&s.declarations[0].exportedAs==='default'));
});

it('I.4.A: conflictos inequívocos y acumulación sin activar checker ni resolución de nombres',()=>{
  const source='type A=number;type A=string;interface I{};type I=number;class C{};type C=number;';
  const r=bind(source);
  assert.equal(r.diagnostics.length,3);
  assert.deepEqual(r.diagnostics.map(d=>d.code),Array(3).fill('BINDER_DUPLICATE_DECLARATION'));
  for(const d of r.diagnostics) {
    assert.equal(d.phase,'Binder');assert.equal(d.filePath,path);
    assert.ok(d.previous.start<d.range.start);assert.ok(d.column>0);
  }
  assert.equal(own(r,r.rootScopeId,'A','type')?.declarations.length,2);
  const ts=tsCheck(source);assert.notEqual(ts.status,0);assert.match(ts.output,/TS2300/);
  const unchecked='const n:number="wrong"; console.log(undeclared);';
  assert.deepEqual(bind(unchecked).diagnostics,[]);
  assert.doesNotThrow(()=>createCompatibleCompiler().compileSource(source,path));
});

it('I.4.A: sobrecargas, exports nombrados y perfiles strict conservados',()=>{
  const src='export function f(x:number):number;export function f(x:string):string;export function f(x:any){return x;} export class C {} export namespace N{export const n=42;} export import Alias=N;';
  const r=bind(src);
  assert.deepEqual(r.diagnostics,[]);
  assert.deepEqual(own(r,r.rootScopeId,'f')?.declarations.map(d=>d.kind),['overload','overload','function']);
  assert.equal(own(r,r.rootScopeId,'Alias')?.declarations[0].alias?.kind,'entity');
  assert.equal(own(r,r.rootScopeId,'C','type')?.declarations[0].exportedAs,'C');
  assert.equal(scopes(r,'signature').length,2);
  const ts=tsCheck(src);assert.equal(ts.status,0,ts.output);
  const js=bindCompatibleSource('let x=1;function f(a){var a;return x+a;}',resolve('virtual.mjs'));
  assert.equal(js.diagnostics.length,0);
  assert.throws(()=>bindCompatibleSource('let x:number=1;',resolve('virtual.mjs')));
});
