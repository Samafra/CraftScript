import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, parseTypeScriptSource, resolveCompatibleProgram, resolveCompatibleSource,
  type CompatibleResolution, type ReferenceRole } from '../src/index.js';

const path=resolve('virtual','qualified.csc');
const analyze=(source:string,strictLocal=false)=>resolveCompatibleSource(source,path,{strictLocal});
function ref(r:CompatibleResolution,path:string,role?:ReferenceRole) {
  const x=r.references.find(x=>x.path.join('.')===path&&(!role||x.role===role));
  assert.ok(x,path);return x;
}
function targetName(r:CompatibleResolution,path:string,role?:ReferenceRole) {
  const x=ref(r,path,role).target;
  return x.symbolId===null?null:r.symbols[x.symbolId].name;
}
function alias(r:CompatibleResolution,name:string) {
  const a=r.aliases.find(x=>r.symbols[x.symbolId].name===name);assert.ok(a,name);return a;
}
function freeze<T>(x:T):T {
  if(x&&typeof x==='object'&&!Object.isFrozen(x)) {
    for(const v of Object.values(x)) freeze(v);
    Object.freeze(x);
  }
  return x;
}
function tsCheck(source:string,ambient=false) {
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i4c-'));
  try {
    const input=join(dir,ambient?'reference.d.ts':'reference.mts');writeFileSync(input,source);
    const child=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict',
      '--verbatimModuleSyntax','--noEmit','--target','es2022','--module',ambient?'commonjs':'nodenext','--pretty','false',input],
      {cwd:dir,encoding:'utf8',timeout:25000,env:{...process.env,FORCE_COLOR:'0'}});
    assert.ifError(child.error);return {status:child.status,output:child.stdout+child.stderr};
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it('I.4.C: miembros cualificados, espacios finales, fusión y alias concretos contra TS',()=>{
  const text=`
    namespace N {export namespace X {export class C {} export const value=42;}}
    namespace N {export namespace X {export type T=number;export let v:T=value;}}
    import Local=N.X;
    export import Public=Local;
    import C=Public.C;
    const c:C=new C();type Result=Local.T;
    const result:Result=Public.value;
    type Query=typeof Local.value;
    enum E {A=42} type Member=E.A; const n=E.A;
  `;
  const r=analyze(text,true);assert.deepEqual(r.diagnostics,[]);
  for(const [p,role,name,space] of [
    ['N.X','alias-target','X','value'],['Public.C','alias-target','C','value'],
    ['C','type','C','type'],['C','read','C','value'],['Local.T','namespace-qualifier','T','type'],
    ['Public.value','read','value','value'],['Local.value','type-query','value','value'],
    ['E.A','namespace-qualifier','A','type'],['E.A','read','A','value'],
  ] as const) {
    const x=ref(r,p,role);assert.equal(x.target.status,'resolved',p);
    assert.equal(targetName(r,p,role),name);assert.equal(x.target.matchedSpace,space);
    assert.equal(x.qualifiedTailDeferred,false);assert.equal(x.target.failureIndex,null);
  }
  assert.equal(alias(r,'Local').target.symbolId,alias(r,'Public').target.symbolId);
  assert.equal(alias(r,'C').target.symbolId,ref(r,'C','type').target.symbolId);
  assert.equal(ref(r,'Local.T').space,'namespace');assert.equal(ref(r,'Local.T').target.space,'type');
  const ts=tsCheck(text);assert.equal(ts.status,0,ts.output);
});

