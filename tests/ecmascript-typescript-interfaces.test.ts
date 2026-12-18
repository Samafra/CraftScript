import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic } from '../src/index.js';

const path = resolve('virtual', 'interfaces.csc');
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

it('I.3.D: interfaces exportadas con rangos UTF-16, herencia múltiple y firmas', () => {
  const source = '// 😀\r\nexport interface API extends A, B.C, {\r\nreadonly value?: number; [key:string]:unknown; f?(n:number):this; (n:number):number; new(n:number):API; cb:(v:number)=>void;\r\n}';
  const decl = parseTypeScriptSource(source, path).body[0];
  assert.ok(decl.kind === 'TsInterfaceDeclaration');
  assert.equal(decl.id.name, 'API');
  assert.equal(decl.exported, true);
  assert.equal(decl.defaultExport, false);
  assert.equal(decl.line, 2);
  assert.equal(source.slice(decl.start, decl.end), source.slice(source.indexOf('export')));
  assert.deepEqual(decl.extends.map(base => base.name.map(id => id.name)), [['A'], ['B','C']]);
  assert.equal(source.slice(decl.extends[1].start, decl.extends[1].end), 'B.C');
  assert.equal(source.slice(decl.body.start, decl.body.end), source.slice(source.indexOf('{')));
  const [property,index,method,call,construct,callback] = decl.body.members;
  assert.ok(property.kind === 'TsPropertySignature' && property.readonly && property.optional);
  assert.equal(index.kind, 'TsIndexSignature');
  assert.ok(method.kind === 'TsMethodSignature' && method.optional && method.returnType?.kind === 'TsThisType');
  assert.equal(call.kind, 'TsCallSignature');
  assert.equal(construct.kind, 'TsConstructSignature');
  assert.ok(callback.kind === 'TsPropertySignature' && callback.type.kind === 'TsFunctionType');
  assert.equal(emitTypeScriptSource(source,path).code, '');
});

it('I.3.D: export default interface nombrada, redeclaraciones y valor homónimo', () => {
  const source = 'export default interface Shape { x:number } interface Shape { y:number } export const Shape=42; console.log(Shape);';
  const ast = parseTypeScriptSource(source,path);
  const [decl,reopened] = ast.body;
  assert.ok(decl.kind === 'TsInterfaceDeclaration' && decl.defaultExport && decl.exported);
  assert.ok(reopened.kind === 'TsInterfaceDeclaration' && !reopened.defaultExport && !reopened.exported);
  assert.equal(reopened.id.name, decl.id.name);
  const out = emitTypeScriptSource(source,path);
  assert.equal(execute(out.code), '42');
  assert.doesNotMatch(out.code,/interface|export default/);
  assert.deepEqual(out.map.sourcesContent,[source]);
  const copy = structuredClone(out.ast);
  assert.equal(emitEcmaProgram(out.ast,source,path).code,out.code);
  assert.deepEqual(out.ast,copy);
});

it('I.3.D: implements en clases declaradas y expresiones no ejecuta referencias de tipo', () => {
  const source = 'class Base { value=20; } class Child extends Base implements Missing, N.Other { result():number{return this.value+22;} } const C=class implements Unknown { n=42; }; console.log(new Child().result(), new C().n);';
  const ast = parseTypeScriptSource(source,path);
  const [base,child,variable] = ast.body;
  assert.ok(base.kind === 'ClassDeclaration' && !('implements' in base));
  assert.ok(child.kind === 'ClassDeclaration' && child.superClass?.kind === 'Identifier');
  assert.deepEqual(child.implements?.map(ref => ref.name.map(id=>id.name)), [['Missing'],['N','Other']]);
  assert.ok(variable.kind === 'VariableDeclaration');
  const cls = variable.declarations[0].init;
  assert.ok(cls?.kind === 'ClassExpression' && cls.id === null);
  assert.equal(cls.implements?.[0].name[0].name,'Unknown');
  const emitted = emitTypeScriptSource(source,path);
  assert.equal(execute(emitted.code),'42 42');
  assert.doesNotMatch(emitted.code,/implements|Missing|Unknown|Other/);
  assert.equal(emitEcmaSource(emitted.code,path).code,emitted.code);
});

