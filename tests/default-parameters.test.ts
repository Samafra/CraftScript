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

it('H.2.D: gramática, aridad, tipos efectivos, firmas y formato', () => {
  const source = `
    export fn f(a:number,b:string="hola",c?:boolean):void {}
    export type F=(number,string=,boolean?)=>void;
    export type Named=(a:number,b:string=,c?:boolean)=>void;
    export type Nullable=(number,(string|null)=,boolean?)=>void;
    interface I { fn run(value:number=):number; }
    declare fn external(x:number=):void;
    let x=(n=3)=>n;
  `;
  const ast = parse(source);
  const decl = ast.body[0];
  assert.ok(decl.kind === 'Export' && decl.declaration.kind === 'FnDecl');
  assert.equal(decl.declaration.params[1].hasDefault, true);
  assert.equal(decl.declaration.params[1].defaultValue?.kind, 'Literal');
  const symbols = check(source);
  for (const name of ['f', 'F', 'Named', 'Nullable']) {
    const type = symbols.get(name)!.type;
    assert.ok(type.kind === 'function');
    assert.equal(requiredArgumentCount(type), 1);
    assert.deepEqual(type.defaultParams, [1]);
    assert.equal(typeToString(parameterType(type, 1)), name === 'Nullable' ? 'string | null' : 'string');
    assert.equal(typeToString(parameterType(type, 2)), 'boolean | null');
  }
  assert.equal(typeToString(symbols.get('Named')!.type), '(number, string=, boolean?) => void');
  const formatted = formatCraftScript(source);
  assert.match(formatted, /b: string = "hola"/);
  assert.equal(formatCraftScript(formatted), formatted);
  assert.doesNotThrow(() => check(formatted));
  for (const bad of [
    'fn f(x?:number=1):void{}',
    'fn f(x:number=1,y:number):void{}',
    'let f=(x=1,y:number)=>y;',
    'fn f(x:number=):void{}',
    'type Bad=(number=1)=>void;',
    'type Bad=(number?=)=>void;',
    'type Bad=(number=,string)=>void;',
    'type Bad=(number=);',
    'declare fn f(x:number=1):void;',
    'interface I { fn f(x:number=1):void; }',
  ]) assert.throws(() => parse(bad), (err: unknown) =>
    err instanceof CraftError && err.phase === 'Parser', bad);
});

it('H.2.D: valores por defecto solo se evalúan al omitir; null explícito y falsy se conservan', () => {
  assert.equal(execute(`
    let calls=0;
    fn next():number {calls+=1;return calls;}
    fn f(a:number=next(),b:number=a+next(),c?:number):void {
      print(a);print(b);print(c);
    }
    f(); f(0,0,0); f(10); print(calls);
    fn show(s:string="hola",b:boolean=true,n:number|null=9):void {print(s);print(b);print(n);}
    show("",false,null); show();
    fn mix(a?:number,b:number|null=a):number|null{return b;}
    print(mix());print(mix(7));print(mix(null,0));
    fn fresh(xs:number[]=[1]):number {xs[0]+=1;return xs[0];}
    print(fresh());print(fresh());
  `), '1\n3\nnull\n0\n0\n0\n10\n13\nnull\n3\n\nfalse\nnull\nhola\ntrue\n9\nnull\n7\n0\n2\n2');
  for (const [source, message] of [
    ['fn f(x:number="x"):void{}', /por defecto incompatible/],
    ['fn f(x:number=null):void{}', /por defecto incompatible/],
    ['fn f(x:number=1):void{} f(null);', /incompatible/],
    ['fn f(x:number,y:number=1):void{} f();', /entre 1 y 2/],
    ['fn f(x:number=1):void{} f(1,2);', /entre 0 y 1/],
    ['fn f(x:void=1):void{}', /void/],
    ['let f=(xs=[])=>xs;', /inferir/],
  ] as const) invalid(source, message);
});

it('H.2.D: entorno de parámetros, this, match y ?. conservan su propio ámbito', () => {
  assert.equal(execute(`
    let x=5;
    fn f(n:number=x):number {let x=100;return n+x;}
    print(f());
    struct S {
      value?:number;
      fn get(n:number|null=this.value?.toString()?.length):number|null{return n;}
      fn select(n:number=match(this.value){null=>1,_=>2}):number{return n;}
    }
    let missing=S{};let present=S{value:12};
    print(missing.get());print(present.get());print(present.select());print(missing.select());
    let a=(n=2,m=n+1)=>m;print(a());print(a(5));
    let b=(n:number|null=present?.value)=>n;print(b());
    let none:S|null=null;
    print(none?.select());
    fn use(cb:(number)=>number=(v)=>v+1):number{return cb(6);}
    print(use());print(use((v)=>v*2));
  `), '105\nnull\n2\n2\n1\n3\n6\n12\nnull\n7\n12');
  for (const [source,message] of [
    ['let x=1;fn f(x:number=x):number{return x;}', /no está inicializado/],
    ['let y=1;fn f(x:number=y,y:number=2):number{return x;}', /no está inicializado/],
    ['fn f(x:number=y):number{let y=1;return x;}', /no está declarado/],
    ['let f=(n:number=n)=>n;', /no está inicializado/],
    ['let f=(n:number=m,m:number=2)=>n;', /no está inicializado/],
    ['async fn g():Promise<number>{return 1;} async fn f(x:number=await g()):Promise<number>{return x;}', /await/],
  ] as const) invalid(source,message);
});

