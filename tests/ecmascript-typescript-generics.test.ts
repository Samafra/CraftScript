import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, createContextualScanner, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic, type TsTypeAliasDeclaration } from '../src/index.js';

const path=resolve('virtual','generics.csc');
const tsc=resolve('node_modules/typescript/bin/tsc');
const env={...process.env, FORCE_COLOR:'0'};
function execute(source:string){
  const child=spawnSync(process.execPath,['--input-type=module','-'],{input:source,encoding:'utf8',env,timeout:10000});
  assert.ifError(child.error); assert.equal(child.status,0,child.stderr+'\n'+source);
  return child.stdout.trim();
}
function alias(source:string):TsTypeAliasDeclaration{
  const node=parseTypeScriptSource(source,path).body[0];
  assert.ok(node.kind==='TsTypeAliasDeclaration');
  return node;
}

it('I.3.E: AST de parámetros, restricciones, defaults, const, varianza y argumentos con rangos UTF-16',()=>{
  const text='// 😀\r\nexport type Row<in out T extends N.Box<string>, U=T, const V=readonly [number, boolean],>=N.Result<T,Box<U[]>,V>;';
  const decl=alias(text);
  const list=decl.typeParameters!;
  assert.equal(list.line,2);
  assert.equal(text.slice(list.start,list.end),'<in out T extends N.Box<string>, U=T, const V=readonly [number, boolean],>');
  assert.deepEqual(list.params.map(p=>p.id.name),['T','U','V']);
  assert.deepEqual(list.params.map(p=>p.modifiers),[['in','out'],[],['const']]);
  const constraint=list.params[0].constraint;
  assert.ok(constraint?.kind==='TsTypeReference');
  assert.deepEqual(constraint.name.map(n=>n.name),['N','Box']);
  assert.equal(constraint.typeArguments?.types[0].kind,'TsKeywordType');
  assert.equal(list.params[1].defaultType?.kind,'TsTypeReference');
  assert.equal(list.params[2].defaultType?.kind,'TsReadonlyType');
  assert.ok(decl.type.kind==='TsTypeReference');
  const args=decl.type.typeArguments!;
  assert.equal(text.slice(args.start,args.end),'<T,Box<U[]>,V>');
  const nested=args.types[1];
  assert.ok(nested.kind==='TsTypeReference' && nested.typeArguments?.types[0].kind==='TsArrayType');
  assert.equal(emitTypeScriptSource(text,path).code,'');
  assert.equal(alias('type A<out>=out;').typeParameters?.params[0].id.name,'out');
});

it('I.3.E: objetivos léxicos de apertura/cierre separan <<, >>>= y conservan checkpoint y offsets',()=>{
  const scanner=createContextualScanner('<<T> > >>=x',path);
  const mark=scanner.checkpoint();
  assert.equal(scanner.peek().raw,'<<');
  assert.equal(scanner.next('type-open').raw,'<');
  assert.equal(scanner.next('type-open').start,1);
  assert.equal(scanner.next().raw,'T');
  assert.equal(scanner.next('type-close').raw,'>');
  assert.equal(scanner.next('type-close').raw,'>');
  assert.equal(scanner.peek().raw,'>>=');
  assert.equal(scanner.next('type-close').raw,'>');
  assert.equal(scanner.next('type-close').raw,'>');
  assert.equal(scanner.next().raw,'=');
  scanner.restore(mark);
  assert.equal(scanner.next().raw,'<<');
  const nested=alias('type F=Array<<T>(x:T)=>Map<T,Array<T>>>;');
  assert.ok(nested.type.kind==='TsTypeReference');
  const fn=nested.type.typeArguments!.types[0];
  assert.ok(fn.kind==='TsFunctionType');
  assert.equal(fn.typeParameters?.params[0].id.name,'T');
  assert.equal(fn.returnType.kind,'TsTypeReference');
  assert.equal(alias('type A<T>=T;').typeParameters?.params.length,1);
});

