import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, resolveCompatibleProject, type CompatibleCompilerHost,
  type SemanticModule, type SemanticProject, type SemanticResolution, type SemanticProjectOptions } from '../src/index.js';

const root=resolve('virtual','semantic');
const file=(name:string)=>join(root,name);
const map=(sources:{[key:string]:string})=>new Map(Object.entries(sources).map(([name,source])=>[file(name),source]));
const noIO:CompatibleCompilerHost={fileExists(){throw Error('consulta al host inesperada');},readFile(){throw Error('lectura del host inesperada');}};
const compiler=createCompatibleCompiler({host:noIO});
function project(sources:{[key:string]:string},options:SemanticProjectOptions={},host=noIO) {
  return createCompatibleCompiler({host}).resolveProject(file('main.csc'),map(sources),options);
}
function mod(p:SemanticProject,name='main.csc'):SemanticModule {
  const found=p.moduleOf(file(name));assert.ok(found,name);return found;
}
function target(p:SemanticProject,r:SemanticResolution) {
  assert.equal(r.status,'resolved');assert.ok(r.target);
  const t=r.target;
  assert.equal(t.kind,'symbol');assert.ok(t.kind==='symbol');
  const unit=p.moduleOf(t.filePath)!;return {file:basename(t.filePath),symbol:unit.binding.symbols[t.symbolId],target:t};
}
function exported(p:SemanticProject,name:string,exportName:string) {
  return p.resolveExport(file(name),exportName);
}
function ref(m:SemanticModule,path:string,role?:string) {
  const source=m.binding.references.find(r=>r.path.join('.')===path&&(!role||r.role===role));
  assert.ok(source,path);return m.references[source.id];
}
function tsCheck(sources:{[key:string]:string}) {
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i4d-'));
  try {
    for(const [name,source] of Object.entries(sources))
      writeFileSync(join(dir,name.replace(/\.csc$/,'.mts')),source.replaceAll('.csc"','.mjs"'));
    const child=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict',
      '--verbatimModuleSyntax','--noEmit','--target','es2022','--module','nodenext','--pretty','false',
      ...Object.keys(sources).map(name=>join(dir,name.replace(/\.csc$/,'.mts')))],
      {cwd:dir,encoding:'utf8',timeout:25000,env:{...process.env,FORCE_COLOR:'0'}});
    assert.ifError(child.error);return {status:child.status,output:child.stdout+child.stderr};
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it('I.4.D: import/export nominal, default, namespace y espacios reales; contraste TS 7',()=>{
  const sources={
    'main.csc':'import D,{C,v as n} from "./barrel.csc";import type {T} from "./types.csc";import * as NS from "./barrel.csc";const c:C=new C();const d:D=new D();type Q=T;type W=NS.C;const x=NS.v+n;',
    'barrel.csc':'export {default} from "./dep.csc";export * from "./dep.csc";export type {T} from "./types.csc";',
    'dep.csc':'export default class D{} export class C{} export const v=42;',
    'types.csc':'export interface T{}',
  };
  const p=project(sources,{strictLocal:true}),m=mod(p);assert.deepEqual(p.diagnostics,[]);
  assert.equal(p.modules.length,4);
  for(const [name,origin,decl] of [['C','dep.csc','C'],['D','dep.csc','D'],['T','types.csc','T'],['NS.C','dep.csc','C'],['NS.v','dep.csc','v']] as const) {
    const x=target(p,ref(m,name).resolution);assert.equal(x.file,origin);assert.equal(x.symbol.name,decl);
  }
  assert.equal(ref(m,'C','type').matchedSpace,'type');assert.equal(ref(m,'C','read').matchedSpace,'value');
  assert.equal(exported(p,'barrel.csc','default').target?.filePath,file('dep.csc'));
  assert.equal(m.imports[3].typeOnly,true);
  assert.equal(m.imports[4].resolution.target?.kind,'module-namespace');
  assert.equal(target(p,m.imports[0].resolution).symbol.name,'D');
  assert.equal(target(p,m.imports[2].resolution).symbol.name,'v');
  assert.deepEqual(p.modules.map(m=>basename(m.filePath)),['main.csc','barrel.csc','types.csc','dep.csc']);
  const ts=tsCheck(sources);assert.equal(ts.status,0,ts.output);
});