it('H.2.D: compatibilidad de firmas, interfaces, alias genéricos y callbacks', () => {
  assert.equal(execute(`
    type Default<T> =(T=)=>T;
    fn choose<T>(n:T,fallback:T=n):T{return fallback;}
    print(choose(4));print(choose("a","b"));
    struct Box<T>{value:T;fn get(x:T=this.value):T{return x;}}
    let box=Box<number>{value:8};print(box.get());
    fn f(x:number=1):number{return x;}
    let cb:Default<number> =f;print(cb());print(cb(3));
    let required:(number)=>number=f;print(required(4));
    let zero:()=>number=f;print(zero());
    interface I {fn get(n:number=):number;}
    struct S {fn get(n:number=9):number{return n;}}
    let i:I=S{};print(i.get());
    fn acceptsNull(n?:number):number {if(n==null){return 6;}return n;}
    let safe:Default<number> =acceptsNull;print(safe());
    let a=[1,2];let mapped=a.map((n,offset=10)=>n+offset);print(mapped[1]);
    let contextual:(number?)=>number|null=(n=1)=>n;print(contextual(null));print(contextual());
  `), '4\nb\n8\n1\n3\n4\n1\n9\n6\n12\nnull\n1');
  for (const source of [
    'fn f(n:number=1):number{return n;} let g:(number?)=>number=f;',
    'fn f(n:number):number{return n;} let g:(number=)=>number=f;',
    'interface I{fn f(n?:number):number;} struct S{fn f(n:number=1):number{return n;}} let i:I=S{};',
    'fn f<T>(n:T=1):T{return n;}',
    'fn f<T>(values:T[]=[]):T[]{return values;} f();',
  ]) invalid(source, /incompatible|asignar|inferir/);
});

it('H.2.D: funciones async y cadenas opcionales no ejecutan defaults si se corta la llamada', () => {
  assert.equal(execute(`
    let calls=0;
    fn next():number{calls+=1;return calls;}
    struct S {async fn get(x:number=next()):Promise<number>{return x;}}
    async fn main():Promise<void>{
      let s:S|null=null;print(await s?.get());print(calls);
      let t=S{};print(await t.get());print(await t.get(0));
      let f=async (n=next())=>n;
      print(await f());print(await f(9));print(calls);
      let callback:((number=)=>Promise<number>)|null=null;print(await callback?.());
    }
    main();
  `), 'null\n0\n1\n0\n2\n9\n2\nnull');
});

it('H.2.D: módulos ESM, defaults nativos y declaraciones sin cuerpo', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-default-'));
  try {
    const entry = join(root, 'main.csc'); const lib = join(root, 'lib.csc');
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'native.js'), 'export function read(n=9){return String(arguments.length)+":"+n;}');
    writeFileSync(lib, 'export fn accept(n:number=12):number{return n;}');
    writeFileSync(entry, `
      declare module "./native.js" {fn read(n:number=):string;}
      import {read} from "./native.js";import {accept} from "./lib";
      print(read());print(read(0));print(accept());print(accept(8));
    `);
    const project = compileProject(entry);
    for (const [path, mod] of project.modules) writeFileSync(path.replace(/\.csc$/, '.js'), mod.jsCode);
    const run = spawnSync(process.execPath, [entry.replace(/\.csc$/, '.js')], {encoding:'utf8',env});
    assert.equal(run.status,0,run.stderr);
    assert.equal(run.stdout.trim(),'0:9\n1:0\n12\n8');
    const js = spawnSync(process.execPath,['--input-type=module','-e',
      'import {accept} from "./lib.js";console.log(accept(undefined));console.log(accept(0));console.log(accept.length);'],
      {cwd:root,encoding:'utf8',env});
    assert.equal(js.status,0,js.stderr);
    assert.equal(js.stdout.trim(),'12\n0\n0');
  } finally {rmSync(root,{recursive:true,force:true});}
});

it('H.2.D: LSP muestra tipos efectivos, firmas y referencias en los inicializadores', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-default-lsp-'));
  try {
    const entry=join(root,'main.csc');
    const source='fn total(a:number,b:number=a+1):number{return b;}\nlet f=(n=3)=>n;\nprint(total(4));\nprint(f());';
    writeFileSync(entry,source);
    const project=compileProject(entry);
    const analyzer=new SemanticAnalyzer(project.modules);
    assert.match(analyzer.getHover(entry,1,4)?.contents??'',/total: \(number, number=\) => number/);
    assert.match(analyzer.getHover(entry,1,19)?.contents??'',/b: number/);
    assert.match(analyzer.getHover(entry,2,8)?.contents??'',/n: number/);
    const ref=analyzer.getDefinition(entry,1,source.split('\n')[0].indexOf('a+1')+1);
    assert.equal(ref?.line,1);
    assert.equal(ref?.column,10);
  } finally {rmSync(root,{recursive:true,force:true});}
});
