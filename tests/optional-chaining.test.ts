import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { TokenType } from '../src/lexer/token.js';
import { Parser } from '../src/parser/parser.js';
import { TypeChecker } from '../src/checker/checker.js';
import { Emitter } from '../src/codegen/emitter.js';
import { compileProject } from '../src/compiler.js';
import { SemanticAnalyzer } from '../src/checker/analyzer.js';
import { formatCraftScript } from '../src/formatter/formatter.js';
import { typeToString } from '../src/checker/types.js';
import { CraftError } from '../src/utils/errors.js';

const parse = (source: string) => new Parser(new Lexer(source).tokenize()).parse();
const check = (source: string) => new TypeChecker().check(parse(source));
const env = { ...process.env, FORCE_COLOR: '0' };
function execute(source: string) {
  const ast = parse(source);
  const checker = new TypeChecker();
  checker.check(ast);
  const code = new Emitter(checker.nodeTypes, checker.declarationTypes).emit(ast);
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env });
}

it('H.2.A: token, límites sintácticos, genéricos, formato y asignaciones prohibidas', () => {
  const source = 'struct S { x?:number; } fn id<T>(x:T):T{return x;} let y=id?.<number>(3); let s:S|null=S{}; print(s?.x);';
  const tokens = new Lexer(source).tokenize();
  assert.equal(tokens.filter(t => t.type === TokenType.QUESTION).length, 1);
  assert.equal(tokens.filter(t => t.type === TokenType.OPTIONAL_DOT).length, 2);
  assert.doesNotThrow(() => check(source));
  const formatted = formatCraftScript(source);
  assert.match(formatted, /id\?\.<number>\(3\)/);
  assert.equal(formatCraftScript(formatted), formatted);
  for (const bad of ['a?.b=1;', 'a?.[0]++;', '++a?.b;', 'a?.b.c+=1;', 'a ? . b;', 'a?.;', 'a???b;', 'fn f(x?:number,y:number):void{}']) {
    assert.throws(() => parse(bad), (err: unknown) => err instanceof CraftError && err.phase === 'Parser', bad);
  }
});

it('H.2.A: tipo alcanzable, null al final, falsy y límites de la cadena', () => {
  const run = execute(`
    struct Leaf { text:string; count:number; flag:boolean; }
    struct Root { leaf:Leaf; other?:Leaf; }
    fn get(ok:boolean):Root|null {
      if(ok){return Root{leaf:Leaf{text:"",count:0,flag:false}};} return null;
    }
    let yes=get(true); let no=get(false);
    print(yes?.leaf.text==""); print(yes?.leaf.count); print(yes?.leaf.flag);
    print(no?.leaf.text.length); print(yes?.other?.text.length);
    let known:Root=Root{leaf:Leaf{text:"a",count:1,flag:true}};
    let exact:number=known?.leaf.count;
    let maybe:number|null=no?.leaf.count;
    print(exact); print(maybe);
    if(yes!=null){let n:number=yes?.leaf.count; print(n);}
  `);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'true\n0\nfalse\nnull\nnull\n1\nnull\n0');
  for (const [source, message] of [
    ['struct S { a:string; } let s:S|null=null; let n:number=s?.a.length;', /asignar/],
    ['struct S { a:string; } let s:S|null=null; print((s?.a).length);', /null/],
    ['struct S { a?:string; } let s:S|null=null; print(s?.a.length);', /null/],
    ['struct S { a?: (number)=>number; } let s:S|null=null; print(s?.a(1));', /null/],
    ['let s:string|null=null; print(s?.missing);', /propiedad/],
    ['let s:string|null=null; print(s?.toUpperCase(1));', /argumento/],
    ['let f:((number)=>number)|null=null; print(f?.("x"));', /incompatible/],
    ['let f:((number)=>number)|null=null; print(f?.());', /argumento/],
    ['let s:[number,string]|null=null; print(s?.[2]);', /fuera de rango/],
    ['let s:number[]|null=null; print(s?.["x"]);', /índice/],
    ['let s=null; print(s?.a);', /null/],
    ['let f:(()=>void)|null=null; let v=f?.();', /void/],
  ] as const) {
    assert.throws(() => check(source), (err: unknown) => err instanceof CraftError &&
      err.phase === 'TypeChecker' && message.test(err.message), source);
  }
});

it('H.2.A: evaluación única, skip de argumentos/índices, funciones y métodos', () => {
  const run = execute(`
    struct Box {
      value:number; cb?: (number)=>number;
      fn plus(n:number):number {return this.value+n;}
      fn touch():void {this.value++;}
    }
    let calls=0;
    fn arg():number {calls++;return 0;}
    fn obj(ok:boolean):Box|null {calls++;if(ok){return Box{value:5,cb:(n:number)=>n+2};}return null;}
    fn arr(ok:boolean):number[]|null {if(ok){return [9];}return null;}
    print(obj(false)?.plus(arg())); print(calls);
    print(obj(true)?.plus(arg())); print(calls);
    print(obj(false)?.cb?.(arg())); print(calls);
    print(obj(true)?.cb?.(arg())); print(calls);
    print(arr(false)?.[arg()]); print(calls);
    print(arr(true)?.[arg()]); print(calls);
    let f:((number)=>number)|null=null; print(f?.(arg())); print(calls);
    let a=Box{value:8}; print(a.cb?.(arg())); print(calls);
    a?.touch(); print(a.value);
    fn id<T>(x:T):T{return x;} print(id?.<number>(42)); print(id?.("ok"));
  `);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'null\n1\n5\n3\nnull\n4\n2\n6\nnull\n6\n9\n7\nnull\n7\nnull\n7\n9\n42\nok');
});