it('I.4.D: dependencias solo tipo no modifican grafo runtime y typeof import',()=>{
  const sources={
    'main.csc':'import type {T} from "./types.csc";type Q=T;type R=import("./other.csc").Nested.T;type V=typeof import("./other.csc").v;type M=typeof import("./other.csc");export const answer=42;',
    'types.csc':'export type T=number;',
    'other.csc':'export namespace Nested{export type T=string;} export const v=1;',
  };
  const p=project(sources,{strictLocal:true}),m=mod(p);
  assert.deepEqual(p.diagnostics,[]);assert.equal(p.modules.length,3);
  assert.deepEqual(m.requests.map(r=>[r.kind,r.typeOnly]),[['import',true],['import-type',true],['import-type',true],['import-type',true]]);
  assert.equal(target(p,m.importTypes[0].resolution).symbol.name,'T');
  assert.equal(m.importTypes[1].matchedSpace,'value');
  assert.equal(m.importTypes[2].resolution.target?.kind,'module-namespace');
  assert.equal(compiler.checkProject(file('main.csc'),map(sources)).modules.size,1);
  assert.equal(compiler.compileProject(file('main.csc'),map(sources)).modules.size,1);
  const same=resolveCompatibleProject(file('main.csc'),noIO,map(sources),{strictLocal:true});
  assert.equal(JSON.stringify(p),JSON.stringify(same));
  const decl=m.ast.body[2];assert.ok(decl.kind==='TsTypeAliasDeclaration'&&decl.type.kind==='TsImportType');
  assert.equal(m.importTypeOf(decl.type),m.importTypes[0]);
  assert.equal(m.importTypeOf(structuredClone(decl.type)),undefined);
});

it('I.4.D: export type *, type-only nominal y typeof conservan lado de valor consultable',()=>{
  const sources={
    'main.csc':'import type {C,T,v} from "./barrel.csc";import type * as NS from "./barrel.csc";type A=C;type B=T;type Q=typeof v;type R=typeof NS.v;type S=import("./barrel.csc").C;type U=typeof import("./barrel.csc").v;',
    'barrel.csc':'export type * from "./dep.csc";',
    'dep.csc':'export class C{} export type T=number;export const v=42;export default 5;',
  };
  const p=project(sources,{strictLocal:true}),m=mod(p);assert.deepEqual(p.diagnostics,[]);
  for(const n of ['C','T','v']) {
    const t=exported(p,'barrel.csc',n).target!;
    assert.equal(t.typeOnly,true);assert.equal(t.valueAvailable,false);
  }
  assert.equal(exported(p,'barrel.csc','default').status,'missing');
  assert.equal(ref(m,'v').matchedSpace,'value');
  assert.equal(ref(m,'NS.v').matchedSpace,'value');
  assert.equal(m.importTypes[1].matchedSpace,'value');
  const ts=tsCheck(sources);assert.equal(ts.status,0,ts.output);
  const invalid=project({...sources,'main.csc':'import {C,T,v} from "./barrel.csc";import type {v as V} from "./barrel.csc";type X=V;const n=v;type Y=import("./barrel.csc").v;'});
  assert.deepEqual(mod(invalid).imports.map(i=>i.resolution.status),['wrong-space','wrong-space','wrong-space','resolved']);
  assert.deepEqual(invalid.diagnostics.map(d=>d.code),[
    'SEMANTIC_VALUE_REQUIRED','SEMANTIC_VALUE_REQUIRED','SEMANTIC_VALUE_REQUIRED',
    'SEMANTIC_REFERENCE_WRONG_SPACE','SEMANTIC_REFERENCE_WRONG_SPACE','SEMANTIC_REFERENCE_WRONG_SPACE']);
});

