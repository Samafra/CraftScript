import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { analyzeCompatibleTypes, createCompatibleCompiler, checkCompatibleTypesProject, type CompatibleCompilerHost,
  type CompatibleTypeProject, type CompatibleTypeId } from '../src/index.js';

const root=resolve('virtual','i4i'),file=(name='main.csc')=>join(root,name);
const noIO:CompatibleCompilerHost={fileExists(){throw Error('consulta al host inesperada');},readFile(){throw Error('lectura del host inesperada');}};
const compiler=createCompatibleCompiler({host:noIO});
function overrides(sources:Record<string,string>) {
  return new Map(Object.entries(sources).map(([name,s])=>[file(name),s]));
}
function project(source:string|Record<string,string>) {
  return compiler.checkTypesProject(file(),overrides(typeof source==='string'?{'main.csc':source}:source));
}
function symbolId(p:CompatibleTypeProject,name:string,space:'value'|'type'='type',module='main.csc') {
  const fact=p.moduleOf(file(module))!.symbols.find(s=>s.name===name&&s.space===space);
  assert.ok(fact,name);return fact.typeId;
}
/** Un proceso TS fijado, no una dependencia del checker ni una llamada
 * por par. Las declaraciones de origen son válidas y el oráculo solo
 * decide la asignabilidad de cada línea independiente. */
function tsCheck(source:string) {
  const dir=mkdtempSync(join(tmpdir(),'craft-i4i-ts-'));
  try {
    const path=join(dir,'matrix.mts');writeFileSync(path,source);
    const result=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict',
      '--verbatimModuleSyntax','--noEmit','--target','es2022','--module','nodenext','--pretty','false',path],
      {cwd:dir,encoding:'utf8',timeout:30000,maxBuffer:16*1024*1024});
    assert.ifError(result.error);assert.ok(result.status===0||result.status===2||result.status===1,result.stderr);
    assert.equal(result.signal,null);
    const output=result.stdout+result.stderr;
    const rejected=new Set([...output.matchAll(/\((\d+),\d+\): error TS\d+:/g)].map(m=>Number(m[1])));
    assert.ok(result.status===0||rejected.size>0,output);
    return {rejected,output,status:result.status};
  }finally{rmSync(dir,{recursive:true,force:true});}
}

const declarations=[
  'class Public {x:number=1;}',
  'class Optional {x?:number;}',
  'class Private {private x:number=1;}',
  'class OptPrivate {private x?:number;}',
  'class Protected {protected x:number=1;}',
  'class Derived extends Protected {public override x:number=2;}',
  'class StaticPrivate {private static x?:number;}',
  'class StaticPublic {static x?:number;}',
  'class Ctor {constructor(n:number){} }',
  'class CtorWide {constructor(n:number|string){} }',
  'abstract class Abstract {abstract f():number;}',
];
const cases=['any','unknown','never','void','undefined','null','number','string','boolean','bigint','symbol','object',
  '1','"x"','true','false','true|false','number|undefined','number|string','{}','{x:number}','{x?:number}','{y?:number}',
  '{x:number;y:string}','{x?:number;y?:number}','{x:number}&{y:string}','{x:1}|{x:2}','{x:1|2}',
  'number[]','readonly number[]','[number]','[number?]','[number,string?]','[number,string]','readonly [number]',
  '(x:number)=>void','(x?:number)=>void','(x:number|undefined)=>void','()=>number','(x:number)=>number',
  '(x:number|string)=>number','(x:string)=>string','(...x:number[])=>number','(...x:string[])=>number',
  '(x:number,...r:string[])=>number','(...r:readonly number[])=>number','{(x:number):number}','{(x:number):number;x?:number}',
  '{f(x:number):number}','{f(x:number|string):number}','{f:(x:number)=>number}','{f:(x:number|string)=>number}',
  'new(n:number)=>{}','abstract new(n:number)=>{}','Public','Optional','Private','OptPrivate','Protected','Derived',
  'typeof StaticPrivate','typeof StaticPublic','typeof Ctor','typeof CtorWide','typeof Abstract'];
