import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { TokenType } from '../src/lexer/token.js';
import { Parser } from '../src/parser/parser.js';
import { TypeChecker } from '../src/checker/checker.js';
import { typeToString } from '../src/checker/types.js';
import { Emitter } from '../src/codegen/emitter.js';
import { formatCraftScript } from '../src/formatter/formatter.js';
import { SemanticAnalyzer } from '../src/checker/analyzer.js';
import { compileProject } from '../src/compiler.js';
import { CraftError } from '../src/utils/errors.js';

const parse = (source: string) => new Parser(new Lexer(source).tokenize()).parse();
const check = (source: string) => {
  const ast = parse(source);
  const checker = new TypeChecker();
  checker.check(ast);
  return { ast, checker };
};
const env = { ...process.env, FORCE_COLOR: '0' };
function execute(source: string) {
  const { ast, checker } = check(source);
  const code = new Emitter(checker.nodeTypes, checker.declarationTypes).emit(ast);
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, timeout: 5000 });
}
const expectOutput = (source: string, output: string) => {
  const result = execute(source);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), output);
};

it('H.3.A: token exacto, precedencia, asociación y fronteras lógicas', () => {
  const tokens = new Lexer('a?.b??c?').tokenize();
  assert.deepEqual(tokens.slice(0, -1).map(t => [t.type, t.lexeme]), [
    [TokenType.IDENTIFIER, 'a'], [TokenType.OPTIONAL_DOT, '?.'], [TokenType.IDENTIFIER, 'b'],
    [TokenType.NULLISH, '??'], [TokenType.IDENTIFIER, 'c'], [TokenType.QUESTION, '?'],
  ]);
  assert.equal(tokens[3].column, 5);
  const ast = parse('let z = a ?? b ?? c + d * e;');
  const decl = ast.body[0];
  assert.ok(decl.kind === 'VarDecl');
  const expr = decl.initializer;
  assert.ok(expr.kind === 'Binary' && expr.operator === '??');
  assert.ok(expr.left.kind === 'Binary' && expr.left.operator === '??');
  assert.ok(expr.right.kind === 'Binary' && expr.right.operator === '+');
  assert.ok(expr.right.right.kind === 'Binary' && expr.right.right.operator === '*');
  for (const bad of ['a ?? b || c;', 'a || b ?? c;', 'a ?? b && c;', 'a && b ?? c;',
    'a ?? b ?? c || d;', 'a ?? b = c;', 'a ?? = b;', 'a ? ? b;', 'a ??;', 'a ??? b;']) {
    assert.throws(() => parse(bad), (e: unknown) => e instanceof CraftError && e.phase === 'Parser', bad);
  }
  expectOutput('let x:boolean|null=null; print((x??false)||true); print(x??(true&&false)); print((false||true)??false); print(null??2+3*4);', 'true\nfalse\ntrue\n14');
});

it('H.3.A: ejemplo único, formato idempotente y conservación de falsy', () => {
  const source = readFileSync(resolve('examples/coalescencia_nula.csc'), 'utf8');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  for (const program of [source, formatted]) {
    expectOutput(program, 'Anónimo\ntrue\nfalse\n0\n0\n42\n1\nInvitado\nCraftScript\n5\n6\n12\ntrue');
  }
  assert.equal(formatCraftScript('let x=null??2; // ??\n'), 'let x = null ?? 2; // ??\n');
  expectOutput('let n:number|null=null; print(`valor=${n??5}`);', 'valor=5');
});

it('H.3.A: resultado exacto, uniones, literales, tuplas, arrays y funciones', () => {
  const source = `
    let x:number|null=null; let v=x??1; let mixed=x??"otro";
    let nullable=x??null; let known=2??"otro"; let only=null??"x";
    let literal:"a"|"b"=(null??"a");
    let list:number[]|null=null; let xs=list??[]; let size=xs.length;
    let tuple:[number,string]|null=null; let pair:[number,string]=tuple??[1,"a"];
    let f:((number)=>number)|null=null;
    let cb=f??((n)=>n+1); let result=cb(2);
    let g: (number)=>number = null??(n)=>n*2;
    fn generic<T>(x:T|null,y:T):T{return x??y;}
    fn different<T>(x:T):T|string{return x??"otro";}
    print(generic<number>(null,42)); print(different<null>(null)); print(result); print(g(3));
  `;
  const {ast, checker} = check(source);
  const types = Object.fromEntries(ast.body.flatMap(stmt => stmt.kind === 'VarDecl'
    ? [[stmt.name, typeToString(checker.declarationTypes.get(stmt)!)]] : []));
  assert.equal(types.v, 'number');
  assert.equal(types.mixed, 'number | string');
  assert.equal(types.nullable, 'number | null');
  assert.equal(types.known, 'number');
  assert.equal(types.only, 'string');
  assert.equal(types.xs, 'number[]');
  assert.equal(types.pair, '[number, string]');
  assert.equal(types.cb, '(number) => number');
  expectOutput(source, '42\notro\n3\n6');
  // Un T sin límite puede ser null; el fallback no se puede descartar.
  assert.throws(() => check('fn invalid<T>(x:T):T{return x??1;}'), /retorno incompatible/i);
});

