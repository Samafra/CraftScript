import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { createCompiler, formatCraftScript, parseEcmaSource, toCompilerDiagnostic, type EcmaExpression } from '../src/index.js';

const path = resolve('virtual', 'i2f.mjs');
const parse = (source: string) => parseEcmaSource(source, path);

// Oráculo exclusivamente sintáctico para fixtures originales; nunca se
// ejecuta la clase, se instancian objetos ni se resuelven dependencias.
function reference(source: string, valid: boolean): void {
  const result = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: source, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, valid ? 0 : 1, source + '\n' + result.stderr);
}
function reject(source: string): void {
  reference(source, false);
  assert.throws(() => parse(source), error => {
    const d = toCompilerDiagnostic(error);
    return d.code === 'PARSER_ERROR' && d.filePath === path && d.line! >= 1 && d.column! >= 1;
  }, source);
}
function expression(source: string): EcmaExpression {
  const first = parse('const r=' + source + ';').body[0];
  assert.ok(first.kind === 'VariableDeclaration' && first.declarations[0].init);
  return first.declarations[0].init;
}

it('I.2.F: declaraciones, expresiones, exportaciones y superClase conservan identidad y herencia', () => {
  const source = 'class Base{} export class Child extends Base{constructor(x=1){super(x);}} const K=class Named extends mixin(Base){}; export default class extends (getBase()){}';
  reference(source,true);
  const [base, exp, variable, def] = parse(source).body;
  assert.ok(base.kind === 'ClassDeclaration' && base.id.name === 'Base' && base.superClass === null);
  assert.ok(exp.kind === 'ExportNamedDeclaration' && exp.declaration?.kind === 'ClassDeclaration');
  const child = exp.declaration;
  assert.ok(child.superClass?.kind === 'Identifier' && child.superClass.name === 'Base');
  const ctor = child.body.body[0];
  assert.ok(ctor.kind === 'MethodDefinition' && ctor.methodKind === 'constructor');
  assert.equal(ctor.static,false);
  assert.equal(ctor.value.params[0].kind,'AssignmentPattern');
  const call = ctor.value.body.body[0];
  assert.ok(call.kind === 'ExpressionStatement' && call.expression.kind === 'CallExpression' && call.expression.callee.kind === 'Super');
  assert.ok(variable.kind === 'VariableDeclaration');
  const klass = variable.declarations[0].init;
  assert.ok(klass?.kind === 'ClassExpression' && klass.id?.name === 'Named' && klass.superClass?.kind === 'CallExpression');
  assert.ok(def.kind === 'ExportDefaultDeclaration' && def.declaration.kind === 'ClassDeclaration');
  assert.equal(def.declaration.id,null);
  assert.equal(def.declaration.superClass?.kind,'ParenthesizedExpression');
  const anon = expression('class {}');
  assert.ok(anon.kind === 'ClassExpression' && anon.id === null);
  for (const code of ['class A extends null{}','class A extends new Base(){}','class A extends a?.b{}','export default class A{}']) {
    reference(code,true); parse(code);
  }
});

it('I.2.F: campos públicos/privados, estáticos, acceso y bloques static distinguen los nodos', () => {
  const source = 'class Box { #n=1; value; static count=0; [key()]=2; static #s; static { this.count++; } constructor({x=1}){this.value=x;} get n(){return this.#n;} set n(x){this.#n=x;} static read(){return this.#s;} }';
  reference(source,true);
  const first = parse(source).body[0];
  assert.ok(first.kind === 'ClassDeclaration');
  const nodes = first.body.body;
  assert.deepEqual(nodes.map(n=>n.kind), [
    'PropertyDefinition','PropertyDefinition','PropertyDefinition','PropertyDefinition','PropertyDefinition',
    'StaticBlock','MethodDefinition','MethodDefinition','MethodDefinition','MethodDefinition'
  ]);
  const [priv, field, count, computed, statPriv, block, ctor, getter, setter, method] = nodes;
  assert.ok(priv.kind === 'PropertyDefinition' && priv.key.kind === 'PrivateIdentifier');
  assert.equal(priv.key.name,'n'); assert.equal(priv.key.raw,'#n'); assert.equal(priv.static,false);
  assert.ok(field.kind === 'PropertyDefinition' && field.value === null);
  assert.ok(count.kind === 'PropertyDefinition' && count.static && count.value?.kind === 'Literal');
  assert.ok(computed.kind === 'PropertyDefinition' && computed.computed && computed.key.kind === 'CallExpression');
  assert.ok(statPriv.kind === 'PropertyDefinition' && statPriv.static && statPriv.key.kind === 'PrivateIdentifier');
  assert.ok(block.kind === 'StaticBlock' && block.body[0].kind === 'ExpressionStatement');
  assert.ok(ctor.kind === 'MethodDefinition' && ctor.value.params[0].kind === 'ObjectPattern');
  assert.ok(getter.kind === 'MethodDefinition' && getter.methodKind === 'get');
  const ret = getter.value.body.body[0];
  assert.ok(ret.kind === 'ReturnStatement' && ret.argument?.kind === 'MemberExpression' && ret.argument.property.kind === 'PrivateIdentifier');
  assert.ok(setter.kind === 'MethodDefinition' && setter.methodKind === 'set' && setter.value.params.length === 1);
  assert.ok(method.kind === 'MethodDefinition' && method.static);
  assert.equal(source.slice(priv.start,priv.end),'#n=1;');
  assert.equal(source.slice(block.start,block.end),'static { this.count++; }');
});