it('I.4.C: exportaciones privadas, ausencia y espacios incompatibles sin ascender padres',()=>{
  const source=`
    type Secret=string;const Missing=42;
    namespace N {type Secret=number; const hidden=1; export const Value=42;export type T=number;}
    namespace N {export const other=1;}
    type A=N.Secret;type B=N.Value;type C=N.Missing;
    const a=N.hidden;const b=N.T;const c=N.Missing;
  `;
  const permissive=analyze(source),r=analyze(source,true);
  assert.deepEqual(permissive.diagnostics,[]);
  for(const [p,role,status] of [
    ['N.Secret','namespace-qualifier','private-member'],['N.Value','namespace-qualifier','wrong-space'],
    ['N.Missing','namespace-qualifier','missing-member'],['N.hidden','read','private-member'],
    ['N.T','read','wrong-space'],['N.Missing','read','missing-member'],
  ] as const) {
    const x=ref(r,p,role);assert.equal(x.target.status,status);
    assert.equal(x.target.symbolId,null);assert.equal(x.target.failureIndex,1);
    assert.equal(x.qualifiedTailDeferred,true);
  }
  assert.deepEqual(r.diagnostics.map(d=>d.code),[
    'BINDER_PRIVATE_MEMBER','BINDER_TARGET_WRONG_SPACE','BINDER_MISSING_MEMBER',
    'BINDER_PRIVATE_MEMBER','BINDER_TARGET_WRONG_SPACE','BINDER_MISSING_MEMBER']);
  for(const d of r.diagnostics) if('referenceId' in d) {
    const x=r.references[d.referenceId];
    assert.deepEqual(d.range,x.target.segments[x.target.failureIndex!].range);
    assert.equal(source.slice(d.range.start,d.range.end),x.path[1]);
  }
});

it('I.4.C: raíces, miembros, rangos, identidad y resultados inmutables',()=>{
  const text='// 😀\r\nnamespace N {export namespace X {export interface T{}}} type Q=N.X.T;';
  const ast=freeze(parseTypeScriptSource(text,path));
  const r=resolveCompatibleProgram(ast,path,{strictLocal:true});
  assert.deepEqual(r.diagnostics,[]);
  const declaration=ast.body[1];assert.ok(declaration.kind==='TsTypeAliasDeclaration'&&declaration.type.kind==='TsTypeReference');
  const [n,x,t]=declaration.type.name;
  const found=r.referenceOf(n)!;assert.ok(found);
  assert.equal(found.symbolId,found.target.segments[0].symbolId);
  assert.equal(r.referenceOf(x),undefined);assert.equal(r.referenceOf(t),undefined);
  assert.equal(r.segmentOf(n),found.target.segments[0]);assert.equal(r.segmentOf(x),found.target.segments[1]);
  assert.equal(r.segmentOf(t),found.target.segments[2]);
  assert.equal(r.segmentOf(t)?.targetSymbolId,found.target.symbolId);
  for(const s of found.target.segments) {
    assert.equal(text.slice(s.range.start,s.range.end),s.name);assert.equal(s.range.line,2);
    assert.ok(Object.isFrozen(s)&&Object.isFrozen(s.range));
  }
  assert.ok(Object.isFrozen(found.target)&&Object.isFrozen(found.target.segments)&&Object.isFrozen(r.aliases));
  const other=resolveCompatibleProgram(structuredClone(ast),path,{strictLocal:true});
  assert.equal(JSON.stringify(r),JSON.stringify(other));assert.equal(other.segmentOf(t),undefined);
});

it('I.4.C: accesos de valor, escritura de miembro y fronteras dinámicas',()=>{
  const text=`
    namespace N{export let x=1;export const obj={a:1};} enum E{A=42}
    const obj={x:1}; N.x=2;N.x+=1;N.x++;const y=N.x;
    const arbitrary=N.obj.a;const a=obj.x;const b=N["x"];const c=E[0];
    const d=N?.x;
  `;
  const r=analyze(text,true);assert.deepEqual(r.diagnostics,[]);
  const xs=r.references.filter(x=>x.path.join('.')==='N.x');
  assert.deepEqual(xs.map(x=>[x.role,x.target.role]),[
    ['read','write'],['read','read-write'],['read','read-write'],['read','read'],['read','read']]);
  assert.ok(xs.every(x=>x.target.status==='resolved'));
  assert.equal(ref(r,'N.obj.a').target.status,'deferred-member');
  assert.equal(ref(r,'N.obj.a').target.failureIndex,2);
  assert.equal(ref(r,'obj.x').target.status,'deferred-member');
  assert.ok(r.references.some(x=>x.path.join('.')==='N'));
  assert.ok(r.references.some(x=>x.path.join('.')==='E'));
  assert.ok(!r.references.some(x=>x.name==='a'||x.name==='x'));
  const js=resolveCompatibleSource('const obj={x:42};obj.x;',resolve('virtual.mjs'),{strictLocal:true});
  assert.equal(ref(js,'obj.x').target.status,'deferred-member');
});

