import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { analyzeCompatibleTypes,createCompatibleCompiler,type CompatibleCompilerHost,
  type CompatibleTypeProject,type CompatibleType } from '../src/index.js';

const root=resolve('virtual','i4h'),file=(name='main.csc')=>join(root,name);
const noIO:CompatibleCompilerHost={fileExists(){throw Error('consulta al host inesperada');},readFile(){throw Error('lectura del host inesperada');}};
const compiler=createCompatibleCompiler({host:noIO});
function project(source:string|Record<string,string>) {
  const sources=typeof source==='string'?{'main.csc':source}:source;
  return compiler.checkTypesProject(file(),new Map(Object.entries(sources).map(([name,s])=>[file(name),s])));
}
function symbol(p:CompatibleTypeProject,name:string,space:'value'|'type'='type',module='main.csc') {
  const s=p.moduleOf(file(module))!.symbols.find(s=>s.name===name&&s.space===space);assert.ok(s,name);return s;
}
function type(p:CompatibleTypeProject,name:string,space:'value'|'type'='type',module='main.csc') {
  return p.types[symbol(p,name,space,module).typeId];
}
function label(t:CompatibleType) {
  return t.kind==='keyword'?t.name:t.kind==='literal'?String(t.value):t.kind==='deferred'?t.reason:t.kind;
}
function relation(p:CompatibleTypeProject,s:string,t:string) {return p.isAssignable(type(p,s).id,type(p,t).id);}
function tsCheck(sources:Record<string,string>) {
  const dir=mkdtempSync(join(tmpdir(),'craft-i4h-'));
  try {
    for(const [name,source] of Object.entries(sources))writeFileSync(join(dir,name.replace(/\.csc$/,'.mts')),source.replaceAll('.csc"','.mjs"'));
    const result=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--verbatimModuleSyntax',
      '--noEmit','--target','es2022','--module','nodenext','--pretty','false',...Object.keys(sources).map(name=>join(dir,name.replace(/\.csc$/,'.mts')))],
      {cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(result.error);return {status:result.status,output:result.stdout+result.stderr};
  }finally{rmSync(dir,{recursive:true,force:true});}
}

function instance(p:CompatibleTypeProject,name:string,module='main.csc') {
  const t=type(p,name,'type',module);assert.ok(t.kind==='class-instance',name);return t;
}
function ctor(p:CompatibleTypeProject,name:string,module='main.csc') {
  const t=type(p,name,'value',module);assert.ok(t.kind==='class-constructor',name);return t;
}
function codes(p:CompatibleTypeProject) {return p.diagnostics.filter(d=>d.phase==='TypeChecker').map(d=>d.code);}
function member(p:CompatibleTypeProject,name:string,m:string,isStatic=false) {
  const side=isStatic?ctor(p,name):instance(p,name);
  const x=side.members.find(x=>x.name===m);assert.ok(x,m);return x;
}

it('I.4.H: símbolos de clase ocupan ambas caras con identidad y firma distintas',()=>{
  const p=project('class C{n:number=42;static label:string="ok";constructor(n:number){} } type I=C;type V=typeof C;const c=new C(42);');
  const i=instance(p,'C'),v=ctor(p,'C');
  assert.equal(v.classId,i.classId);assert.notEqual(v.id,i.id);assert.equal(v.instanceTypeId,i.id);
  assert.equal(type(p,'I').id,i.id);assert.equal(type(p,'V').id,v.id);assert.equal(type(p,'c','value').id,i.id);
  assert.deepEqual(i.members.map(m=>m.name),['n']);assert.deepEqual(v.members.map(m=>m.name),['label']);
  const sig=p.types[v.constructSignatureId];assert.ok(sig.kind==='constructor');assert.equal(sig.returnTypeId,i.id);
  assert.ok(Object.isFrozen(v)&&Object.isFrozen(i.members)&&Object.isFrozen(i.members[0]));
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.H: inferencia de campos mutables y readonly, opcionales, declare y definite',()=>{
  const p=project('class C{n=42;readonly tag="ok";optional?:string;declare x:boolean;y!:number;static readonly k=1;}');
  assert.equal(label(p.types[member(p,'C','n').typeId]),'number');
  assert.equal(label(p.types[member(p,'C','tag').typeId]),'ok');assert.equal(member(p,'C','tag').readonly,true);
  assert.equal(member(p,'C','optional').optional,true);
  assert.equal(label(p.types[member(p,'C','x').typeId]),'boolean');assert.equal(label(p.types[member(p,'C','y').typeId]),'number');
  assert.equal(label(p.types[member(p,'C','k',true).typeId]),'1');
});