it('I.2.F: métodos sync/async/generadores/accesores de objetos y clases, nombres contextuales y ASI', () => {
  const source = 'class C { static(){} async(){} get(){} set(){} static x; async m(x){return await x;} *g(){yield 1;} static async *ag(){yield await f();} get [key](){return 1;} set [key](x=2){} async\nfield(){} }';
  reference(source,true);
  const n = parse(source).body[0];
  assert.ok(n.kind === 'ClassDeclaration');
  const methods = n.body.body.filter(x=>x.kind === 'MethodDefinition');
  assert.deepEqual(methods.slice(0,4).map(x=>[x.static,x.value.async,x.methodKind]),[
    [false,false,'method'],[false,false,'method'],[false,false,'method'],[false,false,'method']
  ]);
  assert.equal(methods[4].value.async,true);
  assert.equal(methods[5].value.generator,true);
  assert.ok(methods[6].static && methods[6].value.async && methods[6].value.generator);
  assert.equal(methods[7].computed,true); assert.equal(methods[7].methodKind,'get');
  assert.equal(methods[8].methodKind,'set');
  const obj = expression('{m(){return super.x;}, async a(x){return await x;}, *g(){yield 1;}, get p(){return 1;}, set p(x){}, get:1, async:2, ...other}');
  assert.ok(obj.kind === 'ObjectExpression');
  assert.deepEqual(obj.properties.map(p=>p.kind),['ObjectMethod','ObjectMethod','ObjectMethod','ObjectMethod','ObjectMethod','Property','Property','SpreadElement']);
  const objectMethod = obj.properties[0];
  assert.ok(objectMethod.kind === 'ObjectMethod' && objectMethod.value.body.body[0].kind === 'ReturnStatement');
  for (const code of [
    'class C{static\nx;static\n{};static=1;get\nx(){};}',
    'class C{static ["prototype"]=1;["constructor"](){} static constructor(){}}',
    'const o={__proto__(){},__proto__:null,async:1,get,set};',
    'class C{static get x(){} static set x(v){} async *g(){} }',
  ]) { reference(code,true); parse(code); }
});

it('I.2.F: new conserva precedencia de callee, argumentos, acceso, llamada y cadena opcional', () => {
  const cases = ['new C','new C()','new C.x(1,...args).m(2)','new (a?.b)()','new new F()()','new F()?.x','new f`tag`()','new import.meta'];
  for (const source of cases) { reference('const r='+source+';',true); expression(source); }
  const bare = expression(cases[0]); const called = expression(cases[1]);
  assert.ok(bare.kind === 'NewExpression' && !bare.hasArguments && bare.arguments.length === 0);
  assert.ok(called.kind === 'NewExpression' && called.hasArguments && called.arguments.length === 0);
  const chained = expression(cases[2]);
  assert.ok(chained.kind === 'CallExpression' && chained.callee.kind === 'MemberExpression');
  const created = chained.callee.object;
  assert.ok(created.kind === 'NewExpression' && created.callee.kind === 'MemberExpression');
  assert.equal(created.arguments[1].kind,'SpreadElement');
  const nested = expression(cases[4]);
  assert.ok(nested.kind === 'NewExpression' && nested.callee.kind === 'NewExpression' && nested.hasArguments && nested.callee.hasArguments);
  const optional = expression(cases[5]);
  assert.ok(optional.kind === 'ChainExpression' && optional.expression.kind === 'MemberExpression' && optional.expression.object.kind === 'NewExpression');
  for (const source of ['new a?.b();','new new F()?.x;','new import("x");','new.target;','const f=()=>new.target;']) reject(source);
});

