import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { analyzeCompatibleTypes,createCompatibleCompiler,type CompatibleCompilerHost,
  type CompatibleTypeProject,type CompatibleType } from '../src/index.js';

const root=resolve('virtual','i4f'),file=(name='main.csc')=>join(root,name);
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
  const dir=mkdtempSync(join(tmpdir(),'craft-i4f-'));
  try {
    for(const [name,source] of Object.entries(sources))writeFileSync(join(dir,name.replace(/\.csc$/,'.mts')),source.replaceAll('.csc"','.mjs"'));
    const result=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--verbatimModuleSyntax',
      '--noEmit','--target','es2022','--module','nodenext','--pretty','false',...Object.keys(sources).map(name=>join(dir,name.replace(/\.csc$/,'.mts')))],
      {cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(result.error);return {status:result.status,output:result.stdout+result.stderr};
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it('I.4.F: uniones canónicas, duplicados, orden, literales absorbidos y especiales',()=>{
  const p=project('type A=number|string|1|never;type B=string|(number|number);type C=true|false;type D=1|unknown;type E=unknown|any;type F=never|never;');
  assert.equal(type(p,'A').id,type(p,'B').id);
  const a=type(p,'A');assert.ok(a.kind==='union');assert.deepEqual(a.members.map(m=>label(p.types[m])),['number','string']);
  assert.deepEqual(['C','D','E','F'].map(n=>label(type(p,n))),['boolean','unknown','any','never']);
  assert.ok(Object.isFrozen(a.members));assert.deepEqual(p.diagnostics,[]);
});

it('I.4.F: intersecciones primitivas, marcas no borradas y distribución acotada',()=>{
  const p=project('type A=number&1;type B=1&2;type C=number&string;type D=unknown&string;type E=any&never;type F=void&undefined;type G=(1|2)&(2|3);type H=string&{brand:"X"};type I={z:number}&{a:string};type J={a:string}&{z:number};');
  assert.deepEqual(['A','B','C','D','E','F','G'].map(n=>label(type(p,n))),['1','never','never','string','never','undefined','2']);
  assert.equal(type(p,'H').kind,'intersection');assert.equal(type(p,'I').id,type(p,'J').id);
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.F: relación de uniones y destinos de intersección estricta',()=>{
  const p=project('type A=1|2;type B=number;type C=number|string;type D=1|string;type E=1|2|null;type X={x:number};type Y={y:string};type Z=X&Y;type Both={x:number;y:string};');
  for(const [s,t,want] of [['A','B','yes'],['B','A','no'],['A','C','yes'],['D','C','yes'],['E','B','no'],['Both','Z','yes'],['X','Z','no'],['Z','Both','yes'],['Z','X','yes']] as const)
    assert.equal(relation(p,s,t),want,s+' -> '+t);
});

it('I.4.F: arrays, tuplas etiquetadas, readonly y opcionalidad canónicos',()=>{
  const p=project('type A=number[];type B=readonly number[];type C=[a:number,b?:string];type D=[number,string?];type E=readonly [number,string?];type F=[number,...string[]];');
  const a=type(p,'A'),b=type(p,'B'),c=type(p,'C'),e=type(p,'E');
  assert.ok(a.kind==='array'&&b.kind==='array'&&c.kind==='tuple'&&e.kind==='tuple');
  assert.equal(a.elementTypeId,b.elementTypeId);assert.equal(b.readonly,true);
  assert.equal(c.id,type(p,'D').id);assert.deepEqual(c.elements.map(e=>e.optional),[false,true]);
  assert.equal(e.readonly,true);assert.equal(label(type(p,'F')),'unsupported-syntax');
  assert.ok(Object.isFrozen(c.elements)&&Object.isFrozen(c.elements[0]));
});

it('I.4.F: asignabilidad de arrays y tuplas, longitud y readonly',()=>{
  const p=project('type N=number[];type R=readonly number[];type S=string[];type A=[1,2];type B=readonly [1,2];type C=[number,number?];type D=[number,number];type E=[number];type F=(number|undefined)[];');
  for(const [s,t,want] of [['N','R','yes'],['R','N','no'],['S','N','no'],['A','N','yes'],['B','N','no'],['B','R','yes'],['A','D','yes'],['N','D','no'],['E','C','yes'],['C','D','no'],['C','N','no'],['C','F','yes'],['D','E','no']] as const)
    assert.equal(relation(p,s,t),want,s+' -> '+t);
});

it('I.4.F: propiedades canónicas con claves léxicas, readonly y optional',()=>{
  const p=project('type A={readonly x:number; "z"?:string; 1:boolean};type B={1:boolean;z?:string;readonly x:number};type C={x:number};type D={x?:number};type E={x:number;y:string};type F={x:string};type G={x?:number|undefined};');
  const a=type(p,'A');assert.ok(a.kind==='object');assert.equal(a.id,type(p,'B').id);
  assert.deepEqual(a.properties.map(p=>[p.name,p.optional,p.readonly]),[['1',false,false],['x',false,true],['z',true,false]]);
  assert.ok(Object.isFrozen(a.properties)&&Object.isFrozen(a.properties[0]));
  for(const [s,t,want] of [['E','C','yes'],['C','D','yes'],['D','C','no'],['F','C','no'],['G','D','yes'],['D','G','yes']] as const)
    assert.equal(relation(p,s,t),want,s+' -> '+t);
});

it('I.4.F: interfaz heredada y alias estructurales de módulos locales',()=>{
  const src={'main.csc':'import type {Child} from "./dep.csc";type Local=Child;const ok:Local={id:1,label:"x"};const bad:Local={id:1};',
    'dep.csc':'export interface Base{readonly id:number;} export interface Child extends Base{label:string; note?:string;}'};
  const p=project(src);const t=type(p,'Local');assert.ok(t.kind==='object');
  assert.deepEqual(t.properties.map(m=>m.name),['id','label','note']);assert.equal(t.id,type(p,'Child','type','dep.csc').id);
  assert.equal(p.diagnostics.length,1);const q=tsCheck(src);assert.notEqual(q.status,0,q.output);assert.match(q.output,/label/);
});

it('I.4.F: literales estructurales contextuales y no contextuales, as const profundo',()=>{
  const p=project('const a=[1,"x"];const b={x:1,nested:{s:"x"}};const c=[1,{x:"a"}] as const;const d:{x:1;arr:[2]}={x:1,arr:[2]};const e:[1,2]=[1,2];const f:number[]=[];');
  const a=type(p,'a','value'),b=type(p,'b','value'),c=type(p,'c','value');
  assert.ok(a.kind==='array'&&b.kind==='object'&&c.kind==='tuple');
  const element=p.types[a.elementTypeId];assert.ok(element.kind==='union');
  assert.deepEqual(element.members.map(m=>label(p.types[m])),['number','string']);
  assert.equal(label(p.types[b.properties.find(p=>p.name==='x')!.typeId]),'number');
  assert.equal(c.readonly,true);assert.equal(label(p.types[c.elements[0].typeId]),'1');
  const nested=p.types[c.elements[1].typeId];assert.ok(nested.kind==='object'&&nested.properties[0].readonly);
  assert.equal(label(p.types[nested.properties[0].typeId]),'a');
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.F: lecturas estáticas de propiedad, índice y length sin confundir la raíz',()=>{
  const p=project('const obj={n:1};const arr:[number,string?]=[1];const a=obj.n;const b=arr[1];const c=arr.length;const d=({x:1} as const).x;');
  const m=p.moduleOf(file())!,ast=p.semanticProject.moduleOf(file())!.ast;
  const nodes=ast.body.slice(2).map(n=>{assert.ok(n.kind==='VariableDeclaration');return n.declarations[0].init!;});
  const [a,b,c,d]=nodes.map(n=>p.types[m.typeOf(n)!.typeId]);
  assert.equal(label(a),'number');assert.ok(b.kind==='union'&&c.kind==='union');assert.equal(label(d),'1');
  assert.deepEqual(b.members.map(m=>label(p.types[m])),['undefined','string']);
  assert.deepEqual(c.members.map(m=>label(p.types[m])),['1','2']);
  assert.ok(nodes[0].kind==='MemberExpression');
  assert.equal(p.types[m.typeOf(nodes[0].object)!.typeId].kind,'object');
  assert.equal(m.typeOf(nodes[0])!.flowSensitive,true);
});

it('I.4.F: diagnóstico de uniones, objetos, intersecciones, arrays, tuplas y readonly con contraste TS 7',()=>{
  const source=[
    'const a:number|string=true;',
    'const b:{id:number}={id:"x"};',
    'const c:{x:number}&{y:string}={x:1};',
    'const d:number[]=[1,"x"];',
    'const e:[number,string]=[1];',
    'const f:number[]=[1,2] as readonly [1,2];',
    'let g={id:1};g={id:"bad"};',
    'const h=[1,"x"] satisfies number[];',
  ].join('\n');
  const p=project(source),ts=tsCheck({'main.csc':source});
  assert.equal(p.diagnostics.length,8,p.diagnostics.map(d=>d.message).join('\n'));
  assert.ok(p.diagnostics.every(d=>d.code==='COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
  assert.deepEqual(p.diagnostics.map(d=>d.range.line),[1,2,3,4,5,6,7,8]);
  assert.notEqual(ts.status,0,ts.output);assert.equal(new Set([...ts.output.matchAll(/main\.mts\((\d+),/g)].map(m=>m[1])).size,8,ts.output);
});

it('I.4.F: matriz positiva diferencial incluyendo opcionales y readonly',()=>{
  const source=[
    'type U=number|"x";const a:U="x";',
    'type A={id:number};interface B extends A{tag?:"ok";} const b:B={id:1,tag:undefined};',
    'const c:{x:1;v:[2]}={x:1,v:[2]};',
    'const d:readonly number[]=[1,2] as const;const mutable:number[]=[1,2] as const;const mutableTuple:[number,number]=[1,2] as const;',
    'const e:[number,string?]=[1];const f:[number,string?]=[1,undefined];',
    'const g:{x?:string}={x:undefined};const h:{x?:string}={} as {x?:string|undefined};',
    'const i:{a:number;b:string}={} as {a:number}&{b:string};',
    'const j:{kind:true}|{kind:false}={} as {kind:boolean};',
  ].join('\n');
  const p=project(source),ts=tsCheck({'main.csc':source});assert.deepEqual(p.diagnostics,[]);assert.equal(ts.status,0,ts.output);
});

it('I.4.F/I.5.O: recursión guardada y diferimiento de estructuras no soportadas',()=>{
  const p=project('type A={next:A};type B=number|Missing;type C={[key:string]:number};type D=[number,...string[]];interface E<T>{value:T;}interface F{n:number;}interface G extends F{n:string;}interface M{x:number;}interface M{y:string;}const obj={...external};const arr=[,1];');
  assert.equal(type(p,'A').kind,'recursive');
  for(const [n,reason] of [['B','unresolved-symbol'],['C','unsupported-syntax'],['D','unsupported-syntax'],['G','unsupported-syntax'],['M','multiple-declarations']] as const)assert.equal(label(type(p,n)),reason,n);
  assert.equal(type(p,'E').kind,'generic');
  assert.equal(label(type(p,'obj','value')),'unsupported-syntax');assert.equal(label(type(p,'arr','value')),'unsupported-syntax');
  assert.equal(relation(p,'B','F'),'deferred');
});

it('I.4.F: evaluación de dependencias múltiples profunda y presupuesto de relaciones',()=>{
  const source=Array.from({length:2200},(_,i)=>'type A'+i+'='+ (i===2199?'number':'{next:A'+(i+1)+';id:number}')+';').join('')+
    Array.from({length:2200},(_,i)=>'type B'+i+'='+ (i===2199?'string':'{next:B'+(i+1)+';id:number}')+';').join('');
  const p=project(source);assert.equal(type(p,'A0').kind,'object');assert.equal(relation(p,'A0','B0'),'deferred');
  assert.equal(relation(p,'A2198','B2198'),'no');
});

it('I.4.F: relaciones no alteran la tabla cerrada y el grafo se reanaliza determinísticamente',()=>{
  const p=project('type A={x:number}|{y:string};type B={x:1};type C={x?:number};const a:A={x:1};');
  const before=JSON.stringify(p);
  assert.equal(relation(p,'B','A'),'yes');assert.equal(relation(p,'B','C'),'yes');
  assert.equal(JSON.stringify(p),before);assert.equal(JSON.stringify(analyzeCompatibleTypes(p.semanticProject)),before);
});

it('I.4.F: distribución con presupuesto, colisiones y discriminantes estructurales no concluyen false',()=>{
  const parts=Array.from({length:8},(_,i)=>'({k'+i+':1}|{k'+i+':2})');
  const p=project('type Big='+parts.join('&')+';type A={kind:true}|{kind:false};type B={kind:boolean};type C={x:number}&{x:string};type D={x:boolean};');
  assert.equal(type(p,'Big').kind,'intersection');assert.equal(relation(p,'B','A'),'deferred');
  assert.equal(relation(p,'C','D'),'deferred');
  assert.equal(relation(p,'Big','Big'),'yes');
});

it('I.4.F: casos positivos no modelados no producen errores por inferencia contextual ni flujo',()=>{
  const source='const values:number[]=[1,2] as const;const t:[1,2]=[1,2] as const;const x:unknown={a:1};if(typeof x==="object"&&x!==null&&"a" in x){const y:{a:unknown}=x;}const o={x:1};const q:{x:number;y:number}={...o,y:2};';
  const p=project(source),ts=tsCheck({'main.csc':source});assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
});