it('I.4.H: constructor y propiedades de parámetro con visibilidad, default y readonly',()=>{
  const p=project('class C{constructor(public n:number,private readonly tag:string="ok",protected opt?:boolean){}}const a=new C(1);const b=new C(1,"x",true);');
  const v=ctor(p,'C'),i=instance(p,'C'),s=p.types[v.constructSignatureId];assert.ok(s.kind==='constructor');
  assert.deepEqual(s.parameters.map(p=>p.optional),[false,true,true]);
  assert.deepEqual(i.members.map(m=>[m.name,m.visibility,m.readonly,m.optional]),[['n','public',false,false],['tag','private',true,false],['opt','protected',false,true]]);
  assert.equal(type(p,'a','value').id,i.id);assert.equal(type(p,'b','value').id,i.id);assert.deepEqual(p.diagnostics,[]);
});

it('I.4.H: método de instancia y estático, this léxico y prototype',()=>{
  const p=project('class C{n:number=42;static tag:string="ok";m(n:number):number{return this.n;}static getTag():string{return this.tag;}}const c=new C();const a=c.m(42);const b=C.getTag();const proto=C.prototype;');
  assert.equal(label(type(p,'a','value')),'number');assert.equal(label(type(p,'b','value')),'string');
  assert.equal(type(p,'proto','value').id,instance(p,'C').id);
  const methods=[member(p,'C','m'),member(p,'C','getTag',true)];
  for(const m of methods){const t=p.types[m.typeId];assert.ok(t.kind==='function'&&t.method);}
  const thisFacts=p.modules[0].nodes.filter(m=>m.nodeKind==='ThisExpression');
  assert.deepEqual(thisFacts.map(m=>p.types[m.typeId].kind),['class-instance','class-constructor']);
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.H: herencia de campos, métodos estáticos y firma implícita del constructor',()=>{
  const p=project('class Base{constructor(public id:number){}protected p:string="ok";static f():number{return 1;}m():number{return 2;}}class Child extends Base{override m():number{return 42;}label:string="ok";}const a=new Child(1);const b=Child.f();const c=a.m();');
  const a=instance(p,'Base'),b=instance(p,'Child'),v=ctor(p,'Child');
  assert.equal(b.baseTypeId,a.id);assert.equal(v.baseTypeId,ctor(p,'Base').id);
  assert.deepEqual(b.members.map(m=>m.name),['id','p','m','label']);
  assert.equal(member(p,'Child','p').declaringClass,a.classId);assert.equal(member(p,'Child','m').override,true);
  assert.equal(type(p,'a','value').id,b.id);assert.equal(label(type(p,'b','value')),'number');assert.equal(label(type(p,'c','value')),'number');
  assert.equal(relation(p,'Child','Base'),'yes');assert.deepEqual(p.diagnostics,[]);
});

it('I.4.H: importación, reexportación y clase ambiente no genérica',()=>{
  const p=project({'main.csc':'import {C} from "./bridge.csc";import type {Base} from "./base.csc";const v:Base=new C(42);type VC=typeof C;',
    'bridge.csc':'export {C} from "./child.csc";','base.csc':'export declare class Base{readonly id:number;constructor(n:number);m():string;}',
    'child.csc':'import {Base} from "./base.csc";export declare class C extends Base{label:string;}'});
  assert.equal(instance(p,'C').id,instance(p,'C','child.csc').id);
  assert.equal(ctor(p,'C').id,ctor(p,'C','child.csc').id);
  assert.equal(type(p,'Base').id,instance(p,'Base','base.csc').id);
  assert.equal(type(p,'VC').id,ctor(p,'C').id);assert.deepEqual(p.diagnostics,[]);
});

it('I.4.H: clases expresión nombradas/anónimas y export default anónimo',()=>{
  const p=project({'main.csc':'import C from "./dep.csc";const Local=class Inner{n:number=1;};const Other=class{n:number=1;};const a=new Local();const b=new Other();const c=new C();',
    'dep.csc':'export default class {id:number=42;}'});
  const a=ctor(p,'Local'),b=ctor(p,'Other');
  assert.notEqual(a.classId,b.classId);assert.equal(type(p,'a','value').id,a.instanceTypeId);
  assert.equal(type(p,'b','value').id,b.instanceTypeId);assert.equal(type(p,'c','value').id,ctor(p,'C').instanceTypeId);
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.H: asignabilidad estructural de clases públicas y registros',()=>{
  const p=project('class A{x:number=1;}class B{x:number=2;y:string="ok";}class C{x:string="x";}type Obj={x:number};type Bad={y:number};');
  for(const [s,t,want] of [['B','A','yes'],['A','B','no'],['A','Obj','yes'],['Obj','A','yes'],['C','A','no'],['Bad','A','no']] as const)
    assert.equal(relation(p,s,t),want,s+' -> '+t);
});

