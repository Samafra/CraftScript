import assert from 'node:assert/strict';
import { it } from 'node:test';
import { join, resolve } from 'node:path';
import { createCompatibleCompiler, resolveCompatibleModule, isCompatibleLibrary, type CompatibleCompilerHost } from '../src/index.js';

const root=resolve('virtual','i6c'), entry=join(root,'main.csc');
function virtual(files:Record<string,string>) {
  const sources=new Map(Object.entries(files).map(([p,s])=>[join(root,p),s]));
  const reads:string[]=[];
  const host:CompatibleCompilerHost={fileExists:p=>sources.has(p),readFile(p){reads.push(p);assert.ok(sources.has(p),p);return sources.get(p)!;}};
  return {reads,compiler:createCompatibleCompiler({host}),get:(s:string,mode:'types'|'runtime'='types')=>resolveCompatibleModule(entry,s,{host,mode})};
}

it('I.6.C: exports por patrón, precedencia, bloqueo y sustitución',()=>{
  const base='node_modules/pkg/';
  const {get}=virtual({
    [base+'package.json']:JSON.stringify({exports:{'./*':'./all/*.js','./foo/*':'./foo/*.mjs','./foo/*.css':'./styles/*.js','./foo/private':null,'./bad/*':'./../*.js'}}),
    [base+'all/bar.d.ts']:'',[base+'all/bar.js']:'',[base+'foo/a.d.mts']:'',[base+'styles/a.d.ts']:'',
  });
  assert.equal(get('pkg/bar').target,join(root,base,'all/bar.d.ts'));
  assert.equal(get('pkg/bar','runtime').target,join(root,base,'all/bar.js'));
  assert.equal(get('pkg/foo/a').target,join(root,base,'foo/a.d.mts'));
  assert.equal(get('pkg/foo/a.css').target,join(root,base,'styles/a.d.ts'));
  assert.equal(get('pkg/foo/private').status,'blocked');
  assert.equal(get('pkg/bad/a').status,'invalid-manifest');
});
it('I.6.C: declaraciones implícitas y @types sin alterar runtime',()=>{
  const {get}=virtual({
    'local.d.ts':'','directory/index.d.ts':'','node_modules/legacy/index.d.ts':'',
    'node_modules/legacy/sub/index.d.ts':'','node_modules/@types/scope__pkg/package.json':'{"types":"index.d.ts"}',
    'node_modules/@types/scope__pkg/index.d.ts':'','node_modules/closed/package.json':'{"exports":{".":null}}',
    'node_modules/@types/closed/index.d.ts':'','node_modules/primary/package.json':'{"types":"missing.d.ts"}',
    'node_modules/@types/primary/index.d.ts':'',
  });
  for(const [spec,path] of [['./local','local.d.ts'],['./directory','directory/index.d.ts'],['legacy','node_modules/legacy/index.d.ts'],['legacy/sub','node_modules/legacy/sub/index.d.ts'],['@scope/pkg','node_modules/@types/scope__pkg/index.d.ts']]){
    const r=get(spec);assert.equal(r.target,join(root,path));assert.equal(r.specifier,spec);assert.ok(Object.isFrozen(r.consulted));
  }
  assert.equal(get('./local','runtime').status,'deferred');
  assert.equal(get('closed').status,'blocked');
  assert.equal(get('primary').status,'missing');
});
it('I.6.C: contratos @types llegan al checker sin cargar implementación',()=>{
  const {compiler,reads}=virtual({
    'main.csc':'import {twice} from "@scope/pkg";\nconst n:number=twice(21);\nconst bad:string=twice(2);',
    'node_modules/@types/scope__pkg/index.d.ts':'export function twice(n:number):number;',
  });
  const result=compiler.checkTypesProject(entry,undefined,{externalDeclarations:true});
  assert.deepEqual(result.diagnostics.map(d=>d.line),[3],JSON.stringify(result.diagnostics));
  assert.equal(result.modules.length,2);
  assert.equal(compiler.compileProject(entry).modules.size,1);
  assert.ok(reads.every(p=>!p.endsWith('.js')));
});
it('I.6.C: biblioteca global optativa, tipos y aislamiento de emisión',()=>{
  const {compiler,reads}=virtual({
    'main.csc':'const n:number=Math.floor(42.8);\nconst t:number=parseInt("42");\nconst bad:string=Math.abs(-1);\nparseInt(1);',
  });
  assert.ok(isCompatibleLibrary('es-core'));assert.ok(!isCompatibleLibrary('unknown-library'));
  const result=compiler.checkTypesProject(entry,undefined,{libraries:['es-core'],strictLocal:true});
  assert.deepEqual(result.diagnostics.map(d=>d.line),[3,4],JSON.stringify(result.diagnostics));
  assert.equal(result.modules.length,2);
  assert.deepEqual(reads,[entry]);
  assert.equal(compiler.compileProject(entry).modules.size,1);
});
it('I.6.C: globales propios, sombreado local y miembros estructurales',()=>{
  const {compiler}=virtual({
    'main.csc':'const ok:string=device.name;\nconst bad:number=device.name;\ncustom("x");\nfunction f(){const custom=42; return custom;}',
    'globals.d.ts':'interface Device { readonly name:string; } declare const device:Device; declare function custom(n:number):number;',
  });
  const result=compiler.checkTypesProject(entry,undefined,{globalDeclarations:[join(root,'globals.d.ts')],strictLocal:true});
  assert.deepEqual(result.diagnostics.map(d=>d.line),[2,3],JSON.stringify(result.diagnostics));
});
it('I.6.C: ambigüedad global, rechazo de módulos y selección explícita',()=>{
  const {compiler}=virtual({'main.csc':'const n=version;','a.d.ts':'declare const version:number;',
    'b.d.ts':'declare const version:string;','module.d.ts':'export declare const version:number;'});
  const check=(...paths:string[])=>compiler.resolveProject(entry,undefined,{globalDeclarations:paths.map(p=>join(root,p)),strictLocal:true});
  assert.equal(check('a.d.ts').diagnostics.length,0);
  assert.ok(check('a.d.ts','b.d.ts').diagnostics.some(d=>d.code==='SEMANTIC_GLOBAL_AMBIGUOUS'));
  assert.ok(check().diagnostics.length>0);
  assert.throws(()=>check('module.d.ts'),/global/i);
  assert.throws(()=>check('missing.d.ts'));
});
