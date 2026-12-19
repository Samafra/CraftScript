import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic } from '../src/index.js';

const path=resolve('virtual','declarations.csc');
const tsc=resolve('node_modules/typescript/bin/tsc');
const env={...process.env,FORCE_COLOR:'0'};
function execute(source:string){
  const child=spawnSync(process.execPath,['--input-type=module','-'],{input:source,encoding:'utf8',env,timeout:10000});
  assert.ifError(child.error);assert.equal(child.status,0,child.stderr+'\n'+source);
  return child.stdout.trim();
}
function reference(source:string){
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i3i-'));
  try{
    const input=join(dir,'reference.mts');writeFileSync(input,source);
    const child=spawnSync(process.execPath,[tsc,'--ignoreConfig','--strict','--target','es2022','--module','nodenext','--pretty','false',input],
      {cwd:dir,encoding:'utf8',env,timeout:25000});
    assert.ifError(child.error);assert.equal(child.status,0,child.stdout+child.stderr);
    return execute(readFileSync(join(dir,'reference.mjs'),'utf8'));
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it('I.3.I: modificadores, campos opcionales, firmas abstractas con AST y rangos propios',()=>{
  const text='// 😀\r\nexport abstract class Base<T> { protected readonly value:T; public abstract run<U>(v:U):T; abstract get result():T; abstract item:T; declare ghost:T; public optional?:T; static readonly count=1; }';
  const decl=parseTypeScriptSource(text,path).body[0];
  assert.ok(decl.kind==='ExportNamedDeclaration' && decl.declaration?.kind==='ClassDeclaration');
  const cls=decl.declaration;
  assert.equal(cls.abstract,true); assert.equal(cls.line,2);
  assert.match(text.slice(cls.start,cls.end),/^abstract class Base/);
  const [prop,method,get,item,ghost,optional,stat]=cls.body.body;
  assert.ok(prop.kind==='PropertyDefinition' && prop.modifiers?.join(',')==='protected,readonly');
  assert.ok(method.kind==='TsClassMethodSignature' && method.typeParameters?.params[0].id.name==='U');
  assert.equal(text.slice(method.start,method.end),'public abstract run<U>(v:U):T;');
  assert.deepEqual(method.modifiers,['public','abstract']);
  assert.ok(get.kind==='TsClassMethodSignature' && get.methodKind==='get');
  assert.ok(item.kind==='TsClassPropertySignature' && item.modifiers?.includes('abstract'));
  assert.ok(ghost.kind==='TsClassPropertySignature' && ghost.modifiers?.includes('declare'));
  assert.ok(optional.kind==='PropertyDefinition' && optional.optional);
  assert.ok(stat.kind==='PropertyDefinition' && stat.static && stat.modifiers?.includes('readonly'));
  const out=emitTypeScriptSource(text,path);
  assert.equal(out.code,'export class Base {\n  value;\n  optional;\n  static count = 1;\n}\n');
  const def=parseTypeScriptSource('export default abstract class { abstract x:number; }',path).body[0];
  assert.ok(def.kind==='ExportDefaultDeclaration' && def.declaration.kind==='ClassDeclaration' && def.declaration.abstract);
  assert.equal(emitTypeScriptSource('export default abstract class { abstract x:number; }',path).code,'export default class {}\n');
});

it('I.3.I: ambient variable, función y clase conservan firmas sin bindings runtime',()=>{
  const text='declare const external:number, flag:boolean; export declare function get<T>(v:T):T; export declare abstract class C<T> extends Base<T> implements Face<T> { protected readonly value:T; constructor(v:T); abstract run(v:T):T; static readonly count:number; }';
  const [vars,fn,cls]=parseTypeScriptSource(text,path).body;
  assert.ok(vars.kind==='TsAmbientVariableDeclaration' && vars.declarations.length===2);
  assert.equal(vars.declarationKind,'const');
  assert.ok(fn.kind==='TsAmbientFunctionDeclaration' && fn.exported && fn.typeParameters?.params[0].id.name==='T');
  assert.ok(cls.kind==='TsAmbientClassDeclaration' && cls.abstract && cls.exported);
  assert.equal(cls.extends?.name[0].name,'Base');
  assert.equal(cls.implements[0].name[0].name,'Face');
  assert.deepEqual(cls.body.body.map(m=>m.kind),['TsClassPropertySignature','TsClassMethodSignature','TsClassMethodSignature','TsClassPropertySignature']);
  assert.equal(emitTypeScriptSource(text,path).code,'');
  const mod=createCompatibleCompiler().compileSource(text+' export const result=42;',path);
  assert.deepEqual([...mod.exports.keys()],['result']);
  assert.throws(()=>parseTypeScriptSource('declare const n:number; export {n};',path),/Parser Error/);
});

it('I.3.I: comparación estricta TS con clase abstracta, declare, visibilidad, override y catch anotado',()=>{
  const src=`
    export {};
    declare const external:number;
    declare function double(v:number):number;
    declare class Shape { readonly value:number; }
    (globalThis as any).external=21;
    (globalThis as any).double=(v:number)=>v*2;
    abstract class Base {
      protected readonly input:number=external;
      abstract result():number;
      abstract get score():number;
      abstract item:number;
      declare absent:number;
      public maybe?:number;
      private hidden=2;
      protected get factor():number{return this.hidden;}
    }
    class Child extends Base {
      public override item=42;
      public override result():number{return this.input*this.factor;}
      override get score():number{return double(this.input);}
      static readonly answer=42;
    }
    const c=new Child();
    const s:Shape={value:42};
    let caught=0;
    try{throw 42;}catch(e:unknown){caught=e as number;}
    console.log(JSON.stringify([c.result(),c.score,c.item,Child.answer,s.value,caught,Object.hasOwn(c,"absent"),Object.hasOwn(c,"maybe")]));
  `;
  const expected=reference(src);
  assert.equal(expected,'[42,42,42,42,42,42,false,true]');
  const output=emitTypeScriptSource(src,path);
  assert.equal(execute(output.code),expected);
  assert.equal(emitEcmaSource(output.code,path).code,output.code);
  assert.deepEqual(output.map.sourcesContent,[src]);
  const copy=structuredClone(output.ast);
  assert.equal(emitEcmaProgram(output.ast,src,path).code,output.code);
  assert.deepEqual(output.ast,copy);
});

it('I.3.I: declaraciones borradas no activan directivas ni ejecutan claves de firma',()=>{
  const src='function f(x=42){declare const n:number; "use strict"; return x;} abstract class A { abstract [Symbol.iterator]():number; declare ["field"]:number; } console.log(f(),Reflect.ownKeys(A.prototype).length);';
  const out=emitTypeScriptSource(src,path);
  assert.equal(execute(out.code),'42 1');
  assert.match(out.code,/\("use strict"\)/);
  assert.doesNotMatch(out.code,/Symbol\.iterator|field/);
});

it('I.3.I: nombres contextuales de JS no se convierten en modificadores',()=>{
  const js='const declare=42,abstract=0; class C{public=1;readonly(){return declare;} abstract(){return abstract;} static static\nx=3; private=1; override(){return 2;}} console.log(new C().readonly());';
  assert.deepEqual(parseTypeScriptSource(js,path),parseEcmaSource(js,path));
  assert.equal(execute(emitTypeScriptSource(js,path).code),'42');
  const src='class C { public readonly value=42; override(){return this.value;} } console.log(new C().override());';
  assert.equal(execute(emitTypeScriptSource(src,path).code),'42');
});

it('I.3.I: errores localizados para firmas inválidas, modificadores incompatibles y modo JS estricto',()=>{
  for(const src of [
    'class C{abstract f():number;}','abstract class C{abstract static f():number;}',
    'abstract class C{abstract private f():number;}','abstract class C{abstract f():number{return 1;}}',
    'abstract class C{abstract x:number=1;}','class C{declare x:number=1;}',
    'class C{declare f():number;}','class C{readonly f(){}}','class C{public private x:number;}',
    'class C{public #x=1;}','class C{x?!:number;}','class C{declare [f()]:number;}',
    'declare const n=1;','declare function f():number{}','declare class C{ static {} }',
    'declare class C{x:number=1;}','declare class C{m(){}}','if(true) abstract class C{}',
  ])assert.throws(()=>parseTypeScriptSource(src,path),error=>{
    const d=toCompilerDiagnostic(error);
    return d.code==='PARSER_ERROR' && d.filePath===path && d.line!>=1 && d.column!>=1;
  },src);
  for(const src of ['abstract class C{}','class C{private x=1;}','declare const n:number;','try{}catch(e:unknown){}']){
    assert.throws(()=>parseEcmaSource(src,path),/Parser Error/);
    assert.throws(()=>createCompatibleCompiler().parseSource(src,resolve('virtual','strict.mjs')),/Parser Error/);
  }
  // La semántica TypeScript (p.ej. override sin base o catch distinto
  // de unknown/any) no se comprueba aún.
  assert.doesNotThrow(()=>parseTypeScriptSource('class C{override x=1;} try{}catch(e:number){}',path));
});

it('I.3.I: el grafo ESM no registra exports ambient ni carga sus referencias de tipo',()=>{
  const dep=resolve('virtual','dep.csc');
  const source='import {Base} from "./dep.csc"; class C extends Base { override run(){return 42;} } export const result=new C().run();';
  const dependency='export declare const external:import("./missing.csc").T; export abstract class Base { abstract run():number; }';
  const graph=createCompatibleCompiler().compileProject(path,new Map([[path,source],[dep,dependency]]));
  assert.equal(graph.modules.size,2);
  assert.deepEqual([...graph.modules.get(dep)!.exports.keys()],['Base']);
  assert.deepEqual(graph.resolveExport(dep,'external'),{kind:'missing'});
  assert.equal(graph.modules.get(dep)!.code,'export class Base {}\n');
  assert.throws(()=>createCompatibleCompiler().compileProject(path,new Map([[path,'import {external} from "./dep.csc";'],[dep,dependency]])),/ModuleLinker Error/);
});
