import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { Parser } from '../src/parser/parser.js';
import { TypeChecker } from '../src/checker/checker.js';
import { typeToString, requiredArgumentCount, parameterType } from '../src/checker/types.js';
import { Emitter } from '../src/codegen/emitter.js';
import { compileProject } from '../src/compiler.js';
import { SemanticAnalyzer } from '../src/checker/analyzer.js';
import { formatCraftScript } from '../src/formatter/formatter.js';
import { CraftError } from '../src/utils/errors.js';

const parse = (source: string) => new Parser(new Lexer(source).tokenize()).parse();
const check = (source: string) => new TypeChecker().check(parse(source));
const env = { ...process.env, FORCE_COLOR: '0' };
function execute(source: string) {
  const ast = parse(source);
  const checker = new TypeChecker();
  checker.check(ast);
  const code = new Emitter(checker.nodeTypes, checker.declarationTypes).emit(ast);
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
}
function invalid(source: string, message: RegExp) {
  assert.throws(() => check(source), (err: unknown) =>
    err instanceof CraftError && err.phase === 'TypeChecker' && message.test(err.message), source);
}

it('H.2.B: gramática, formato, firmas con etiqueta y sufijo opcional', () => {
  const source = `
    export fn f(a:number,b?:string,c?:boolean):void {}
    export type F = (number,string?,boolean?)=>void;
    export type Named = (a:number,b?:string,c?:boolean)=>void;
    export type Required = (number,string|null,boolean|null)=>void;
    let x=(n?:number)=>n;
    interface I { fn run(value?:number):number|null; }
    declare fn external(x?:number):void;
  `;
  const ast = parse(source);
  const decl = ast.body[0];
  assert.ok(decl.kind === 'Export' && decl.declaration.kind === 'FnDecl');
  assert.equal(decl.declaration.params[0].optional, undefined);
  assert.equal(decl.declaration.params[1].optional, true);
  const symbols = check(source);
  for (const name of ['f', 'F', 'Named', 'Required']) {
    const type = symbols.get(name)!.type;
    assert.ok(type.kind === 'function');
    assert.equal(requiredArgumentCount(type), name === 'Required' ? 3 : 1);
    assert.equal(typeToString(parameterType(type, 1)), 'string | null');
  }
  assert.equal(typeToString(symbols.get('Named')!.type), '(number, string?, boolean?) => void');
  const formatted = formatCraftScript(source);
  assert.match(formatted, /b\?: string/);
  assert.equal(formatCraftScript(formatted), formatted);
  assert.doesNotThrow(() => check(formatted));
  for (const bad of [
    'fn f(x?:number,y:number):void{}',
    'let f=(x?:number,y:number)=>y;',
    'declare fn f(x?:number,y:string):void;',
    'type Bad=(number?,string)=>void;',
    'type Bad=(x?:number,y:string)=>void;',
    'type Bad=(number?);',
    'type Bad=[number?];',
    'fn f(x?:number=1):void{}',
  ]) {
    assert.throws(() => parse(bad), (err: unknown) => err instanceof CraftError && err.phase === 'Parser', bad);
  }
  for (const bad of ['fn f(x?:void):void{}','type F=(void?)=>void;', 'let f=(x?:void)=>x;']) invalid(bad, /void/);
});

it('H.2.B: argumentos omitidos, null explícito, falsy, aridad y narrowing', () => {
  assert.equal(execute(`
    fn echo(a:number, b?:number, c?:boolean, d?:string):void {
      print(a); print(b); print(c); print(d);
    }
    echo(1); echo(2,0,false,""); echo(3,null,null,null);
    fn length(s?:string):number|null { return s?.length; }
    print(length()); print(length("ok"));
    fn increment(n?:number):number {
      if(n!=null){return n+1;} return 1;
    }
    print(increment()); print(increment(0));
  `), '1\nnull\nnull\nnull\n2\n0\nfalse\n\n3\nnull\nnull\nnull\nnull\n2\n1\n1');
  for (const [source, message] of [
    ['fn f(a:number,b?:number):void{} f();', /entre 1 y 2/],
    ['fn f(a?:number):void{} f(1,2);', /entre 0 y 1/],
    ['fn f(a?:number):void{} f("x");', /incompatible/],
    ['fn f(a:number|null):void{} f();', /esperaban 1/],
    ['fn f(a?:string):number{return a.length;}', /null/],
    ['fn f(a?:number):number{return a;}', /retorno incompatible/],
    ['let f=(a?)=>a;', /inferir/],
  ] as const) invalid(source, message);
});

it('H.2.B: métodos, interfaces, campos función, encadenamiento y flechas async', () => {
  assert.equal(execute(`
    interface Service { fn get(n?:number):number|null; }
    struct S {
      cb?: (number?)=>number|null;
      fn get(n?:number):number|null {return n;}
      async fn later(s?:string):Promise<number|null>{return s?.length;}
    }
    let s=S{cb:(x?)=>x}; let contract:Service=s;
    print(contract.get()); print(contract.get(4)); print(s.cb?.()); print(s.cb?.(5));
    let missing:S|null=null;
    print(missing?.get()); print(missing?.cb?.());
    let f:(number?)=>number|null=(x?)=>x;
    print(f()); print(f(42)); print(f?.());
    async fn main():Promise<void>{
      print(await s.later()); print(await s.later("hi"));
      let a=async (x?:number)=>x; print(await a()); print(await a(9));
    }
    main();
  `), 'null\n4\nnull\n5\nnull\nnull\nnull\n42\nnull\nnull\n2\nnull\n9');
  invalid('struct S { fn f(n?:number):void{} } let s=S{}; s.f("x");', /incompatible/);
  invalid('struct S { fn f(n:number,b?:number):void{} } let s:S|null=null; s?.f();', /entre 1 y 2/);
});