it('I.4.C: alias de valor no inventa un tipo ni un namespace',()=>{
  const r=analyze('namespace N{export const x=42;} import A=N.x;type T=A;type Q=typeof A;const b=A;type X=A.N;',true);
  assert.equal(alias(r,'A').target.status,'resolved');
  assert.equal(ref(r,'A','type').status,'deferred-alias');
  assert.equal(ref(r,'A','type').target.status,'wrong-space');
  assert.equal(ref(r,'A.N').target.status,'wrong-space');
  assert.equal(targetName(r,'A','read'),'x');assert.equal(targetName(r,'A','type-query'),'x');
  assert.deepEqual(r.diagnostics.map(d=>d.code),['BINDER_TARGET_WRONG_SPACE','BINDER_TARGET_WRONG_SPACE']);
});

it('I.4.C: alias externos y cadenas mixtas se difieren, incluidos import type',()=>{
  const compiler=createCompatibleCompiler({host:{fileExists(){throw Error('host inesperado');},readFile(){throw Error('host inesperado');}}});
  const r=compiler.resolveSource(`
    import * as External from "missing";
    import type {T} from "missing";
    import type Legacy=require("missing");
    declare namespace N {const value:number; import A=External.X;export import B=A;export import C=T;}
    type R=N.B;type S=N.C;type Query=typeof N.C;
    const n=N.B;const bad=N.C;type L=Legacy.Member;
  `,path,{strictLocal:true});
  for(const name of ['External','T','Legacy','A','B','C']) assert.equal(alias(r,name).target.status,'deferred-external');
  assert.equal(ref(r,'N.B','namespace-qualifier').target.status,'deferred-external');
  assert.equal(ref(r,'N.C','namespace-qualifier').target.typeOnly,true);
  assert.equal(ref(r,'N.C','type-query').target.status,'deferred-external');
  assert.equal(ref(r,'N.C','read').target.status,'wrong-space');
  assert.deepEqual(r.diagnostics.map(d=>d.code),['BINDER_TARGET_WRONG_SPACE']);
  assert.equal(r.aliasOf(alias(r,'B').symbolId,alias(r,'B').declarationIndex),alias(r,'B'));
  assert.equal(r.aliasOf(-1,0),undefined);
  assert.ok(Object.isFrozen(alias(r,'B'))&&Object.isFrozen(alias(r,'B').target));
});

it('I.4.C: detecta ciclos ambientales y distingue dependientes sin duplicar diagnósticos',()=>{
  const r=analyze(`
    declare namespace N { export import A=M.B;export import C=A; }
    declare namespace M { export import B=N.A; }
    type T=N.C;
    declare module "vendor" { import Self=Self; export = Self; }
  `);
  for(const name of ['A','B','C','Self']) assert.equal(alias(r,name).target.status,'alias-cycle');
  assert.equal(ref(r,'N.C').target.status,'alias-cycle');
  assert.deepEqual(r.diagnostics.map(d=>d.code),Array(3).fill('BINDER_ALIAS_CYCLE'));
  assert.equal(r.diagnostics.length,3);
  assert.ok(!r.diagnostics.some(d=>'referenceId' in d&&r.references[d.referenceId].path.join('.')==='A'));
});

it('I.4.C: alias ambientales largos sin desbordar la pila, y ciclo largo',()=>{
  const count=1400;
  const declarations=Array.from({length:count},(_,i)=>'import A'+i+'='+ (i===count-1?'End':'A'+(i+1))+';').join('');
  const text='declare module "vendor" {interface End{};'+declarations+'export = A0;}';
  const r=analyze(text,true);assert.deepEqual(r.diagnostics,[]);
  assert.equal(r.aliases.length,count);
  assert.ok(r.aliases.every(a=>a.target.status==='resolved'&&r.symbols[a.target.symbolId!].name==='End'));
  const cycle=analyze(text.replace('import A'+(count-1)+'=End;','import A'+(count-1)+'=A0;'));
  assert.equal(cycle.diagnostics.length,count);
  assert.ok(cycle.aliases.every(a=>a.target.status==='alias-cycle'));
});

