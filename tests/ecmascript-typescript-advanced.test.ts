import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic, type TsType } from '../src/index.js';

const path=resolve('virtual','advanced.csc');
const tsc=resolve('node_modules/typescript/bin/tsc');
const env={...process.env, FORCE_COLOR:'0'};
function type(source:string):TsType{
  const node=parseTypeScriptSource(source,path).body[0];
  assert.ok(node.kind==='TsTypeAliasDeclaration');
  return node.type;
}
function execute(source:string){
  const child=spawnSync(process.execPath,['--input-type=module','-'],{input:source,encoding:'utf8',env,timeout:10000});
  assert.ifError(child.error); assert.equal(child.status,0,child.stderr+'\n'+source);
  return child.stdout.trim();
}

it('I.3.F: operadores, acceso indexado y consultas preservan precedencia y rangos UTF-16',()=>{
  const source='// 😀\r\ntype A=keyof T[K][] | unique symbol & typeof ns.fn<number>;';
  const root=type(source);
  assert.ok(root.kind==='TsUnionType');
  assert.equal(root.line,2);
  assert.equal(source.slice(root.start,root.end),'keyof T[K][] | unique symbol & typeof ns.fn<number>');
  const [key,intersection]=root.types;
  assert.ok(key.kind==='TsTypeOperator' && key.operator==='keyof' && key.type.kind==='TsArrayType');
  const indexed=key.type.elementType;
  assert.ok(indexed.kind==='TsIndexedAccessType');
  assert.equal(source.slice(indexed.start,indexed.end),'T[K]');
  assert.equal(indexed.indexType.kind,'TsTypeReference');
  assert.ok(intersection.kind==='TsIntersectionType');
  const [unique,query]=intersection.types;
  assert.ok(unique.kind==='TsTypeOperator' && unique.operator==='unique');
  assert.ok(query.kind==='TsTypeQuery');
  assert.deepEqual(query.name.map(n=>n.name),['ns','fn']);
  assert.equal(query.typeArguments?.types[0].kind,'TsKeywordType');
  const readonly=type('type A=readonly T[K][L][];');
  assert.ok(readonly.kind==='TsReadonlyType' && readonly.type.kind==='TsArrayType');
  assert.equal(readonly.type.elementType.kind,'TsIndexedAccessType');
  const receiver=type('type A=typeof this.x;');
  assert.ok(receiver.kind==='TsTypeQuery' && receiver.name[0].name==='this');
});

it('I.3.F: condicionales asociativos, infer con restricción y contextos de firma',()=>{
  const root=type('type A=T|U extends infer V extends string ? V : T extends number ? 1 : 0;');
  assert.ok(root.kind==='TsConditionalType');
  assert.equal(root.checkType.kind,'TsUnionType');
  assert.ok(root.extendsType.kind==='TsInferType' && root.extendsType.id.name==='V');
  assert.equal(root.extendsType.constraint?.kind,'TsKeywordType');
  assert.equal(root.falseType.kind,'TsConditionalType');
  const ambiguous=type('type A=infer U extends string ? U : never;');
  assert.ok(ambiguous.kind==='TsConditionalType' && ambiguous.checkType.kind==='TsInferType');
  assert.equal(ambiguous.checkType.constraint,null);
  const nested=type('type A=T extends (U extends V ? X:Y) ? Box<T extends U?X:Y> : [T extends U?X:Y];');
  assert.ok(nested.kind==='TsConditionalType' && nested.extendsType.kind==='TsParenthesizedType');
  assert.equal(nested.extendsType.type.kind,'TsConditionalType');
  assert.ok(nested.trueType.kind==='TsTypeReference' && nested.trueType.typeArguments?.types[0].kind==='TsConditionalType');
  assert.ok(nested.falseType.kind==='TsTupleType' && nested.falseType.elements[0].type.kind==='TsConditionalType');
  const signature=type('type A=T extends ()=>U extends V ? X:Y ? 1:0;');
  assert.ok(signature.kind==='TsConditionalType' && signature.extendsType.kind==='TsFunctionType');
  assert.equal(signature.extendsType.returnType.kind,'TsConditionalType');
});