it('H.2.B: compatibilidad de firmas, contravarianza y campos mutables', () => {
  assert.equal(execute(`
    fn maybe(n?:number):number {if(n==null){return 0;}return n;}
    let required:(number)=>number=maybe; print(required(7));
    let none:()=>number=maybe; print(none());
    fn extra(n:number,b?:string):number{return n;}
    let single:(number)=>number=extra; print(single(8));
    interface Required { fn f(n:number):number; }
    struct Local {fn f(n?:number):number {if(n==null){return 0;}return n;}}
    let x:Required=Local{}; print(x.f(9));
  `), '7\n0\n8\n9');
  for (const bad of [
    'fn f(n:number):number{return n;} let g:(number?)=>number=f;',
    'fn f(n:number|null):number{return 1;} let g:(number?)=>number=f;',
    'fn f(n?:number):number{return 1;} let g:(number?,number?)=>number=f;',
    'fn f(n?:number):number{return 1;} let g:(string?)=>number=f;',
    'interface I {fn f(n?:number):number;} struct S {fn f(n:number):number{return n;}} let i:I=S{};',
    'interface I {cb:(number?)=>number;} struct S {cb:(number)=>number;} let s:I=S{cb:(n)=>n};',
    'interface A {fn f(x?:number):void;} interface B {fn f(x:number|null):void;} type C=A&B;',
  ]) invalid(bad, /asignar|incompatible|conflicto/);
});

it('H.2.B: genéricos, alias, inferencia y callbacks', () => {
  assert.equal(execute(`
    fn choose<T>(n?:T):T|null{return n;}
    print(choose<number>()); print(choose(42)); print(choose<string>(null));
    fn withFallback<T>(value:T,fallback?:T):T {
      if(fallback==null){return value;}return fallback;
    }
    print(withFallback("ok")); print(withFallback(1,2)); print(withFallback(3,null));
    type Callback<T> = (T?)=>T|null;
    struct Box<T>{fn get(n?:T):T|null{return n;}}
    let b=Box<number>{}; print(b.get()); print(b.get(6));
    let cb:Callback<number> = (x?)=>x; print(cb()); print(cb(7));
    let values=[1,2]; let mapped=values.map((n:number,other?:number)=>n*2); print(mapped[1]);
    let mapped2=values.map((n?)=>{if(n==null){return 0;}return n*3;}); print(mapped2[1]);
  `), 'null\n42\nnull\nok\n2\n3\nnull\n6\nnull\n7\n4\n6');
  invalid('fn f<T>(n?:T):T|null{return n;} f();', /inferir/);
  invalid('fn f<T>(n?:T):T|null{return n;} f(null);', /inferir/);
  invalid('fn f<T>(n:T,x?:T):T{return n;} f(1,"x");', /incompatible/);
  invalid('let a=[1]; a.map((n:number,x:number)=>n);', /1 argumento/);
});

it('H.2.B: interoperabilidad ESM conserva omisión y valores por defecto externos', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-params-'));
  try {
    const entry = join(root, 'main.csc'); const lib = join(root, 'lib.csc');
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'native.js'), `
      export function inspect(n=12){ return String(arguments.length)+":"+String(n); }
      export const obj={test(n=5){return this===obj?String(arguments.length)+":"+String(n):"wrong";}};
    `);
    writeFileSync(lib, 'export fn accept(n?:number):number|null{return n;}');
    writeFileSync(entry, `
      declare module "./native.js" {
        fn inspect(n?:number):string;
        struct External {fn test(n?:number):string;}
        const obj:External;
      }
      import {inspect,obj} from "./native.js";
      import {accept} from "./lib";
      print(inspect()); print(inspect(0)); print(inspect(null));
      print(obj?.test()); print(obj.test(3)); print(accept()); print(accept(8));
    `);
    const project = compileProject(entry);
    for (const [path, mod] of project.modules) writeFileSync(path.replace(/\.csc$/, '.js'), mod.jsCode);
    const run = spawnSync(process.execPath, [entry.replace(/\.csc$/, '.js')], { encoding: 'utf8', env });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), '0:12\n1:0\n1:null\n0:5\n1:3\nnull\n8');
    const js = spawnSync(process.execPath, ['--input-type=module', '-e',
      'import {accept} from "./lib.js"; console.log(accept(undefined)); console.log(accept(0));'],
      { cwd: root, encoding: 'utf8', env });
    assert.equal(js.status, 0, js.stderr);
    assert.equal(js.stdout.trim(), 'null\n0');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('H.2.B: LSP muestra firma, parámetro efectivo, definición y completado', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-params-lsp-'));
  try {
    const entry = join(root, 'main.csc');
    const source = 'struct S { fn f(n?:number):number|null{return n;} }\nfn greet(n?:number):number|null{return n;}\nlet s=S{};\nprint(s.f());\nprint(greet());';
    writeFileSync(entry, source);
    const project = compileProject(entry);
    const analyzer = new SemanticAnalyzer(project.modules);
    assert.match(analyzer.getHover(entry, 1, 15)?.contents ?? '', /f: \(number\?\) => number \| null/);
    assert.match(analyzer.getHover(entry, 1, 17)?.contents ?? '', /n: number \| null/);
    assert.match(analyzer.getHover(entry, 2, 4)?.contents ?? '', /greet: \(number\?\)/);
    assert.match(analyzer.getHover(entry, 2, 10)?.contents ?? '', /n: number \| null/);
    assert.equal(analyzer.getDefinition(entry, 5, 8)?.line, 2);
    assert.equal(analyzer.getCompletions(entry, 4, 9, source).find(i => i.label === 'f')?.detail, '(number?) => number | null');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
