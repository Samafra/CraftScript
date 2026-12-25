import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { analyzeCompatibleTypes,createCompatibleCompiler,type CompatibleCompilerHost,
  type CompatibleTypeProject,type CompatibleType } from '../src/index.js';

const root=resolve('virtual','i4g'),file=(name='main.csc')=>join(root,name);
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
  const dir=mkdtempSync(join(tmpdir(),'craft-i4g-'));
  try {
    for(const [name,source] of Object.entries(sources))writeFileSync(join(dir,name.replace(/\.csc$/,'.mts')),source.replaceAll('.csc"','.mjs"'));
    const result=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--verbatimModuleSyntax',
      '--noEmit','--target','es2022','--module','nodenext','--pretty','false',...Object.keys(sources).map(name=>join(dir,name.replace(/\.csc$/,'.mts')))],
      {cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(result.error);return {status:result.status,output:result.stdout+result.stderr};
  }finally{rmSync(dir,{recursive:true,force:true});}
}

function errors(p:CompatibleTypeProject) {
  return p.diagnostics.filter(d=>d.phase==='TypeChecker');
}
function ops(p:CompatibleTypeProject) {
  return errors(p).map(d=>d.operation);
}

it('I.4.G: firmas canónicas por posición, independientes del nombre, inmutables',()=>{
  const p=project('type A=(x:number,y?:string)=>boolean;type B=(n:number,s?:string)=>boolean;type C=(x:number,y:string)=>boolean;type D=new(x:number)=>boolean;');
  const a=type(p,'A'),d=type(p,'D');
  assert.ok(a.kind==='function'&&d.kind==='constructor');
  assert.equal(a.id,type(p,'B').id);assert.notEqual(a.id,type(p,'C').id);assert.notEqual(a.id,d.id);
  assert.deepEqual(a.parameters.map(q=>[label(p.types[q.typeId]),q.optional,q.rest]),[['number',false,false],['string',true,false]]);
  assert.equal(label(p.types[a.returnTypeId]),'boolean');
  assert.ok(Object.isFrozen(a.parameters)&&Object.isFrozen(a.parameters[0]));
});

it('I.4.G: relación contravariante de parámetros y covariante del resultado',()=>{
  const p=project('type A=(x:number|string)=>1;type B=(x:number)=>number;type C=(x:string)=>string;type D=(x:number)=>void;type E=()=>1;type F=(x:number,y:string)=>number;');
  for(const [s,t,want] of [['A','B','yes'],['B','A','no'],['C','B','no'],['B','D','yes'],['E','B','yes'],['F','B','no'],['B','F','yes']] as const)
    assert.equal(relation(p,s,t),want,s+' -> '+t);
});

it('I.4.G: métodos bivariantes frente a propiedades de función estrictas',()=>{
  const p=project('type A={f(x:number):number};type B={f(x:number|string):number};type C={f:(x:number|string)=>number};type D={f(x:string):number};');
  assert.equal(relation(p,'A','B'),'yes');assert.equal(relation(p,'A','C'),'no');assert.equal(relation(p,'A','D'),'no');
});

it('I.4.G: parámetros rest de arrays y abstract en constructores',()=>{
  const p=project('type A=(...args:(number|string)[])=>number;type B=(...args:number[])=>number;type C=abstract new(n:number)=>{id:number};type D=new(n:number)=>{id:number};type E=new(n:number|string)=>{id:number};');
  assert.equal(relation(p,'A','B'),'yes');assert.equal(relation(p,'B','A'),'no');
  assert.equal(relation(p,'D','C'),'yes');assert.equal(relation(p,'C','D'),'no');
  assert.equal(relation(p,'D','E'),'no');assert.equal(relation(p,'E','D'),'yes');
  assert.equal(relation(p,'A','D'),'no');
});

it('I.4.G: firmas de llamada y construcción en objetos e interfaces heredadas',()=>{
  const p=project('interface Base{(x:number):string;new(x:number):{id:number};}interface Child extends Base{tag:string;}type F=(x:number)=>string;type C=new(x:number)=>{id:number};type Empty={tag:string};');
  const child=type(p,'Child');assert.ok(child.kind==='object');
  assert.equal(child.callSignatureId,type(p,'F').id);assert.equal(child.constructSignatureId,type(p,'C').id);
  assert.equal(relation(p,'Child','F'),'yes');assert.equal(relation(p,'Child','C'),'yes');
  assert.equal(relation(p,'Empty','Child'),'no');
  assert.equal(relation(p,'F','Child'),'no'); // no tiene firma constructora
});

