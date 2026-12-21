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
  for(const name of ['shadow','captured','unresolved'])assert.equal(type(p,name).kind,'deferred',name);
  assert.deepEqual(p.diagnostics,[]);
});
it('I.5.A: escrituras, llamadas, expresiones complejas y bucles invalidan guardas',()=>{
  const p=project('function touch(){}function f(x:number|string){if(typeof x==="number"){const before=x;x="s";const assigned=x;}if(typeof x==="number"){touch();const called=x;}if(typeof x==="number"){x && touch();const logical=x;}if(typeof x==="number"){while(false){}const loop=x;}}');
  keyword(p,'before','number');
  for(const name of ['assigned','called','logical','loop'])assert.equal(type(p,name).kind,'deferred',name);
  assert.deepEqual(p.diagnostics,[]);assert.ok(p.modules[0].flows.some(g=>!g.complete&&g.blocks.some(b=>b.kind==='opaque')));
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
