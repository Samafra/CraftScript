import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic } from '../src/index.js';

const path=resolve('virtual','enums.csc');
function execute(source:string):string {
  const child=spawnSync(process.execPath,['--input-type=module','-'],{input:source,encoding:'utf8',timeout:10000,env:{...process.env,FORCE_COLOR:'0'}});
  assert.ifError(child.error);assert.equal(child.status,0,child.stderr+'\n'+source);
  return child.stdout.trim();
}
function reference(source:string):string {
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i3k-'));
  try{
    const input=join(dir,'reference.mts');writeFileSync(input,source);
    const child=spawnSync(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--ignoreConfig','--strict',
      '--target','es2022','--module','nodenext','--pretty','false',input],
      {cwd:dir,encoding:'utf8',timeout:25000,env:{...process.env,FORCE_COLOR:'0'}});
    assert.ifError(child.error);assert.equal(child.status,0,child.stdout+child.stderr);
    return execute(readFileSync(join(dir,'reference.mjs'),'utf8'));
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it('I.3.K: AST de enum conserva inicializadores, claves y rangos sin modificar la fuente',()=>{
  const text='// 😀\r\nexport enum E { A, B=1+2, "c-d"="ok", ["class"]=5, } declare enum Ambient { A, B=7 }';
  const [decl,ambient]=parseTypeScriptSource(text,path).body;
  assert.ok(decl.kind==='TsEnumDeclaration' && decl.exported && !decl.ambient);
  assert.equal(decl.line,2);assert.equal(text.slice(decl.start,decl.end),'export enum E { A, B=1+2, "c-d"="ok", ["class"]=5, }');
  assert.equal(decl.members[0].initializer,null);
  assert.equal(decl.members[1].initializer?.kind,'BinaryExpression');
  assert.equal(text.slice(decl.members[1].start,decl.members[1].end),'B=1+2');
  assert.ok(decl.members[2].key.kind==='Literal'&&decl.members[2].key.value==='c-d');
  assert.equal(decl.members[3].computed,true);
  assert.ok(ambient.kind==='TsEnumDeclaration'&&ambient.ambient);
  const out=emitTypeScriptSource(text,path);
  assert.match(out.code,/export var E;/);assert.match(out.code,/E\[E\["B"\] = 3\] = "B";/);
  assert.match(out.code,/E\["c-d"\] = "ok";/);
  assert.doesNotMatch(out.code,/Ambient/);assert.deepEqual(out.map.sourcesContent,[text]);
  const copy=structuredClone(out.ast);
  assert.equal(emitEcmaProgram(copy,text,path).code,out.code);
  assert.deepEqual(out.ast,copy);
});

it('I.3.K: comparación TS de enumeraciones numéricas, cadenas, mixtas y referencias constantes',()=>{
  const src=`
    const n=2;const label="tag";
    enum N { A, B=3, C, D=(B+1)*n, E=N.D<<1, F=2**3, G=~F, H=-2, I, J=3/2, K, L=0/0, M=1/0, O=-0 }
    enum S { A=label, B=A+"!", C="n="+n, ["with space"]="same" }
    enum Mixed { A=S.A, B=N.C, C, D=Mixed["C"]+1, default="end", E=7, F }
    enum Empty {}
    console.log(JSON.stringify([N,S,Mixed,Empty,Object.keys(N),String(N.L),String(N.M),Object.is(N.O,-0)]));
  `;
  const out=emitTypeScriptSource(src,path);
  assert.equal(execute(out.code),reference(src));
  assert.equal(emitEcmaSource(out.code,path).code,out.code);
  assert.ok(out.map.mappings.length>0);
  const templ='enum E { A="a", B=`x${A}${2}` } console.log(E.B);';
  assert.equal(execute(emitTypeScriptSource(templ,path).code),reference(templ));
});

it('I.3.K: comparación TS de cálculos, referencias de miembros y orden de efectos',()=>{
  const src=`
    const log:string[]=[];
    function calc(n:number){log.push("calc:"+n);return n*2;}
    const holder={ value:21, read(n:number){log.push("read:"+this.value);return this.value+n;} };
    enum E { A=calc(2), B=calc(A), C=holder.read(B), D=E.C+1, "read"=7, Key=+holder.value+0, Last=calc(read) }
    enum F { A=E.B, B=F.A*2 }
    const typed:number=21;
    let count:number=3;count++;
    const conditional=typed>0?5:6;
    enum G { A=typed, B=count, C=Math.PI, D=Number.MAX_SAFE_INTEGER, E=conditional }
    console.log(JSON.stringify([E,F,G,log,Object.keys(E)]));
  `;
  const out=emitTypeScriptSource(src,path);
  assert.equal(execute(out.code),reference(src));
  assert.match(out.code,/calc\(E\["A"\]\)/);
  assert.match(out.code,/holder\.read\(E\["B"\]\)/);
  assert.match(out.code,/G\[G\["A"\] = typed\]/);
});

it('I.3.K: comparación TS de fusiones, ámbitos y nombres especiales sin mutar el AST',()=>{
  const src=`
    export enum E { A }
    export enum E { B=2, C=B+1 }
    enum X { "__proto__"=1, "constructor"=2, ["a b"]=3 }
    function f(){enum E{A=10};enum E{B=11};return E;}
    let blockResult=0;
    {enum E { A=21,B };blockResult=E.B;}
    console.log(JSON.stringify([E,f(),blockResult,X,Object.keys(X),Object.getPrototypeOf(X)===Object.prototype]));
  `;
  const out=emitTypeScriptSource(src,path);
  assert.equal(execute(out.code),reference(src));
  assert.equal((out.code.match(/export var E;/g)??[]).length,1);
  assert.match(out.code,/let E;/);
  assert.deepEqual([...createCompatibleCompiler().compileSource(src,path).exports.keys()],['E']);
});

it('I.3.K: enum ambient se borra y no activa directivas',()=>{
  const src='declare enum External { A, B=7, C="x" } export declare enum Gone { A=1 } function f(x=42){declare enum D{A} "use strict"; return x;} export const result=f(); console.log(result);';
  const out=emitTypeScriptSource(src,path);
  assert.equal(execute(out.code),'42');
  assert.match(out.code,/\("use strict"\)/);
  assert.doesNotMatch(out.code,/External|Gone|enum D/);
  assert.deepEqual([...createCompatibleCompiler().compileSource(src,path).exports.keys()],['result']);
});

it('I.3.K: diagnóstico localizado, const enum sin inlining y aislamiento ECMAScript',()=>{
  for(const src of [
    'const enum E{A}', 'export const enum E{A}', 'declare const enum E{A}',
    'enum E{A=1,A=2}', 'enum E{A="x",B}', 'enum E{A=f(),B}', 'const typed:number=1;enum E{A=typed,B}', 'const Math={PI:"x"};enum E{A=Math.PI}', 'enum E{A=B,B=2}',
    'enum E{A=E.B,B=2}', 'enum E{A=A}', 'enum E{A=missing}',
    'enum E{A=Imported.Value}', 'enum E{A=await f()}',
    'enum E{1=1}', 'enum E{"1"=1}', 'enum E{[someKey]=1}', 'enum E{A=1 B=2}',
    'enum E{A};enum E{B}', 'enum E{A=1};enum E{A=2}', 'export enum E{A};enum E{B=2}',
    'declare enum E{A=f()}', 'enum E{A=true}', 'const E=1;enum E{A}', 'if(true) enum E{A}',
  ]) assert.throws(()=>parseTypeScriptSource(src,path),error=>{
    const d=toCompilerDiagnostic(error);
    return d.code==='PARSER_ERROR'&&d.filePath===path&&d.line!>=1&&d.column!>=1;
  },src);
  for(const src of ['enum E{A}','export enum E{A}','const enum E{A}','declare enum E{A}']){
    assert.throws(()=>parseEcmaSource(src,path),/Parser Error/);
    assert.throws(()=>createCompatibleCompiler().parseSource(src,resolve('virtual','strict.mjs')),/Parser Error/);
  }
  const js='const x={enum:42}; console.log(x.enum);';
  assert.deepEqual(parseTypeScriptSource(js,path),parseEcmaSource(js,path));
});

it('I.3.K: grafo ESM registra enum reales y fusiones, no ambient ni exportaciones de tipo',()=>{
  const dep=resolve('virtual','dep.csc');
  const source='import {E} from "./dep.csc"; import type {Invisible} from "./missing.csc"; export const result=E.B;';
  const dependency='export enum E{A=21} export enum E{B=A*2} export declare enum Gone{A=1}';
  const compiler=createCompatibleCompiler();
  const graph=compiler.compileProject(path,new Map([[path,source],[dep,dependency]]));
  assert.equal(graph.modules.size,2);
  assert.deepEqual([...graph.modules.get(dep)!.exports.keys()],['E']);
  assert.doesNotMatch(graph.modules.get(dep)!.code,/Gone/);
  assert.throws(()=>compiler.compileProject(path,new Map([[path,'import {Gone} from "./dep.csc";'],[dep,dependency]])),/ModuleLinker Error/);
});