it('I.4.I: matriz diferencial de 4225 relaciones estáticas frente a TS 7.0.2',t=>{
  const header=[...declarations,...cases.map((s,i)=>'type T'+i+'='+s+';'),...cases.map((_,i)=>'declare const s'+i+':T'+i+';')];
  const p=project(header.join('\n')),before=JSON.stringify(p);
  assert.deepEqual(p.diagnostics,[]);
  const ids=cases.map((_,i)=>symbolId(p,'T'+i));
  const assignments=cases.flatMap((_,i)=>cases.map((_,j)=>'const r'+i+'_'+j+':T'+j+'=s'+i+';'));
  const oracle=tsCheck([...header,...assignments].join('\n')),first=header.length+1;
  assert.ok([...oracle.rejected].every(line=>line>=first&&line<first+assignments.length),oracle.output);
  const differences:string[]=[];let decided=0,deferred=0;
  for(let i=0;i<cases.length;i++)for(let j=0;j<cases.length;j++) {
    const actual=p.isAssignable(ids[i],ids[j]),want=oracle.rejected.has(first+i*cases.length+j)?'no':'yes';
    if(actual==='deferred'){deferred++;continue;}
    decided++;
    if(actual!==want)differences.push(cases[i]+' -> '+cases[j]+': '+actual+' vs '+want);
  }
  assert.equal(decided+deferred,4225);assert.ok(decided>=3300&&deferred>0);
  assert.deepEqual(differences,[]);
  t.diagnostic('Matriz I.4.I: '+decided+' relaciones decididas coincidentes; '+deferred+' diferidas.');
  assert.equal(JSON.stringify(p),before,'isAssignable no altera la tabla cerrada');
});

it('I.4.I: weak types no públicos, slots y conflicto estático opcional conservan visibilidad',()=>{
  const p=project('class Hidden{private x?:number;}class PrivateStatic{private static x?:number;}class PublicStatic{static x?:number;}type Empty={};type Other={y?:number};type Callable={(n:number):number};type Weak={x?:number};type PS=typeof PrivateStatic;type QS=typeof PublicStatic;');
  for(const [a,b,want] of [['Empty','Hidden','yes'],['Other','Hidden','no'],['Callable','Hidden','no'],['Callable','Weak','no'],['PS','QS','no'],['Empty','Weak','yes']] as const)
    assert.equal(p.isAssignable(symbolId(p,a),symbolId(p,b)),want,a+' -> '+b);
});

