import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource,
  parseEcmaSource, parseTypeScriptSource, toCompilerDiagnostic } from '../src/index.js';

const path = resolve('virtual', 'overloads.csc');
function execute(source: string): string {
  const child = spawnSync(process.execPath, ['--input-type=module','-'], { input: source, encoding: 'utf8', timeout: 10000, env: {...process.env, FORCE_COLOR:'0'} });
  assert.ifError(child.error); assert.equal(child.status, 0, child.stderr + '\n' + source);
  return child.stdout.trim();
}
function reference(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'craftscript-i3j-'));
  try {
    const input = join(dir, 'reference.mts'); writeFileSync(input, source);
    const child = spawnSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '--ignoreConfig', '--strict',
      '--target', 'es2022', '--module', 'nodenext', '--pretty', 'false', input],
    { cwd: dir, encoding: 'utf8', timeout: 25000, env: {...process.env, FORCE_COLOR:'0'} });
    assert.ifError(child.error); assert.equal(child.status, 0, child.stdout + child.stderr);
    return execute(readFileSync(join(dir,'reference.mjs'),'utf8'));
  } finally { rmSync(dir, {recursive:true, force:true}); }
}

it('I.3.J: AST de sobrecargas, parámetros de propiedad y rangos sin bindings adicionales', () => {
  const src = '// 😀\r\nexport function f<T>(x:T):T; export function f(x:number):number; export function f(x:any){return x;} export class C { constructor(n:number); constructor(public readonly n:number=42){} static m(x:number):number; static m(x:any){return x;} }';
  const [signature, second, implementation, cls] = parseTypeScriptSource(src,path).body;
  assert.ok(signature.kind === 'TsFunctionOverloadDeclaration' && second.kind === 'TsFunctionOverloadDeclaration');
  assert.equal(signature.exported,true); assert.equal(signature.line,2);
  assert.equal(src.slice(signature.start,signature.end),'export function f<T>(x:T):T;');
  assert.equal(signature.typeParameters?.params[0].id.name,'T');
  assert.ok(implementation.kind === 'ExportNamedDeclaration' && implementation.declaration?.kind === 'FunctionDeclaration');
  assert.ok(cls.kind === 'ExportNamedDeclaration' && cls.declaration?.kind === 'ClassDeclaration');
  const [ctorSignature, ctor, methodSignature, method] = cls.declaration.body.body;
  assert.ok(ctorSignature.kind === 'TsClassMethodOverload' && ctorSignature.methodKind === 'constructor');
  assert.ok(ctor.kind === 'MethodDefinition' && ctor.methodKind === 'constructor');
  const param = ctor.value.params[0];
  assert.ok(param.kind === 'AssignmentPattern' && param.parameterProperty);
  assert.deepEqual(param.parameterProperty.modifiers,['public','readonly']);
  assert.equal(src.slice(param.parameterProperty.start,param.parameterProperty.end),'public readonly');
  assert.equal(src.slice(param.left.start,param.left.end),'n');
  assert.ok(methodSignature.kind === 'TsClassMethodOverload' && methodSignature.static);
  assert.ok(method.kind === 'MethodDefinition');
  const out = createCompatibleCompiler().compileSource(src,path);
  assert.deepEqual([...out.exports.keys()], ['f','C']);
  assert.equal((out.code.match(/function f\(/g) ?? []).length,1);
  assert.match(out.code,/n;\n  constructor\(n = 42\) \{\n    this\.n = n;/);
  assert.deepEqual(out.map.sourcesContent,[src]);
});

it('I.3.J: comparación TS de funciones genéricas, async, métodos estáticos/privados/calculados y default', () => {
  const src = `
    export function identidad<T>(x:T):T;
    export function identidad(x:string):string;
    export function identidad(x:any){return x;}
    export default function doble(x:number):number;
    export default function doble(x:string):string;
    export default function doble(x:any){return typeof x==="number"?x*2:x+x;}
    async function asyncResult(x:number):Promise<number>;
    async function asyncResult(x:any){return x;}
    const key = Symbol("key");
    class C {
      static f(x:number):number;
      static f(x:any){return x;}
      #f(x:number):number;
      #f(x:any){return x;}
      [key](x:number):number;
      [key](x:any){return this.#f(x);}
      optional?():number;
      method(x:number):number;
      method(x:string):string;
      method(x:any){return x;}
    }
    function outer(){function f(x:number):number;function f(x:any){return x;}return f(42);}
    const c=new C();
    console.log(JSON.stringify([identidad("ok"),doble(21),doble("a"),await asyncResult(42),C.f(42),c[key](42),c.method("ok"),outer(),Object.hasOwn(C.prototype,"optional")]));
  `;
  const out=emitTypeScriptSource(src,path);
  assert.equal(execute(out.code),reference(src));
  assert.equal(execute(out.code),'["ok",42,"aa",42,42,42,"ok",42,false]');
  assert.equal(emitEcmaSource(out.code,path).code,out.code);
  assert.equal(emitEcmaProgram(out.ast,src,path).code,out.code);
});

it('I.3.J: comparación TS de orden de campos, default, setters heredados, super y ámbitos try', () => {
  const src = `
    const log:string[]=[];
    const defaultValue=()=>{log.push("default");return 21;};
    const observe=(o:object,label:string)=>{log.push(label+":"+Object.keys(o).join(","));return 1;};
    class Base {
      constructor(){log.push("super");}
    }
    Object.defineProperty(Base.prototype,"n",{set(){log.push("setter");}});
    class Derived extends Base {
      field=observe(this,"field");
      constructor();
      constructor(n:number);
      constructor(public n:number=defaultValue(), protected readonly extra?:number) {
        log.push("before"); try { (super()); log.push("after:"+this.n); } catch(e){throw e;}
      }
      result(){return this.n*2;}
    }
    class Plain {
      field=observe(this,"plain");
      constructor(readonly x=42, public __proto__={}) { "custom"; log.push("plain:"+this.x); }
    }
    const Expr=class {constructor(private value=42){} result(){return this.value;}};
    const d=new Derived();const p=new Plain();const e=new Expr();
    const descriptor=Object.getOwnPropertyDescriptor(d,"n");
    console.log(JSON.stringify([d.result(), e.result(), Object.keys(d), Object.keys(p), Object.getPrototypeOf(p)===Plain.prototype, descriptor, log]));
  `;
  const out=emitTypeScriptSource(src,path);
  assert.equal(execute(out.code),reference(src));
  assert.doesNotMatch(execute(out.code),/"setter"/);
  assert.match(out.code,/super\(\)\);\n      this\.n = n;/);
  assert.ok(out.map.mappings.length>0);
  const clone=structuredClone(out.ast);
  assert.equal(emitEcmaProgram(out.ast,src,path).code,out.code);
  assert.deepEqual(out.ast,clone);
});

it('I.3.J: propiedades opcionales, nombres contextuales y barrera de directivas', () => {
  const js='class C{constructor(readonly=42,override=1){this.x=readonly+override;} m(){return this.x;}}';
  assert.deepEqual(parseTypeScriptSource(js,path),parseEcmaSource(js,path));
  const src='class C{constructor(public readonly n=42){declare const x:number; "use strict";} } class D{constructor(public readonly x?:number){} } console.log(new C().n,Object.hasOwn(new D(),"x"));';
  const out=emitTypeScriptSource(src,path);
  assert.equal(execute(out.code),'42 true');
  assert.match(out.code,/this\.n = n;\n    "use strict";/);
  const noBody='class C{constructor(public x=42){}} console.log(new C().x);';
  assert.equal(execute(emitTypeScriptSource(noBody,path).code),'42');
});

it('I.3.J: diagnóstico de sobrecargas sin implementación y propiedades fuera de su contexto', () => {
  for (const src of [
    'function f(x:number):number;',
    'function f(x:number):number; function g(x:any){}',
    'export function f(x:number):number; function f(x:any){}',
    'function f(x:number=1):number; function f(x:any){}',
    'function* f(x:number):number; function* f(x:any){}',
    'class C{m(x:number):number;}',
    'class C{m(x:number):number; static m(x:any){}}',
    'class C{constructor(x:number);}',
    'class C{constructor(public x:number); constructor(x:any){}}',
    'class C{constructor(public ...x:number[]){}}',
    'class C{constructor(public {x}:{x:number}){}}',
    'class C{constructor(public private x:number){}}',
    'class C{constructor(public constructor:number){}}',
    'class C{constructor(public\nx:number){}}',
    'class C{m(public x:number){}}',
    'function f(public x:number){}',
    'class C extends B{constructor(public x:number){if(x)super();else super();}}',
  ]) assert.throws(()=>parseTypeScriptSource(src,path),error=>{
    const d=toCompilerDiagnostic(error);
    return d.code==='PARSER_ERROR' && d.filePath===path && d.line!>=1 && d.column!>=1;
  },src);
  for (const src of ['function f(x:number):number; function f(x:any){}','class C{constructor(public x:number){}}','class C{m(x);m(x){}}']) {
    assert.throws(()=>parseEcmaSource(src,path),/Parser Error/);
    assert.throws(()=>createCompatibleCompiler().parseSource(src,resolve('virtual','strict.mjs')),/Parser Error/);
  }
});

it('I.3.J: grafo ESM registra solo implementaciones y no solicita tipos de firmas', () => {
  const dep=resolve('virtual','dep.csc');
  const source='import f,{C,g} from "./dep.csc"; export const result=f(new C(21).x)+g(21);';
  const dependency='export default function f(x:import("./missing.csc").T):number; export default function f(x:any){return x;} export function g(x:number):number; export function g(x:any){return x;} export class C{constructor(x:number);constructor(public x:number){}}';
  const graph=createCompatibleCompiler().compileProject(path,new Map([[path,source],[dep,dependency]]));
  assert.equal(graph.modules.size,2);
  assert.deepEqual([...graph.modules.get(dep)!.exports.keys()],['default','g','C']);
  assert.doesNotMatch(graph.modules.get(dep)!.code,/missing|public/);
});