it('I.3.D: comparación diferencial con TypeScript estricto, clases, herencia, firmas y this', () => {
  const source = `
    interface Named { readonly name:string }
    interface Scored { score:number; add(n:number):this }
    interface Result extends Named, Scored { output():number }
    interface Result { note?:string }
    export default interface OnlyType { value:number }
    interface Callback { (n:number):number }
    interface Factory { new(name:string,n:number):Result }
    class Base { name:string; constructor(name:string){this.name=name;} }
    class Row extends Base implements Result, Named {
      score:number;
      constructor(name:string,n:number){super(name);this.score=n;}
      add(n:number):this {this.score+=n;return this;}
      output():number{return this.score;}
    }
    const Factory:Factory=Row;
    const run:Callback=n=>new Factory("ok",n).add(21).output();
    interface Node { value:number; next?:Node }
    const node:Node={value:42};
    interface Same { x:number }
    const Same=42;
    console.log(JSON.stringify([run(21),node.next?.value??node.value,Same]));
  `;
  const dir=mkdtempSync(join(tmpdir(),'craftscript-i3d-'));
  try {
    const input=join(dir,'reference.mts');
    writeFileSync(input,source);
    const child=spawnSync(process.execPath,[tsc,'--ignoreConfig','--strict',
      '--target','es2022','--module','nodenext','--pretty','false',input],
    {cwd:dir,encoding:'utf8',env,timeout:25000});
    assert.ifError(child.error);
    assert.equal(child.status,0,child.stdout+child.stderr);
    const expected=execute(readFileSync(join(dir,'reference.mjs'),'utf8'));
    const output=emitTypeScriptSource(source,path);
    assert.equal(expected,'[42,42,42]');
    assert.equal(execute(output.code),expected);
    assert.equal(emitEcmaSource(output.code,path).code,output.code);
    assert.doesNotMatch(output.code,/interface |implements |\bOnlyType\b/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it('I.3.D: borrado de interfaz conserva prólogos, bloques y mapas sin mappings ficticios', () => {
  const source = 'function f(x=42){interface Local { n:number } "use strict"; return x;} function g(){interface Empty{}} console.log(f());';
  const emitted=emitTypeScriptSource(source,path);
  assert.equal(execute(emitted.code),'42');
  assert.match(emitted.code,/\("use strict"\)/);
  assert.match(emitted.code,/function g\(\) \{\}/);
  const only=emitTypeScriptSource('interface A {}\nexport interface B extends A {}',path);
  assert.equal(only.code,'');
  assert.equal(only.map.mappings,'');
  assert.equal(only.map.sourcesContent?.length,1);
});

it('I.3.D: el linker no registra interfaces nominales, default ni star como valores', () => {
  const compiler=createCompatibleCompiler(), dep=resolve('virtual','dep.csc'), barrel=resolve('virtual','barrel.csc');
  const dependency='export interface Only { n:number } export default interface Hidden {} export interface Same {} export const Same=42;';
  const sources=new Map([[path,'import {Same} from "./barrel.csc"; console.log(Same);'],[barrel,'export * from "./dep.csc";'],[dep,dependency]]);
  const project=compiler.compileProject(path,sources);
  assert.deepEqual([...project.modules.get(dep)!.exports.keys()],['Same']);
  assert.deepEqual([...project.modules.get(barrel)!.exports.keys()],['Same']);
  for(const name of ['Only','Hidden','default']) assert.deepEqual(project.resolveExport(dep,name),{kind:'missing'});
  for(const text of ['import {Only} from "./barrel.csc";','import Hidden from "./dep.csc";']){
    sources.set(path,text);
    assert.throws(()=>compiler.checkProject(path,sources),error=>toCompilerDiagnostic(error).code==='MODULE_LINK_ERROR');
  }
  assert.throws(()=>compiler.parseSource(dependency,resolve('virtual','dep.mjs')),/Parser Error/);
});

it('I.3.D: ECMAScript queda intacto y se aplazan explícitamente los errores de tipos', () => {
  const js='const x={interface:42,implements:7};class C{interface(){return x.interface;}} console.log(new C().interface());';
  assert.deepEqual(parseTypeScriptSource(js,path),parseEcmaSource(js,path));
  assert.equal(execute(emitEcmaSource(js,path).code),'42');
  for(const source of ['interface A{}','export interface A{}','export default interface A{}','class C implements A{}'])
    assert.throws(()=>parseEcmaSource(source,path),/Parser Error/);
  // No se comprueba que la herencia exista ni que la clase/valor satisfaga el contrato.
  const source='interface A extends Missing {x:number} class B implements A {} const v:A="texto";';
  assert.equal(execute(emitTypeScriptSource(source,path).code),'');
});

it('I.3.D: diagnósticos sintácticos de interfaces, genéricos pendientes y profundidad', () => {
  const rejected=[
    'interface {}','interface\nA {}','interface A','interface A extends {}',
    'interface A extends B,,C {}','interface A extends X() {}','interface A extends B | C {}',
    'interface A implements B {}','interface A<T>{}','interface A extends B<T>{}',
    'export default interface {}','interface A { x: }','interface A { f(n:number=1):number }',
    'if(true) interface A{}','label: interface A{}','class C implements {}',
    'class C implements A extends B {}','class C implements A<T> {}',
    'interface Deep { x:'+'number'+'[]'.repeat(127)+' }',
  ];
  for(const source of rejected){
    assert.throws(()=>parseTypeScriptSource(source,path),error=>{
      const d=toCompilerDiagnostic(error);
      return d.code==='PARSER_ERROR' && d.filePath===path && d.line!>=1 && d.column!>=1;
    },source);
  }
  assert.doesNotThrow(()=>parseTypeScriptSource('interface Depth { x:number'+'[]'.repeat(126)+' }',path));
});