it('I.2.F: super, new.target y ámbitos léxicos de flechas, métodos y funciones regulares', () => {
  const source = 'class C extends B{constructor(a=super()){const f=()=>super();const g=()=>new.target;super.x;} field=super.x; static{ const f=()=>new.target; super.x; } m(){return ()=>super.x;}} function f(){return ()=>new.target;}';
  reference(source,true);
  const [c,f] = parse(source).body;
  assert.ok(c.kind === 'ClassDeclaration' && f.kind === 'FunctionDeclaration');
  const ctor = c.body.body[0];
  assert.ok(ctor.kind === 'MethodDefinition' && ctor.value.params[0].kind === 'AssignmentPattern');
  assert.equal(ctor.value.params[0].right.kind,'CallExpression');
  const g = ctor.value.body.body[1];
  assert.ok(g.kind === 'VariableDeclaration');
  const arrow = g.declarations[0].init;
  assert.ok(arrow?.kind === 'ArrowFunctionExpression' && arrow.body.kind === 'MetaProperty');
  assert.equal(arrow.body.meta.name,'new'); assert.equal(arrow.body.property.name,'target');
  const field = c.body.body[1];
  assert.ok(field.kind === 'PropertyDefinition' && field.value?.kind === 'MemberExpression' && field.value.object.kind === 'Super');
  for (const code of [
    'class C{constructor(){super.x;}}','class C extends B{m(){new super.foo();}}',
    'class C{ x=new.target; static {new.target;} }',
    'const o={m(){return ()=>super.x;}};',
    'class C extends B{m(){class D extends super.x{[super.x](){} }}}',
  ]) {reference(code,true);parse(code);}
  for (const code of [
    'super.x;', 'super();', 'class C{constructor(){super();}}',
    'class C extends B{m(){super();}}','class C extends B{constructor(){new super();}}',
    'class C extends B{constructor(){function f(){super.x;}}}',
    'class C extends B{constructor(){const f=function(){super();};}}',
    'class C extends B{m(){super?.x;}}','class C extends B{m(){return super;}}',
    'class C extends B{[super.x](){} }','class C{ x=super(); }',
    'const o={m(){super();}};',
  ]) reject(code);
});

it('I.2.F: privados declarados posteriormente, uso anidado, brand check y accessor emparejado', () => {
  const source = 'class Outer { m(obj){return #x in obj && obj?.#x;} nested(){return class Inner { f(o){return o.#x;} #y=1; };} get #p(){return this.#x;} set #p(v){this.#x=v;} #x=2; }';
  reference(source,true);
  const first = parse(source).body[0];
  assert.ok(first.kind === 'ClassDeclaration');
  const method = first.body.body[0];
  assert.ok(method.kind === 'MethodDefinition');
  const ret = method.value.body.body[0];
  assert.ok(ret.kind === 'ReturnStatement' && ret.argument?.kind === 'LogicalExpression');
  assert.ok(ret.argument.left.kind === 'BinaryExpression' && ret.argument.left.operator === 'in' && ret.argument.left.left.kind === 'PrivateIdentifier');
  assert.equal(ret.argument.left.left.name,'x');
  assert.ok(ret.argument.right.kind === 'ChainExpression' && ret.argument.right.expression.kind === 'MemberExpression');
  assert.equal(ret.argument.right.expression.property.kind,'PrivateIdentifier');
  for (const code of [
    'class C{ #x; [this.#x](){} }',
    'class O{ #x; f(){class I extends this.#x { #y; }}}',
    'class C{ #x; f(){delete this.#x.y;}}',
    'class C{static get #x(){return 1;}static set #x(v){}}',
    'class C{#x; m(){function f(o){return o.#x;} return f(this);}}',
  ]) {reference(code,true);parse(code);}
  for (const code of [
    'obj.#x;', '#x in obj;', 'class C{m(){return this.#missing;}}',
    'class C extends (this.#x){#x;}', 'class C{#x; #x;}',
    String.raw`class C{#x; #\u0078;}`, 'class C{#constructor;}',
    'class C{get #x(){} get #x(){}}','class C{static get #x(){} set #x(v){}}',
    'class C{#x; f(){delete (this.#x);}}','class C{#x; f(){delete this?.#x;}}',
    'class C{#x; f(){return #x;}}','class C{#x; f(){return 1+#x in this;}}',
    'class C{#x; f(){return 1<#x in this;}}','class C{#x; f(){return super.#x;}}',
    'class A{f(){class B{#x;}} m(){return this.#x;}}',
  ]) reject(code);
});

