import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic, type TsTypeAliasDeclaration } from '../src/index.js';

const path = resolve('virtual', 'signatures.csc');
const tsc = resolve('node_modules/typescript/bin/tsc');
const env = { ...process.env, FORCE_COLOR: '0' };
function execute(source: string) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: source, encoding: 'utf8', env, timeout: 10000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr + '\n' + source);
  return child.stdout.trim();
}
function alias(source: string): TsTypeAliasDeclaration {
  const first = parseTypeScriptSource(source, path).body[0];
  assert.ok(first.kind === 'TsTypeAliasDeclaration', source);
  return first;
}

it('I.3.C: AST de firma de función con this, opcional, rest, patrones y rangos UTF-16', () => {
  const source = '// 😀\r\nexport type F = (this: {base:number},\r\n  {x,y: z}: {x:number;y:number},\r\n  [a,,...b]?: number[], ...otros: number[]) => number | null;';
  const decl = alias(source);
  const fn = decl.type;
  assert.ok(fn.kind === 'TsFunctionType');
  assert.equal(decl.exported, true);
  assert.equal(fn.line, 2);
  assert.equal(source.slice(fn.start,fn.end),source.slice(source.indexOf('('),-1));
  assert.equal(fn.returnType.kind,'TsUnionType');
  const [receiver,object,array,rest] = fn.params;
  assert.ok(receiver.binding.kind === 'Identifier');
  assert.equal(receiver.binding.name,'this');
  assert.equal(receiver.receiver,true);
  assert.equal(receiver.typeAnnotation?.type.kind,'TsObjectType');
  assert.equal(source.slice(receiver.start,receiver.end),'this: {base:number}');
  assert.equal(source.slice(receiver.typeAnnotation!.start,receiver.typeAnnotation!.end),': {base:number}');
  assert.ok(object.binding.kind === 'ObjectPattern');
  assert.equal(object.binding.properties.length,2);
  const renamed=object.binding.properties[1];
  assert.ok(renamed.kind==='Property' && renamed.key.kind==='Identifier' && renamed.value.kind==='Identifier');
  assert.equal(renamed.key.name,'y');
  assert.equal(renamed.value.name,'z');
  assert.equal(renamed.shorthand,false);
  assert.equal(object.line,3);
  assert.equal(object.receiver,false);
  assert.ok(array.binding.kind === 'ArrayPattern');
  assert.equal(array.binding.elements[1],null);
  assert.equal(array.binding.elements[2]?.kind,'RestElement');
  assert.equal(array.optional,true);
  assert.equal(array.rest,false);
  assert.equal(array.typeAnnotation?.type.kind,'TsArrayType');
  assert.equal(rest.rest,true);
  assert.equal(rest.optional,false);
  assert.equal(rest.typeAnnotation?.type.kind,'TsArrayType');
  assert.equal(source.slice(rest.start,rest.end),'...otros: number[]');
  assert.equal(emitTypeScriptSource(source,path).code,'');
});

