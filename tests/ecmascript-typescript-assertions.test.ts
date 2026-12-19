import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic, type EcmaExpression } from '../src/index.js';

const path=resolve('virtual','assertions.csc');
const tsc=resolve('node_modules/typescript/bin/tsc');
const env={...process.env, FORCE_COLOR:'0'};
function expression(source:string):EcmaExpression{
  const stmt=parseTypeScriptSource('const result='+source+';',path).body[0];
  assert.ok(stmt.kind==='VariableDeclaration');
  return stmt.declarations[0].init!;
}
function execute(source:string){
  const child=spawnSync(process.execPath,['--input-type=module','-'],{input:source,encoding:'utf8',env,timeout:10000});
  assert.ifError(child.error); assert.equal(child.status,0,child.stderr+'\n'+source);
  return child.stdout.trim();
}
function reference(source:string,strict=true){
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i3g-'));
  try{
    // .ts sin JSX: TypeScript admite aquí aserciones angulares.
    const input=join(dir,'reference.ts');writeFileSync(input,source);
    const child=spawnSync(process.execPath,[tsc,'--ignoreConfig',strict?'--strict':'--noCheck',
      '--target','es2022','--module','esnext','--pretty','false',input],
      {cwd:dir,encoding:'utf8',env,timeout:25000});
    assert.ifError(child.error);assert.equal(child.status,0,child.stdout+child.stderr);
    return execute(readFileSync(join(dir,'reference.js'),'utf8'));
  }finally{rmSync(dir,{recursive:true,force:true});}
}

it('I.3.G: as, satisfies, const, angular y no-null tienen nodos y rangos propios',()=>{
  const text='// 😀\r\nconst result=(<number>v!) as number satisfies number;';
  const stmt=parseTypeScriptSource(text,path).body[0];
  assert.ok(stmt.kind==='VariableDeclaration');
  const top=stmt.declarations[0].init!;
  assert.ok(top.kind==='TsSatisfiesExpression' && top.expression.kind==='TsAsExpression');
  assert.equal(top.line,2);
  assert.equal(text.slice(top.start,top.end),'(<number>v!) as number satisfies number');
  const inner=top.expression.expression;
  assert.ok(inner.kind==='ParenthesizedExpression' && inner.expression.kind==='TsTypeAssertion');
  assert.ok(inner.expression.expression.kind==='TsNonNullExpression');
  assert.equal(text.slice(inner.expression.expression.start,inner.expression.expression.end),'v!');
  const constant=expression('[1,2] as const');
  assert.ok(constant.kind==='TsAsExpression' && constant.type.kind==='TsConstType');
  const angular=expression('<const>[1,2]');
  assert.ok(angular.kind==='TsTypeAssertion' && angular.type.kind==='TsConstType');
  assert.equal(expression('f()!!').kind,'TsNonNullExpression');
});

it('I.3.G: precedencia relacional y contextual de as/satisfies, aserción angular frente a flecha genérica',()=>{
  const expr=expression('1+2 as number == 3');
  assert.ok(expr.kind==='BinaryExpression' && expr.operator==='==' && expr.left.kind==='TsAsExpression');
  assert.equal(expr.left.expression.kind,'BinaryExpression');
  const exponent=expression('2 ** <number>3');
  assert.ok(exponent.kind==='BinaryExpression' && exponent.right.kind==='TsTypeAssertion');
  const applied=expression('<T>(fn()).value');
  assert.ok(applied.kind==='TsTypeAssertion' && applied.expression.kind==='MemberExpression');
  const generic=expression('<T>(x)=>x');
  assert.ok(generic.kind==='ArrowFunctionExpression' && generic.typeParameters?.params[0].id.name==='T');
  assert.equal(expression('<T,>(x:T):T=>x').kind,'ArrowFunctionExpression');
  assert.equal(expression('<Box<number>>(v)').kind,'TsTypeAssertion');
  assert.equal(expression('f<T> as F').kind,'TsAsExpression');
  assert.equal(expression('(f<T>)!()').kind,'CallExpression');
  assert.equal(expression('true ? <T>(a) : b').kind,'ConditionalExpression');
  assert.equal(expression('<<T>(v:T)=>T>(f)').kind,'TsTypeAssertion');
});