it('I.2.F: errores tempranos de clase, accesores, métodos y desestructuración', () => {
  for (const code of [
    'class {}','if(x) class C {}','class C extends a+b{}',
    'class C{constructor(){} constructor(){}}','class C{get constructor(){}}',
    'class C{async constructor(){}}','class C{*constructor(){}}',
    'class C{constructor=1;}','class C{static constructor;}','class C{static prototype(){}}',
    'class C{static "prototype"=1;}','class C{ get x(a){} }','class C{set x(){}}',
    'class C{set x(a,b){}}','class C{set x(...args){}}',
    'class C{async m;}','class C{get\nx;}','class C{x y;}',
    'const o={get x(a){}};','const o={set x(...xs){}};','const o={#x:1};',
    'const {m(){}}=x;','const f=({m(){}})=>0;','({m(){}}=x);',
    'class C{m(a,a){}}','class C{m({x},x){}}',
  ]) reject(code);
});

it('I.2.F: estáticos y campos aíslan suspensión, arguments, return y transferencias de control', () => {
  const valid = [
    'class C{x=async()=>await 1; static{async function f(){await x;}}}',
    'class C{x=function(){return arguments;};}',
    'class C{[await value](){} static{const f=()=>new.target;}}',
    'while(x){class C{static{while(y){break;}}}}',
    'class C{static{label:{break label;} const f=()=>{return 1;};}}',
  ];
  for (const code of valid) { reference(code,true); parse(code); }
  for (const code of [
    'class C{ x=await value; }','class C{static{await x;}}','class C{static{yield 1;}}',
    'class C{x=arguments;}','class C{x={arguments};}','class C{x=(()=>arguments)();}',
    'class C{static{const f=()=>arguments;}}','class C{static{return;}}',
    'while(x){class C{static{break;}}}','a:while(x){class C{static{continue a;}}}',
    'class C{static{for await (x of xs){}}}',
  ]) reject(code);
});

it('I.2.F: rangos UTF-16 y ausencia de evaluación de clases y herencia', () => {
  const source = '/* módulo */\r\nexport class 𐐀C extends base() { static #n=1; get x(){return this.#n;} static { this.#n=2; } }';
  reference(source,true);
  const ast = parse(source);
  const visit = (value: unknown, parent?: { start: number; end: number }) => {
    if (Array.isArray(value)) { value.forEach(v=>visit(v,parent)); return; }
    if (!value || typeof value !== 'object') return;
    if ('kind' in value && 'start' in value && 'end' in value) {
      const n = value as { kind: string; start: number; end: number; raw?: string };
      assert.ok(n.start <= n.end && n.end <= source.length,n.kind);
      if (parent) assert.ok(n.start >= parent.start && n.end <= parent.end,n.kind);
      if (['Identifier','PrivateIdentifier','Literal'].includes(n.kind)) assert.equal(source.slice(n.start,n.end),n.raw);
      parent = n;
    }
    Object.values(value).forEach(v=>visit(v,parent));
  };
  visit(ast);
  const marker = '__craft_i2f_no_execute__';
  assert.equal(Object.hasOwn(globalThis,marker),false);
  parse('class C extends missing(){static{globalThis.' + marker + '=true;} } new C();');
  assert.equal(Object.hasOwn(globalThis,marker),false);
});

it('I.2.F: ejemplo CSC nativo tipable y formateable consume el AST sin ejecutar las clases', () => {
  const file = resolve('examples/parser-clases/main.csc');
  const source = readFileSync(file,'utf8');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted),formatted);
  for (const text of [source,formatted]) {
    const mod = createCompiler().compileSource(text,file);
    assert.match(mod.jsCode,/from "craftscript"/);
    assert.match(mod.jsCode,/parseEcmaSource\(/);
  }
});