it('I.4.D: exportaciones por contribución y expresión default sintética',()=>{
  const p=project({
    'main.csc':'import type {A} from "./dep.csc";import D,{B} from "./dep.csc";type T=A;type V=B;const n=B;const x=D;',
    'dep.csc':'export type A=number;const A=42;export {A as B};export default A;',
  },{strictLocal:true});
  assert.deepEqual(p.diagnostics,[]);
  const a=target(p,exported(p,'dep.csc','A')),b=target(p,exported(p,'dep.csc','B')),d=target(p,exported(p,'dep.csc','default'));
  assert.equal(a.symbol.id,b.symbol.id);assert.deepEqual(a.target.spaces,['type']);
  assert.deepEqual(b.target.spaces,['value','type']);assert.equal(a.target.valueAvailable,false);assert.equal(b.target.valueAvailable,true);
  assert.deepEqual(a.target.declarationIndices,[0]);assert.deepEqual(b.target.valueDeclarationIndices,[1]);
  assert.notEqual(d.symbol.id,a.symbol.id);assert.equal(d.symbol.synthetic,true);
});

it('I.4.D: diamantes, nombres explícitos, restricciones de rutas y stars externos',()=>{
  const p=project({
    'main.csc':'import {X} from "./all.csc";type T=X;const x=new X();',
    'all.csc':'export * from "./left.csc";export type * from "./right.csc";export {default} from "./left.csc";',
    'left.csc':'export {X,default} from "./dep.csc";',
    'right.csc':'export {X} from "./dep.csc";export * from "./shadow.csc";',
    'dep.csc':'export class X{} export default 42;',
    'shadow.csc':'export class X{}',
  },{strictLocal:true});
  assert.deepEqual(p.diagnostics,[]);
  const x=exported(p,'all.csc','X');assert.equal(target(p,x).file,'dep.csc');
  assert.equal(x.target!.typeOnly,false);assert.equal(x.target!.valueAvailable,true);
  assert.equal(exported(p,'all.csc','default').status,'resolved');
  const external=project({
    'main.csc':'import {X,Y} from "./barrel.csc";',
    'barrel.csc':'export * from "./dep.csc";export * from "external";export {X} from "./dep.csc";',
    'dep.csc':'export const X=1;export const Y=2;',
  });
  assert.deepEqual(external.diagnostics,[]);
  assert.equal(exported(external,'barrel.csc','X').status,'resolved');
  assert.equal(exported(external,'barrel.csc','Y').status,'deferred-external');
  assert.equal(exported(external,'barrel.csc','unknown').status,'deferred-external');
});

it('I.4.D: ciclo de módulos válido, ciclo nominal sin origen y ambigüedad',()=>{
  const good=project({
    'main.csc':'import {x,y} from "./a.csc";const z=x+y;',
    'a.csc':'export const x=1;export {y} from "./b.csc";export * from "./b.csc";',
    'b.csc':'export const y=2;export * from "./a.csc";',
  },{strictLocal:true});
  assert.deepEqual(good.diagnostics,[]);assert.equal(exported(good,'a.csc','unknown').status,'missing');
  assert.equal(target(good,exported(good,'a.csc','y')).file,'b.csc');
  const bad=project({
    'main.csc':'import {x,y,z} from "./a.csc";',
    'a.csc':'export * from "./b.csc";export * from "./d.csc";',
    'b.csc':'export * from "./a.csc";export const x=1;export {y} from "./d.csc";',
    'd.csc':'export const x=2;export {y} from "./b.csc";',
  });
  assert.deepEqual(mod(bad).imports.map(i=>i.resolution.status),['ambiguous','cycle','missing']);
  assert.deepEqual(bad.diagnostics.map(d=>d.code),['SEMANTIC_EXPORT_AMBIGUOUS','SEMANTIC_EXPORT_CYCLE','SEMANTIC_EXPORT_MISSING','SEMANTIC_EXPORT_CYCLE','SEMANTIC_EXPORT_CYCLE']);
  assert.equal(exported(bad,'a.csc','y').status,'cycle');
});