it('I.3.G: predicados is y asserts en funciones, firmas, métodos, this y flechas',()=>{
  const src='function isN(v:unknown):v is number{return typeof v==="number";} function ensure(v:unknown):asserts v is number{} const f=(v:unknown):asserts v=>{}; type Check=(v:unknown)=>v is number; interface API{ (v:unknown):asserts v; test():this is API; check():asserts this is API; }';
  const [check,ensure,arrow,alias,contract]=parseTypeScriptSource(src,path).body;
  assert.ok(check.kind==='FunctionDeclaration' && check.returnType?.type.kind==='TsTypePredicate');
  const predicate=check.returnType.type;
  assert.equal(predicate.asserts,false);
  assert.ok(predicate.parameter.kind==='Identifier' && predicate.parameter.name==='v');
  assert.equal(predicate.type?.kind,'TsKeywordType');
  assert.ok(ensure.kind==='FunctionDeclaration' && ensure.returnType?.type.kind==='TsTypePredicate' && ensure.returnType.type.asserts);
  assert.ok(arrow.kind==='VariableDeclaration');
  const f=arrow.declarations[0].init!;
  assert.ok(f.kind==='ArrowFunctionExpression' && f.returnType?.type.kind==='TsTypePredicate');
  assert.equal(f.returnType.type.type,null);
  assert.ok(alias.kind==='TsTypeAliasDeclaration' && alias.type.kind==='TsFunctionType');
  assert.equal(alias.type.returnType.kind,'TsTypePredicate');
  assert.ok(contract.kind==='TsInterfaceDeclaration');
  for(const entry of contract.body.members){
    assert.ok((entry.kind==='TsCallSignature'||entry.kind==='TsMethodSignature') && entry.returnType?.kind==='TsTypePredicate');
    if(entry.kind==='TsMethodSignature') assert.equal(entry.returnType.parameter.kind,'TsThisType');
  }
  assert.doesNotMatch(emitTypeScriptSource(src,path).code,/asserts | is number|:unknown/);
  const contextual=parseTypeScriptSource('type asserts=number; function f():asserts{return 42;}',path).body[1];
  assert.ok(contextual.kind==='FunctionDeclaration' && contextual.returnType?.type.kind==='TsTypeReference');
});

it('I.3.G: asignación definida en variables y campos se conserva como metadato',()=>{
  const src='let n!: number; class Box { value!: number; } const b=new Box(); n=21; b.value=n*2; console.log(b.value);';
  const [v,c]=parseTypeScriptSource(src,path).body;
  assert.ok(v.kind==='VariableDeclaration' && v.declarations[0].definite);
  assert.ok(c.kind==='ClassDeclaration' && c.body.body[0].kind==='PropertyDefinition' && c.body.body[0].definite);
  const output=emitTypeScriptSource(src,path);
  assert.equal(execute(output.code),'42');
  assert.equal(execute(output.code),reference(src));
});

it('I.3.G: ejecución diferencial estricta de aserciones, predicados, satisfies y genéricos',()=>{
  const source=`
    export {};
    interface Row { value:number }
    function isRow(v:unknown):v is Row {
      return typeof v==="object" && v!==null && "value" in v;
    }
    function ensure(v:unknown):asserts v is Row { if(!isRow(v)) throw Error("not row"); }
    const a:unknown={value:21};
    ensure(a);
    const r={value:a.value*2} satisfies Row;
    const c=[42] as const;
    const d=<const>[42];
    const g=<T>(v:T):T=>v;
    const check=(v:unknown):v is number=>typeof v==="number";
    function ensureTruthy(v:unknown):asserts v { if(!v) throw Error("false"); }
    let n:number|undefined=42;
    ensureTruthy(n);
    const o={value:42,go(){return this.value;}};
    const wrapped=(o.go as ()=>number)();
    const j=(<number>(40+2));
    const o2:Row|undefined=r;
    console.log(JSON.stringify([r.value,c[0],d[0],g<number>(42),check(n)?n:0,n!,wrapped,j,o2!.value]));
  `;
  const expected=reference(source);
  const output=emitTypeScriptSource(source,path);
  assert.deepEqual(JSON.parse(expected),Array(9).fill(42));
  assert.equal(execute(output.code),expected);
  assert.equal(emitEcmaSource(output.code,path).code,output.code);
  assert.deepEqual(output.map.sourcesContent,[source]);
  const copy=structuredClone(output.ast);
  assert.equal(emitEcmaProgram(output.ast,source,path).code,output.code);
  assert.deepEqual(output.ast,copy);
});

