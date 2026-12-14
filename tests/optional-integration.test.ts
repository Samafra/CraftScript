import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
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
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, timeout: 5000 });
}

it('H.2.C: ejemplo integrado, formato idempotente y tipos de todas las ausencias', () => {
  const source = readFileSync(resolve('examples/opcionales_integrados.csc'), 'utf8');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  for (const program of [source, formatted]) {
    const run = execute(program);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), '42\n42\nnull\nnull\n0\nnull\nnull\nnull\nnull\n7');
  }
  const ast = parse('struct S { f?: (number?)=>number|null; } fn read(s?:S):number|null{return s?.f?.();} let x=read();');
  const checker = new TypeChecker();
  checker.check(ast);
  const fn = ast.body[1];
  assert.ok(fn.kind === 'FnDecl');
  assert.equal(typeToString(checker.parameterTypes.get(fn.params[0])!), 'S | null');
  const ret = fn.body.statements[0];
  assert.ok(ret.kind === 'Return' && ret.value);
  assert.equal(typeToString(checker.nodeTypes.get(ret.value)!), 'number | null');
});

it('H.2.C: cortocircuito combinado, orden, valores falsy y callbacks opcionales', () => {
  const run = execute(`
    struct Work { call?: (number?)=>number|null; items?: number[]; }
    let effects="";
    fn argument():number{effects=effects+"A";return 0;}
    fn get(present?:boolean):Work|null{
      effects=effects+"R";
      if(present==null){return null;}
      if(present==false){return Work{};}
      return Work{call:(n?)=>{effects=effects+"C";return n;},items:[10]};
    }
    print(get()?.call?.(argument())); print(effects);
    print(get(false)?.call?.(argument())); print(effects);
    print(get(true)?.call?.()); print(effects);
    print(get(true)?.call?.(argument())); print(effects);
    print(get(false)?.items?.[argument()]); print(effects);
    print(get(true)?.items?.[argument()]); print(effects);
    let list=Work{items:[1,2]};
    print(list?.items?.map((n:number,extra?:number)=>{if(extra==null){return n*2;}return 0;})[1]);
  `);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'null\nR\nnull\nRR\nnull\nRRRC\n0\nRRRCRAC\nnull\nRRRCRACR\n10\nRRRCRACRRA\n4');
  const outOfBounds = execute('struct S { xs?:number[]; } fn f(s?:S):number|null{return s?.xs?.[2];} print(f(S{xs:[1]}));');
  assert.notEqual(outOfBounds.status, 0);
  assert.match(outOfBounds.stderr, /RangeError/);
});

it('H.2.C: diagnósticos combinados, aridad y refinamientos frente a efectos', () => {
  for (const [source, message] of [
    ['struct S { cb?:(number,number?)=>number; } fn f(s?:S):number|null{return s?.cb?.();}', /entre 1 y 2/],
    ['struct S { cb?:(number?)=>number; } fn f(s?:S):number|null{return s?.cb?.("x");}', /incompatible/],
    ['struct S { cb?:(number?)=>number; } fn f(s?:S):number|null{return s?.cb();}', /null/],
    ['struct S { xs?:[number,string]; } fn f(s?:S):number|null{return s?.xs?.[2];}', /fuera de rango/],
    ['struct S { xs?:[number,string]; } fn f(s?:S):number{return s?.xs?.[0];}', /retorno incompatible/],
    ['struct S { cb?: (number?)=>number; } let s=S{}; fn must(n:number|null):number{return 1;} s.cb=must;', /asignar/],
    ['struct S { cb?:()=>void; } fn f(s?:S):void {let v=s?.cb?.();}', /void/],
    ['let x:string|null="ok"; struct S { cb?: (number?)=>boolean; } let s=S{cb:(n?)=>{x=null;return true;}}; if(x!=null && s?.cb?.()==true){print(x.toUpperCase());}', /null/],
    ['let x:string|null="ok"; struct S { cb?: (number?)=>Promise<boolean>; } async fn clear(n?:number):Promise<boolean>{x=null;return true;} let s=S{cb:clear}; async fn f():Promise<void>{if(x!=null && (await s?.cb?.())==true){print(x.toUpperCase());}}', /null/],
  ] as const) {
    assert.throws(() => check(source), (error: unknown) =>
      error instanceof CraftError && error.phase === 'TypeChecker' && message.test(error.message), source);
  }
  const good = execute(`
    struct S { cb?: (number?)=>boolean; }
    let x:string|null="ok"; let s=S{cb:(n?)=>{x=null;return true;}};
    const saved=x; if(saved!=null && s?.cb?.()==true){print(saved.toUpperCase());}
    print(x);
  `);
  assert.equal(good.status, 0, good.stderr);
  assert.equal(good.stdout.trim(), 'OK\nnull');
});

