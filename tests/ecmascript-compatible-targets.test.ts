import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitTypeScriptSource, loadProjectConfig,
  toCompilerDiagnostic, type EcmaTarget } from '../src/index.js';
import { checkCompatibleDocument } from '../src/lsp-compatible.js';
import { build } from 'vite';
import { craftscriptVite } from '../src/vite.js';

const file=resolve('virtual','i5p','main.csc'),dep=resolve('virtual','i5p','dep.csc');
const host={fileExists:()=>false,readFile(){throw Error('host');}};
const env={...process.env,NO_COLOR:'1',NODE_DISABLE_COLORS:'1'};
delete (env as NodeJS.ProcessEnv).FORCE_COLOR;
const execute=(source:string)=>{
  const child=spawnSync(process.execPath,['--input-type=module','-'],{input:source,env,encoding:'utf8',timeout:10000});
  assert.ifError(child.error);assert.equal(child.status,0,child.stderr);return child.stdout.trim();
};
function fixture<T>(action:(dir:string)=>T):T {
  const dir=mkdtempSync(join(tmpdir(),'craft-i5p-'));
  try{return action(dir);}finally{rmSync(dir,{recursive:true,force:true});}
}
function ts(source:string, target:EcmaTarget, dir:string, noEmit=false){
  const path=join(dir,'reference.mts');writeFileSync(path,source);
  const result=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict',
    '--target',target,'--module','nodenext','--pretty','false',...(noEmit?['--noEmit']:[]),path],{cwd:dir,env,encoding:'utf8',timeout:25000});
  assert.ifError(result.error);assert.ok(result.status===0||result.status===1||result.status===2,result.stderr);
  return result;
}
function rejects(source:string,target:EcmaTarget,pattern:RegExp){
  assert.throws(()=>emitTypeScriptSource(source,file,{target}),error=>{
    const d=toCompilerDiagnostic(error);assert.equal(d.code,'CODEGEN_ERROR');assert.equal(d.filePath,file);
    assert.ok(d.line&&d.column);assert.match(d.message,pattern);return true;
  });
}
it('I.5.P: ES2020 baja separadores y asignaciones léxicas, sin repetir efectos; diferencial TS',()=>fixture(dir=>{
  const source=[
    'let count=0;function next(){count++;return 4_2;}',
    'let a=0,b=1;let c:number|null=null;',
    'const r1=(a ||= next());const r2=(a ||= next());const r3=(b &&= next());const r4=(c ??= next());',
    'let fun:(()=>number)|undefined;fun ??= function(){return 1;};',
    'function local(a:number){return a ||= 3;}',
    'const hex=0x1_0;const huge=9_007_199_254_740_993n;',
    'const key={1_000:42};const text="4_2";',
    'console.log(JSON.stringify([r1,r2,r3,r4,count,fun.name,local(0),local(7),hex,String(huge),key[1000],text]));',
  ].join('\n');
  const modern=emitTypeScriptSource(source,file),low=emitTypeScriptSource(source,file,{target:'es2020'});
  const before=JSON.stringify(low.ast),reference=ts(source,'es2020',dir);
  assert.equal(reference.status,0,reference.stdout+reference.stderr);
  assert.equal(execute(low.code),execute(readFileSync(join(dir,'reference.mjs'),'utf8')));
  assert.equal(execute(low.code),execute(modern.code));
  assert.doesNotMatch(low.code,/\|\|=|&&=|\?\?=|0x1_0|9_007|1_000/);
  assert.match(low.code,/"4_2"/);assert.match(modern.code,/\|\|=/);
  assert.equal(emitEcmaProgram(low.ast,source,file,{target:'es2020'}).code,low.code);
  assert.equal(JSON.stringify(low.ast),before);assert.deepEqual(low.map.sourcesContent,[source]);assert.ok(low.map.mappings);
  assert.match(emitTypeScriptSource(source,file,{target:'es2021'}).code,/\|\|=/);
}));
it('I.5.P: límites de target, campos eliminados, await en funciones y módulos',()=>{
  for(const s of ['let o={a:0};o.a ||= 1;','external ||= 1;','declare let x:number;x ||= 1;','namespace N{export let n=0;n ||= 1;}'])
    rejects(s,'es2020',/asignación lógica/);
  for(const target of ['es2020','es2021'] as const){
    for(const s of ['class A{x=1;}','class A{#m(){}}','class A{static {}}','class A{constructor(public n:number){}}'])
      rejects(s,target,/ES2022/);
    rejects('await 42;',target,/nivel superior/);
    rejects('for await(const x of [1]){}',target,/nivel superior/);
    rejects('const a=/x/d;',target,/ES2022/);
    assert.doesNotThrow(()=>emitTypeScriptSource('declare class C{x:number;}async function f(){for await(const n of [42]){return await n;}}const g=async()=>await 42;',file,{target}));
  }
  assert.doesNotThrow(()=>emitTypeScriptSource('class A{x=1;#m(){}static {}}await 42;const r=/x/d;',file,{target:'es2022'}));
  rejects('import data from "external" with {type:"json"};','es2022',/ES2024/);
  rejects('import("external",{with:{type:"json"}});','es2022',/ES2024/);
  assert.doesNotThrow(()=>emitTypeScriptSource('import data from "external" with {type:"json"};',file));
  assert.throws(()=>createCompatibleCompiler({target:'es5' as EcmaTarget}),RangeError);
});
it('I.5.P: API conserva el target en todo el grafo y localiza el fallo de dependencia',()=>{
  const text='import {n} from "./dep.csc";export const value=n;';
  const sources=new Map([[file,text],[dep,'export let n=0;n ||= 4_2;']]);
  const c=createCompatibleCompiler({host,target:'es2020'});
  const project=c.compileProject(file,sources);assert.match(project.modules.get(dep)!.code,/n \|\| \(n = 42\)/);
  assert.ok(c.checkProject(file,sources).modules.has(dep));
  assert.deepEqual(c.transformSource(text,file,sources).dependencies,[dep]);
  sources.set(dep,'export class C{x=1;}export const n=42;');
  for(const action of [()=>c.checkProject(file,sources),()=>c.compileProject(file,sources),()=>c.transformSource(text,file,sources)])
    assert.throws(action,error=>{const d=toCompilerDiagnostic(error);return d.code==='CODEGEN_ERROR'&&d.filePath===dep;});
  assert.deepEqual(c.checkTypesProject(file,sources).diagnostics,[],'checker optativo independiente del target de emisión');
});
it('I.5.P: CLI build, run, check y configuración de destino coherentes',()=>fixture(dir=>{
  const config=join(dir,'craftscript.json'),main=join(dir,'main.csc'),dependency=join(dir,'sub','dep.csc'),dist=join(dir,'dist');
  mkdirSync(join(dir,'sub'));writeFileSync(config,'{"profile":"compatible","target":"es2020"}');
  const source='import {n} from "./sub/dep.csc";console.log(n);';writeFileSync(main,source);
  writeFileSync(dependency,'export let n=0;n ||= 4_2;');
  assert.equal(loadProjectConfig(main).target,'es2020');
  const craft=(...args:string[])=>spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),resolve('src/cli.ts'),...args],{cwd:dir,env,encoding:'utf8',timeout:20000});
  const run=craft('run',main);assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
  const built=craft('build',main,'-o',dist);assert.equal(built.status,0,built.stderr);
  const js=readFileSync(join(dist,'sub','dep.mjs'),'utf8');assert.doesNotMatch(js,/\|\|=|4_2/);
  assert.equal(execute(js+'\nconsole.log(n);'),'42');
  assert.match(readFileSync(join(dist,'main.mjs'),'utf8'),/dep\.mjs/);
  const state={observed:new Set<string>(),sources:new Map<string,string>()};
  assert.doesNotThrow(()=>checkCompatibleDocument(main,new Map(),state));
  writeFileSync(dependency,'export class C{x=1;}export const n=42;');
  const bad=craft('check',main,'--diagnostics-json');assert.equal(bad.status,1,bad.stdout+bad.stderr);
  assert.equal(JSON.parse(bad.stdout)[0].code,'CODEGEN_ERROR');
  assert.throws(()=>checkCompatibleDocument(main,new Map(),{observed:new Set(),sources:new Map()}),/ES2022/);
  const blocked=join(dir,'blocked');assert.equal(craft('build',main,'-o',blocked).status,1);assert.equal(existsSync(blocked),false);
  writeFileSync(dependency,'export const n=42;');
  writeFileSync(join(dir,'sub','craftscript.json'),'{"profile":"compatible","target":"es2022"}');
  assert.equal(craft('check',main).status,1);
  // El config explícito manda sobre todos los módulos.
  assert.equal(craft('check',main,'--project',config).status,0);
  for(const invalid of ['{"profile":"native","target":"es2020"}','{"profile":"compatible","target":"es5"}','{"profile":"compatible","target":null}']){
    writeFileSync(config,invalid);
    assert.throws(()=>loadProjectConfig(main),error=>toCompilerDiagnostic(error).code==='INVALID_CONFIG');
  }
}));
it('I.5.P: Vite respeta el target del config y no oculta una dependencia incompatible',async ()=>{
  const dir=mkdtempSync(join(tmpdir(),'craft-i5p-vite-'));
  try {
    const main=join(dir,'main.csc'),dependency=join(dir,'dep.csc');
    writeFileSync(join(dir,'craftscript.json'),'{"profile":"compatible","target":"es2020"}');
    writeFileSync(main,'export {n} from "./dep.csc";');writeFileSync(dependency,'export let n=0;n ||= 4_2;');
    const config={root:dir,configFile:false as const,logLevel:'silent' as const,plugins:[craftscriptVite()],
      build:{write:false,minify:false as const,target:'esnext',lib:{entry:main,formats:['es' as const]}}};
    const built=await build(config),out=Array.isArray(built)?built[0]:built;
    assert.ok('output' in out);const chunk=out.output.find(f=>f.type==='chunk');assert.ok(chunk?.type==='chunk');
    assert.doesNotMatch(chunk.code,/\|\|=|4_2/);
    assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).n,42);
    writeFileSync(dependency,'export class C{x=1;}export const n=42;');
    await assert.rejects(()=>build(config),/ES2022/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it('I.5.P: resultados de expresiones primitivas, satisfies escalar y contraste TS',()=>fixture(dir=>{
  const source=[
    'const sum=1+2;const text="v"+sum;const big=2n*3n;const neg=~sum;const cmp=sum>2;',
    'const literal=42 satisfies number;',
    'function compute(a:number,b:number):number{return a*b;}',
    'const wrong:string=1+2;',
    'const bad:number="v"+42;',
    'const nope:number=2n*3n;',
    'function fail(a:number):string{return a+1;}',
    'const invalid:43=42 satisfies number;',
  ].join('\n');
  const c=createCompatibleCompiler({host}),p=c.checkTypesProject(file,new Map([[file,source]])),oracle=ts(source,'es2022',dir,true);
  const lines=[...oracle.stdout.matchAll(/\((\d+),\d+\): error TS\d+:/g)].map(m=>Number(m[1]));
  assert.equal(oracle.status,1,oracle.stdout+oracle.stderr);assert.deepEqual(p.diagnostics.map(d=>d.line),lines,oracle.stdout);
  const type=(name:string)=>p.types[p.modules[0].symbols.find(s=>s.name===name&&s.space==='value')!.typeId];
  for(const [name,want] of [['sum','number'],['text','string'],['big','bigint'],['neg','number'],['cmp','boolean']]){
    const t=type(name);assert.ok(t.kind==='keyword'&&t.name===want,name);
  }
  const literal=type('literal');assert.ok(literal.kind==='literal'&&literal.value===42);
  const uncertain='declare const a:any;declare const b:number|string;const unknown=a+1;const mixed=b+1;const different=2n+2;';
  const q=c.checkTypesProject(file,new Map([[file,uncertain]]));
  for(const name of ['unknown','mixed','different'])assert.equal(q.types[q.modules[0].symbols.find(s=>s.name===name)!.typeId].kind,'deferred');
}));

it('I.5.Q: downlevel ES2020 conserva identidad de referencia, nombre inferido y mapa de error',()=>fixture(dir=>{
  const original=join(dir,'entrada.csc'),output=join(dir,'salida.mjs');
  const source=[
    '// comentario con Unicode: 😀',
    'let outer=0;',
    'function f(outer:number){return outer ||= 1_000;}',
    'let named:(()=>number)|undefined;',
    'named ??= ()=>42;',
    'console.log(JSON.stringify([f(0),f(7),outer,named.name]));',
    'outer ||= (()=>{',
    '  throw new Error("mapa I.5.Q");',
    '})();',
  ].join('\r\n');
  writeFileSync(original,source);
  const low=emitTypeScriptSource(source,original,{target:'es2020',outputFile:output});
  assert.deepEqual(low.map.sourcesContent,[source]);
  writeFileSync(output,low.code+'//# sourceMappingURL=salida.mjs.map\n');
  writeFileSync(output+'.map',JSON.stringify(low.map));
  const child=spawnSync(process.execPath,['--enable-source-maps',output],{env,encoding:'utf8',timeout:10000});
  assert.ifError(child.error);assert.equal(child.status,1);
  assert.deepEqual(JSON.parse(child.stdout),[1000,7,0,'named']);
  assert.ok(child.stderr.includes(original+':8:'),child.stderr);
  assert.ok(child.stderr.includes('Error: mapa I.5.Q'),child.stderr);
}));