it('I.4.D: namespace-star, alias internos exportados y rutas de miembros entre archivos',()=>{
  const p=project({
    'main.csc':'import {Bundle,Alias} from "./barrel.csc";type T=Bundle.N.Inner.T;type U=Alias.T;const n=Bundle.N.Inner.v;const x=Alias.v;',
    'barrel.csc':'export * as Bundle from "./dep.csc";export {Alias} from "./dep.csc";',
    'dep.csc':'export namespace N{export namespace Inner{export interface T{} export const v=42;}} export import Alias=N.Inner;',
  },{strictLocal:true});
  assert.deepEqual(p.diagnostics,[]);
  const m=mod(p);
  for(const [name,decl] of [['Bundle.N.Inner.T','T'],['Alias.T','T'],['Bundle.N.Inner.v','v'],['Alias.v','v']] as const)
    assert.equal(target(p,ref(m,name).resolution).symbol.name,decl);
  assert.equal(exported(p,'barrel.csc','Bundle').target?.kind,'module-namespace');
  assert.equal(target(p,exported(p,'barrel.csc','Alias')).symbol.name,'Inner');
  const different=project({
    'main.csc':'import {NS} from "./all.csc";',
    'all.csc':'export * from "./a.csc";export * from "./b.csc";',
    'a.csc':'export * as NS from "./dep.csc";',
    'b.csc':'export * as NS from "./dep.csc";',
    'dep.csc':'export const x=1;',
  });
  assert.equal(mod(different).imports[0].resolution.status,'ambiguous');
});

it('I.4.D: miembros privados, ausentes y propiedades ordinarias diferidas',()=>{
  const p=project({
    'main.csc':'import * as NS from "./dep.csc";type T=NS.N.Secret;const a=NS.missing;const b=NS.N.obj.x;type C=typeof NS.N.v.foo;',
    'dep.csc':'export namespace N {type Secret=number;export const obj={x:1};export const v=42;}',
  },{strictLocal:true});
  const m=mod(p);
  assert.equal(ref(m,'NS.N.Secret').resolution.status,'private-member');
  assert.equal(ref(m,'NS.missing').resolution.status,'missing');
  assert.equal(ref(m,'NS.N.obj.x').resolution.status,'deferred-member');
  assert.equal(ref(m,'NS.N.v.foo').resolution.status,'deferred-member');
  assert.deepEqual(p.diagnostics.map(d=>d.code),['SEMANTIC_MEMBER_PRIVATE','SEMANTIC_MEMBER_MISSING']);
  const source='import * as NS from "./dep.csc";type T=NS.N.Secret;const a=NS.missing;const b=NS.N.obj.x;type C=typeof NS.N.v.foo;';
  assert.deepEqual(p.diagnostics.map(d=>source.slice(d.range.start,d.range.end)),['Secret','missing']);
});

it('I.4.D: host, overrides, módulos tipo ausentes, externos y atributos delegados',()=>{
  const sources={
    'main.csc':'import type {T} from "./missing.csc";type X=import("./other.csc").T;import {V} from "package";type Y=import("./external.csc",{with:{type:"json"}}).T;export const answer=42;',
    'other.csc':'export type T=number;',
  };
  const calls:string[]=[];
  const host:CompatibleCompilerHost={fileExists(p){calls.push('exists:'+p);return false;},readFile(p){throw Error(p);},checkModule(p){calls.push('check:'+p);}};
  const p=project(sources,{},host);
  assert.deepEqual(p.diagnostics.map(d=>d.code),['SEMANTIC_MODULE_NOT_FOUND']);
  assert.deepEqual(calls,['check:'+file('main.csc'),'exists:'+file('missing.csc'),'check:'+file('other.csc')]);
  const m=mod(p);
  assert.equal(m.imports[0].resolution.status,'missing-module');
  assert.equal(m.imports[1].resolution.status,'deferred-external');
  assert.equal(m.importTypes[1].resolution.status,'deferred-external');
  assert.equal(compiler.checkProject(file('main.csc'),map(sources)).modules.size,1);
  assert.throws(()=>project({'main.csc':'import type {T} from "./other.csc";','other.csc':'export type T=number;'},{},
    {...noIO,canonicalPath:()=>file('physical.csc')}),/mismo archivo físico/);
});