it('I.3.F: tipos mapeados, remapeo, modificadores y desambiguación de firmas computadas',()=>{
  const mapped=type('type A<T>={-readonly [K in keyof T as `get${K & string}`]-?: T[K]};');
  assert.ok(mapped.kind==='TsMappedType');
  assert.equal(mapped.parameter.name,'K');
  assert.equal(mapped.constraint.kind,'TsTypeOperator');
  assert.equal(mapped.nameType?.kind,'TsTemplateLiteralType');
  assert.equal(mapped.type?.kind,'TsIndexedAccessType');
  assert.equal(mapped.readonlyModifier,'-');
  assert.equal(mapped.optionalModifier,'-');
  for(const [text,ro,opt] of [
    ['readonly\n[K in T]?: V','plain','plain'],
    ['+readonly [K in T]+?: V','+','+'],
    ['[K in T as K extends string?K:never]','', ''],
  ]){
    const t=type('type A={'+text+'};');
    assert.ok(t.kind==='TsMappedType');
    assert.equal(t.readonlyModifier,ro||null);
    assert.equal(t.optionalModifier,opt||null);
  }
  const object=type('type A={readonly [k:string]:number; readonly:number; [sym]:string; [Symbol.iterator]():number; ["name"]?:string; [1]:boolean};');
  assert.ok(object.kind==='TsObjectType');
  assert.deepEqual(object.members.map(m=>m.kind),['TsIndexSignature','TsPropertySignature','TsPropertySignature','TsMethodSignature','TsPropertySignature','TsPropertySignature']);
  for(const member of object.members.slice(2)){
    assert.ok((member.kind==='TsPropertySignature'||member.kind==='TsMethodSignature') && member.key.kind==='TsComputedTypeKey');
  }
  assert.equal(type('type A={ [K in T]: T[K] } & {value:number}').kind,'TsIntersectionType');
});

it('I.3.F: plantillas de tipo anidadas conservan texto, sustituciones, rango y borrado',()=>{
  const src='// 😀\r\ntype Event<T>=`pre\\n${T extends string ? `x${T}` : never}post`;';
  const t=type(src);
  assert.ok(t.kind==='TsTemplateLiteralType');
  assert.equal(t.types.length,1);
  assert.equal(t.quasis.length,2);
  assert.equal(t.quasis[0].raw,'pre\\n');
  assert.equal(t.quasis[1].raw,'post');
  assert.equal(src.slice(t.start,t.end),src.slice(src.indexOf('`'),-1));
  assert.ok(t.types[0].kind==='TsConditionalType' && t.types[0].trueType.kind==='TsTemplateLiteralType');
  assert.equal(type('type A=`static`;').kind,'TsTemplateLiteralType');
  assert.equal(emitTypeScriptSource(src,path).code,'');
});

it('I.3.F: import() de tipos y typeof import() no enlazan ni evalúan módulos',()=>{
  const query=type('type A=typeof import("missing",{with:{"resolution-mode":"import"}}).ns.fn<number>;');
  assert.ok(query.kind==='TsImportType' && query.isTypeOf);
  assert.equal(query.source.value,'missing');
  assert.deepEqual(query.qualifier.map(n=>n.name),['ns','fn']);
  assert.equal(query.attributes?.attributes.length,1);
  assert.equal(query.typeArguments?.types[0].kind,'TsKeywordType');
  const plain=type('type A=import("./no.csc");');
  assert.ok(plain.kind==='TsImportType' && !plain.isTypeOf && plain.qualifier.length===0);
  const source='export type A=import("./missing.csc").Type<number>; type B=typeof import("./other.csc").value; export const result=42;';
  const graph=createCompatibleCompiler().compileProject(path,new Map([[path,source]]));
  assert.equal(graph.modules.size,1);
  assert.deepEqual([...graph.modules.get(path)!.exports.keys()],['result']);
  assert.equal(execute(graph.modules.get(path)!.code+'\nconsole.log(result);'),'42');
});