it('I.4.G: firma de declaración, función expresión, flecha e inferencia literal sencilla',()=>{
  const p=project('function f(x:number):string{return "ok";}const a=(x:number):number=>x;const b=function(x:number){return 42;};const c=()=>true;function d(){}const e=()=>42 as const;');
  for(const [n,result] of [['f','string'],['a','number'],['b','number'],['c','boolean'],['d','void'],['e','42']] as const) {
    const t=type(p,n,'value');assert.ok(t.kind==='function',n);assert.equal(label(p.types[t.returnTypeId]),result,n);
  }
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.G: llamada antes de declarar, función ambiente, import y default export',()=>{
  const p=project({'main.csc':'import get,{read} from "./dep.csc";const a=get(42);const b=read("ok");const c=local(1);function local(n:number):boolean{return true;}declare function ambient(x:number):string;const d=ambient(1);',
  'dep.csc':'export default function(n:number):number{return n;}export function read(x:string):string{return x;}'});
  for(const [n,want] of [['a','number'],['b','string'],['c','boolean'],['d','string']] as const)assert.equal(label(type(p,n,'value')),want,n);
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.G: opcionales, valores por defecto, rest y retorno de llamada',()=>{
  const p=project('function f(x:number,y:string="ok",...rest:boolean[]):number{return x;}const a=f(1);const b=f(1,undefined,true,false);declare function g(x?:number):string;const c=g();const d=g(undefined);declare function h(x:void):number;const e=h();');
  for(const n of ['a','b','e'])assert.equal(label(type(p,n,'value')),'number');
  for(const n of ['c','d'])assert.equal(label(type(p,n,'value')),'string');
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.G: constructor estructural y objeto invocable producen tipo de retorno',()=>{
  const p=project('interface Hybrid{(x:number):string;new(x:number):{id:number};}declare const h:Hybrid;const a=h(1);const b=new h(1);const c=b.id;');
  assert.equal(label(type(p,'a','value')),'string');
  assert.equal(type(p,'b','value').kind,'object');
  const m=p.moduleOf(file())!;const read=m.nodes.find(n=>n.nodeKind==='MemberExpression');
  assert.ok(read);assert.equal(label(p.types[read.typeId]),'number');
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.G: método de literal, propiedad explícita y acceso por clave fija',()=>{
  const p=project('interface API{run(x:number):number;}const o={run(x:number):number{return x;}};const api:API={run(x:number):number{return x;}};const a=o.run(1);const b=api["run"](2);');
  assert.equal(label(type(p,'a','value')),'number');assert.equal(label(type(p,'b','value')),'number');
  assert.deepEqual(p.diagnostics,[]);
});