it('I.3.E: clases, interfaces y firmas de llamada, construcción y método conservan parámetros y herencia',()=>{
  const source='interface Base<T>{ value:T } export interface API<T=number> extends Base<T> { <U>(x:U):U; new<U>(x:U):Base<U>; map<U>(x:U):T; } class C<T> extends Parent<T> implements Base<T> { value:T; constructor(x:T){super();this.value=x;} map<U>(x:U):U{return x;} }';
  const [base,api,cls]=parseTypeScriptSource(source,path).body;
  assert.ok(base.kind==='TsInterfaceDeclaration' && base.typeParameters?.params[0].id.name==='T');
  assert.ok(api.kind==='TsInterfaceDeclaration');
  assert.equal(api.extends[0].typeArguments?.types[0].kind,'TsTypeReference');
  for(const member of api.body.members){
    assert.ok(member.kind==='TsCallSignature'||member.kind==='TsConstructSignature'||member.kind==='TsMethodSignature');
    assert.equal(member.typeParameters?.params[0].id.name,'U');
  }
  assert.ok(cls.kind==='ClassDeclaration' && cls.superClass?.kind==='TsInstantiationExpression');
  assert.equal(cls.typeParameters?.params[0].id.name,'T');
  assert.equal(cls.implements?.[0].typeArguments?.types[0].kind,'TsTypeReference');
  const method=cls.body.body[2];
  assert.ok(method.kind==='MethodDefinition' && method.value.typeParameters?.params[0].id.name==='U');
  const constructor=alias('type Factory=abstract new<T>(value:T)=>Base<T>;').type;
  assert.ok(constructor.kind==='TsConstructorType' && constructor.abstract && constructor.typeParameters?.params.length===1);
  assert.match(emitTypeScriptSource(source,path).code,/class C extends Parent \{/);
});

it('I.3.E: expresiones, flechas async y no async, llamadas, new y etiquetas conservan listas de tipo',()=>{
  const source='function id<T>(v:T):T{return v;} const fn=function<T>(v:T):T{return v;}; const a=<T,>(v:T):T=>v; const b=async<T extends number>(v:T):Promise<T>=>v; const c=async<T>(42); const d=async<number>(42); const e=id<number>; const f=fn?.<number>(42); const g=new Box<number>(42); const h=tag<number>`x`;';
  const body=parseTypeScriptSource(source,path).body;
  const [func,...rest]=body;
  assert.ok(func.kind==='FunctionDeclaration' && func.typeParameters?.params[0].id.name==='T');
  const inits=rest.map(n=>{assert.ok(n.kind==='VariableDeclaration');return n.declarations[0].init!;});
  const [fn,a,b,c,d,e,f,g,h]=inits;
  assert.ok(fn.kind==='FunctionExpression' && fn.typeParameters?.params[0].id.name==='T');
  assert.ok(a.kind==='ArrowFunctionExpression' && a.typeParameters?.params[0].id.name==='T');
  assert.ok(b.kind==='ArrowFunctionExpression' && b.async && b.typeParameters?.params[0].constraint?.kind==='TsKeywordType');
  assert.ok(c.kind==='CallExpression' && c.typeArguments?.types[0].kind==='TsTypeReference');
  assert.ok(d.kind==='CallExpression' && d.typeArguments?.types[0].kind==='TsKeywordType');
  assert.ok(e.kind==='TsInstantiationExpression');
  assert.ok(f.kind==='ChainExpression' && f.expression.kind==='CallExpression' && f.expression.optional && f.expression.typeArguments?.types.length===1);
  assert.ok(g.kind==='NewExpression' && g.typeArguments?.types.length===1);
  assert.ok(h.kind==='TaggedTemplateExpression' && h.typeArguments?.types.length===1);
  const code=emitTypeScriptSource(source,path).code;
  assert.doesNotMatch(code,/<(?:T|number)/);
  assert.match(code,/id;/);
});

it('I.3.E: comparación con TypeScript estricto en genéricos de funciones, clases, callbacks y expresiones',()=>{
  const source=`
    interface Box<T> { value:T }
    type Callback<T,U=T>=(v:T)=>U;
    type Generic=<T>(v:T)=>T;
    type Factory={ new<T>(v:T):Box<T> };
    class Holder<T> implements Box<T> {
      value:T;
      constructor(value:T){this.value=value;}
      map<U>(f:Callback<T,U>):Holder<U>{return new Holder<U>(f(this.value));}
      static of<T>(x:T):Holder<T>{return new Holder<T>(x);}
    }
    class Special<T> extends Holder<T> {}
    function id<const T>(v:T):T{return v;}
    function get<T extends Box<number>>(x:T):number{return x.value;}
    const generic:Generic=<T,>(v:T):T=>v;
    const asyncGeneric=async<T,>(v:T):Promise<T>=>v;
    const factory:Factory=Holder;
    const fn=id<number>;
    const tag=<T,>(strings:TemplateStringsArray,value:T):T=>value;
    const tagged=tag<number>\`value=\${42}\`;
    const object={apply<T,U>(value:T,transform:Callback<T,U>):U{return transform(value);}};
    const maybe:Generic|undefined=generic;
    const row:Box<Box<number>>={value:{value:42}};
    const c=new Special<number>(21).map<number>(n=>n*2);
    console.log(JSON.stringify([
      id<number>(42),fn(42),generic<number>(42),await asyncGeneric<number>(42),
      new factory<number>(42).value,get(row.value),c.value,Holder.of<number>(42).value,
      tagged,object.apply<number,number>(21,n=>n*2),maybe?.<number>(42),
      id<<T>(v:T)=>T>(generic)(42)
    ]));
  `;
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i3e-'));
  try{
    const input=join(dir,'reference.mts');writeFileSync(input,source);
    const child=spawnSync(process.execPath,[tsc,'--ignoreConfig','--strict','--target','es2022','--module','nodenext','--pretty','false',input],
      {cwd:dir,encoding:'utf8',env,timeout:25000});
    assert.ifError(child.error);assert.equal(child.status,0,child.stdout+child.stderr);
    const expected=execute(readFileSync(join(dir,'reference.mjs'),'utf8'));
    const output=emitTypeScriptSource(source,path);
    assert.deepEqual(JSON.parse(expected),Array(12).fill(42));
    assert.equal(execute(output.code),expected);
    assert.equal(emitEcmaSource(output.code,path).code,output.code);
    assert.deepEqual(output.map.sourcesContent,[source]);
    const copy=structuredClone(output.ast);
    assert.equal(emitEcmaProgram(output.ast,source,path).code,output.code);
    assert.deepEqual(output.ast,copy);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('I.3.E: comparaciones, operadores de desplazamiento y async normal no se reinterpretan indebidamente',()=>{
  const source='let n=64; let t=2; n>>=t; n<<=1; const async=x=>x; const a=3<t>+1; const b=3<t>=2; const c=3<t>2; const d=n<<2; const e=n>>>1; console.log(JSON.stringify([a,b,c,d,e,async(42)]));';
  const js=parseEcmaSource(source,path);
  assert.deepEqual(parseTypeScriptSource(source,path),js);
  assert.equal(execute(emitTypeScriptSource(source,path).code),execute(source));
  const f='function id(x){return x;} const r=id<number>(42) >> 1; console.log(r);';
  assert.equal(execute(emitTypeScriptSource(f,path).code),'21');
  assert.equal(execute(emitTypeScriptSource('const async=x=>x; const r=async<number>(42) ? 42 : 0; console.log(r);',path).code),'42');
  assert.equal(execute(emitTypeScriptSource('const a=2,b=3; console.log(a < b > [0]);',path).code),'true');
  assert.equal(execute(emitTypeScriptSource('const a=21; console.log(a<T> << 1, a<T> <= 21, a<T> === 21);',path).code),'42 true true');
  assert.throws(()=>parseTypeScriptSource('const r=f<T>== x;',path),/Parser Error/);
});

it('I.3.E: el borrado de instanciaciones conserva receptores, cortocircuito, directivas y new sin argumentos',()=>{
  const source=`
    const object={v:42,go<T>():number{return this.v;}};
    const none=null;
    const f=object.go<number>;
    const out=object.go<number>();
    const optional=none?.go<number>();
    const thenOptional=none?.go<number>?.();
    const specialized=none?.go<number>;
    const grouped=(object.go<number>)();
    function boundary(x=42){ "use strict"<T>; return x; }
    class C<T>{ value=42; }
    const box=new C<number>;
    console.log(JSON.stringify([f===object.go,out,optional,thenOptional,specialized,grouped,boundary(),box.value]));
  `;
  const out=emitTypeScriptSource(source,path);
  assert.equal(execute(out.code),'[true,42,null,null,null,42,42,42]');
  assert.match(out.code,/\("use strict"\)/);
  assert.throws(()=>parseTypeScriptSource('delete f<T>;',path),/Parser Error/);
  const boundary='const o=null; try { const x=o?.m<T>\n[0]; console.log("incorrecto"); } catch { console.log("42"); }';
  assert.equal(execute(emitTypeScriptSource(boundary,path).code),'42');
  const indexed='const C={key:class { value=42; }}; const x=new C<T>\n["key"]; console.log(x.value);';
  assert.equal(execute(emitTypeScriptSource(indexed,path).code),'42');
});

it('I.3.E: tipos no crean exportaciones, MJS/ECMAScript estrictos y errores sintácticos localizados',()=>{
  const compiler=createCompatibleCompiler(),dep=resolve('virtual','dep.csc');
  const dependency='export interface Only<T>{value:T} export function id<T>(value:T):T{return value;}';
  const main='import {id} from "./dep.csc"; type Row<T>=T[]; export const result=id<number>(42);';
  const graph=compiler.compileProject(path,new Map([[path,main],[dep,dependency]]));
  assert.deepEqual([...graph.modules.get(dep)!.exports.keys()],['id']);
  assert.deepEqual(graph.resolveExport(dep,'Only'),{kind:'missing'});
  assert.throws(()=>compiler.parseSource(dependency,resolve('virtual','dep.mjs')),/Parser Error/);
  assert.throws(()=>parseEcmaSource('const f=<T>(x:T)=>x',path),/Parser Error/);
  for(const malformed of [
    'type A<>=number;','type A<T extends>=T;','type A<T=>=T;','type A=Box<>;',
    'type A=Box<number,,string>;','interface A<T extends>{}','class C<T {}',
    'class C{ constructor<T>(){} }','class C{ get x<T>(){return 1;} }',
    'const f=<T>(x:T);','const f=async<T>(x:T);','const f=async<T extends number>(x);',
    'const r=f?.<>();','const r=f?.<T>;', 'const r=f<T>.x;',
    'function f<T extends >(){}','function f<T,>(){} function f<T>(){}',
  ]){
    assert.throws(()=>parseTypeScriptSource(malformed,path),error=>{
      const d=toCompilerDiagnostic(error);
      return d.code==='PARSER_ERROR' && d.filePath===path && d.line!>=1 && d.column!>=1;
    },malformed);
  }
  // Restricciones y aridad son semánticas; no hay checker aún.
  assert.equal(emitTypeScriptSource('type A<T extends number>=T; const v:A<string>="x";',path).code,'const v = "x";\n');
});

it('I.3.E: profundidad controlada para referencias y parámetros anidados, no desbordamiento de pila',()=>{
  const sources=[
    'type A='+ 'Box<'.repeat(130)+'number'+'>'.repeat(130)+';',
    'interface X<T extends '+ 'Box<'.repeat(130)+'number'+'>'.repeat(130)+'> {}',
    'type A=<T extends '+ 'number'+'[]'.repeat(128)+'>()=>T;',
  ];
  for(const source of sources) assert.throws(()=>parseTypeScriptSource(source,path),error=>
    toCompilerDiagnostic(error).code==='PARSER_ERROR' && /Anidamiento excesivo/.test(String(error)),source);
  assert.doesNotThrow(()=>parseTypeScriptSource('type A='+ 'Box<'.repeat(32)+'number'+'>'.repeat(32)+';',path));
});