it('I.3.F: comparación con TypeScript estricto y Node para tipos avanzados, mapas e inmutabilidad',()=>{
  const source=`
    interface Model { readonly score:number; name?:string; }
    type Mutable<T>={-readonly [K in keyof T]-?:T[K]};
    type Getters<T>={ [K in keyof T as \`get\${Capitalize<K & string>}\`]:()=>T[K] };
    type Elem<T>=T extends readonly (infer U)[]?U:never;
    type StringPart<T>=T extends infer U extends string?U:never;
    const base={score:21,name:"x"};
    function id<T>(v:T):T{return v;}
    type Base=typeof base;
    type Identity=typeof id<number>;
    type Index=Model["score"];
    type Event=\`\${"score"|"name"}Changed\`;
    const sym:unique symbol=Symbol("score");
    interface Sym { [sym]:number; }
    const s:Sym={[sym]:42};
    const m:Mutable<Model>={score:base.score,name:"x"};
    m.score*=2;
    const g:Getters<{score:number}>={getScore:()=>42};
    const value:Elem<readonly number[]>=42;
    const event:StringPart<Event|number>="scoreChanged";
    const f:Identity=id<number>;
    const index:Index=42;
    const imported:import("./dep.mjs").Num=42;
    const queried:typeof import("./dep.mjs").value=42;
    console.log(JSON.stringify([m.score,g.getScore(),value,event.length===12?42:0,f(42),index,s[sym],id<Base["score"]>(42),imported,queried]));
  `;
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i3f-'));
  try{
    const input=join(dir,'reference.mts');writeFileSync(input,source);
    writeFileSync(join(dir,'dep.mts'),'export type Num=number; export const value:number=21;');
    const child=spawnSync(process.execPath,[tsc,'--ignoreConfig','--strict','--target','es2022','--module','nodenext','--pretty','false',input],
      {cwd:dir,encoding:'utf8',env,timeout:25000});
    assert.ifError(child.error);assert.equal(child.status,0,child.stdout+child.stderr);
    const expected=execute(readFileSync(join(dir,'reference.mjs'),'utf8'));
    const output=emitTypeScriptSource(source,path);
    assert.deepEqual(JSON.parse(expected),Array(10).fill(42));
    assert.equal(execute(output.code),expected);
    assert.equal(emitEcmaSource(output.code,path).code,output.code);
    assert.deepEqual(output.map.sourcesContent,[source]);
    const copy=structuredClone(output.ast);
    assert.equal(emitEcmaProgram(output.ast,source,path).code,output.code);
    assert.deepEqual(output.ast,copy);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

it('I.3.F: expresiones JS conservan AST; los tipos avanzados se admiten en argumentos y flechas',()=>{
  const source='const key="x"; const obj={[key]:42}; const result=key in obj?obj[key]:0; console.log(typeof result,`n=${result}`,result>>1);';
  assert.deepEqual(parseTypeScriptSource(source,path),parseEcmaSource(source,path));
  assert.equal(execute(emitTypeScriptSource(source,path).code),execute(source));
  const typed='const f=<T>(v:T):T extends number?T:never=>v; const o={key:42}; console.log(f<typeof o["key"]>(42));';
  assert.equal(execute(emitTypeScriptSource(typed,path).code),'42');
  const strict=createCompatibleCompiler();
  assert.throws(()=>strict.parseSource('type A=keyof T;',resolve('virtual','a.mjs')),/Parser Error/);
  assert.equal(emitTypeScriptSource('type A=number[0]; const value:A="x";',path).code,'const value = "x";\n');
});

it('I.3.F: tipos mal formados producen diagnósticos localizados',()=>{
  for(const invalid of [
    'type A=T[K;', 'type A=keyof;', 'type A=unique;', 'type A=infer;',
    'type A=T extends U ? :V;', 'type A=T extends U ? V;', 'type A=T extends U extends V?X:Y;',
    'type A={ [K in ]:T };','type A={ [K in T as ]:T };','type A={ [K in T]: };',
    'type A={ [K in T]:T; x:number };','type A={ +[K in T]:T };','type A={ [K in T]:T;; };',
    'interface A { [K in T]:T }','type A={ [f()]:number };',
    'type A=import(x).T;', 'type A=import("x",).T;', 'type A=import("x",{assert:{type:"json"}}).T;',
    'type A=import("x",{with:{x:"a",x:"b"}}).T;', 'type A=typeof f();',
    'type A=`x${}`;', 'type A=`\\xZZ`;',
  ]){
    assert.throws(()=>parseTypeScriptSource(invalid,path),error=>{
      const d=toCompilerDiagnostic(error);
      return ['PARSER_ERROR','LEXER_ERROR'].includes(d.code) && d.filePath===path && d.line!>=1 && d.column!>=1;
    },invalid);
  }
});

it('I.3.F: límites de profundidad de operadores, condicionales, infer, índices, plantillas y mapeados',()=>{
  for(const value of [
    'keyof '.repeat(130)+'T',
    'T extends U ? 1 : '.repeat(130)+'0',
    'T'+'[K]'.repeat(130),
    'infer T extends '.repeat(130)+'string',
    '`${'.repeat(130)+'T'+'}`'.repeat(130),
    '{[K in T]:'.repeat(130)+'T'+'}'.repeat(130),
  ]){
    assert.throws(()=>type('type A='+value+';'),error=>
      toCompilerDiagnostic(error).code==='PARSER_ERROR' && /Anidamiento excesivo/.test(String(error)),value);
  }
  assert.doesNotThrow(()=>type('type A='+ 'keyof '.repeat(32)+'T;'));
});