it('H.2.A: arrays y tuplas conservan find, map, pop y errores de rango', () => {
  const run = execute(`
    let a:number[]|null=[1,2]; let missing:number[]|null=null;
    print(a?.map((n)=>n*2)[1]); print(a?.find((n)=>n==3)); print(a?.pop());
    print(a?.pop?.()); print(missing?.pop()); print(missing?.map((n)=>n)[0]);
    let t:[number,string]|null=[5,"a"]; print(t?.[1].toUpperCase()); print(t?.length);
  `);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), '4\nnull\n2\n1\nnull\nnull\nA\n2');
  for (const source of [
    'let a:number[]|null=[]; print(a?.[0]);',
    'let a:number[]|null=[]; print(a?.pop());',
    'let a:number[]|null=[1]; print(a?.[0.5]);',
  ]) {
    const bad = execute(source);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /RangeError/);
  }
});

it('H.2.A: await condicional, funciones flecha y promesas anulables', () => {
  const run = execute(`
    async fn numberValue(n:number):Promise<number>{return n;}
    async fn forbidden():Promise<number>{throw "no debe ejecutarse";}
    async fn main():Promise<void>{
      let missing:number[]|null=null; let a:number[]|null=[42];
      print(missing?.[await forbidden()]); print(a?.[await numberValue(0)]);
      let f:((number)=>Promise<number>)|null=null;
      print(await f?.(await forbidden()));
      f=numberValue; print(await f?.(await numberValue(7)));
      let getter=(n:number[]|null)=>n?.[0];
      print(getter(null)); print(getter(a));
      let asyncGetter=async(n:number[]|null)=>n?.[await numberValue(0)];
      print(await asyncGetter(a)); print(await asyncGetter(null));
      let direct=async(n:((number)=>Promise<number>)|null)=>n?.(4);
      print(await direct(numberValue)); print(await direct(null));
    }
    main();
  `);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'null\n42\nnull\n7\nnull\n42\n42\nnull\n4\nnull');
});

it('H.2.A: JS externo, getter único, this, undefined y paréntesis', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-chain-'));
  try {
    const entry = join(root, 'main.csc');
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'native.js'), `
      let reads=0;
      const obj={value:8, get cb(){reads++;return function(n){return this.value+n;};}, mandatory(n){return this.value+n;}, missing:undefined};
      export function get(ok){return ok?obj:undefined;}
      export function count(){return reads;}
    `);
    writeFileSync(entry, `
      declare module "./native.js" {
        struct External { value:number; cb?: (number)=>number; mandatory:(number)=>number; missing?:string; }
        fn get(ok:boolean):External|null; fn count():number;
      }
      import {get,count} from "./native.js";
      print(get(false)?.cb?.(2)); print(count());
      print(get(true)?.cb?.(2)); print(count());
      print((get(true)?.cb)?.(3)); print(count());
      let o=get(true); if(o!=null){print((o.cb)?.(4));} print(count());
      print(get(true)?.missing); print(get(true)?.missing?.length);
      let known=get(true); if(known!=null){print((known?.mandatory)(5));}
    `);
    const project = compileProject(entry);
    const output = join(root, 'main.js');
    writeFileSync(output, project.modules.get(entry)!.jsCode);
    const run = spawnSync(process.execPath, [output], { encoding: 'utf8', env });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), 'null\n0\n10\n1\n11\n2\n12\n3\nnull\nnull\n13');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('H.2.A: hover, definición, tipo del resultado y completado nullable', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-chain-lsp-'));
  try {
    const lib = join(root, 'types.csc');
    const entry = join(root, 'main.csc');
    writeFileSync(lib, 'export struct User {\n  name?:string;\n  id:number;\n}\n');
    const source = 'import { User } from "./types";\nlet user:User|null=null;\nlet id=user?.id;\nprint(user?.name);';
    writeFileSync(entry, source);
    const project = compileProject(entry);
    const module = project.modules.get(entry)!;
    const ast = module.ast.body[2];
    assert.ok(ast.kind === 'VarDecl');
    assert.equal(typeToString(module.nodeTypes!.get(ast.initializer)!), 'number | null');
    const analyzer = new SemanticAnalyzer(project.modules);
    assert.match(analyzer.getHover(entry, 4, 14)?.contents ?? '', /name: string \| null/);
    assert.equal(analyzer.getDefinition(entry, 4, 14)?.filePath, lib);
    const completions = analyzer.getCompletions(entry, 4, 13, source);
    assert.equal(completions.find(item => item.label === 'name')?.detail, 'string | null (opcional)');
    assert.equal(completions.find(item => item.label === 'id')?.detail, 'number');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