it('I.4.C: alias privados en cuerpos fusionados y tabla de exports compartida',()=>{
  const source=`
    namespace Root {export namespace Part {export const n=42;}}
    namespace A {import Hidden=Root.Part;export import Pub=Hidden;}
    namespace A {export import Next=A.Pub;export function f(){return Next.n;}}
    const n=A.Next.n;const missing=A.Hidden;
  `;
  const r=analyze(source,true);
  assert.equal(alias(r,'Hidden').target.symbolId,alias(r,'Pub').target.symbolId);
  assert.equal(alias(r,'Next').target.symbolId,alias(r,'Hidden').target.symbolId);
  assert.equal(targetName(r,'A.Next.n'),'n');assert.equal(ref(r,'A.Hidden').target.status,'private-member');
  assert.deepEqual(r.diagnostics.map(d=>d.code),['BINDER_PRIVATE_MEMBER']);
  assert.doesNotThrow(()=>createCompatibleCompiler().compileSource(source,path));
});

it('I.4.C: alias de namespace ambiental, lado de valor exportado y estáticos de clase diferidos',()=>{
  const text=`
    declare namespace N { class C{} interface T{} }
    declare namespace D {export import Alias=N.C;}
    const x=D.Alias;const y=D;
    declare namespace Types {export import Alias=N.T;}
    type T=Types.Alias;const z=Types;
    declare class M {static x:number;}
    declare namespace M {export interface I{}}
    type I=M.I;const staticValue=M.x;
  `;
  const r=analyze(text,true);assert.deepEqual(r.diagnostics,[]);
  assert.equal(targetName(r,'D.Alias'),'C');assert.equal(targetName(r,'D'),'D');
  assert.equal(targetName(r,'Types.Alias'),'T');assert.equal(targetName(r,'Types'),'Types');
  assert.equal(ref(r,'M.x').target.status,'deferred-member');
  assert.equal(targetName(r,'M.I'),'I');
  const ts=tsCheck(text);assert.equal(ts.status,0,ts.output);
  const bad=analyze(text+'const bad=Types.Alias;declare namespace Private { import Alias=N.T; }const p=Private;',true);
  assert.deepEqual(bad.diagnostics.map(d=>d.code),['BINDER_TARGET_WRONG_SPACE','BINDER_REFERENCE_WRONG_SPACE']);
});

it('I.4.C: aliases ambiguos y raíces ausentes no eligen un destino arbitrario',()=>{
  const r=analyze('declare module "vendor" {interface T{} interface U{} import A=T; import A=U; import B=A; import Unknown=Missing.Member; export = B;}',true);
  const a=r.aliases.filter(x=>r.symbols[x.symbolId].name==='A');
  assert.equal(a.length,2);
  assert.notEqual(a[0].target.symbolId,a[1].target.symbolId);
  assert.equal(alias(r,'B').target.status,'deferred-ambiguous');
  assert.equal(ref(r,'B','export-assignment').target.status,'deferred-ambiguous');
  assert.equal(alias(r,'Unknown').target.status,'unresolved');
  assert.deepEqual(r.diagnostics.map(d=>d.code),['BINDER_UNRESOLVED_REFERENCE']);
});

it('I.4.C: un destino inválido se diagnostica en el alias que lo declara, no en cada uso',()=>{
  const text='declare namespace N {const x:number;export import A=N.x.Missing;export import B=N.A;} type T=N.B;const y=N.A;';
  const r=analyze(text,true);
  assert.equal(alias(r,'A').target.status,'wrong-space');
  assert.equal(alias(r,'B').target.failureViaAlias,true);
  assert.equal(ref(r,'N.B').target.failureViaAlias,true);
  assert.deepEqual(r.diagnostics.map(d=>d.code),['BINDER_TARGET_WRONG_SPACE']);
  assert.equal(text.slice(r.diagnostics[0].range.start,r.diagnostics[0].range.end),'x');
});

it('I.4.C: export assignment ambiental admite un receptor de valor, sin afirmar sus estáticos',()=>{
  const text='declare module "vendor" {class C {static x:number} export = C.x;}';
  const r=analyze(text,true);assert.deepEqual(r.diagnostics,[]);
  const x=ref(r,'C.x','export-assignment');
  assert.equal(x.space,'any');assert.equal(x.target.status,'deferred-member');
  const ts=tsCheck(text,true);assert.equal(ts.status,0,ts.output);
  const namespace=analyze('declare module "vendor" {namespace N{const x:number} export = N.x;}',true);
  assert.deepEqual(namespace.diagnostics,[]);
  assert.equal(targetName(namespace,'N.x','export-assignment'),'x');
});