it('H.2.C: grafo ESM genérico y JS externo conservan this, omisión y getter único', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-optional-audit-'));
  try {
    const lib = join(root, 'model.csc');
    const main = join(root, 'main.csc');
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'native.js'), `
      let reads=0;
      const obj={base:8,get callback(){reads++;return function(n=2){return this.base+n+arguments.length;}}};
      export function get(flag){return flag?obj:undefined;} export function count(){return reads;}
    `);
    writeFileSync(lib, `
      export type Handler<T> = (T?)=>T|null;
      export struct Entry<T>{cb?:Handler<T>;}
      export fn invoke<T>(entry?:Entry<T>,value?:T):T|null{return entry?.cb?.(value);}
    `);
    writeFileSync(main, `
      declare module "./native.js" {
        struct External {base:number; callback?: (number?)=>number;}
        fn get(flag:boolean):External|null; fn count():number;
      }
      import {get,count} from "./native.js";
      import {Entry,invoke} from "./model";
      print((get(false)?.callback)?.());print(count());
      print((get(true)?.callback)?.());print(count());
      print(get(true)?.callback?.(0));print(count());
      let model=Entry<number>{cb:(n?)=>n};
      print(invoke<number>());print(invoke(model));print(invoke(model,7));
    `);
    const graph = compileProject(main);
    for (const [path, mod] of graph.modules) writeFileSync(path.replace(/\.csc$/, '.js'), mod.jsCode);
    const run = spawnSync(process.execPath, [main.replace(/\.csc$/, '.js')], { encoding: 'utf8', env, timeout: 5000 });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), 'null\n0\n10\n1\n9\n2\nnull\nnull\n7');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('H.2.C: LSP completa resultados de llamadas, índices y cadenas sin sugerir accesos nulos', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-optional-completion-'));
  try {
    const main = join(root, 'main.csc');
    const lines = [
      'struct User { name?:string; fn read(n?:number):string|null{return this.name;} }',
      'struct Group { users?:[User]; main:User; }',
      'fn find(n?:number):Group|null{return null;}',
      'print(find()?.main.name);',
      'print(find()?.users?.[0]?.name);',
      'print((find()?.main)?.name);',
      'print(find()?.main.read());',
    ];
    const source = lines.join('\n');
    writeFileSync(main, source);
    const analyzer = new SemanticAnalyzer(compileProject(main).modules);
    const complete = (line: number, after: string) => {
      const col = lines[line - 1].indexOf(after) + after.length + 1;
      return analyzer.getCompletions(main, line, col, source);
    };
    assert.ok(complete(4,'find()?.').some(x=>x.label==='users'));
    assert.equal(complete(5,'[0]?.').find(x=>x.label==='read')?.detail,'(number?) => string | null');
    assert.equal(complete(4,'main.').find(x=>x.label==='name')?.detail,'string | null (opcional)');
    assert.ok(complete(6,'main)?.').some(x=>x.label==='name'));
    const repaired = source.replace('print((find()?.main)?.name);','print((find()?.main));');
    const incomplete = repaired.replace('print((find()?.main));','print((find()?.main).);');
    const recovered = new SemanticAnalyzer(compileProject(main,new Map([[main,repaired]])).modules);
    assert.deepEqual(recovered.getCompletions(main,6,'print((find()?.main).'.length+1,incomplete),[]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