it('H.3.A: tipos inválidos y efectos de caminos condicionales', () => {
  for (const [source, message] of [
    ['let x:number|null=null; let y:number=x??"bad";', /asignar/],
    ['let x:number|null=null; let y:number=x??null;', /asignar/],
    ['fn f():void{} let y=f()??1;', /void/],
    ['fn f():void{} let y=1??f();', /void/],
    ['let y=1??missing;', /no está declarado/],
    ['let x:number|null=null; print(x??"x"+true); let y:boolean=x??false;', /asignar/],
    ['let x:string|null="a"; fn clear():boolean{x=null;return true;} let b:boolean|null=null; if(x!=null){let value=b??clear();print(x.length);}', /null/],
  ] as const) {
    assert.throws(() => check(source), (e: unknown) => e instanceof CraftError && e.phase === 'TypeChecker' && message.test(e.message), source);
  }
  expectOutput(`
    let log="";
    fn left(v?:number):number|null{log=log+"L";return v;}
    fn right():number{log=log+"R";return 7;}
    print(left(0)??right()); print(log);
    print(left()??right()??right()); print(log);
    async fn get(v?:number):Promise<number|null>{log=log+"A";return v;}
    async fn test():Promise<void>{print((await get(0))??(await get(9)));print((await get())??(await get(9)));print(log);}
    test();
  `, '0\nL\n7\nLLR\n0\n9\nLLRAAA');
});

it('H.3.A: ESM externo, undefined, getter único y propagación de errores', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-nullish-'));
  try {
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'native.js'), `
      let reads=0;
      export const value={get item(){reads++;return reads===1?undefined:0;}};
      export function count(){return reads;}
      export function fail(){throw new Error('left failed');}
    `);
    const main = join(root, 'main.csc');
    writeFileSync(main, `
      declare module "./native.js"{struct External{item:number|null;} const value:External; fn count():number; fn fail():number|null;}
      import {value,count,fail} from "./native.js";
      print(value.item??9); print(count()); print(value.item??9); print(count());
      print(fail()??10);
    `);
    const graph = compileProject(main);
    for (const [path, mod] of graph.modules) writeFileSync(path.replace(/\.csc$/, '.js'), mod.jsCode);
    const run = spawnSync(process.execPath, [main.replace(/\.csc$/, '.js')], {encoding:'utf8', env, timeout:5000});
    assert.notEqual(run.status, 0);
    assert.equal(run.stdout.trim(), '9\n1\n0\n2');
    assert.match(run.stderr, /left failed/);
  } finally { rmSync(root, {recursive:true, force:true}); }
});

it('H.3.A: LSP infiere el resultado y completa miembros del receptor coalescido', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-nullish-lsp-'));
  try {
    const path = join(root, 'example.csc');
    const source = 'struct S{n:number;} let x:S|null=null;\nlet resolved = x??S{n:1};\nprint(resolved.n);';
    writeFileSync(path, source);
    const analyzer = new SemanticAnalyzer(compileProject(path).modules);
    // Las pruebas del analizador se realizan sobre el texto real, sin simulación del checker.
    assert.match(analyzer.getHover(path, 2, 5)?.contents ?? '', /resolved: S/);
    const completions = analyzer.getCompletions(path, 3, 'print(resolved.'.length + 1, source);
    assert.ok(completions.some(item => item.label === 'n'));
  } finally { rmSync(root, {recursive:true, force:true}); }
});

it('H.3.A: una flecha devuelta recibe el contexto inferido por otro callback', () => {
  expectOutput(`
    fn construir<T,U,R>(n:T,crear:(T)=>((U)=>R),producir:(T)=>U):R{
      return crear(n)(producir(n));
    }
    print(construir(123,(a)=>null??((b)=>b.length),(n)=>n.toString()));
    let callback:((number)=>number)|null=null;
    fn apply(f:(number)=>number):number{return f(4);}
    print(apply(callback??((x)=>x*2)));
    let direct = ((n:number)=>{return n+1;})??((n:number)=>n*2);
    print(direct(2));
    let block = (n:number)=>{return n+1;}??((n:number)=>n*2);
    print(block(3));
  `, '3\n8\n3\n4');
});

it('H.3.A: el resaltado trata ?? como un operador y conserva ? y ?.', () => {
  const grammar = JSON.parse(readFileSync(resolve('vscode-craftscript/syntaxes/craftscript.tmLanguage.json'), 'utf8'));
  const pattern = new RegExp(grammar.repository.operators.patterns[0].match, 'g');
  assert.deepEqual('a?.b??c??=d?'.match(pattern), ['?.', '??', '??=', '?']);
});