it('I.4.H: private/protected nominales, origen heredado y override público protegido',()=>{
  const p=project('class A{private n:number=1;protected x:number=1;}class B extends A{public override x:number=2;}class Other{private n:number=1;protected x:number=1;}type Plain={n:number;x:number};');
  assert.equal(relation(p,'B','A'),'yes');assert.equal(relation(p,'Other','A'),'no');assert.equal(relation(p,'Plain','A'),'no');
  assert.equal(relation(p,'A','Plain'),'no');assert.equal(relation(p,'A','B'),'no');
});

it('I.4.H: #privados homónimos independientes e identidad heredada',()=>{
  const p=project('class A{#n:number=1;m():number{return this.#n;}}class B extends A{#n:number=2;}class C{#n:number=1;m():number{return this.#n;}}');
  const members=instance(p,'B').members.filter(m=>m.name==='#n');
  assert.equal(members.length,2);assert.notEqual(members[0].declaringClass,members[1].declaringClass);
  assert.equal(members[0].visibility,'ecmascript-private');
  assert.equal(relation(p,'B','A'),'yes');assert.equal(relation(p,'A','B'),'no');assert.equal(relation(p,'C','A'),'no');
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.H: opcionales no públicos ausentes y conflicto de visibilidad de opcionales públicos',()=>{
  const p=project('class A{private n?:number;}class B{protected n?:number;}class C{private n?:number;}type Empty={};type Public={n?:number};');
  assert.equal(relation(p,'Empty','A'),'yes');assert.equal(relation(p,'Empty','B'),'yes');
  assert.equal(relation(p,'A','C'),'no');assert.equal(relation(p,'A','Public'),'no');assert.equal(relation(p,'Public','A'),'no');
});

it('I.4.H: lados constructores, firmas new estrictas y prototype implícito',()=>{
  const p=project('class A{constructor(n:number){}static label:string="a";}class B{constructor(n:number|string){}static label:string="b";}type CA=typeof A;type CB=typeof B;type New=new(n:number|string)=>A;type Shape={new(n:number):A;label:string;};type Prototype={prototype:A};');
  assert.equal(relation(p,'CA','CB'),'yes');assert.equal(relation(p,'CA','New'),'no');
  assert.equal(relation(p,'Shape','CA'),'yes');assert.equal(relation(p,'CA','Prototype'),'yes');
});