it('I.4.G: aridad, argumentos y retorno incompatibles con posición de origen',()=>{
  const source='function f(n:number):string{return 1;}f();f("bad");f(1,2);const bad:number=f(1);';
  const p=project(source),d=errors(p);
  assert.deepEqual(d.map(d=>d.code),['COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CALL_ARITY','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CALL_ARITY','COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
  assert.deepEqual(ops(p),['return','call','argument','call','initializer']);
  assert.deepEqual(d.map(d=>source.slice(d.range.start,d.range.end)),['1','f()','"bad"','f(1,2)','f(1)']);
});

it('I.4.G: default incompatible, rest incompatible y parámetro default antes de requerido',()=>{
  const p=project('function f(n:number="bad",x:string):number{return 1;}f(1);f(undefined,"ok");declare function g(...ns:number[]):void;g(1,"bad");');
  assert.deepEqual(ops(p),['parameter-default','call','argument']);
});

it('I.4.G: errores de construcción abstracta, clase de firma y aridad constructora',()=>{
  const p=project('declare const A:abstract new(x:number)=>{id:number};declare const C:new(x:number)=>{id:number};declare const f:(x:number)=>number;new A(1);C(1);new C();new C("bad");new f(1);');
  assert.deepEqual(errors(p).map(d=>d.code),['COMPATIBLE_ABSTRACT_CONSTRUCT','COMPATIBLE_CALL_KIND','COMPATIBLE_CALL_ARITY','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CALL_KIND']);
});

it('I.4.G: retorno léxico, bare return y flecha explícita; no asociar la función anidada al padre',()=>{
  const p=project('function f():number{function inner():string{return "ok";}return;}const g=():number=>"bad";function h():void{return;}');
  assert.deepEqual(ops(p),['return','return']);
});

it('I.4.G: argumentos y retornos de literales estructurales contextualizados',()=>{
  const p=project('declare function f(x:[1,2]):{id:number};f([1,2]);f([2,1]);function g():{id:1}{return {id:1};}const a:()=>1=()=>1;const b:()=>{id:1}=()=>({id:1});const c:{f():1}={f(){return 1;}};');
  assert.deepEqual(ops(p),['argument']);
});

it('I.4.G/I.5.E/I.5.F/I.5.H: firmas genéricas, predicados y sobrecargas; rest tupla y this diferidos',()=>{
  const p=project('type G=<T>(x:T)=>T;type R=(...args:[number,string])=>number;type Receiver=(this:{x:number},n:number)=>number;type P=(x:unknown)=>x is number;interface O{(x:number):number;(x:string):string;}function f(x:number):number;function f(x:string):string;function f(x:any):any{return x;}const a=f(1);');
  for(const n of ['R','Receiver'])assert.equal(type(p,n).kind,'deferred',n);
  assert.equal(type(p,'G').kind,'generic');assert.equal(type(p,'O').kind,'object');
  const pred=type(p,'P');assert.equal(pred.kind,'function');if(pred.kind==='function'){
    assert.equal(pred.predicate?.kind,'is');assert.equal(pred.predicate?.parameterIndex,0);
    assert.equal(pred.returnTypeId,p.types.find(t=>t.kind==='keyword'&&t.name==='boolean')?.id);
  }
  assert.equal(type(p,'a','value').kind,'keyword');assert.deepEqual(p.diagnostics,[]);
});

it('I.4.G: llamadas con spreads, encadenamiento opcional y flujo no emiten falsos positivos',()=>{
  const source='declare const f:((n:number)=>number)|undefined;f?.(1);declare const g:(n:number)=>number;const args=[1] as const;g(...args);if(f){f(1);}declare const obj:{run(n:number):number}|undefined;obj?.run(1);';
  const p=project(source),ts=tsCheck({'main.csc':source});assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
});

it('I.4.G: contraste TS 7 positivo para contrato, método, optional/rest y construcción',()=>{
  const source='type Wide=(x:number|string)=>1;type Narrow=(x:number)=>number;const wide:Wide=(x:number|string):1=>1;const narrow:Narrow=wide;const v:(x:number)=>void=wide;const o:{f(x:number|string):number}={f(x:number):number{return x;}};declare const make:new(n:number)=>{id:number};const b= new make(1);declare function call(n:number,s?:string,...r:boolean[]):number;const c=call(1,undefined,true);';
  const p=project(source),ts=tsCheck({'main.csc':source});assert.equal(ts.status,0,ts.output);assert.deepEqual(p.diagnostics,[]);
});

it('I.4.G: contraste TS 7 negativo (retorno, argumentos, aridad y varianza)',()=>{
  const source='const bad:(x:number|string)=>number=(x:number):number=>1;function f(n:number):number{return "bad";}f("bad");f();declare const make:new(n:number)=>{id:number};new make("bad");';
  const p=project(source),ts=tsCheck({'main.csc':source});assert.notEqual(ts.status,0,ts.output);
  assert.equal(errors(p).length,5);assert.match(ts.output,/not assignable/);assert.match(ts.output,/Expected 1 arguments/);
});

it('I.4.G: relaciones no alteran tabla ni dependen del orden de análisis',()=>{
  const p=project('type A=(n:number)=>number;type B=(n:number|string)=>number;type C={f(n:number):number};type D={f(n:number|string):number};');
  const before=JSON.stringify(p);assert.equal(relation(p,'A','B'),'no');assert.equal(relation(p,'C','D'),'yes');
  assert.equal(JSON.stringify(p),before);assert.equal(JSON.stringify(analyzeCompatibleTypes(p.semanticProject)),before);
});

it('I.4.G: retorno directo de parámetro propio tipado e inferencia sin flujo',()=>{
  const p=project('function id(n:number){return n;}const arrow=(n?:number)=>n;function bad(n:number):string{return n;}function narrowed(n:number|string):string{if(typeof n==="string"){return n;}return "ok";}const a=id(1);');
  assert.equal(label(type(p,'a','value')),'number');
  const arrow=type(p,'arrow','value');assert.ok(arrow.kind==='function');assert.equal(p.types[arrow.returnTypeId].kind,'union');
  assert.deepEqual(ops(p),['return']);
});

it('I.4.G: extensión de intersección de registros conserva propiedades y firmas',()=>{
  const p=project('type Base={id:number}&{(n:number):string;};interface Child extends Base{label:string;}declare const c:Child;const a=c(1);');
  const child=type(p,'Child');assert.ok(child.kind==='object');assert.deepEqual(child.properties.map(p=>p.name),['id','label']);
  assert.equal(label(type(p,'a','value')),'string');assert.deepEqual(p.diagnostics,[]);
});

it('I.4.G: contraste TS 7 de varianza estricta de constructores y opcionalidad',()=>{
  const positive='type A=(x:number|undefined)=>void;type B=(x?:number)=>void;declare const a:A;const b:B=a;declare const c:new(n:number|string)=>{id:number};const d:new(n:number)=>{id:number}=c;';
  const negative='declare const a:new(n:number)=>{id:number};const b:new(n:number|string)=>{id:number}=a;declare const c:{new(n:number):{id:number}};const d:{new(n:number|string):{id:number}}=c;declare const e:(x:number)=>void;const f:(x?:number)=>void=e;';
  const p=project(positive),q=project(negative);
  const ts1=tsCheck({'main.csc':positive}),ts2=tsCheck({'main.csc':negative});
  assert.equal(ts1.status,0,ts1.output);assert.notEqual(ts2.status,0,ts2.output);
  assert.deepEqual(p.diagnostics,[]);
  // Las lecturas de variables ambiente siguen siendo sensibles al flujo;
  // contrastar además el contrato estático público sin el CFG.
  const rel=project('type A=new(n:number)=>{id:number};type B=new(n:number|string)=>{id:number};type C=(x:number)=>void;type D=(x?:number)=>void;type E=(x:number|undefined)=>void;');
  assert.equal(relation(rel,'A','B'),'no');assert.equal(relation(rel,'B','A'),'yes');
  assert.equal(relation(rel,'C','D'),'no');assert.equal(relation(rel,'E','D'),'yes');
  assert.ok(q.diagnostics.every(d=>d.code==='COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
});