it('I.3.G: no-null conserva cadenas opcionales, receptores, evaluación única, etiquetas y new',()=>{
  const src=`
    let reads=0;
    const none=null;
    const a={get x(){reads++;return {v:42};}, go(){return this.x.v;}, tag(){return this.x.v;}};
    const one=none?.x!.v;
    const two=none?.go!();
    let boundary=false;
    try{(none?.x)!.v;}catch{boundary=true;}
    const v=a.x!.v;
    const m=a.go!();
    const tag=a?.tag!\`x\`;
    const genericTag=a?.tag!<number>\`y\`;
    class C<T>{v=42}
    const created=new C!<number>();
    console.log(JSON.stringify([one,two,boundary,v,m,tag,genericTag,created.v,reads]));
  `;
  const out=emitTypeScriptSource(src,path);
  assert.equal(execute(out.code),'[null,null,true,42,42,42,42,42,4]');
  assert.equal(execute(out.code),reference(src,false));
  const chain=expression('o?.x!');
  assert.ok(chain.kind==='ChainExpression' && chain.expression.kind==='TsNonNullExpression');
  assert.equal(execute(emitTypeScriptSource('console.log(1!.toString());',path).code),'1');
});

it('I.3.G: borrado conserva referencias de asignación, delete, directivas y eval directo',()=>{
  const src=`
    let n=1;
    const o={v:2};
    n!++; (n as number)++; (<number>n)++;
    (o.v satisfies number)=38;
    [n!]=[4];
    const key="x";
    const values={x:1};
    const removed=delete (values[key] as number);
    function f(x=42){ void 0; "use strict" as string; return x; }
    function g(){ const local=42; return eval!("local"); }
    console.log(JSON.stringify([n+o.v,removed,!("x" in values),f(),g()]));
  `;
  const output=emitTypeScriptSource(src,path);
  assert.equal(execute(output.code),'[42,true,true,42,42]');
  assert.equal(execute(output.code),reference(src,false));
  assert.match(output.code,/\("use strict"\)/);
  // El oráculo TS 7.0.2 puede activar accidentalmente una directiva
  // al borrar una aserción inicial. CraftScript conserva la barrera.
  const barrier=emitTypeScriptSource('function f(x=42){"use strict" as string;return x;} console.log(f());',path);
  assert.equal(execute(barrier.code),'42');
});

it('I.3.G: ECMAScript permanece idéntico, sin resolver nombres exclusivamente de tipo',()=>{
  const js='const as=21,satisfies=2; const a=as < satisfies; const o={as,satisfies}; console.log(!a,o.as*o.satisfies);';
  assert.deepEqual(parseTypeScriptSource(js,path),parseEcmaSource(js,path));
  assert.equal(execute(emitTypeScriptSource(js,path).code),execute(js));
  const source='const n=42 as import("./missing.csc").Type; export const result=n satisfies number;';
  const graph=createCompatibleCompiler().compileProject(path,new Map([[path,source]]));
  assert.equal(graph.modules.size,1);
  assert.deepEqual([...graph.modules.get(path)!.exports.keys()],['result']);
  assert.equal(execute(graph.modules.get(path)!.code+'\nconsole.log(result);'),'42');
  for(const typed of ['const n=42 as number;','const n=42 satisfies number;','const n=<number>42;','const n=x!;','function f(x): x is number{}']){
    assert.throws(()=>parseEcmaSource(typed,path),/Parser Error/);
    assert.throws(()=>createCompatibleCompiler().parseSource(typed,resolve('virtual','test.mjs')),/Parser Error/);
  }
  // Las aserciones no comprueban ni convierten valores.
  assert.equal(execute(emitTypeScriptSource('console.log(typeof ("x" as number));',path).code),'string');
});

it('I.3.G: diagnósticos sintácticos localizados y profundidad de tipos',()=>{
  for(const invalid of [
    'const n=1 as ;','const n=1 satisfies ;','const n=1 satisfies const;',
    'const n=f<number>!();','const n=new C<number>!();','const n=<number 1;','const n=<T,>(42);','const n=<T extends U>(42);',
    'const x=<number>2**3;', 'let x=1; x as number=2;', '++<number>x;',
    'a?.b! = 1;', 'delete x!;', 'class C{#x=1;f(){delete (this.#x as number);}}',
    'const x=1\nas number;', 'let n!:number=1;', 'const n!:number;',
    'class C{ x!; }','type P=x is number;','function f(x:unknown):x is {}',
    'function f(x:unknown):asserts x is ;','const n=1 as '+ 'Box<'.repeat(130)+'number'+'>'.repeat(130)+';'
  ]){
    assert.throws(()=>parseTypeScriptSource(invalid,path),error=>{
      const d=toCompilerDiagnostic(error);
      return d.code==='PARSER_ERROR' && d.filePath===path && d.line!>=1 && d.column!>=1;
    },invalid);
  }
});