it('I.4.H: inicializadores, aridad, argumentos y retorno de new',()=>{
  const p=project('class A{n:number="bad";constructor(n:number){}}new A("bad");new A();new A(1,2);const x:string=new A(42);');
  assert.deepEqual(codes(p),['COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CALL_ARITY','COMPATIBLE_CALL_ARITY','COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
});

it('I.4.H: abstract, clase concreta incompleta y construcción privada/protegida',()=>{
  const p=project('abstract class A{abstract m():number;}class B extends A{}class C extends A{m():number{return 42;}}class P{private constructor(){}}class Q{protected constructor(){}}new A();new C();new P();new Q();');
  assert.deepEqual(codes(p),['COMPATIBLE_CLASS_ABSTRACT_MEMBER','COMPATIBLE_ABSTRACT_CONSTRUCT','COMPATIBLE_CONSTRUCTOR_ACCESS','COMPATIBLE_CONSTRUCTOR_ACCESS']);
  assert.equal(ctor(p,'P').constructorVisibility,'private');assert.equal(ctor(p,'Q').constructorVisibility,'protected');
  assert.equal(ctor(p,'A').abstract,true);assert.equal(member(p,'A','m').abstract,true);
});

it('I.4.H: implements, extends y override comprobados sin confundir aridad de subclase',()=>{
  const p=project('interface I{n:number;}class A implements I{n:string="bad";}class Base{n:number=1;static s:number=1;constructor(n:number){}}class Child extends Base{constructor(){super(1);}override n:string="bad";static override s:string="bad";override missing():number{return 1;}}');
  assert.deepEqual(codes(p).sort(),['COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CLASS_INVALID_OVERRIDE'].sort()); // comparar también operaciones abajo
  assert.ok(p.diagnostics.some(d=>'operation' in d&&d.operation==='implements'));
  assert.ok(p.diagnostics.some(d=>'operation' in d&&d.operation==='extends'));
});

it('I.4.H: acceso externo y escritura de readonly o tipo incompatible',()=>{
  const p=project('class C{private secret:number=1;protected x:number=1;readonly tag:string="ok";n:number=1;static readonly k=1;}const c=new C();c.secret;c.x;c.tag="x";c.n="bad";C.k=2;c["secret"];');
  assert.deepEqual(codes(p),['COMPATIBLE_CLASS_MEMBER_ACCESS','COMPATIBLE_CLASS_MEMBER_ACCESS','COMPATIBLE_CLASS_READONLY','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CLASS_READONLY']);
});

it('I.4.H/I.5.O: clases genéricas y diferimiento de ciclos de clase, accessors y base externa',()=>{
  const p=project('class Node{next?:Node;value:number=1;}class Generic<T>{value!:T;}class Dynamic extends external{}class Accessor{get a():number{return 1;}}class Unknown{m(x){return x;}}');
  assert.equal(p.types[member(p,'Node','next').typeId].kind,'deferred');
  assert.equal(type(p,'Generic').kind,'generic');
  for(const n of ['Dynamic','Accessor'])assert.equal(type(p,n).kind,'deferred',n);
  assert.equal(p.types[member(p,'Unknown','m').typeId].kind,'deferred');
  assert.deepEqual(codes(p),[]);
});

it('I.4.H: casos positivos contrastados con TypeScript 7',()=>{
  const code='interface I{n:number;}abstract class A implements I{constructor(public n:number){} protected abstract m():number;static readonly id=1;}class B extends A{public override m():number{return this.n;}}const b=new B(42);const p:A=b;const q:{n:number}=b;const v=b.m();class Opt{private x?:number;}const o:Opt={};';
  const p=project(code),ts=tsCheck({'main.csc':code});assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
});

it('I.4.H: casos negativos contrastados con TypeScript 7 y rangos de diagnóstico',()=>{
  const code='class A{private x:number=1;readonly n:number=1;constructor(n:number){}}class B{private x:number=1;readonly n:number=1;}const bad:A=new B();new A("bad");const a=new A(1);a.x;a.n=2;';
  const p=project(code),ts=tsCheck({'main.csc':code});assert.notEqual(ts.status,0,ts.output);
  assert.deepEqual(codes(p),['COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CLASS_MEMBER_ACCESS','COMPATIBLE_CLASS_READONLY']);
  assert.deepEqual(p.diagnostics.map(d=>code.slice(d.range.start,d.range.end)),['new B()','"bad"','a.x','a.n']);
});

it('I.4.H: relación pública cerrada, determinista y sin mutar el grafo',()=>{
  const p=project('class A{private x:number=1;}class B extends A{m():number{return 42;}}type C=typeof B;');
  const before=JSON.stringify(p);
  assert.equal(relation(p,'B','A'),'yes');assert.equal(relation(p,'A','B'),'no');
  assert.equal(JSON.stringify(p),before);assert.equal(JSON.stringify(analyzeCompatibleTypes(p.semanticProject)),before);
});

it('I.4.H: private constructor dentro de su clase y método factory estático',()=>{
  const code='class C{private constructor(public n:number){}static create():C{return new C(42);}}const c=C.create();';
  const p=project(code),ts=tsCheck({'main.csc':code});assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
  assert.equal(type(p,'c','value').id,instance(p,'C').id);
  assert.equal(ctor(p,'C').constructorVisibility,'private');
});

it('I.4.H: this conserva flechas léxicas pero no funciones ordinarias anidadas',()=>{
  const p=project('class C{n:number=1;m():void{const f=()=>this.n;const g=function(){return this;};}}');
  const facts=p.modules[0].nodes.filter(m=>m.nodeKind==='ThisExpression');
  assert.deepEqual(facts.map(m=>p.types[m.typeId].kind),['class-instance','deferred']);
});

it('I.4.H: resolución iterativa de una cadena de herencia y las caras derivadas',()=>{
  const count=400;
  const source='class C0{constructor(public n:number){} protected x:number=1;}'+Array.from({length:count},(_,i)=>'class C'+(i+1)+' extends C'+i+'{}').join('')+'const c=new C'+count+'(42);';
  const p=project(source),last=instance(p,'C'+count);
  assert.equal(type(p,'c','value').id,last.id);assert.equal(last.members[1].declaringClass,instance(p,'C0').classId);
  assert.equal(relation(p,'C'+count,'C0'),'yes');assert.deepEqual(p.diagnostics,[]);
});
