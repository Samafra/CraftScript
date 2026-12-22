import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler,analyzeCompatibleTypes,type CompatibleTypeProject } from '../src/index.js';

const file=resolve('virtual','i5a','main.csc');
const compiler=createCompatibleCompiler({host:{fileExists(){throw Error('host');},readFile(){throw Error('host');}}});
const project=(source:string)=>compiler.checkTypesProject(file,new Map([[file,source]]));
const errors=(p:CompatibleTypeProject)=>p.diagnostics.filter(d=>d.code==='COMPATIBLE_TYPE_NOT_ASSIGNABLE');
function type(p:CompatibleTypeProject,name:string) {
  const fact=p.modules[0].symbols.find(s=>s.name===name&&s.space==='value');assert.ok(fact,name);return p.types[fact.typeId];
}
function keyword(p:CompatibleTypeProject,name:string,expected:string) {
  const t=type(p,name);assert.equal(t.kind,'keyword',name);if(t.kind==='keyword')assert.equal(t.name,expected,name);
}
const cases=[
  'function f(x:string|number){if(typeof x==="string"){const ok:string=x;const bad:number=x;}else{const other:number=x;const wrong:string=x;}}',
  'function f(x:unknown){if("number"===typeof x){const ok:number=x;const bad:boolean=x;}}',
  'function f(x:string|null|undefined){if(x===null){const bad:string=x;}else if(x!==undefined){const ok:string=x;const wrong:number=x;}}',
  'function f(x:"a"|"b"){if(x!=="a"){const ok:"b"=x;const bad:"a"=x;}}',
  'function f(x: boolean|null){if(x===true){const bad:false=x;}else if(x!==null){const ok:false=x;const wrong:true=x;}}',
  'function f(x:string|number):number{if(typeof x==="string")return 0;const bad:string=x;return x;}',
  'function f(x:number|undefined):number{if(x===undefined)throw "missing";const bad:string=x;return x;}',
  'function f(x:number|string){if(typeof x==="number"){const a:number=x;}else{const b:string=x;}const whole:number|string=x;}',
  'function f(x:bigint|string){if(typeof x==="bigint"){const bad:string=x;}}',
];
it('I.5.A: contraste de guardas, uniones y salidas anticipadas contra TS 7.0.2',()=>{
  const dir=mkdtempSync(join(tmpdir(),'craft-i5a-'));
  try {
    const source=cases.map((s,i)=>s.replace('function f','function f'+i)).join('\n');
    const path=join(dir,'main.mts');writeFileSync(path,source);
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--pretty','false',path],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(ts.error);assert.equal(ts.status,1,ts.stdout+ts.stderr);
    const lines=(ts.stdout+ts.stderr).split('\n').filter(l=>l.includes('error TS2322')).map(l=>Number(l.match(/\((\d+),/)?.[1]));
    const p=project(source);
    assert.deepEqual(errors(p).map(d=>d.line),lines,ts.stdout);
    assert.equal(p.diagnostics.length,lines.length);
    assert.ok(lines.length>=10);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it('I.5.A: tipo declarado intacto e inferencia por uso refinado',()=>{
  const p=project('function f(x:string|number){if(typeof x==="string"){const narrowed=x;let local=x;}else{const other=x;}const whole=x;}');
  keyword(p,'narrowed','string');keyword(p,'local','string');keyword(p,'other','number');
  assert.equal(type(p,'x').kind,'union');assert.equal(type(p,'whole').kind,'deferred');
});
it('I.5.A: identidades léxicas, shadowing de undefined y capturas aisladas',()=>{
  const p=project('function f(x:number|string,undefined:string){if(typeof x==="number"){const outer=x;{let x:string|boolean=true;const shadow=x;}function inner(){const captured=x;}const after=x;}if(x!==undefined){const unresolved=x;}}');
  keyword(p,'outer','number');keyword(p,'after','number');
  assert.equal(type(p,'shadow').kind,'literal');
  for(const name of ['captured','unresolved'])assert.equal(type(p,name).kind,'deferred',name);
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.A: escrituras literales actualizan; las barreras de efectos persisten en bucles',()=>{
  const p=project('function touch(){}function f(x:number|string){if(typeof x==="number"){const before=x;x="s";const assigned=x;}if(typeof x==="number"){touch();const called=x;}if(typeof x==="number"){x && touch();const logical=x;}if(typeof x==="number"){while(false){}const loop=x;}}');
  keyword(p,'before','number');
  keyword(p,'assigned','string');
  for(const name of ['called','logical','loop'])assert.equal(type(p,name).kind,'deferred',name);
  assert.deepEqual(p.diagnostics,[]);assert.ok(p.modules[0].flows.some(g=>g.blocks.some(b=>b.kind==='loop')));
});
it('I.5.A: CFG inmutable, determinista, ramas, joins y salida abrupta',()=>{
  const p=project('function f(x:string|number){if(typeof x==="string"){return;}else{const other=x;}const after=x;}');
  const g=p.modules[0].flows.find(g=>g.ownerKind==='FunctionDeclaration')!;
  assert.ok(g.complete);assert.ok(Object.isFrozen(g)&&Object.isFrozen(g.blocks)&&Object.isFrozen(g.edges));
  assert.equal(g.blocks[g.entry].kind,'entry');assert.equal(g.blocks[g.exit].kind,'exit');
  for(const e of g.edges){assert.ok(g.blocks[e.from]&&g.blocks[e.to]);assert.ok(Object.isFrozen(e));}
  for(const k of ['true','false','return'])assert.ok(g.edges.some(e=>e.kind===k),k);
  assert.ok(g.edges.some(e=>e.kind==='return'&&e.to===g.exit));assert.ok(g.blocks.some(b=>b.kind==='join'));
  keyword(p,'other','number');keyword(p,'after','number');
  assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
});
it('I.5.A: uniones de literales, any, intersecciones y contradicciones conservadoras',()=>{
  const p=project('function f(x:"a"|"b",y:any,z:unknown){if(x==="a"){const a=x;}if(typeof y==="number"){const b=y;}if(typeof z==="string"){if(typeof z==="number"){const c=z;}}}');
  const a=type(p,'a');assert.equal(a.kind,'literal');if(a.kind==='literal')assert.equal(a.value,'a');
  assert.equal(type(p,'b').kind,'deferred');assert.equal(type(p,'c').kind,'deferred');
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.A: no certificar ramas imposibles tras inicializadores, escrituras o guardas opacas',()=>{
  const p=project('let v:string|number="s";if(typeof v==="number"){const a:string=v;}function f(x:number|string){x=1;if(typeof x==="string"){const b:number=x;}}function g(x:number|string){if(x===1||x===2){if(typeof x==="string"){const c:number=x;}}}');
  assert.deepEqual(p.diagnostics,[]);
});

it('I.5.B: contraste con TS de cortocircuito, truthiness, ternario, asignaciones y discriminantes',()=>{
  const snippets=[
    'function f(x:1|2|3){if(x===1||x===2){const a:3=x;}else{const b:1=x;}}',
    'function f(x:""|1|null){if(x){const a:""=x;}else{const b:1=x;}}',
    'function f(x:boolean|null){if(!x){const a:true=x;}else{const b:false=x;}}',
    'function f(x:number|string){function consume(v:string):void{}typeof x==="number"&&consume(x);}',
    'function f(x:number|string){function consume(v:number):void{}typeof x==="number"||consume(x);}',
    'function f(x:string|null|undefined){function consume(v:string):void{}x??consume(x);}',
    'function f(x:number|string){const wrong:number=typeof x==="string"?x:1;}',
    'function f(x:number|string){if(typeof x==="number"){x="s";const wrong:number=x;}}',
    'function f(){let x:number|string=1;const a:string=x;x="s";const b:number=x;}',
    'function f(x:{kind:"a",a:number}|{kind:"b",b:string}){if(x.kind==="a"){const bad:string=x.a;}else{const wrong:number=x.b;}}',
    'function f(x:1|2|3){if(x!==1&&x!==2){const bad:1=x;}}',
    'function f(x:number|string){if(typeof x==="number"){x="s";}else{x="other";}const bad:number=x;}',
    'function f(x:number|string){if(typeof x==="number"){const a=x;}if(typeof x==="string"){const bad:number=x;}}',
  ];
  const dir=mkdtempSync(join(tmpdir(),'craft-i5b-'));
  try{
    const source=snippets.map((s,i)=>s.replace('function f','function f'+i)).join('\n');
    const path=join(dir,'main.mts');writeFileSync(path,source);
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--pretty','false',path],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(ts.error);assert.equal(ts.status,1,ts.stdout+ts.stderr);
    const lines=(ts.stdout+ts.stderr).split('\n').filter(l=>/error TS(2322|2345):/.test(l)).map(l=>Number(l.match(/\((\d+),/)?.[1]));
    const p=project(source);
    assert.deepEqual(errors(p).map(d=>d.line),lines,ts.stdout);
    assert.equal(p.diagnostics.length,lines.length);
    assert.ok(lines.length>=16);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it('I.5.B: disyunción de caminos, joins y cortocircuito con aristas explícitas',()=>{
  const p=project('function f(x:string|number|boolean){if(typeof x==="string"||typeof x==="number"){const pair=x;}else{const other=x;}}');
  const pair=type(p,'pair');assert.equal(pair.kind,'union');
  if(pair.kind==='union')assert.deepEqual(pair.members.map(id=>p.types[id]).map(t=>t.kind==='keyword'?t.name:t.kind).sort(),['number','string']);
  keyword(p,'other','boolean');
  const g=p.modules[0].flows.find(g=>g.ownerKind==='FunctionDeclaration')!;
  const conditions=g.blocks.filter(b=>b.kind==='condition');
  assert.equal(conditions.length,2);
  const falseEdge=g.edges.find(e=>e.from===conditions[0].id&&e.kind==='false');
  assert.ok(falseEdge);assert.equal(g.blocks[falseEdge.to].kind,'expression');
  assert.ok(g.edges.some(e=>e.from===falseEdge.to&&e.to===conditions[1].id&&e.kind==='next'));
  assert.ok(g.edges.some(e=>e.from===conditions[0].id&&e.kind==='true'));
  assert.ok(g.complete);assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
});
it('I.5.B: truthiness exacta, negación y primitivos amplios no sustraíbles',()=>{
  const p=project('function f(x:""|1|null,y:string|null){if(!x){const falseValues=x;}else{const one=x;}if(y){const text=y;}else{const undecided=y;}}');
  const f=type(p,'falseValues');assert.equal(f.kind,'union');assert.equal(type(p,'one').kind,'literal');
  keyword(p,'text','string');assert.equal(type(p,'undecided').kind,'deferred');
});
it('I.5.B: ternario tipado por brazos y comprobación contextual sin ensanchar indebidamente',()=>{
  const p=project('function f(x:string|number){const result=typeof x==="string"?x:x;const ok:string|number=typeof x==="string"?x:1;const bad:boolean=typeof x==="string"?x:1;let fresh=typeof x==="string"?1:2;}');
  assert.equal(type(p,'result').kind,'union');
  assert.equal(type(p,'fresh').kind,'deferred');assert.equal(errors(p).length,1);
});
it('I.5.B: asignación inicial y posterior, unión de caminos y contrato declarado intacto',()=>{
  const p=project('function f(x:number|string){let y:number|string=1;const before=y;if(typeof x==="number"){y="a";}else{y="b";}const after=y;const source=x;}');
  keyword(p,'before','number');keyword(p,'after','string');assert.equal(type(p,'y').kind,'union');assert.equal(type(p,'source').kind,'deferred');
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.B: discriminantes estrictos de registros y lectura del miembro de cada variante',()=>{
  const p=project('type Shape={kind:"num",value:number}|{kind:"text",value:string};function f(x:Shape){if("num"===x.kind){const num=x.value;}else{const text=x.value;}}');
  keyword(p,'num','number');keyword(p,'text','string');assert.deepEqual(p.diagnostics,[]);
  assert.equal(type(p,'x').kind,'union');
});
it('I.5.B: barreras conservadoras en efectos, propiedades opcionales o etiquetas abiertas',()=>{
  const p=project('function touch(){}function f(x:number|string){if(typeof x==="number"){touch();x="s";const a=x;}}function g(x:{kind?:"a",a:number}|{kind:"b",b:string}){if(x.kind==="a"){const b=x;}}function h(x:{kind:string,a:number}|{kind:"b",b:string}){if(x.kind==="b"){const c=x;}}');
  for(const name of ['a','b','c'])assert.equal(type(p,name).kind,'deferred',name);
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.B: presupuesto de disyunciones y contradicciones no certifican never',()=>{
  const p=project('function f(x:number|string){'+Array.from({length:7},(_,i)=>'if(x==='+i+'){}').join('')+'if(typeof x==="string"){const bounded=x;}}');
  assert.equal(type(p,'bounded').kind,'deferred');assert.deepEqual(p.diagnostics,[]);
  const q=project('function f(x:1|2){if(x===1&&x===2){const impossible:string=x;}}');
  assert.deepEqual(q.diagnostics,[]);
});

it('I.5.C: contraste TS de bucles, salidas, switch, fallthrough y discriminantes',()=>{
  const snippets=[
    'function f(x:number|string){while(typeof x==="number"){const a:string=x;x="s";}const b:number=x;}',
    'function f(x:number|string){while(typeof x==="number"){const a:string=x;continue;}const b:number=x;}',
    'function f(x:number|string){do{x="s";continue;}while(typeof x==="number");const a:number=x;}',
    'function f(x:number|string){for(;typeof x==="number";x="s"){const a:string=x;continue;}const b:number=x;}',
    'function f(x:number|string){for(let i=0;i<3;i++){if(typeof x==="number"){const a:string=x;}else{const b:number=x;}}}',
    'function f(x:1|2|3){switch(x){case 1:const a:2=x;break;case 2:const b:3=x;break;default:const c:1=x;}}',
    'function f(x:1|2|3){switch(x){case 1:case 2:const a:3=x;break;default:const b:1=x;}}',
    'function f(x:number|string|boolean){switch(typeof x){case "number":const a:string=x;break;case "string":const b:number=x;break;default:const c:number=x;}}',
    'function f(x:{kind:"a",v:number}|{kind:"b",v:string}){switch(x.kind){case "a":const a:string=x.v;break;default:const b:number=x.v;}}',
    'function f(x:1|2|3){outer:for(;;){switch(x){case 1:x=2;continue outer;default:break outer;}}const a:1=x;}',
    'function f(x:1|2|3){switch(x){case 1:return;case 2:throw "stop";}const a:1=x;}',
    'function f(x:1|2|3){switch(x){default:const a:1=x;break;case 1:const b:2=x;break;case 2:const c:3=x;}}',
  ];
  const dir=mkdtempSync(join(tmpdir(),'craft-i5c-'));
  try{
    const source=snippets.map((s,i)=>s.replace('function f','function f'+i)).join('\n');
    const path=join(dir,'main.mts');writeFileSync(path,source);
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--pretty','false',path],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(ts.error);assert.equal(ts.status,1,ts.stdout+ts.stderr);
    const lines=(ts.stdout+ts.stderr).split('\n').filter(l=>/error TS(2322|2345):/.test(l)).map(l=>Number(l.match(/\((\d+),/)?.[1]));
    const p=project(source);
    assert.deepEqual(errors(p).map(d=>d.line),lines,ts.stdout);
    assert.equal(p.diagnostics.length,lines.length);
    assert.ok(lines.length>=20);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it('I.5.C: encabezado convergente, asignación en ciclo y contrato original',()=>{
  const p=project('function f(x:number|string){while(typeof x==="number"){const inside=x;x="s";}const after=x;}');
  keyword(p,'inside','number');keyword(p,'after','string');assert.equal(type(p,'x').kind,'union');
  const g=p.modules[0].flows[1],l=g.loops[0];assert.equal(l.status,'converged');assert.ok(l.passes>1&&l.passes<=8);
  assert.equal(g.blocks[l.header].kind,'loop');assert.ok(g.edges.some(e=>e.kind==='back'&&e.to===l.header));
  assert.ok(Object.isFrozen(g.loops)&&Object.isFrozen(l));assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
});
it('I.5.C: break incluye caminos de salida y continue respeta test/update del bucle',()=>{
  const p=project('function f(x:number|string){while(typeof x==="number"){break;}const broad=x;}function g(x:number|string){for(;typeof x==="number";x="s"){continue;}const after=x;}function h(x:number|string){do{x="s";continue;}while(typeof x==="number");const done=x;}');
  assert.equal(type(p,'broad').kind,'deferred');keyword(p,'after','string');keyword(p,'done','string');
  for(const g of p.modules[0].flows.filter(g=>g.ownerKind==='FunctionDeclaration')){
    const repeat=g.edges.find(e=>e.kind==='continue');
    if(repeat){assert.equal(g.blocks[repeat.from].kind,'continue');assert.ok(g.edges.some(e=>e.kind==='back'&&e.to===g.loops[0].header));}
    else assert.ok(g.edges.some(e=>e.kind==='break'&&g.blocks[e.from].kind==='break'));
  }
});
it('I.5.C: bucle for con contador numérico, sin simular sus valores',()=>{
  const p=project('function f(x:string|number){for(let i=0;i<3;i++){if(typeof x==="number"){const num=x;}else{const text=x;}}const whole=x;}');
  keyword(p,'num','number');keyword(p,'text','string');assert.equal(type(p,'whole').kind,'deferred');
  const g=p.modules[0].flows[1];assert.equal(g.loops[0].status,'converged');assert.ok(g.complete);
});
it('I.5.C: switch evalúa dispatch en orden separado de fallthrough y default',()=>{
  const p=project('function f(x:1|2|3){switch(x){default:const d=x;break;case 1:case 2:const pair=x;break;}}');
  const d=type(p,'d');assert.equal(d.kind,'literal');if(d.kind==='literal')assert.equal(d.value,3);
  const pair=type(p,'pair');assert.equal(pair.kind,'union');if(pair.kind==='union')assert.deepEqual(pair.members.map(id=>p.types[id]).map(t=>t.kind==='literal'?t.value:null).sort(),[1,2]);
  const g=p.modules[0].flows[1];assert.equal(g.blocks.filter(b=>b.kind==='case').length,3);assert.equal(g.blocks.filter(b=>b.kind==='condition').length,2);
  assert.equal(g.edges.filter(e=>e.kind==='break').length,2);
});
it('I.5.C: switch discriminado y exclusión por return/throw sin default',()=>{
  const p=project('function f(x:{tag:"a",v:number}|{tag:"b",v:string}){switch(x.tag){case "a":const num=x.v;break;default:const text=x.v;}}function g(x:1|2|3){switch(x){case 1:return;case 2:throw "stop";}const remains=x;}');
  keyword(p,'num','number');keyword(p,'text','string');const remains=type(p,'remains');assert.equal(remains.kind,'literal');if(remains.kind==='literal')assert.equal(remains.value,3);
  assert.ok(p.modules[0].flows.some(g=>g.edges.some(e=>e.kind==='throw')));
});
it('I.5.C: destinos de etiquetas, switch anidado y bloque con break etiquetado',()=>{
  const p=project('function f(x:1|2|3){outer:for(;;){switch(x){case 1:x=2;continue outer;default:break outer;}}const after=x;}function g(x:number|string){block:{if(typeof x==="number"){break block;}return;}const remains=x;}');
  const after=type(p,'after');assert.equal(after.kind,'union');if(after.kind==='union')assert.deepEqual(after.members.map(id=>p.types[id]).map(t=>t.kind==='literal'?t.value:null).sort(),[2,3]);
  keyword(p,'remains','number');
  const g=p.modules[0].flows[1],header=g.loops[0].header;
  const cont=g.edges.find(e=>e.kind==='continue')!,brk=g.edges.find(e=>e.kind==='break')!;
  assert.ok(cont&&brk);assert.equal(g.blocks[cont.from].kind,'continue');assert.equal(g.blocks[brk.from].kind,'break');
  assert.ok(g.edges.some(e=>e.from===cont.to&&e.kind==='back'&&e.to===header));
  assert.ok(g.blocks[brk.to].range.start===g.blocks[header].range.start);
  const nested=project('function f(x:1|2){for(;;){switch(x){case 1:x=2;continue;default:break;}break;}const after=x;}');
  const ng=nested.modules[0].flows[1];
  assert.ok(ng.edges.some(e=>e.kind==='continue'&&ng.edges.some(back=>back.kind==='back'&&back.from===e.to&&back.to===ng.loops[0].header)));
  const switchBlock=ng.blocks.find(b=>b.kind==='switch')!;
  assert.ok(ng.edges.some(e=>e.kind==='break'&&ng.blocks[e.to].range.start===switchBlock.range.start));

});
it('I.5.C: for-in/of y efectos opacos no certifican tipos ni saltos inexistentes',()=>{
  const p=project('function f(x:number|string,arr:number[]){for(const i of arr){if(typeof x==="number"){const a=x;}continue;}const after=x;}function g(x:number|string){while(typeof x==="number"){try{break;}finally{}return;}const b=x;}function h(x:number|string,o:{a:number}){for(const k in o){break;}const c=x;}');
  for(const name of ['a','after','b','c'])assert.equal(type(p,name).kind,'deferred');
  const loops=p.modules[0].flows.flatMap(g=>g.loops);assert.equal(loops.filter(l=>l.reason==='iteration-protocol').length,2);
  assert.ok(p.modules[0].flows.some(g=>!g.complete));
  assert.ok(p.modules[0].flows.some(g=>g.blocks.some(b=>b.kind==='finally')&&g.edges.some(e=>e.kind==='break')));
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.C: presupuesto de convergencia y etiquetas dinámicas preservan diferimiento',()=>{
  const p=project('function f(x:number|string,a:boolean,b:boolean,c:boolean,d:boolean,e:boolean,f:boolean){while(typeof x==="number"){if(a){}if(b){}if(c){}if(d){}if(e){}if(f){}}const bounded=x;}function g(x:1|2,k:1){switch(x){case k:const dynamic=x;break;default:const other=x;}}');
  for(const name of ['bounded','dynamic','other'])assert.equal(type(p,name).kind,'deferred');
  const l=p.modules[0].flows[1].loops[0];assert.equal(l.status,'deferred');assert.ok(l.passes<=8);assert.ok(l.reason);
  assert.deepEqual(p.diagnostics,[]);
});

it('I.5.D: contraste TS de catch unknown, finally y salidas abruptas',()=>{
  const snippets=[
    'function f(){try{throw "x";}catch(e){const bad:string=e;if(typeof e==="string"){const wrong:number=e;}}}',
    'function f(){try{throw 1;}catch(e:unknown){if(typeof e==="number"){const bad:boolean=e;}}}',
    'function f(x:number|string){try{x=1;}finally{x="s";}const bad:number=x;}',
    'function f(x:number|string){try{if(typeof x==="number")return;}finally{}const bad:number=x;}',
    'function f(x:number|string){try{if(typeof x==="number")return;}finally{const broad:number|string=x;}const bad:number=x;}',
    'function f(x:number|string){outer:while(typeof x==="number"){try{break outer;}finally{x="s";}}const bad:number=x;}',
    'function f(x:number|string){while(typeof x==="number"){try{continue;}finally{x="s";}}const bad:number=x;}',
    'function f(){try{try{throw "x";}finally{throw 1;}}catch(e){if(typeof e==="number"){const bad:string=e;}}}',
    'function f(){try{throw "x";}catch(e:any){const ok:number=e;}}',
  ];
  const dir=mkdtempSync(join(tmpdir(),'craft-i5d-'));
  try{
    const source=snippets.map((s,i)=>s.replace('function f','function f'+i)).join('\n');
    const path=join(dir,'main.mts');writeFileSync(path,source);
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--pretty','false',path],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(ts.error);assert.equal(ts.status,1,ts.stdout+ts.stderr);
    const lines=(ts.stdout+ts.stderr).split('\n').filter(l=>/error TS(2322|2345):/.test(l)).map(l=>Number(l.match(/\((\d+),/)?.[1]));
    const p=project(source);
    assert.deepEqual(errors(p).map(d=>d.line),lines,ts.stdout);
    assert.equal(p.diagnostics.length,lines.length);assert.ok(lines.length>=9);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it('I.5.D: catch fresco unknown, anotaciones y shadowing sin propagar el tipo lanzado',()=>{
  const p=project('function f(e:number){try{throw 1;}catch(e){const raw=e;if(typeof e==="string"){const text=e;}}}function g(){try{throw "x";}catch(err:any){const broad=err;}}');
  keyword(p,'raw','unknown');keyword(p,'text','string');keyword(p,'err','any');
  assert.equal(type(p,'broad').kind,'deferred');
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.D: throw explícito/implícito y captura lexical, no salida directa',()=>{
  const p=project('function touch(){}function f(x:number|string){try{if(typeof x==="number"){throw "x";}touch();}catch(e){if(typeof e==="string"){const text=e;}}const after=x;}');
  keyword(p,'text','string');assert.equal(type(p,'after').kind,'deferred');
  const g=p.modules[0].flows.find(g=>g.blocks.some(b=>b.kind==='catch'))!;
  assert.ok(g.edges.some(e=>e.kind==='throw'&&g.blocks[e.from].kind==='throw'&&e.to!==g.exit));
  assert.ok(g.edges.some(e=>e.kind==='exception'&&e.to!==g.exit));
  assert.ok(!g.edges.some(e=>e.kind==='throw'&&e.to===g.exit));
});
it('I.5.D: finally conserva salida normal y mezcla hechos de un mismo AST',()=>{
  const p=project('function f(x:number|string){try{if(typeof x==="number")return;}finally{const shared=x;}const after=x;}');
  assert.equal(type(p,'shared').kind,'deferred');keyword(p,'after','string');
  const g=p.modules[0].flows[1];
  assert.equal(g.blocks.filter(b=>b.kind==='finally').length,2);
  assert.ok(g.edges.some(e=>e.kind==='return'&&e.to===g.exit));
  assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
});
it('I.5.D: finally sustituye return por throw y throw por return',()=>{
  const p=project('function f():number{try{return 1;}finally{throw "x";}}function g():number{try{throw "x";}finally{return 2;}}');
  const [a,b]=p.modules[0].flows.filter(g=>g.ownerKind==='FunctionDeclaration');
  assert.ok(a.edges.some(e=>e.to===a.exit&&e.kind==='throw'));assert.ok(!a.edges.some(e=>e.to===a.exit&&e.kind==='return'));
  assert.ok(b.edges.some(e=>e.to===b.exit&&e.kind==='return'));assert.ok(!b.edges.some(e=>e.to===b.exit&&e.kind==='throw'));
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.D: saltos pendientes, saltos internos y punto fijo con finally',()=>{
  const p=project('function f(x:number|string){outer:while(typeof x==="number"){try{break outer;}finally{x="s";}}const after=x;}function g(x:number|string){while(typeof x==="number"){try{continue;}finally{x="s";}}const done=x;}function h(){try{while(true){break;}return;}finally{}}');
  keyword(p,'after','string');keyword(p,'done','string');
  const [a,b,c]=p.modules[0].flows.filter(g=>g.ownerKind==='FunctionDeclaration');
  assert.ok(a.edges.some(e=>e.kind==='break'&&a.blocks[e.from].kind==='break'));
  assert.ok(b.edges.some(e=>e.kind==='continue'&&b.blocks[e.from].kind==='continue'));
  assert.ok(b.loops.some(l=>l.status==='converged')&&b.edges.some(e=>e.kind==='back'));
  const breakEdge=c.edges.find(e=>e.kind==='break')!;
  assert.ok(breakEdge);assert.equal(c.blocks[breakEdge.to].range.start,c.blocks[c.loops[0].header].range.start);
  assert.equal(c.blocks.filter(b=>b.kind==='finally').length,1);
});
it('I.5.D: throws desde catch/finally buscan solo regiones exteriores',()=>{
  const p=project('function f(){try{try{throw "x";}catch(e){throw 1;}finally{}}catch(outer){if(typeof outer==="number"){const n=outer;}}}function g(){try{return;}finally{external();}}');
  keyword(p,'n','number');const [a,b]=p.modules[0].flows.filter(g=>g.ownerKind==='FunctionDeclaration');
  assert.equal(a.blocks.filter(b=>b.kind==='catch').length,2);
  assert.ok(!a.edges.some(e=>e.kind==='throw'&&e.to===a.exit));
  assert.ok(b.edges.some(e=>e.kind==='exception'&&e.to===b.exit));
  assert.ok(b.edges.some(e=>e.kind==='return'&&e.to===b.exit));
});
it('I.5.D: catch opaco no reactiva refinamientos de valores exteriores',()=>{
  const p=project('function f(x:number|string){try{x=1;throw "x";}catch(e){if(typeof x==="string"){const uncertain=x;}if(typeof e==="number"){const after=e;}}}function g(x:number|string){try{external();}catch{if(typeof x==="number"){const no=x;}}}');
  for(const name of ['uncertain','no'])assert.equal(type(p,name).kind,'deferred',name);
  keyword(p,'after','number');
  assert.deepEqual(p.diagnostics,[]);
});

it('I.5.D: límite de copias de finally conserva estado opaco y destinos',()=>{
  const p=project('function f(x:number|string){'+Array.from({length:65},()=> 'try{}finally{}').join('')+'if(typeof x==="number"){const bounded=x;}}');
  const g=p.modules[0].flows[1];
  assert.ok(!g.complete&&g.blocks.some(b=>b.kind==='opaque'));
  assert.equal(type(p,'bounded').kind,'deferred');assert.deepEqual(p.diagnostics,[]);
  for(const e of g.edges)assert.ok(g.blocks[e.from]&&g.blocks[e.to]);
});

it('I.5.E: predicados, asserts, instanceof e in frente a TS 7.0.2',()=>{
  const source=[
    'function isText(v:unknown):v is string{return typeof v==="string";}',
    'function f0(x:string|number){if(isText(x)){const bad:number=x;}else{const bad2:string=x;}}',
    'declare function assertText(v:unknown):asserts v is string;',
    'function f1(x:unknown){assertText(x);const bad:number=x;}',
    'declare function assertPresent(v:unknown):asserts v;',
    'function f2(x:string|null){assertPresent(x);const bad:number=x;}',
    'class A{a:number=1;}class B{b:string="x";}',
    'function f3(x:A|B){if(x instanceof A){const bad:string=x.a;}else{const bad:number=x.b;}}',
    'function f4(x:unknown){if(x instanceof A){const bad:string=x.a;}}',
    'function f5(x:{a:number}|{b:string}){if("a" in x){const bad:string=x.a;}else{const bad:number=x.b;}}',
    'function invalid(x:number):x is string{return true;}',
    'function wrong(x:unknown):x is string{return 1;}',
  ].join('\n');
  const dir=mkdtempSync(join(tmpdir(),'craft-i5e-'));
  try{
    const path=join(dir,'main.mts');writeFileSync(path,source);
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--pretty','false',path],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.ifError(ts.error);assert.equal(ts.status,1,ts.stdout+ts.stderr);
    const lines=(ts.stdout+ts.stderr).split('\n').filter(l=>/error TS(2322|2677):/.test(l)).map(l=>Number(l.match(/\((\d+),/)?.[1]));
    const p=project(source);
    assert.deepEqual(errors(p).map(d=>d.line),lines,ts.stdout);
    assert.equal(p.diagnostics.length,lines.length);assert.equal(lines.length,11);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it('I.5.E: contrato canónico, índice de parámetro y retorno boolean/void',()=>{
  const p=project('declare function test(n:number,x:unknown):x is string;declare function confirm(x:unknown):asserts x is string;declare function present(x:unknown):asserts x;function f(y:unknown){if(test(1,y)){const text=y;}}');
  for(const [name,kind,index,ret] of [['test','is',1,'boolean'],['confirm','asserts-is',0,'void'],['present','asserts-truthy',0,'void']] as const){
    const t=type(p,name);assert.equal(t.kind,'function');if(t.kind==='function'){
      assert.equal(t.predicate?.kind,kind);assert.equal(t.predicate?.parameterIndex,index);
      assert.ok(Object.isFrozen(t.predicate));assert.equal(p.types[t.returnTypeId].kind,'keyword');
      assert.equal((p.types[t.returnTypeId] as {name?:string}).name,ret);
    }
  }
  keyword(p,'text','string');assert.deepEqual(p.diagnostics,[]);
  assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
});
it('I.5.E: negación, cortocircuito y salida anticipada',()=>{
  const p=project('declare function isText(v:unknown):v is string;function f(v:string|number){if(!isText(v))return;const text=v;}function g(v:string|number){if(isText(v)&&typeof v==="string"){const both=v;}}');
  keyword(p,'text','string');keyword(p,'both','string');
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.E: assertion normal, catch opaco y efectos posteriores',()=>{
  const p=project('declare function assertText(v:unknown):asserts v is string;function f(v:unknown){try{assertText(v);const text=v;}catch(e){const uncertain=v;}}function g(v:unknown){assertText(v);external();const later=v;}');
  keyword(p,'text','string');for(const n of ['uncertain','later'])assert.equal(type(p,n).kind,'deferred');
  assert.ok(p.modules[0].flows.some(g=>g.edges.some(e=>e.kind==='exception')));
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.E: instanceof con herencia y unknown',()=>{
  const p=project('class Base{a:number=1;}class Sub extends Base{b:string="x";}function f(v:Base){if(v instanceof Sub){const text=v.b;}}function g(v:unknown){if(v instanceof Base){const number=v.a;}}');
  keyword(p,'text','string');keyword(p,'number','number');assert.deepEqual(p.diagnostics,[]);
});
it('I.5.E: guardas in con propiedades opcionales o no declaradas',()=>{
  const p=project('function f(v:{a?:number}|{b:string}){if("a" in v){const present=v;}else{const absent=v;}}function g(v:{a:number}){if("notListed" in v){const uncertain=v;}}');
  assert.equal(type(p,'present').kind,'object');assert.equal(type(p,'absent').kind,'deferred');assert.equal(type(p,'uncertain').kind,'deferred');assert.deepEqual(p.diagnostics,[]);
});
it('I.5.E: no se aplican contratos inválidos o llamadas indirectas',()=>{
  const p=project('declare function invalid(v:number):v is string;function f(v:number){if(invalid(v)){const uncertain=v;}}function g(v:unknown,test:(x:unknown)=>x is string){if(test(v)){const indirect=v;}}');
  for(const n of ['uncertain','indirect'])assert.equal(type(p,n).kind,'deferred');
  assert.equal(errors(p).length,1);assert.equal(errors(p)[0].operation,'predicate');
});
it('I.5.E: identidad de contrato y clase a través de import ESM renombrado',()=>{
  const dep=resolve('virtual','i5a','dep.csc');
  const p=compiler.checkTypesProject(file,new Map([[file,'import {isText as test, assertText as ensure, A as Model} from "./dep.csc";function f(v:string|number){if(test(v)){const text=v;}}function g(v:unknown){ensure(v);const asserted=v;}function h(v:unknown){if(v instanceof Model){const member=v.a;}}'],[dep,'export declare function isText(v:unknown):v is string;export declare function assertText(v:unknown):asserts v is string;export class A{a:number=1;}']]));
  for(const n of ['text','asserted'])keyword(p,n,'string');keyword(p,'member','number');
  assert.deepEqual(p.diagnostics,[]);
});