it('I.4.I: no anticipar el CFG en lecturas de miembros estáticos refinables',()=>{
  const examples=[
    'class C{static x:number|string=1;}if(typeof C.x==="number"){const n:number=C.x;}',
    'class C{static x:number|string=1;}C.x=42;const n:number=C.x;',
    'class C{}class D extends C{n:number=42;}if(C.prototype instanceof D){const a:D=C.prototype;}',
    'class C{static x:unknown=1;}declare function assert(x:unknown):asserts x is number;assert(C.x);const n:number=C.x;',
  ];
  const oracle=tsCheck(examples.map((s,i)=>'namespace P'+i+'{'+s+'}').join('\n'));
  assert.equal(oracle.status,0,oracle.output);
  for(const source of examples)assert.deepEqual(project(source).diagnostics,[],source);
  // Sin refinamiento, no ocultar una incompatibilidad demostrable.
  const bad='class C{static x:number|string=1;}const n:number=C.x;';
  assert.notEqual(tsCheck(bad).status,0);
  assert.deepEqual(project(bad).diagnostics.map(d=>d.code),['COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
});

it('I.4.I: identificadores de tipos inválidos no escapan a las consultas del modelo',()=>{
  const p=project('type A=number;');
  const valid=symbolId(p,'A');
  for(const bad of [-1,p.types.length,Infinity,NaN,0.5,'length' as unknown as number,'__proto__' as unknown as number]) {
    assert.throws(()=>p.isAssignable(bad,valid),RangeError);
    assert.throws(()=>p.isAssignable(valid,bad),RangeError);
  }
});

it('I.4.I: weak type se comprueba sobre la intersección completa, incluidas firmas de origen',()=>{
  const header='type A={a?:number}&{b?:number};type S={a:number};type B={a:number}&{b?:number};type C={a?:number}&{b:string};type T={b:string};type U={c:number};type E={(n:number):number}&{};type O={a?:number};';
  const p=project(header);
  for(const [a,b,want] of [['S','A','yes'],['S','B','yes'],['T','C','yes'],['U','A','no'],['E','O','no']] as const)
    assert.equal(p.isAssignable(symbolId(p,a),symbolId(p,b)),want,a+' -> '+b);
  const ts=tsCheck(header+'\ndeclare const s:S;const a:A=s;const b:B=s;\ndeclare const t:T;const c:C=t;\ndeclare const u:U;const d:A=u;\ndeclare const e:E;const o:O=e;');
  assert.deepEqual([...ts.rejected],[4,5],ts.output);
});

it('I.4.I: los miembros implícitos de Object/Function se difieren, no se denuncian como ausentes',()=>{
  const source='class A{}class B extends A{override toString():string{return "x";}static override call():void{}}const a:{toString():string}=new A();const b:{toString():string}={};type F={(x:number):number};type G={call:object};';
  const p=project(source),ts=tsCheck(source);
  assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
  assert.equal(p.isAssignable(symbolId(p,'F'),symbolId(p,'G')),'deferred');
  const bad='class A{}class B extends A{override typo():number{return 1;}}';
  assert.notEqual(tsCheck(bad).status,0);
  assert.deepEqual(project(bad).diagnostics.map(d=>d.code),['COMPATIBLE_CLASS_INVALID_OVERRIDE']);
});

const sources={
  'main.csc':'import {Item,identidad} from "./bridge.csc";import type {Box,Fn,Cycle,Big} from "./bridge.csc";const item=new Item(42);const value=identidad(item.medida());const box:Box=item;const cb:Fn=(n:number)=>n;const bad:string=identidad(1);type R=Cycle;type L=Big;',
  'bridge.csc':'export {Fila as Item,identidad} from "./modelo.csc";export type {Box,Fn,Cycle,Big} from "./contrato.csc";',
  'contrato.csc':'export type Id=number;export interface Box{readonly id:Id;label?:string;}export type Fn=(n:Id)=>Id;export type Cycle={next:Cycle};export type Big=900719925474099312345n;',
  'modelo.csc':'import type {Id,Box} from "./contrato.csc";export class Base{constructor(public readonly id:Id){}}export class Fila extends Base implements Box{medida():Id{return this.id;}}export function identidad(n:Id):Id{return n;}',
};
/** Comprobar el contrato público sin depender del orden circunstancial
 * de los IDs: todas las aristas apuntan a tipos existentes y previos. */
function assertClosed(p:CompatibleTypeProject,sourceMap:Record<string,string>) {
  const edge=(from:CompatibleTypeId,to:CompatibleTypeId)=>assert.ok(Number.isSafeInteger(to)&&to>=0&&to<from&&p.types[to]?.id===to,from+' -> '+to);
  const fact=(id:number)=>assert.ok(Number.isSafeInteger(id)&&id>=0&&id<p.types.length&&p.types[id].id===id);
  assert.ok(Object.isFrozen(p)&&Object.isFrozen(p.types)&&Object.isFrozen(p.modules)&&Object.isFrozen(p.diagnostics));
  for(const [id,t] of p.types.entries()) {
    assert.equal(t.id,id);assert.ok(Object.isFrozen(t));
    switch(t.kind) {
      case 'keyof':edge(id,t.operandTypeId);break;
      case 'indexed-access':edge(id,t.objectTypeId);edge(id,t.indexTypeId);break;
      case 'mapped':edge(id,t.parameterTypeId);edge(id,t.constraintTypeId);edge(id,t.valueTypeId);if(t.sourceTypeId!==undefined)edge(id,t.sourceTypeId);if(t.nameTypeId!==undefined)edge(id,t.nameTypeId);break;
      case 'template-literal':assert.ok(Object.isFrozen(t.quasis)&&Object.isFrozen(t.substitutions));for(const sub of t.substitutions)edge(id,sub);break;
      case 'recursive':case 'recursive-ref':assert.ok(Object.isFrozen(t.typeArgumentIds));for(const arg of t.typeArgumentIds)edge(id,arg);if(t.kind==='recursive')edge(id,t.bodyTypeId);break;
      case 'string-intrinsic':edge(id,t.operandTypeId);break;
      case 'key-conditional':if(t.inferBindings)assert.ok(Object.isFrozen(t.inferBindings));for(const b of t.inferBindings??[]){assert.ok(Object.isFrozen(b));edge(id,b.parameterTypeId);if(b.constraintTypeId!==undefined)edge(id,b.constraintTypeId);}edge(id,t.checkTypeId);edge(id,t.extendsTypeId);edge(id,t.trueTypeId);edge(id,t.falseTypeId);if(t.parameterTypeId!==undefined)edge(id,t.parameterTypeId);break;
      case 'type-parameter':
        if(t.constraintTypeId!==undefined)edge(id,t.constraintTypeId);
        if(t.defaultTypeId!==undefined)edge(id,t.defaultTypeId);
        break;
      case 'overload':
        assert.ok(Object.isFrozen(t.signatureTypeIds)&&Object.isFrozen(t.literalPriority));
        assert.equal(t.signatureTypeIds.length,t.literalPriority.length);
        for(const sig of t.signatureTypeIds){edge(id,sig);assert.equal(p.types[sig].kind,t.signatureKind);}
        break;
      case 'generic':
        assert.ok(Object.isFrozen(t.parameterTypeIds));for(const param of t.parameterTypeIds){
          edge(id,param);assert.equal(p.types[param].kind,'type-parameter');
        }
        edge(id,t.bodyTypeId);break;
      case 'union':case 'intersection':assert.ok(Object.isFrozen(t.members));t.members.forEach(m=>edge(id,m));break;
      case 'array':edge(id,t.elementTypeId);break;
      case 'tuple':assert.ok(Object.isFrozen(t.elements));for(const e of t.elements){assert.ok(Object.isFrozen(e));edge(id,e.typeId);}break;
      case 'function':case 'constructor':assert.ok(Object.isFrozen(t.parameters));for(const e of t.parameters){assert.ok(Object.isFrozen(e));edge(id,e.typeId);}edge(id,t.returnTypeId);
        if(t.predicate){
          assert.equal(t.kind,'function');assert.ok(Object.isFrozen(t.predicate));
          assert.ok(t.parameters[t.predicate.parameterIndex]);
          if(t.predicate.typeId!==undefined)edge(id,t.predicate.typeId);
          else assert.equal(t.predicate.kind,'asserts-truthy');
        }
        break;
      case 'object':assert.ok(Object.isFrozen(t.properties));for(const e of t.properties){assert.ok(Object.isFrozen(e));edge(id,e.typeId);}
        if(t.callSignatureId!==undefined){edge(id,t.callSignatureId);const sig=p.types[t.callSignatureId];assert.ok(sig.kind==='function'||sig.kind==='overload'&&sig.signatureKind==='function');}
        if(t.constructSignatureId!==undefined){edge(id,t.constructSignatureId);const sig=p.types[t.constructSignatureId];assert.ok(sig.kind==='constructor'||sig.kind==='overload'&&sig.signatureKind==='constructor');}
        break;
      case 'class-instance':case 'class-constructor':
        assert.ok(Object.isFrozen(t.members));for(const m of t.members){assert.ok(Object.isFrozen(m));edge(id,m.typeId);}
        if(t.typeArgumentIds){assert.ok(Object.isFrozen(t.typeArgumentIds));for(const arg of t.typeArgumentIds)edge(id,arg);}
        if(t.baseTypeId!==undefined){edge(id,t.baseTypeId);assert.equal(p.types[t.baseTypeId].kind,t.kind);}
        if(t.kind==='class-constructor'){edge(id,t.instanceTypeId);edge(id,t.constructSignatureId);const instance=p.types[t.instanceTypeId],sig=p.types[t.constructSignatureId];
          assert.ok(instance.kind==='class-instance'&&instance.classId===t.classId);
          assert.ok(sig.kind==='deferred'||sig.kind==='constructor'&&sig.returnTypeId===t.instanceTypeId||sig.kind==='overload'&&sig.signatureKind==='constructor'&&sig.signatureTypeIds.every(id=>{const s=p.types[id];return s.kind==='constructor'&&s.returnTypeId===t.instanceTypeId;}));}
        break;
    }
  }
  for(const m of p.modules) {
    const source=sourceMap[m.filePath.split(/[\\/]/).at(-1)!];assert.ok(source!==undefined);
    assert.ok(Object.isFrozen(m)&&Object.isFrozen(m.nodes)&&Object.isFrozen(m.symbols));
    const semantic=p.semanticProject.moduleOf(m.filePath)!;assert.ok(semantic);
    for(const n of m.nodes){fact(n.typeId);assert.ok(Object.isFrozen(n)&&Object.isFrozen(n.range));assert.ok(n.range.start>=0&&n.range.end>=n.range.start&&n.range.end<=source.length);}
    for(const s of m.symbols){fact(s.typeId);assert.ok(Object.isFrozen(s));assert.equal(m.symbolType(s.symbolId,s.space),s);assert.ok(semantic.binding.symbols[s.symbolId]);}
  }
  for(const d of p.diagnostics) {
    assert.ok(Object.isFrozen(d)&&Object.isFrozen(d.range));
    const source=sourceMap[d.filePath!.split(/[\\/]/).at(-1)!];assert.ok(source!==undefined&&d.range.start>=0&&d.range.end<=source.length);
    if('sourceTypeId' in d){fact(d.sourceTypeId);fact(d.targetTypeId);}
    if('genericTypeId' in d)fact(d.genericTypeId);
    if('objectTypeId' in d){fact(d.objectTypeId);fact(d.indexTypeId);}
    if('calleeTypeId' in d)fact(d.calleeTypeId);
    if('receiverTypeId' in d)fact(d.receiverTypeId);
  }
  for(const d of p.semanticProject.diagnostics)assert.ok(p.diagnostics.includes(d));
}
it('I.4.I: invariantes del grafo integrado, IDs, rangos, caras de clase y reexportaciones',()=>{
  const text=overrides(sources),semantic=compiler.resolveProject(file(),text),before=JSON.stringify(semantic);
  const p=analyzeCompatibleTypes(semantic);
  assert.deepEqual(p.diagnostics.map(d=>d.code),['COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
  assertClosed(p,sources);
  assert.equal(JSON.stringify(semantic),before);
  assert.equal(JSON.stringify(p),JSON.stringify(compiler.checkTypesProject(file(),text)));
  assert.equal(JSON.stringify(p),JSON.stringify(checkCompatibleTypesProject(file(),noIO,text)));
  const instance=p.types[symbolId(p,'Item')],ctor=p.types[symbolId(p,'Item','value')];
  assert.ok(instance.kind==='class-instance'&&ctor.kind==='class-constructor');
  assert.equal(ctor.instanceTypeId,instance.id);
  assert.equal(instance.id,symbolId(p,'Fila','type','modelo.csc'));
  assert.equal(p.types[symbolId(p,'R')].kind,'recursive');
  const big=p.types[symbolId(p,'L')];assert.ok(big.kind==='literal'&&big.literalKind==='bigint');assert.equal(big.value,'900719925474099312345');
  assert.equal(compiler.checkProject(file(),text).modules.size,3,'contrato exclusivamente de tipo no entra al runtime');
  assert.equal(compiler.compileProject(file(),text).modules.size,3);
});

it('I.4.I: snapshots de overrides aislados y diagnósticos estables al reanalizar',()=>{
  const maps=overrides(sources),p=compiler.checkTypesProject(file(),maps),before=JSON.stringify(p);
  maps.set(file(),sources['main.csc'].replace('const bad:string=identidad(1);','const bad:number=identidad(1);'));
  const corrected=compiler.checkTypesProject(file(),maps);
  assert.deepEqual(corrected.diagnostics,[]);assert.equal(JSON.stringify(p),before);
  assert.notEqual(p.types,corrected.types);assert.equal(JSON.stringify(corrected),JSON.stringify(analyzeCompatibleTypes(corrected.semanticProject)));
  maps.set(file(),sources['main.csc']);
  assert.equal(JSON.stringify(compiler.checkTypesProject(file(),maps)),before);
});

it('I.4.I: paridad API/CLI JSON, orden y strict-local sin alterar el checker histórico',()=>{
  const dir=mkdtempSync(join(tmpdir(),'craft-i4i-cli-'));
  const base=join(dir,'proyecto con espacios');mkdirSync(base);
  const main=join(base,'main.csc');
  try {
    writeFileSync(join(base,'craftscript.json'),'{"profile":"compatible"}');
    for(const [name,source] of Object.entries(sources))writeFileSync(join(base,name),source);
    const local=createCompatibleCompiler(),cli=resolve('src/cli.ts'),tsx=import.meta.resolve('tsx');
    const run=(...args:string[])=>spawnSync(process.execPath,['--import',tsx,cli,'check',main,...args],{cwd:dir,encoding:'utf8',timeout:20000,maxBuffer:8*1024*1024});
    const projection=(p:CompatibleTypeProject)=>JSON.parse(JSON.stringify({entryPath:p.entryPath,types:p.types,modules:p.modules,diagnostics:p.diagnostics}));
    const api=local.checkTypesProject(main),typed=run('--types');
    assert.ifError(typed.error);assert.equal(typed.status,1,typed.stderr);assert.deepEqual(JSON.parse(typed.stdout),projection(api));
    const semantic=run('--semantic-project');assert.equal(semantic.status,0,semantic.stderr);assert.deepEqual(JSON.parse(semantic.stdout),JSON.parse(JSON.stringify(api.semanticProject)));
    assert.equal(run().status,0);
    // Módulo exclusivamente de tipo ausente y global libre: conservar
    // errores del grafo y orden, sin convertir un estado diferido en any.
    writeFileSync(main,'import type {Ghost} from "./missing.csc";const x:number="bad";const y:Ghost=42;const z:number=external;');
    for(const strictLocal of [false,true]) {
      const expected=local.checkTypesProject(main,undefined,{strictLocal});
      const actual=run('--types',...(strictLocal?['--strict-local']:[]));
      assert.ifError(actual.error);assert.equal(actual.status,1,actual.stderr);assert.deepEqual(JSON.parse(actual.stdout),projection(expected));
      assert.ok(expected.diagnostics.some(d=>d.code==='SEMANTIC_MODULE_NOT_FOUND'));
      assert.ok(expected.diagnostics.some(d=>d.code==='COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
      assert.equal(expected.diagnostics.some(d=>d.code==='BINDER_UNRESOLVED_REFERENCE'),strictLocal);
    }
    assert.equal(run().status,0);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('I.5.E: grafo cerrado de firmas con predicado, aliases y afirmaciones',()=>{
  const sources={'main.csc':'type Test=(v:unknown)=>v is string;declare function test(v:unknown):v is string;declare function confirm(v:unknown):asserts v is string;declare function present(v:unknown):asserts v;function f(v:unknown){if(test(v)){const text=v;}}'};
  const p=project(sources);assert.deepEqual(p.diagnostics,[]);assertClosed(p,sources);
  assert.equal(symbolId(p,'Test'),symbolId(p,'test','value'));
  assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
});

it('I.5.F: grafo cerrado, parámetros léxicos y canonicalización tras sustitución',()=>{
  const sources={'main.csc':'type Box<T extends number=number>={v:T};type X=Box;type Y=Box<number>;type Other<T>={v:T};type Z=Other<number>;type Err=Box<string>;type Arity=Box<number,string>;function f<T>(x:T):T{return x;}const n=f<number>(42);'};
  const p=project(sources);assertClosed(p,sources);
  assert.equal(symbolId(p,'X'),symbolId(p,'Y'));assert.equal(symbolId(p,'X'),symbolId(p,'Z'));
  const box=p.types[symbolId(p,'Box')],other=p.types[symbolId(p,'Other')];
  assert.ok(box.kind==='generic'&&other.kind==='generic');
  assert.notEqual(box.parameterTypeIds[0],other.parameterTypeIds[0]);
  assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
});

it('I.5.G: grafo cerrado, especialización canónica y evaluación determinista',()=>{
  const sources={'main.csc':'declare function id<T>(v:T):T;declare function box<T extends number>(v:T):{v:T};const a=id(42);const b=id(id(42));const c=box(42);const bad:string=id(42);type Expected={v:42};'};
  const p=project(sources);assertClosed(p,sources);
  assert.equal(symbolId(p,'a','value'),symbolId(p,'b','value'));
  assert.equal(symbolId(p,'c','value'),symbolId(p,'Expected'));
  assert.equal(p.diagnostics.length,1);
  assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
});

it('I.5.H: grafo cerrado de familias, orden, prioridades y constructores heredados',()=>{
  const sources={'main.csc':'declare function f(x:string):string;declare function f(x:"a"):42;const n=f("a");interface Both{(x:number):number;(x:string):string;new(x:number):{n:number};new(x:string):{s:string};}declare const b:Both;const built=new b(1);class Base{constructor(x:number);constructor(x:string);constructor(x:any){}}class Child extends Base{extra:number=1;}const child=new Child(1);f(false);'};
  const p=project(sources);assertClosed(p,sources);
  assert.equal(symbolId(p,'child','value'),symbolId(p,'Child'));
  const f=p.types[symbolId(p,'f','value')];assert.ok(f.kind==='overload');
  assert.deepEqual(f.literalPriority,[false,true]);
  assert.equal(p.diagnostics.length,1);
  assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
});

it('I.5.K: grafo cerrado de operadores dependientes y especializaciones',()=>{
  const sources={'main.csc':'type Keys<T>=keyof T;type Read<T,K extends keyof T=keyof T>=T[K];type F<U,V extends keyof U>=Read<U,V>;type K=Keys<{name:string;0:number}>;type R=F<{id:42},"id">;type DirectResult=Read<{id:42},"id">;type Bad=Read<{id:42},"other">;declare function get<T,K extends keyof T>(o:T,k:K):T[K];const a=get({id:42},"id");'};
  const p=project(sources);assertClosed(p,sources);
  assert.ok(p.types.some(t=>t.kind==='keyof'));assert.ok(p.types.some(t=>t.kind==='indexed-access'));
  assert.equal(symbolId(p,'R'),symbolId(p,'DirectResult'));assert.equal(p.diagnostics.length,1);
  assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
});

it('I.5.Q: matriz diferencial de tipos avanzados y recursivos especializados',t=>{
  const decl=[
    'type Node<T>={value:T;next?:Node<T>};',
    'type Other<T>={value:T;next?:Other<T>};',
    'type Chain<T>={value:T;next:Chain<T>};',
    'interface Tree<T>{value:T;children:Tree<T>[];}',
    'type Nest=number|Nest[];type TextNest=string|TextNest[];',
    'class Box<T>{constructor(public value:T){}}',
    'class Hidden<T>{constructor(private value:T){}}',
    'class Derived<T> extends Box<T>{}',
    'type View<T>={[K in keyof T as `get${Capitalize<K & string>}`]:T[K]};',
    'type Element<T>=T extends readonly (infer U)[]?U:never;',
  ];
  const cases=[
    'number','string','42','unknown','never','any','{}','{value:number}','{value:string}','{value:42}',
    'Node<number>','Node<string>','Node<42>','Other<number>','Other<string>','Chain<number>','Chain<42>',
    'Chain<number>["next"]','Node<number>["next"]','Tree<number>','Tree<string>',
    'Nest','TextNest','number[]','readonly number[]',
    'Box<number>','Box<string>','Box<42>','Derived<number>','Hidden<number>','Hidden<string>','Hidden<42>',
    'typeof Box<number>','typeof Box<string>','View<{id:42}>','View<{id:number}>','View<{id:string}>',
    'Element<readonly [42]>','Element<string[]>','keyof Node<number>','"next"','`id_${string}`','"id_a"','"other"',
  ];
  const header=[...decl,...cases.map((s,i)=>'type T'+i+'='+s+';'),...cases.map((_,i)=>'declare const s'+i+':T'+i+';')];
  const p=project(header.join('\n'));assert.deepEqual(p.diagnostics,[]);
  const before=JSON.stringify(p),ids=cases.map((_,i)=>symbolId(p,'T'+i));
  const assignments=cases.flatMap((_,i)=>cases.map((_,j)=>'const r'+i+'_'+j+':T'+j+'=s'+i+';'));
  const oracle=tsCheck([...header,...assignments].join('\n')),first=header.length+1;
  assert.ok([...oracle.rejected].every(line=>line>=first&&line<first+assignments.length),oracle.output);
  const differences:string[]=[];let yes=0,no=0,deferred=0;
  for(let i=0;i<cases.length;i++)for(let j=0;j<cases.length;j++){
    const actual=p.isAssignable(ids[i],ids[j]),want=oracle.rejected.has(first+i*cases.length+j)?'no':'yes';
    if(actual==='deferred'){deferred++;continue;}
    if(actual!==want)differences.push(cases[i]+' -> '+cases[j]+': '+actual+' vs '+want);
    else if(actual==='yes')yes++;else no++;
  }
  t.diagnostic('Matriz I.5.Q: '+yes+' aceptaciones, '+no+' rechazos, '+deferred+' diferidas, '+differences.length+' diferencias.');
  assert.deepEqual(differences,[]);
  assert.equal(yes+no+deferred,cases.length**2);assert.ok(yes+no>=1300);
  assert.equal(JSON.stringify(p),before);assertClosed(p,{'main.csc':header.join('\n')});
});

it('I.5.Q: composición entre módulos, inferencia, flujo y grafo cerrado; paridad TS y snapshots',()=>{
  const example=resolve('examples/auditoria-i5-compatible');
  const positive=Object.fromEntries(['main.csc','modelo.csc','contrato.csc'].map(name=>[name,readFileSync(join(example,name),'utf8')]));
  const negative={...positive,'main.csc':readFileSync(join(example,'negativo.csc'),'utf8')};
  const text=overrides(positive),semantic=compiler.resolveProject(file(),text),beforeSemantic=JSON.stringify(semantic);
  const p=analyzeCompatibleTypes(semantic),before=JSON.stringify(p);
  assert.deepEqual(p.diagnostics,[]);assertClosed(p,positive);
  assert.equal(p.modules.length,3);assert.equal(JSON.stringify(semantic),beforeSemantic);
  assert.equal(JSON.stringify(compiler.checkTypesProject(file(),text)),before);
  for(const name of ['Numero'])assert.equal(p.types[symbolId(p,name)].kind,'keyword');
  const literal=p.types[symbolId(p,'Literal')];assert.ok(literal.kind==='literal'&&literal.value===42);
  const shape=p.types[symbolId(p,'Campos')];assert.ok(shape.kind==='object');
  assert.deepEqual(shape.properties.map(x=>[x.name,x.optional,x.readonly]),[['getId',false,true],['getNombre',true,false]]);
  const box=p.types[symbolId(p,'caja','value')];assert.ok(box.kind==='class-instance'&&box.typeArgumentIds);
  for(const name of ['inferido','elegido','resultado','total'])assert.equal(symbolId(p,name,'value'),symbolId(p,'Numero'),name);
  for(const ref of p.types.filter(t=>t.kind==='recursive-ref')){
    const body=p.types.find(t=>t.kind==='recursive'&&t.declarationId===ref.declarationId&&
      JSON.stringify(t.typeArgumentIds)===JSON.stringify(ref.typeArgumentIds));
    assert.ok(body,'referencia guardada sin declaración en corpus válido');
    assert.equal(p.isAssignable(ref.id,body.id),'yes');
  }
  assert.ok(p.types.some(t=>t.kind==='mapped')&&p.types.some(t=>t.kind==='key-conditional')&&p.types.some(t=>t.kind==='recursive-ref'));
  assert.ok(p.modules.some(m=>m.flows.some(g=>g.edges.some(e=>e.kind==='true'))));
  assert.equal(JSON.stringify(p),before);
  const target=createCompatibleCompiler({host:noIO,target:'es2022'});
  const compiled=target.compileProject(file(),text);
  assert.equal(compiled.modules.size,2,'contrato exclusivamente de tipo no se emite');
  assert.equal(compiled.modules.get(file())?.map.sourcesContent[0],positive['main.csc']);
  text.set(file(),negative['main.csc']);
  const bad=target.checkTypesProject(file(),text);assertClosed(bad,negative);
  assert.deepEqual(bad.diagnostics.map(d=>d.code),[
    ...Array(4).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'),'COMPATIBLE_NO_MATCHING_OVERLOAD','COMPATIBLE_TYPE_NOT_ASSIGNABLE',
  ]);
  assert.equal(target.checkProject(file(),text).modules.size,2,'checker optativo no bloquea emisión');
  assert.equal(JSON.stringify(p),before);text.set(file(),positive['main.csc']);
  assert.equal(JSON.stringify(target.checkTypesProject(file(),text)),before);
  const dir=mkdtempSync(join(tmpdir(),'craft-i5q-integrated-'));
  try{
    for(const [name,source] of Object.entries(positive))writeFileSync(join(dir,name.replace(/\.csc$/,'.mts')),source.replaceAll('.csc"','.mjs"'));
    const command=[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--verbatimModuleSyntax','--noEmit',
      '--target','es2022','--module','nodenext','--pretty','false',join(dir,'main.mts')];
    const options={cwd:dir,encoding:'utf8' as const,timeout:25000};
    const good=spawnSync(process.execPath,command,options);assert.ifError(good.error);assert.equal(good.status,0,good.stdout+good.stderr);
    writeFileSync(join(dir,'main.mts'),negative['main.csc'].replaceAll('.csc"','.mjs"'));
    const rejected=spawnSync(process.execPath,command,options);assert.ifError(rejected.error);assert.equal(rejected.status,1,rejected.stdout+rejected.stderr);
    const lines=[...rejected.stdout.matchAll(/main\.mts\((\d+),\d+\): error TS\d+:/g)].map(m=>Number(m[1]));
    assert.deepEqual(bad.diagnostics.map(d=>d.line),lines,rejected.stdout);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
