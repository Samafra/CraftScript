import assert from 'node:assert/strict';
import { it } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createCompatibleCompiler, resolveCompatibleModule, type CompatibleCompilerHost, type CompatibleLibrary } from '../src/index.js';

const root=resolve('virtual','i6e'),entry=join(root,'src','main.csc');
function virtual(files:Record<string,string>) {
  const sources=new Map(Object.entries(files).map(([name,value])=>[join(root,name),value]));
  const reads:string[]=[];
  const host:CompatibleCompilerHost={fileExists:p=>sources.has(p),readFile(p){reads.push(p);assert.ok(sources.has(p),p);return sources.get(p)!;}};
  const compiler=createCompatibleCompiler({host});
  return {reads,compiler,get:(s:string,mode:'runtime'|'types'='types',conditions:string[]=[])=>resolveCompatibleModule(entry,s,{host,mode,conditions})};
}
it('I.6.E: ES y colecciones tipadas, contratos seleccionados sin IO adicional',()=>{
  const {compiler,reads}=virtual({'src/main.csc':'const d=new Date();\nconst time:number=Date.now();\nconst wrong:number=Object.keys({x:1});\nfunction m(m:Map<string,number>){const bad:string=m.get("x");}\nfunction s(s:Set<number>){s.has("x");}'});
  const p=compiler.checkTypesProject(entry,undefined,{libraries:['es-core','es-collections','es-collections'],strictLocal:true});
  assert.deepEqual(p.diagnostics.map(d=>d.line),[3,4,5],JSON.stringify(p.diagnostics));
  assert.equal(p.modules.length,3);assert.deepEqual(reads,[entry]);
  assert.equal(compiler.compileProject(entry).modules.size,1);
});
it('I.6.E: DOM, promesas y host compartido; selección explícita sin colisiones',()=>{
  const {compiler,reads}=virtual({'src/main.csc':'const a:Element=document.createElement("a");\na.setAttribute("class",1);\nfetch(1);\nconst response:Promise<Response>=fetch("/");\nconsole.log(process.cwd(), document.title);\nconst wrong:number=location.href;'});
  const libraries:CompatibleLibrary[]=['dom','node','es-async','host'];
  const p=compiler.checkTypesProject(entry,undefined,{libraries,strictLocal:true});
  assert.deepEqual(p.diagnostics.map(d=>d.line),[2,3,6],JSON.stringify(p.diagnostics));
  assert.equal(p.modules.length,5);assert.deepEqual(reads,[entry]);
  assert.ok(compiler.resolveProject(entry,undefined,{strictLocal:true}).diagnostics.length>0);
});
it('I.6.E: builtin Node nominal, default y namespace sin lectura de implementación',()=>{
  const {compiler,reads}=virtual({'src/main.csc':'import path from "node:path";\nimport {join} from "path";\nimport {readFileSync} from "node:fs";\nimport * as os from "os";\nconst ok:string=path.join("a","b");\nconst bad:number=join("a");\npath.join(1);\nreadFileSync("test","no-encoding");\nconst wrong:number=os.tmpdir();'});
  const p=compiler.checkTypesProject(entry,undefined,{libraries:['node'],strictLocal:true});
  assert.deepEqual(p.diagnostics.map(d=>d.line),[6,7,8,9],JSON.stringify(p.diagnostics));
  assert.equal(p.modules.filter(m=>m.filePath.endsWith('node-path.d.mts')).length,1);
  assert.deepEqual(reads,[entry]);assert.equal(compiler.compileProject(entry).modules.size,1);
  const old=compiler.resolveProject(entry);assert.equal(old.modules.length,1);
});
it('I.6.E: arrays de exports, condiciones y límites sin fallback por archivo ausente',()=>{
  const p='node_modules/pkg/';
  const {get}=virtual({
    [p+'package.json']:JSON.stringify({exports:{
      '.':['../unsafe.mjs',{browser:'./browser.mjs',import:'./index.mjs'}],
      './missing':['./absent.mjs','./index.mjs'],'./blocked':[null,'./index.mjs'],'./pattern/*':['../bad/*','./src/*.mjs']
    }}),[p+'browser.mjs']:'',[p+'browser.d.mts']:'',[p+'index.mjs']:'',[p+'index.d.mts']:'',[p+'src/x.d.mts']:'',
  });
  assert.equal(get('pkg').target,join(root,p,'index.d.mts'));
  assert.equal(get('pkg','types',['browser']).target,join(root,p,'browser.d.mts'));
  assert.equal(get('pkg','runtime',['browser']).target,join(root,p,'browser.mjs'));
  assert.equal(get('pkg/missing','runtime').status,'missing');
  assert.equal(get('pkg/missing').target,join(root,p,'index.d.mts'));
  assert.equal(get('pkg/blocked').status,'blocked');
  assert.equal(get('pkg/blocked','runtime').target,join(root,p,'index.mjs'));
  assert.equal(get('pkg/pattern/x').target,join(root,p,'src/x.d.mts'));
});
it('I.6.E: imports # exactos/patrones, paquete bare, scope y bloqueos',()=>{
  const {get,compiler}=virtual({
    'package.json':JSON.stringify({imports:{'#data':{types:'./types/data.d.mts',default:'./data.mjs'},'#lib/*':'./types/*.mjs','#private':null,'#bare':'pkg','#unsafe':'./../bad.mjs','#cycle':'#cycle'}}),
    'types/data.d.mts':'export const value:number;','data.mjs':'','types/x.d.mts':'export const x:string;',
    'node_modules/pkg/package.json':'{"types":"index.d.ts"}','node_modules/pkg/index.d.ts':'export const bare:number;',
    'src/main.csc':'import {value} from "#data";\nimport {x} from "#lib/x";\nimport {bare} from "#bare";\nconst bad:string=value;\nconst wrong:number=x;\nconst ok:number=bare;'
  });
  assert.equal(get('#data','runtime').target,join(root,'data.mjs'));
  assert.equal(get('#lib/x').target,join(root,'types/x.d.mts'));
  assert.equal(get('#bare').target,join(root,'node_modules/pkg/index.d.ts'));
  assert.equal(get('#private').status,'blocked');assert.equal(get('#missing').status,'blocked');
  assert.equal(get('#unsafe').status,'invalid-manifest');assert.equal(get('#cycle').status,'invalid-manifest');
  const p=compiler.checkTypesProject(entry,undefined,{externalDeclarations:true});
  assert.deepEqual(p.diagnostics.map(d=>d.line),[4,5],JSON.stringify(p.diagnostics));
  const inner=virtual({'package.json':'{"imports":{"#x":"./x.d.ts"}}','x.d.ts':'','src/package.json':'{}'});
  assert.equal(inner.get('#x').status,'blocked');
});
it('I.6.E: typesVersions solo wildcard inequívoco y rutas alternativas de declaración',()=>{
  const p='node_modules/pkg/';
  const {get}=virtual({
    [p+'package.json']:JSON.stringify({types:'index.d.ts',typesVersions:{'*':{'sub':['missing','v/sub'],'*':['v/*']}}}),
    [p+'v/index.d.ts']:'',[p+'v/sub/index.d.ts']:'',
    'node_modules/unknown/package.json':'{"types":"index.d.ts","typesVersions":{">=5":{"*":["v/*"]},"*":{"*":["old/*"]}}}',
    'node_modules/escape/package.json':'{"typesVersions":{"*":{"*":["../unsafe/*"]}}}',
    'node_modules/default-index/package.json':'{"typesVersions":{"*":{"index":["v/index.d.ts"]}}}',
    'node_modules/default-index/v/index.d.ts':'',
  });
  assert.equal(get('pkg').target,join(root,p,'v/index.d.ts'));
  assert.equal(get('pkg/sub').target,join(root,p,'v/sub/index.d.ts'));
  assert.equal(get('unknown').reason,'types-versions');
  assert.equal(get('default-index').target,join(root,'node_modules/default-index/v/index.d.ts'));
  assert.equal(get('escape').status,'invalid-manifest');
});
it('I.6.E: contraste real Node/TypeScript del alias, array y condición browser',()=>{
  const dir=mkdtempSync(join(tmpdir(),'craft-i6e-'));
  try{
    function put(name:string,source:string){const full=join(dir,name);mkdirSync(dirname(full),{recursive:true});writeFileSync(full,source);}
    put('craftscript.json','{"profile":"compatible"}');
    put('package.json',JSON.stringify({type:'module',imports:{'#answer':['../invalid.mjs',{browser:'./browser.mjs',default:'./normal.mjs'}]}}));
    put('browser.mjs','export const answer=42;');put('browser.d.mts','export const answer:42;');
    put('normal.mjs','export const answer="normal";');put('normal.d.mts','export const answer:string;');
    const source='import {answer} from "#answer"; const n:42=answer; console.log(n);';
    put('main.csc',source);put('main.mts',source);put('main.mjs','import {answer} from "#answer"; console.log(answer);');
    const cli=(...args:string[])=>spawnSync(process.execPath,['--import',import.meta.resolve('tsx'),resolve('src/cli.ts'),...args],{cwd:dir,encoding:'utf8',env:{...process.env,FORCE_COLOR:'0'},timeout:25000});
    const good=cli('check','main.csc','--types','--external-declarations','--condition','browser');
    assert.equal(good.status,0,good.stdout+good.stderr);assert.deepEqual(JSON.parse(good.stdout).diagnostics,[]);
    const bad=cli('check','main.csc','--types','--external-declarations');assert.equal(bad.status,1,bad.stdout+bad.stderr);
    const node=spawnSync(process.execPath,['--conditions=browser','main.mjs'],{cwd:dir,encoding:'utf8',timeout:15000});
    assert.equal(node.status,0,node.stderr);assert.equal(node.stdout.trim(),'42');
    const ts=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict','--noEmit','--target','es2022','--module','nodenext','--customConditions','browser','--pretty','false',join(dir,'main.mts')],{cwd:dir,encoding:'utf8',timeout:25000});
    assert.equal(ts.status,0,ts.stdout+ts.stderr);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
