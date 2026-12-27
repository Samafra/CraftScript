import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { it } from 'node:test';
import { analyzeCompatibleTypes,checkCompatibleTypesProject,createCompatibleCompiler,type CompatibleCompilerHost,
  type CompatibleTypeProject,type CompatibleTypeOptions } from '../src/index.js';

const root=resolve('virtual','i4e'),file=(name='main.csc')=>join(root,name);
const overrides=(sources:Record<string,string>)=>new Map(Object.entries(sources).map(([name,s])=>[file(name),s]));
const noIO:CompatibleCompilerHost={fileExists(){throw Error('consulta al host inesperada');},readFile(){throw Error('lectura del host inesperada');}};
const compiler=createCompatibleCompiler({host:noIO});
function project(source:string|Record<string,string>,options:CompatibleTypeOptions={}) {
  return compiler.checkTypesProject(file(),overrides(typeof source==='string'?{'main.csc':source}:source),options);
}
function fact(p:CompatibleTypeProject,name:string,space:'value'|'type'='value',module='main.csc') {
  const f=p.moduleOf(file(module))!.symbols.find(s=>s.name===name&&s.space===space);assert.ok(f,name);return f;
}
function type(p:CompatibleTypeProject,name:string,space:'value'|'type'='value',module='main.csc') {return p.types[fact(p,name,space,module).typeId];}
function kw(p:CompatibleTypeProject,name:string,expected:string,space:'value'|'type'='value') {
  assert.deepEqual(type(p,name,space),{id:fact(p,name,space).typeId,kind:'keyword',name:expected});
}
function lit(p:CompatibleTypeProject,name:string,kind:string,value:unknown,space:'value'|'type'='value') {
  assert.deepEqual(type(p,name,space),{id:fact(p,name,space).typeId,kind:'literal',literalKind:kind,value});
}
function deferred(p:CompatibleTypeProject,name:string,reason:string,space:'value'|'type'='value') {
  assert.deepEqual(type(p,name,space),{id:fact(p,name,space).typeId,kind:'deferred',reason});
}
function tsCheck(sources:Record<string,string>) {
  const dir=mkdtempSync(join(tmpdir(),'craft-i4e-'));
  try {
    for(const [name,source] of Object.entries(sources))writeFileSync(join(dir,name.replace(/\.csc$/,'.mts')),source.replaceAll('.csc"','.mjs"'));
    const result=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--verbatimModuleSyntax',
      '--noEmit','--target','es2022','--module','nodenext','--pretty','false',...Object.keys(sources).map(name=>join(dir,name.replace(/\.csc$/,'.mts')))],
      {cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(result.error);return {status:result.status,output:result.stdout+result.stderr};
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it('I.4.E: keywords primitivos/especiales canónicos y literales exactos serializables',()=>{
  const names=['any','unknown','never','void','undefined','null','boolean','number','string','bigint','symbol','object'];
  const p=project(names.map((n,i)=>'type T'+i+'='+n+';').join('')+
    'type N=-0;type P=0;type B=-900719925474099312345n;type S="hola";type F=false;const n=-0;const b=-900719925474099312345n;');
  names.forEach((n,i)=>kw(p,'T'+i,n,'type'));
  lit(p,'N','number',0,'type');assert.equal(fact(p,'N','type').typeId,fact(p,'P','type').typeId);
  assert.equal(fact(p,'N','type').typeId,fact(p,'n').typeId);
  assert.equal(fact(p,'B','type').typeId,fact(p,'b').typeId);
  lit(p,'B','bigint','-900719925474099312345','type');lit(p,'S','string','hola','type');lit(p,'F','boolean',false,'type');
  assert.doesNotThrow(()=>JSON.stringify(p));assert.deepEqual(p.diagnostics,[]);
});

it('I.4.E: inferencia literal, ensanchamiento let/var y as const',()=>{
  const p=project('const a=1;let b=a;var c="x";const d=true;let e=d;const f=2 as const;let g=f;const h=void 0;const i=+1;const j=null;const k=undefined;');
  lit(p,'a','number',1);kw(p,'b','number');kw(p,'c','string');lit(p,'d','boolean',true);kw(p,'e','boolean');
  lit(p,'f','number',2);lit(p,'g','number',2);assert.equal(fact(p,'f').widening,false);
  kw(p,'h','undefined');lit(p,'i','number',1);kw(p,'j','null');kw(p,'k','undefined');
  assert.equal(fact(p,'b').flowSensitive,true);assert.deepEqual(p.diagnostics,[]);
});

it('I.4.E: tabla de asignabilidad estricta, sin confundir any, unknown, never, void o tipos diferidos',()=>{
  const p=project('type A=any;type U=unknown;type N=never;type V=void;type D=undefined;type L=null;type M=number;type O=object;type K=1;type J=2;type X={[key:string]:number};');
  const id=(n:string)=>fact(p,n,'type').typeId;
  for(const [s,t,expected] of [
    ['K','M','yes'],['M','K','no'],['K','J','no'],['A','M','yes'],['A','N','no'],['U','M','no'],
    ['N','M','yes'],['M','U','yes'],['D','V','yes'],['V','D','no'],['L','M','no'],['M','O','no'],
    ['X','A','deferred'],['X','X','deferred'],['N','X','deferred'],
  ] as const)assert.equal(p.isAssignable(id(s),id(t)),expected,s+' -> '+t);
  assert.throws(()=>p.isAssignable(-1,0),RangeError);
});

it('I.4.E: diagnóstico localizado de inicialización, asignación y satisfies; contraste TS 7',()=>{
  const source='const a:number="x";\nlet b=2; b="bad";\nconst c=3 satisfies string;\nconst d:1=2;\nconst e:number=null;';
  const p=project(source),d=p.diagnostics;
  assert.equal(d.length,5);assert.ok(d.every(d=>d.code==='COMPATIBLE_TYPE_NOT_ASSIGNABLE'&&d.phase==='TypeChecker'));
  assert.deepEqual(d.map(d=>d.range.line),[1,2,3,4,5]);
  assert.deepEqual(d.map(d=>source.slice(d.range.start,d.range.end)),['"x"','"bad"','3','2','null']);
  assert.deepEqual(d.map(d=>'operation' in d?d.operation:null),['initializer','assignment','satisfies','initializer','initializer']);
  const ts=tsCheck({'main.csc':source});assert.notEqual(ts.status,0,ts.output);assert.equal((ts.output.match(/error TS(?:2322|1360):/g)||[]).length,5,ts.output);
});

it('I.4.E: asignaciones válidas en el subconjunto y contraste TS 7',()=>{
  const source='type Count=number;const a:Count=42;const b:42=42;let c=1;c=2;const d:void=undefined;const e:unknown="x";const f:bigint=-9n;const g=(1 satisfies number);const h:string="ok";';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  const ts=tsCheck({'main.csc':source});assert.equal(ts.status,0,ts.output);
});

it('I.4.E: aliases nominales, namespace, import type, typeof y reexports entre unidades',()=>{
  const sources={'main.csc':'import {n} from "./barrel.csc";import type {T} from "./barrel.csc";import * as NS from "./barrel.csc";const a:T=n;const b:typeof NS.n=42;type U=import("./other.csc").T;type V=typeof import("./other.csc").n;const bad:string=NS.n;',
    'barrel.csc':'export {n} from "./other.csc";export type {T} from "./other.csc";',
    'other.csc':'export const n=42;export type T=number;'};
  const p=project(sources);kw(p,'T','number','type');kw(p,'U','number','type');lit(p,'V','number',42,'type');
  lit(p,'n','number',42);assert.equal(fact(p,'n').typeId,fact(p,'n','value','other.csc').typeId);
  assert.equal(p.diagnostics.length,1);assert.equal(p.diagnostics[0].code,'COMPATIBLE_TYPE_NOT_ASSIGNABLE');
  const ts=tsCheck(sources);assert.notEqual(ts.status,0,ts.output);assert.equal((ts.output.match(/error TS2322:/g)||[]).length,1,ts.output);
});

it('I.4.E: no confunde espacios homónimos ni raíces de rutas cualificadas',()=>{
  const p=project('type X=string;const X=42;namespace N{export const x=1;export type T=number;}const a:X="ok";const b=N.x;type Y=N.T;');
  kw(p,'X','string','type');lit(p,'X','number',42);lit(p,'b','number',1);kw(p,'Y','number','type');
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.E: nodos/identidades del AST, rangos, consulta símbolo y resultado inmutable',()=>{
  const p=project('const a:42=42;const b=a;');
  const m=p.moduleOf(file())!,sem=p.semanticProject.moduleOf(file())!;
  const declaration=sem.ast.body[0];assert.ok(declaration.kind==='VariableDeclaration');
  const d=declaration.declarations[0],ann=d.typeAnnotation!,init=d.init!;
  assert.equal(m.typeOf(ann)?.typeId,m.typeOf(init)?.typeId);assert.equal(m.typeOf(ann)?.role,'annotation');
  assert.equal(m.typeOf(structuredClone(init)),undefined);assert.equal(m.typeOf(d.id)?.role,'declaration');
  assert.equal(m.symbolType(sem.binding.symbolOfDeclaration(d.id)!,'value')?.typeId,m.typeOf(init)?.typeId);
  assert.ok(Object.isFrozen(p)&&Object.isFrozen(p.types)&&Object.isFrozen(p.types[0])&&Object.isFrozen(m.nodes)&&Object.isFrozen(m.nodes[0].range));
  assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
  assert.equal(JSON.stringify(p),JSON.stringify(checkCompatibleTypesProject(file(),noIO,overrides({'main.csc':'const a:42=42;const b=a;'}))));
});

it('I.4.E/I.5.F: alias genérico resuelto, firmas estructurales no soportadas y globales externos diferidos',()=>{
  const p=project('type A={[key:string]:number};type B<T>=T;type C=B<number>;const a:A={x:1};const z:number=a.x;const q:number=external();const r:number=external;const s:string=1+2;');
  deferred(p,'A','unsupported-syntax','type');assert.equal(type(p,'B','type').kind,'generic');kw(p,'C','number','type');
  assert.deepEqual(p.diagnostics.map(d=>d.code),['COMPATIBLE_TYPE_NOT_ASSIGNABLE']); // I.5.P: 1+2 es number.
  assert.ok(p.moduleOf(file())!.nodes.some(n=>p.types[n.typeId].kind==='deferred'));
});

it('I.4.E: ciclos locales/interarchivo y cadenas largas sin desbordamiento de pila',()=>{
  const p=project({'main.csc':'import type {B} from "./dep.csc";export type A=B;type X=X;const x=y;const y=x;',
    'dep.csc':'import type {A} from "./main.csc";export type B=A;'});
  deferred(p,'A','cycle','type');deferred(p,'X','cycle','type');deferred(p,'x','cycle');
  assert.equal(type(p,'B','type','dep.csc').kind,'deferred');
  const chain=project(Array.from({length:3500},(_,i)=>'type T'+i+'='+(i===3499?'number':'T'+(i+1))+';').join(''));
  kw(chain,'T0','number','type');kw(chain,'T3499','number','type');
});

it('I.4.E: inferencia dependiente del flujo, ausencia de inicializador y múltiples contribuciones quedan pendientes',()=>{
  const p=project('let a;let b=null;let c:unknown="x";if(typeof c==="string"){const d:string=c;}const q=c;type Q=typeof c;var v=1;var v=2;');
  deferred(p,'a','no-annotation-or-initializer');deferred(p,'b','flow-dependent');deferred(p,'q','flow-dependent');
  deferred(p,'Q','flow-dependent','type');deferred(p,'v','multiple-declarations');
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.E: preserva errores del grafo y no activa checker en check/compile históricos',()=>{
  const src={'main.csc':'import type {T} from "./types.csc";const n:T="x";','types.csc':'export type T=number;'};
  const p=project(src);assert.equal(p.diagnostics[0].code,'COMPATIBLE_TYPE_NOT_ASSIGNABLE');
  assert.equal(compiler.checkProject(file(),overrides(src)).modules.size,1);
  assert.equal(compiler.compileProject(file(),overrides(src)).modules.size,1);
  const strict=project('const n:number=external;',{strictLocal:true});
  assert.equal(strict.diagnostics[0].code,'BINDER_UNRESOLVED_REFERENCE');
});

it('I.4.E: import default literal, alias interno y anotaciones de parámetros sin afirmar flujo',()=>{
  const p=project({'main.csc':'import D from "./dep.csc";namespace N{export type T=number;export const x=42;} import A=N;type Q=A.T;const a:Q=D;const b=A.x;function f(p:number){p="x";const v:string=p;}',
    'dep.csc':'export default 42;'});
  lit(p,'D','number',42);kw(p,'Q','number','type');lit(p,'b','number',42);kw(p,'p','number');
  assert.equal(p.diagnostics.length,1);assert.equal(p.diagnostics[0].code,'COMPATIBLE_TYPE_NOT_ASSIGNABLE');
});

it('I.4.E: shadowing de undefined, literales no finitos y consultas de tipo sin suplantar globales',()=>{
  const p=project('const undefined=42;const n=undefined;const a:undefined=undefined;const huge=1e999;');
  lit(p,'n','number',42);deferred(p,'huge','unsupported-syntax');assert.equal(p.diagnostics.length,1);
});

it('I.4.E: const de tipo amplio e import default no afirman narrowing antes de I.5',()=>{
  const sources={'main.csc':'import D from "./dep.csc";const a=1 as unknown;const b=1 as number;if(typeof a==="number"){const x:number=a;}if(b===1){const y:1=b;}if(typeof D==="number"){const z:number=D;}if(D===1){type Q=typeof D;const w:1=1 as Q;}',
    'dep.csc':'export default 1 as unknown;'};
  const p=project(sources);kw(p,'a','unknown');kw(p,'b','number');
  assert.equal(fact(p,'a').flowSensitive,true);assert.equal(fact(p,'b').flowSensitive,true);
  deferred(p,'Q','flow-dependent','type');
  assert.deepEqual(p.diagnostics,[]);
  const ts=tsCheck(sources);assert.equal(ts.status,0,ts.output);
});