it('I.3.C: precedencia de funciones/constructores, retornos compuestos y agrupaciones de tipos', () => {
  const f=alias('type F=(x:number)=>string | number & T;').type;
  assert.ok(f.kind==='TsFunctionType' && f.returnType.kind==='TsUnionType');
  assert.equal(f.returnType.types[1].kind,'TsIntersectionType');
  const chain=alias('type F=()=>()=>number;').type;
  assert.ok(chain.kind==='TsFunctionType' && chain.returnType.kind==='TsFunctionType');
  const array=alias('type F=readonly ((n:number)=>number)[];').type;
  assert.ok(array.kind==='TsReadonlyType' && array.type.kind==='TsArrayType');
  assert.ok(array.type.elementType.kind==='TsParenthesizedType' && array.type.elementType.type.kind==='TsFunctionType');
  const union=alias('type F=| null | ((x:number)=>string);').type;
  assert.ok(union.kind==='TsUnionType' && union.types[1].kind==='TsParenthesizedType');
  assert.equal(union.types[1].type.kind,'TsFunctionType');
  const intersection=alias('type F=((n:number)=>number) & ((s:string)=>string);').type;
  assert.ok(intersection.kind==='TsIntersectionType');
  assert.deepEqual(intersection.types.map(t=>t.kind),['TsParenthesizedType','TsParenthesizedType']);
  const grouped=alias('type F=({x:number});').type;
  assert.ok(grouped.kind==='TsParenthesizedType' && grouped.type.kind==='TsObjectType');
  const tuple=alias('type F=([number,string]);').type;
  assert.ok(tuple.kind==='TsParenthesizedType' && tuple.type.kind==='TsTupleType');
  const bare=alias('type F=(Name);').type;
  assert.ok(bare.kind==='TsParenthesizedType' && bare.type.kind==='TsTypeReference');
  const implicit=alias('type F=(Name)=>number;').type;
  assert.ok(implicit.kind==='TsFunctionType');
  assert.equal(implicit.params[0].typeAnnotation,null);
  const constructor=alias('type F=new(x:number)=>{x:number};').type;
  assert.ok(constructor.kind==='TsConstructorType');
  assert.equal(constructor.abstract,false);
  assert.equal(constructor.returnType.kind,'TsObjectType');
  const abstract=alias('type F=abstract new(x:number)=>{x:number};').type;
  assert.ok(abstract.kind==='TsConstructorType' && abstract.abstract);
  // Salto de línea válido en un tipo flecha, no confundirlo con las
  // restricciones de salto de línea de una flecha de ejecución.
  assert.equal(alias('type F=(x:number)\n=>number;').type.kind,'TsFunctionType');
});

it('I.3.C: firmas de llamada sobrecargadas, métodos, constructores y propiedades de función se distinguen', () => {
  const source='type O = { (n:number):number; (s:string):string; new(n:number):{n:number}; f?(n:number):number; "do"(n:number):void; 42():void; readonly():number; new: number; readonly cb: (x:number)=>number; implicit(x); };';
  const decl=alias(source);
  assert.ok(decl.type.kind==='TsObjectType');
  const [call1,call2,construct,method,quoted,numeric,readonlyName,newValue,cb,implicit]=decl.type.members;
  assert.equal(call1.kind,'TsCallSignature');
  assert.equal(call2.kind,'TsCallSignature');
  assert.ok(construct.kind==='TsConstructSignature' && construct.returnType?.kind==='TsObjectType');
  assert.ok(method.kind==='TsMethodSignature' && method.key.kind==='Identifier');
  assert.equal(method.key.name,'f');
  assert.equal(method.optional,true);
  assert.equal(source.slice(method.start,method.end),'f?(n:number):number');
  assert.ok(quoted.kind==='TsMethodSignature' && quoted.key.kind==='Literal' && quoted.key.value==='do');
  assert.ok(numeric.kind==='TsMethodSignature' && numeric.key.kind==='Literal' && numeric.key.value===42);
  assert.ok(readonlyName.kind==='TsMethodSignature' && readonlyName.key.kind==='Identifier' && readonlyName.key.name==='readonly');
  assert.ok(newValue.kind==='TsPropertySignature' && newValue.key.kind==='Identifier' && newValue.key.name==='new');
  assert.ok(cb.kind==='TsPropertySignature' && cb.type.kind==='TsFunctionType' && cb.readonly);
  assert.ok(implicit.kind==='TsMethodSignature' && implicit.returnType===null && implicit.params[0].typeAnnotation===null);
  assert.equal(emitTypeScriptSource(source,path).code,'');
});