it('I.4.D: identidades por unidad, consultas deterministas y objetos inmutables',()=>{
  const sources={'main.csc':'import {x} from "./a.csc";import {x as y} from "./b.csc";const result=x+y;',
    'a.csc':'export const x=1;','b.csc':'export const x=2;'};
  const p=project(sources),m=mod(p);
  const a=target(p,ref(m,'x').resolution),b=target(p,ref(m,'y').resolution);
  assert.equal(a.symbol.id,b.symbol.id);assert.notEqual(a.target.filePath,b.target.filePath);
  const statement=m.ast.body[2];assert.ok(statement.kind==='VariableDeclaration');
  const expr=statement.declarations[0].init!;assert.ok(expr.kind==='BinaryExpression');
  assert.equal(m.referenceOf(expr.left),ref(m,'x'));
  assert.equal(m.referenceOf(structuredClone(expr.left)),undefined);
  assert.ok(Object.isFrozen(p)&&Object.isFrozen(p.modules)&&Object.isFrozen(m.references)&&Object.isFrozen(a.target)&&Object.isFrozen(a.target.declarationIndices));
  assert.equal(JSON.stringify(p),JSON.stringify(project(sources)));
  assert.throws(()=>p.resolveExport(file('not-in-graph.csc'),'x'),/no pertenece/);
});

it('I.4.D: cadena larga de stars y alias nominales sin recursión de JS',()=>{
  const count=600,sources:{[name:string]:string}={'main.csc':'import {x} from "./m0.csc";const n=x;'};
  for(let i=0;i<count;i++) sources['m'+i+'.csc']=i===count-1?'export const x=42;':'export {x} from "./m'+(i+1)+'.csc";';
  const p=project(sources,{strictLocal:true});assert.deepEqual(p.diagnostics,[]);
  assert.equal(p.modules.length,count+1);assert.equal(target(p,ref(mod(p),'x').resolution).file,'m'+(count-1)+'.csc');
});

it('I.4.D: .mjs y dependencias importadas dinámicamente no confunden el grafo',()=>{
  const p=project({'main.csc':'import {x} from "./dep.mjs";const n=x;const pending=import("./absent.csc");',
    'dep.mjs':'export const x=42;'});
  assert.deepEqual(p.diagnostics,[]);assert.equal(p.modules.length,2);
  assert.equal(target(p,ref(mod(p),'x').resolution).file,'dep.mjs');
});

it('I.4.D: namespace-star de tipo y alias ambientales sobre importaciones ESM locales',()=>{
  const p=project({
    'main.csc':'import type {NS,D} from "./barrel.csc";type A=NS.C;type V=typeof NS.v;type B=D.Class;type Q=typeof D.Value;',
    'barrel.csc':'import type * as Source from "./dep.csc";export type * as NS from "./dep.csc";export declare namespace D{export import Class=Source.C;export import Value=Source.v;}',
    'dep.csc':'export class C{} export const v=42;',
  },{strictLocal:true});
  assert.deepEqual(p.diagnostics,[]);
  for(const name of ['NS.C','D.Class']) {
    const t=target(p,ref(mod(p),name).resolution);assert.equal(t.file,'dep.csc');assert.equal(t.symbol.name,'C');
    assert.equal(t.target.typeOnly,true);
  }
  assert.equal(target(p,ref(mod(p),'D.Value').resolution).symbol.name,'v');
  assert.equal(ref(mod(p),'D.Value').matchedSpace,'value');
});

it('I.4.D: ciclo nominal largo, nombres solicitados por stars y prefijos ambiguos',()=>{
  const count=140,sources:{[name:string]:string}={'main.csc':'import {x} from "./m0.csc";'};
  for(let i=0;i<count;i++) sources['m'+i+'.csc']='export {x} from "./m'+((i+1)%count)+'.csc";';
  const p=project(sources);
  assert.equal(mod(p).imports[0].resolution.status,'cycle');
  assert.equal(p.diagnostics.length,count+1);assert.ok(p.diagnostics.every(d=>d.code==='SEMANTIC_EXPORT_CYCLE'));
  const mixed=project({'main.csc':'import * as NS from "./all.csc";type T=NS.N.T;',
    'all.csc':'export * from "./a.csc";export * from "./b.csc";',
    'a.csc':'export namespace N{export interface T{}}',
    'b.csc':'export namespace N{export interface Other{}}'});
  assert.equal(ref(mod(mixed),'NS.N.T').resolution.status,'ambiguous');
  assert.equal(ref(mod(mixed),'NS.N.T').failureIndex,1);
  assert.deepEqual(mixed.diagnostics.map(d=>d.code),['SEMANTIC_EXPORT_AMBIGUOUS']);
});
