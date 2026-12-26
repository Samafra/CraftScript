import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { it } from 'node:test';
import { analyzeCompatibleTypes,createCompatibleCompiler,type CompatibleTypeProject } from '../src/index.js';

const file=resolve('virtual','i5j','main.csc'),dep=resolve('virtual','i5j','dep.csc');
const compiler=createCompatibleCompiler({host:{fileExists(){throw Error('host');},readFile(){throw Error('host');}}});
const project=(source:string,dependency?:string)=>compiler.checkTypesProject(file,new Map([[file,source],...(dependency?[[dep,dependency] as const]:[])]));
function type(p:CompatibleTypeProject,name:string,space:'type'|'value'='type'){
  const s=p.moduleOf(file)!.symbols.find(s=>s.name===name&&s.space===space);assert.ok(s,name);return p.types[s.typeId];
}
function atom(p:CompatibleTypeProject,id:number):string {
  const t=p.types[id];
  return t.kind==='keyword'?t.name:t.kind==='literal'?t.literalKind+':'+String(t.value):t.kind;
}
function members(p:CompatibleTypeProject,name:string,want:string[]){
  const t=type(p,name);const actual=t.kind==='union'?t.members.map(id=>atom(p,id)):[atom(p,t.id)];
  assert.deepEqual(actual.sort(),[...want].sort(),name);
}
function oracle(source:string){
  const dir=mkdtempSync(join(tmpdir(),'craft-i5j-'));
  try{
    const path=join(dir,'main.mts');writeFileSync(path,source);
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--pretty','false',path],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(ts.error);assert.ok(ts.status===0||ts.status===1,ts.stdout+ts.stderr);
    return {status:ts.status,lines:[...new Set([...ts.stdout.matchAll(/\((\d+),\d+\): error TS\d+:/g)].map(m=>Number(m[1])))],output:ts.stdout};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
// El oráculo verifica también igualdad de tipos, no solo asignaciones
// positivas que podrían pasar accidentalmente por un any.
const equality='type Eq<A,B>=(<T>()=>T extends A?1:2) extends (<T>()=>T extends B?1:2)?true:false;type Assert<T extends true>=T;';
function equalOracle(source:string,pairs:readonly (readonly [string,string])[]){
  const ts=oracle(source+'\n'+equality+'\n'+pairs.map(([a,b],i)=>'type Proof'+i+'=Assert<Eq<'+a+','+b+'>>;').join('\n'));
  assert.equal(ts.status,0,ts.output);
}

it('I.5.J: keyof conserva claves numéricas, strings numéricos, opcionales y literales calculados',()=>{
  const source='interface Model{readonly name:string; age?:number; 0:boolean; "1":bigint;[2]:number;["3"]:string;run():void;}type Keys=keyof Model;type Num=keyof {0:number};type Text=keyof {"0":number};';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'Keys',['string:name','string:age','number:0','string:1','number:2','string:3','string:run']);
  members(p,'Num',['number:0']);members(p,'Text',['string:0']);
  assert.notEqual(type(p,'Num').id,type(p,'Text').id);
  equalOracle(source,[['Keys','"name"|"age"|0|"1"|2|"3"|"run"'],['Num','0'],['Text','"0"']]);
});
it('I.5.J: acceso indexado de registros, unión de claves, opcionales y encadenamiento',()=>{
  const source='type O={readonly nested:{value:42};name?:string;0:boolean;"1":bigint};type A=O["nested"]["value"];type B=O["name"];type C=O[0|"1"];type D=O["0"|1];type E=O[keyof O];type F=O[never];const value:A=42;const text:B=undefined;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'A',['number:42']);members(p,'B',['string','undefined']);
  members(p,'C',['boolean','bigint']);assert.equal(type(p,'C').id,type(p,'D').id);
  members(p,'E',['object','string','undefined','boolean','bigint']);members(p,'F',['never']);
  equalOracle(source,[['A','42'],['B','string|undefined'],['C','boolean|bigint'],['D','boolean|bigint'],['E','{value:42}|string|undefined|boolean|bigint'],['F','never']]);
});
it('I.5.J: claves comunes de unión y claves de intersección compatible',()=>{
  const source='type A={common:number;a:1};type B={common?:string;b:2};type U=A|B;type UK=keyof U;type UV=U["common"];type I={a?:number}&{a:number;b:string};type IK=keyof I;type IV=I["a"|"b"];type Both=keyof ({0:number}&{"0":number});type Neither=keyof ({0:number}|{"0":number});type Shared=({0:number}|{"0":string})[0];';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'UK',['string:common']);members(p,'UV',['number','string','undefined']);
  members(p,'IK',['string:a','string:b']);members(p,'IV',['number','string']);
  members(p,'Both',['number:0','string:0']);members(p,'Neither',['never']);members(p,'Shared',['number','string']);
  equalOracle(source,[['UK','"common"'],['UV','number|string|undefined'],['IK','"a"|"b"'],['IV','number|string'],['Both','0|"0"'],['Neither','never'],['Shared','number|string']]);
});
it('I.5.J: arrays y tuplas readonly, number, any, never, índices textuales y length',()=>{
  const source='type A=readonly number[];type T=readonly [number,string?];type A0=A[number];type A1=A["0"];type A2=A["1.2"];type A3=A[any];type A4=A[never];type AL=A["length"];type T0=T[0];type T1=T["1"];type TN=T[number];type TA=T[any];type TV=T[never];type TL=T["length"];type Empty=[][number];';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  for(const name of ['A0','A1','A2','A3','A4','AL','T0'])members(p,name,['number']);
  members(p,'T1',['string','undefined']);for(const name of ['TN','TA','TV'])members(p,name,['number','string','undefined']);
  members(p,'TL',['number:1','number:2']);members(p,'Empty',['never']);
  equalOracle(source,[['A0','number'],['A1','number'],['A2','number'],['A3','number'],['A4','number'],['AL','number'],['T0','number'],['T1','string|undefined'],['TN','number|string|undefined'],['TA','TN'],['TV','TN'],['TL','1|2'],['Empty','never']]);
});
it('I.5.J: clases heredadas, caras estáticas y acceso por tipo a private/protected',()=>{
  const source='class Base{private secret:number=42;protected hidden:string="x";#internal=1;0:boolean=true;static label:string="x";value:number=42;}class Child extends Base{extra?:string;static count:number=1;}type K=keyof Child;type S=keyof typeof Child;type V=Child["value"|"extra"];type P=Child["secret"];type H=Child["hidden"];type Prototype=(typeof Child)["prototype"];';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'K',['number:0','string:value','string:extra']);members(p,'S',['string:prototype','string:label','string:count']);
  members(p,'V',['number','string','undefined']);members(p,'P',['number']);members(p,'H',['string']);
  assert.equal(type(p,'Prototype').id,type(p,'Child').id);
  equalOracle(source,[['K','0|"value"|"extra"'],['S','"prototype"|"label"|"count"'],['V','number|string|undefined'],['P','number'],['H','string'],['Prototype','Child']]);
});
it('I.5.J: keyof any/never/unknown, objeto y firmas sin propiedades',()=>{
  const source='type A=keyof any;type N=keyof never;type U=keyof unknown;type O=keyof object;type E=keyof {};type F=keyof (()=>void);type V=keyof void;type L=keyof null;type X=any["x"];type Y=never["x"];type Z=unknown[never];';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  for(const n of ['A','N'])members(p,n,['string','number','symbol']);
  for(const n of ['U','O','E','F','V','L','Y','Z'])members(p,n,['never']);
  members(p,'X',['any']);
  equalOracle(source,[['A','string|number|symbol'],['N','A'],['U','never'],['O','never'],['E','never'],['F','never'],['V','never'],['L','never'],['X','any'],['Y','never'],['Z','never']]);
});
it('I.5.J: consultas typeof de const literal local y especialización de formas genéricas conocidas',()=>{
  const source='const config={0:1,"1":"x",active:true} as const;type Keys=keyof typeof config;type Active=(typeof config)["active"];const tuple=[1,"x"] as const;type Values=(typeof tuple)[number];type Box<T>={0:T; id:T};type BoxKey=keyof Box<42>;type BoxValue=Box<42>[0];type Known<T>={value:T}["value"];type Concrete=Known<string>;';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  members(p,'Keys',['number:0','string:1','string:active']);members(p,'Active',['boolean:true']);members(p,'Values',['number:1','string:x']);
  members(p,'BoxKey',['number:0','string:id']);members(p,'BoxValue',['number:42']);members(p,'Concrete',['string']);
  equalOracle(source,[['Keys','0|"1"|"active"'],['Active','true'],['Values','1|"x"'],['BoxKey','0|"id"'],['BoxValue','42'],['Concrete','string']]);
});
it('I.5.J: diagnósticos de clave, índice de tupla y asignación del resultado frente a TS',()=>{
  const source=[
    'type O={name:string;id:number};',
    'type Missing=O["missing"];',
    'type WrongIndex=O[boolean];',
    'type Broad=O[string];',
    'type Mixed=O["name"|"missing"];',
    'type Common=({a:number}|{b:string})["a"];',
    'type Out=[number,string][2];',
    'type Negative=[number][-1];',
    'type Fraction=[number]["0.5"];',
    'type Unknown=unknown["x"];',
    'type WrongAny=any[boolean];',
    'const bad:O["id"]="x";',
    'const badKey:keyof O="other";',
  ].join('\n');
  const p=project(source),ts=oracle(source);assert.equal(ts.status,1,ts.output);
  assert.deepEqual(p.diagnostics.map(d=>d.line),ts.lines,ts.output);
  assert.deepEqual(p.diagnostics.map(d=>d.code),[...Array(10).fill('COMPATIBLE_INVALID_TYPE_INDEX'),...Array(2).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE')]);
  for(const d of p.diagnostics)if(d.code==='COMPATIBLE_INVALID_TYPE_INDEX'){
    assert.equal(d.operation,'indexed-access');assert.ok(p.types[d.objectTypeId]);assert.ok(p.types[d.indexTypeId]);
    assert.ok(d.range.end>d.range.start);
  }
});
it('I.5.J: incertidumbre de librerías, genéricos dependientes, flujo y presupuesto se difiere',()=>{
  const source='type ArrayKeys=keyof string[];type TupleKeys=keyof [number];type PrimitiveKeys=keyof string;type Dict=keyof {[key:string]:number};type MapMethod=number[]["map"];type Proto=object["toString"];type CtorProto={new():{}}["prototype"];type Dependent<T>=keyof T;type Generic=Dependent<{x:number}>;type Impossible=keyof ({x:1}&{x:2});const config={a:1};if(true){type Flow=keyof typeof config;}type Huge=keyof {'+Array.from({length:257},(_,i)=>'p'+i+':number').join(';')+'};';
  const p=project(source);assert.deepEqual(p.diagnostics,[]);
  for(const name of ['ArrayKeys','TupleKeys','PrimitiveKeys','Dict','MapMethod','Proto','CtorProto','Impossible','Flow','Huge'])assert.equal(type(p,name).kind,'deferred',name);
  members(p,'Generic',['string:x']); // I.5.K: la dependencia ya se especializa.
});
it('I.5.J: módulo importado, identidad canónica, relaciones y tabla inmutable',()=>{
  const source='import type {Shape} from "./dep.csc";type K=keyof Shape;type V=Shape[K];type Copy=keyof {"1":string;0:number};type Other=keyof {0:number;"1":string};';
  const p=project(source,'export interface Shape{0:number;"1":string;}');assert.deepEqual(p.diagnostics,[]);
  members(p,'K',['number:0','string:1']);members(p,'V',['number','string']);
  assert.equal(type(p,'K').id,type(p,'Copy').id);assert.equal(type(p,'Copy').id,type(p,'Other').id);
  const before=JSON.stringify(p);assert.equal(p.isAssignable(type(p,'V').id,type(p,'K').id),'no');
  assert.equal(JSON.stringify(p),before);assert.equal(JSON.stringify(analyzeCompatibleTypes(p.semanticProject)),before);
});