it('I.3.C: ejecución diferencial con TypeScript 7.0.2 estricto para callbacks, firmas y constructores', () => {
  const source = `
    export type Callback = (n:number, extra?:number, ...others:number[])=>number;
    type Callable = { (n:number):number; (s:string):number; };
    type API = { run(n:number, cb:Callback):number; optional?(n:number):number; readonly cb:Callback; };
    type Receiver = (this: {base:number}, n:number)=>number;
    type Pattern = ({value}:{value:number}, [other]:[number])=>number;
    type Curry = (n:number)=>(m:number)=>number;
    const curry: Curry = (n:number):(m:number)=>number => m=>n+m;
    let calls=0;
    const sum:Callback=(n,extra,...others)=>{calls++;return n+(extra??0)+others.reduce((a,b)=>a+b,0);};
    function apply(n:number, cb:(n:number)=>number=(v:number)=>v*2):number{return cb(n);}
    function maybe(n:number,cb?:(n:number)=>number):number{return cb?.(n)??n;}
    const callable:Callable=(x:number|string):number=>typeof x==="number"?x:x.length;
    const api:API={run(n,cb){return cb(n,1,1);},optional(n){return n*2;},cb:sum};
    const receiver:Receiver=function(n:number):number{return this.base+n;};
    const pattern:Pattern=({value},[other])=>value+other;
    class Box {
      value:number;
      constructor(value:number){this.value=value;}
      make():(n:number)=>number{return n=>this.value+n;}
    }
    type Factory=new(n:number)=>Box;
    type AbstractFactory=abstract new(n:number)=>Box;
    type Constructible={new(n:number):Box};
    const Factory:Factory=Box;
    const Constructor:Constructible=Box;
    const abstractFactory:AbstractFactory=Box;
    const callbacks: readonly ((n:number)=>number)[]=[n=>n*2];
    export const answer:number=apply(21);
    console.log(JSON.stringify([
      answer, apply(21,n=>n*2), maybe(21,n=>n*2), maybe(42),
      curry(20)(22), api.run(40,api.cb), api.optional?.(21),
      receiver.call({base:20},22),pattern({value:20},[22]),callable(42),callable("42"),
      new Factory(42).value,new Constructor(20).make()(22),abstractFactory===Box,
      callbacks[0](21),calls, sum.length
    ]));
  `;
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i3c-'));
  try {
    const input=join(dir,'reference.mts');
    writeFileSync(input,source);
    const child=spawnSync(process.execPath,[tsc,'--ignoreConfig','--strict',
      '--target','es2022','--module','nodenext','--pretty','false',input],
    {cwd:dir,encoding:'utf8',env,timeout:25000});
    assert.ifError(child.error);
    assert.equal(child.status,0,child.stdout+child.stderr);
    const expected=execute(readFileSync(join(dir,'reference.mjs'),'utf8'));
    const emitted=emitTypeScriptSource(source,path);
    assert.equal(execute(emitted.code),expected);
    assert.equal(emitEcmaSource(emitted.code,path).code,emitted.code);
    assert.deepEqual(emitted.map.sourcesContent,[source]);
    assert.doesNotMatch(emitted.code,/export type|type Callback\s*=/);
    const copy=structuredClone(emitted.ast);
    assert.equal(emitEcmaProgram(emitted.ast,source,path).code,emitted.code);
    assert.deepEqual(emitted.ast,copy);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it('I.3.C: distinguir agrupación, tipos de retorno de flecha, ternarios, llamadas y JS contextual', () => {
  const sources=[
    'const f=()=>()=>42;',
    'const f=(n)=>n*2; const r=f(21);',
    'const x=true ? (a) : y=>y;',
    'const x=true ? async(a) : y=>y;',
    'const f=({x},[y])=>x+y;',
    'const f=({x:1}); const x=[1,2];',
    'const o={new(n){return n}, readonly(){return 42}};',
    'const f=async(x?1:2);',
    'const f=(x=()=>42)=>x();',
  ];
  for (const source of sources) {
    assert.deepEqual(parseTypeScriptSource(source,path),parseEcmaSource(source,path),source);
    assert.equal(emitTypeScriptSource(source,path).code,emitEcmaSource(source,path).code,source);
  }
  assert.equal(execute(emitTypeScriptSource('const f=(x:number): (y:number)=>number => y=>x+y; console.log(f(20)(22));',path).code),'42');
  assert.equal(execute(emitTypeScriptSource('const f = (): (number | string)=>42; console.log(f());',path).code),'42');
  assert.equal(execute(emitTypeScriptSource('const f = (): (()=>number)=>()=>42; console.log(f()());',path).code),'42');
  assert.equal(execute(emitTypeScriptSource('const f=([x]:[number],cb:(n:number)=>number):number=>cb(x); console.log(f([21],n=>n*2));',path).code),'42');
});

it('I.3.C: errores localizados de firmas y exclusión explícita de defaults, firmas incompletas y expresiones', () => {
  const rejected=[
    'type F=(n:number) number;', 'type F=()=>;', 'type F=(n:)=>number;',
    'type F=(n:number,m:string=>number;', 'type F=(n:number=1)=>number;',
    'type F=(n=1)=>number;', 'type F=(...n?:number[])=>number;',
    'type F=(...n:number[], m:number)=>number;', 'type F=(...n:number[],)=>number;',
    'type F=(n?:number,m:number)=>number;', 'type F=(n:number,n:string)=>void;',
    'type F=(this?:number)=>void;', 'type F=(this)=>void;',
    'type F=(n:number,this:{})=>void;', 'type F=new(this:{})=>{};',
    'type F=({x=1}:{x:number})=>void;', 'type F=({[foo()]:x}:{x:number})=>void;',
    'type F=([x=1]:number[])=>void;', 'type F=({x},x:number)=>void;',
    'type F=number | (n:number)=>number;', 'type F=number & ()=>number;',
    'type F=| ()=>number;', 'type F=number | new()=>number;',
    'type F=readonly ()=>number;', 'type F=new(n:number):number;',
    'type F={ readonly f(n:number):number };','type F={ f(n:number): };',
    'type F={ (n:number):number f(n:number):number };',
    'type F={ new(n:number) => number };','type F={ f(n:number=1):number };',
    'type F=<T>(n:T)=>;', 'type F={f<>(n:T):T};','type F={ <T>(n:T): };',
    'type F={ get n():number };','interface A<T, U extends>{ f():T }',
    'function f(this:{x:number}){}',
    'const f=(x:number): (y:number)=>number;',
  ];
  for(const source of rejected){
    assert.throws(()=>parseTypeScriptSource(source,path),error=>{
      const d=toCompilerDiagnostic(error);
      return d.code==='PARSER_ERROR' && d.filePath===path && d.line!>=1 && d.column!>=1;
    },source);
  }
});

it('I.3.C: profundidad de firmas, tipos de parámetros y patrones produce un diagnóstico controlado', () => {
  const patterned='['.repeat(130)+'x'+']'.repeat(130);
  const nestedParams='(cb:'.repeat(129)+'number'+')=>number'.repeat(129);
  for(const type of [
    '()=>'.repeat(130)+'number',
    nestedParams,
    '('+patterned+':number[])=>void',
    '{f():'.repeat(129)+'number'+'}'.repeat(129),
    '('.repeat(70)+'()=>'.repeat(70)+'number'+')'.repeat(70),
  ]) {
    assert.throws(()=>parseTypeScriptSource('type Deep = '+type+';',path),error=>{
      const d=toCompilerDiagnostic(error);
      return d.code==='PARSER_ERROR' && d.filePath===path && /Anidamiento excesivo/.test(d.message);
    });
  }
});

it('I.3.C: las firmas se borran, el linker conserva solo valores y MJS permanece estricto', () => {
  const compiler=createCompatibleCompiler(), dep=resolve('virtual','dep.csc'), mjs=resolve('virtual','dep.mjs');
  const source='import {apply} from "./dep.csc"; type F=(n:number)=>number; export const result:number=apply(21,(n:number):number=>n*2);';
  const dependency='export type F=(n:number)=>number; export function apply(n:number,cb:F):number{return cb(n);}';
  const project=compiler.compileProject(path,new Map([[path,source],[dep,dependency]]));
  assert.deepEqual([...project.modules.get(dep)!.exports.keys()],['apply']);
  assert.deepEqual(project.resolveExport(dep,'F'),{kind:'missing'});
  assert.match(project.modules.get(dep)!.code,/export function apply\(n, cb\)/);
  assert.doesNotMatch(project.modules.get(dep)!.code,/type F|:number/);
  assert.deepEqual(project.modules.get(dep)!.map.sourcesContent,[dependency]);
  assert.throws(()=>compiler.checkProject(path,new Map([[path,'import {F} from "./dep.csc";'],[dep,dependency]])),
    error=>toCompilerDiagnostic(error).code==='MODULE_LINK_ERROR');
  assert.throws(()=>compiler.parseSource(dependency,mjs),/Parser Error/);
  assert.throws(()=>parseEcmaSource(dependency,path),/Parser Error/);
  // Compatibilidad de tipos, inferencia y validez de invocaciones quedan
  // para el checker. No se inventan diagnósticos semánticos.
  assert.equal(compiler.compileSource('type F=(n:number)=>number; const f:F="texto";',path).code,'const f = "texto";\n');
});
