import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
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
function output(source: string, expected: string) {
  const run = execute(source);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), expected);
}

it('H.4.A: precedencia, asociación a la derecha y posiciones de ambos separadores', () => {
  const { body } = parse('x = a ?? b ? c + d : e ? f : g = h;');
  const statement = body[0];
  assert.ok(statement.kind === 'ExprStmt' && statement.expression.kind === 'Assign');
  const expression = statement.expression.value;
  assert.ok(expression.kind === 'Conditional');
  assert.equal(expression.line, 1);
  assert.equal(expression.column, 12);
  assert.equal(expression.colonPosition.column, 20);
  assert.ok(expression.condition.kind === 'Binary' && expression.condition.operator === '??');
  assert.ok(expression.whenTrue.kind === 'Binary' && expression.whenTrue.operator === '+');
  assert.ok(expression.whenFalse.kind === 'Conditional' && expression.whenFalse.whenFalse.kind === 'Assign');
  const nested = parse('a ? b ? c : d : e;').body[0];
  assert.ok(nested.kind === 'ExprStmt' && nested.expression.kind === 'Conditional' && nested.expression.whenTrue.kind === 'Conditional');
  const tokens = new Lexer('a?.b??c?d:e??=f').tokenize();
  assert.deepEqual(tokens.filter(t => [TokenType.OPTIONAL_DOT, TokenType.NULLISH, TokenType.QUESTION, TokenType.COLON, TokenType.NULLISH_ASSIGN].includes(t.type))
    .map(t => t.lexeme), ['?.', '??', '?', ':', '??=']);
  for (const bad of ['a ? b;', 'a ? : c;', 'a ? b :;', '(a ? b : c) = d;', 'a ?? b || c ? d : e;', 'a ? b : c : d;']) {
    assert.throws(() => parse(bad), (e: unknown) => e instanceof CraftError && e.phase === 'Parser', bad);
  }
  output('let x=0;print(x=1+2*3>4?9:8); print(x); print((false?2:3)*4); print(false||true?1:2); print(null??false?1:2); print(true?(x=5):x=6);print(x);', '9\n9\n12\n1\n2\n5\n5');
});

it('H.4.A: paréntesis, anotaciones de retorno y opcionales no se confunden con el ternario', () => {
  output(`
    let x=2; let y=4; print(true?(x):(y));
    print(false?(x+y):MathValue());
    fn MathValue():number{return 9;}
    let f:(number)=>number=true?(a):number=>a+1:(a):number=>a*2;
    print(f(5));
    let g:(number)=>number=false?(f):(n)=>n*3;
    print(g(4));
    let h:(number?)=>number=(n?:number):number=>n==null?0:n+1;
    print(h()); print(h(3));
    let k:(number=)=>number=(v:number=true?7:9)=>v;
    print(k());
    print(\`valor=\${true?(x):(y)}\`);
  `, '2\n9\n6\n12\n0\n4\n7\nvalor=2');
});

it('H.4.A: unión de resultados y contexto de literales, tuplas, arrays y funciones', () => {
  const source = `
    let flag=true; let n=flag?1:2; let mix=flag?1:"x"; let nullable=flag?1:null;
    let state:"a"|"b"=flag?"a":"b"; let pair:[number,string]=flag?[1,"a"]:[2,"b"];
    let list=flag?[]:[1,2]; list.push(3); let opposite=flag?[4]:[];
    const f:(number)=>number=flag?(n)=>n+1:(n)=>n*2;
    fn choose<T>(flag:boolean,a:T,b:T):T{return flag?a:b;}
    print(n);print(state); print(pair[1]); print(list[0]); print(opposite[0]); print(f(4));print(choose(false,1,7));
  `;
  const { ast, checker } = check(source);
  const types = Object.fromEntries(ast.body.flatMap(s => s.kind === 'VarDecl'
    ? [[s.name, typeToString(checker.declarationTypes.get(s)!)]] : []));
  assert.equal(types.n, 'number');
  assert.equal(types.mix, 'number | string');
  assert.equal(types.nullable, 'number | null');
  assert.equal(types.state, '"a" | "b"');
  assert.equal(types.pair, '[number, string]');
  assert.equal(types.list, 'number[]');
  assert.equal(types.opposite, 'number[]');
  assert.equal(types.f, '(number) => number');
  output(source, '1\na\na\n3\n4\n5\n7');
});

it('H.4.A: evaluación exclusiva, orden, errores, await, asignación e índices', () => {
  output(`
    let log="";
    fn condition(flag:boolean):boolean{log=log+"C";return flag;}
    fn value(n:number):number{log=log+n.toString();return n;}
    fn fail():number{throw "wrong branch";}
    print(condition(true)?value(1):fail()); print(log);
    print(condition(false)?fail():value(2)); print(log);
    let list=[10,20]; print(list[condition(false)?0:1]);
    let x:number|null=null; print(condition(false)?(x??=7):(x??5)); print(x??0);
    print(condition(true)?(x??=9):0); print(x??0);
    async fn get(n:number):Promise<number>{log=log+n.toString();return n;}
    async fn test():Promise<void>{print(condition(true)?await get(3):await get(4));print(log);}
    test();
  `, '1\nC1\n2\nC1C2\n20\n5\n0\n9\n9\n3\nC1C2CCCC3');
});

it('H.4.A: narrowing separado en las ramas y rechazo de hechos condicionales fugados', () => {
  output(`
    fn len(s?:string):number{return s!=null?s.length:0;}
    fn len2(s?:string):number{return s==null?0:s.length;}
    print(len("abc")); print(len2("abcd")); print(len2());
    fn compare(v:"a"|2):number{return v=="a"?v.length:v+1;}
    print(compare("a")); print(compare(2));
    let x:string|null=null; print(true?((x??="ok").length):0); print(x??"empty");
  `, '3\n4\n0\n1\n3\n2\nok');
  for (const source of [
    'let x:string|null=null; let y=false?(x??="a"):"b";print(x.length);',
    'let x:string|null=null;let y=false?(x??="a"):x.length;',
    'let x:string|null=null;fn clear():number{x=null;return 0;}if(x!=null){let y=true?clear():1;print(x.length);}',
    'let x:string|null=null;fn clear():number{x=null;return 0;}if(x!=null){let y=true?clear()+x.length:1;}',
    'let x:string|null=null;fn clear():boolean{x=null;return true;}let n=x!=null&&clear()?x.length:0;',
    'let x:string|null=null;let y=x==null?x.length:0;',
  ]) assert.throws(() => check(source), (e: unknown) => e instanceof CraftError && e.phase === 'TypeChecker', source);
});

it('H.4.A: condiciones no booleanas, ramas incompatibles o void y arrays sin evidencia', () => {
  for (const [source, message] of [
    ['let x=1?2:3;', /boolean/],
    ['let x=null?2:3;', /boolean/],
    ['let x:boolean|null=null; let y=x?1:2;', /boolean/],
    ['let x:number=true?1:"bad";', /asignar/],
    ['let x=true?1:missing;', /no está declarado/],
    ['fn f():void{} let x=true?1:f();', /void/],
    ['fn f():void{} let x=true?f():f();', /void/],
    ['let x=true?[]:[];', /inferir/],
  ] as const) assert.throws(() => check(source), (e: unknown) => e instanceof CraftError && e.phase === 'TypeChecker' && message.test(e.message), source);
});

it('H.4.A: callbacks seleccionados, inferencia genérica y colecciones', () => {
  output(`
    fn apply<T,R>(cb:(T)=>R,n:T):R{return cb(n);}
    fn make<T,U,R>(n:T,cb:(T)=>((U)=>R),produce:(T)=>U):R{return cb(n)(produce(n));}
    print(apply(true?(n)=>n+1:(n)=>n*2,4));
    print(make(123,(n)=>n>0?(s)=>s.length:(s)=>s.length+1,(n)=>n.toString()));
    let flag=false; let xs=[1,2,3];
    fn applyFirst<T,R>(n:T,cb:(T)=>R):R{return cb(n);}
    let trace="";
    fn argument():number{trace=trace+"A";return 4;}
    fn selector():boolean{trace=trace+"S";return false;}
    print(applyFirst(argument(),selector()?(n)=>n+1:(n)=>n*3));print(trace);
    print(xs.map(flag?(n)=>n*2:(n)=>n+1)[2]);
    print(xs.filter(flag?(n)=>n>1:(n)=>n<2).length);
    let sum=0; xs.forEach(flag?(n)=>{sum+=n; }:(n)=>{sum+=n*2;}); print(sum);
    async fn test():Promise<void>{let tasks=xs.map(flag?(async(n)=>n+1):(async(n)=>n*2));print(await tasks[2]);}
    test();
  `, '5\n3\n12\nAS\n4\n1\n12\n6');
  assert.throws(() => check('let x=[1].filter(true?(n)=>n>1:(n)=>n+1);'), /incompatible|boolean/);
  assert.throws(() => check(`
    fn apply<T,R>(n:T,cb:(T)=>R,extra:number):R{return cb(n);}
    let x:string|null="a";
    fn clear():boolean{x=null;return true;}
    if(x!=null){apply(1,clear()?(n)=>n:(n)=>n+1,x.length);}
  `), /null/);
  assert.throws(() => check('fn apply<T,R>(cb:(T)=>R,n:T):R{return cb(n);} apply(true?(x)=>x+1:(x:string)=>x,3);'), /incompatible|inferir/);
});

it('H.4.A: ejemplo único, formato idempotente y resaltado de operadores', () => {
  const source = readFileSync(resolve('examples/condicional_ternario.csc'), 'utf8');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  for (const program of [source, formatted]) output(program, 'Adulto\nAdulto\n5\n0\nAnónimo\n42\n1\n6\n11\nsí\n7');
  assert.equal(formatCraftScript('fn f(a?:number):number{return a==null?0:(a);}\n'), 'fn f(a?: number): number{return a == null ? 0 : (a);}\n');
  const grammar = JSON.parse(readFileSync(resolve('vscode-craftscript/syntaxes/craftscript.tmLanguage.json'), 'utf8'));
  const pattern = new RegExp(grammar.repository.operators.patterns[0].match, 'g');
  assert.deepEqual('a?.b??c?d:e??=f'.match(pattern), ['?.', '??', '?', '??=']);
});

it('H.4.A: ESM externo, mapas de origen y navegación LSP de ambas ramas', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-conditional-'));
  try {
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'native.js'), 'let log="";export function condition(v){log+="C";return v;}export function take(){return log;}export const data={get value(){log+="G";return 7;}};export function fail(){throw new Error("failure");}');
    const entry = join(root, 'main.csc');
    const source = `
declare module "./native.js"{struct Data{value:number;} const data:Data; fn condition(v:boolean):boolean;fn take():string;fn fail():number;}
import {data,condition,take,fail} from "./native.js";
struct Item { value:number; }
const a=Item{value:1};
const b=Item{value:2};
let chosen = condition(false) ? a : b;
print(chosen.value);
print(condition(true)?data.value:0);
print(condition(false)?data.value:0);
print(take());
print(condition(true)?fail():0);
`;
    writeFileSync(entry, source);
    const graph = compileProject(entry);
    const analyzer = new SemanticAnalyzer(graph.modules);
    assert.match(analyzer.getHover(entry, 7, 5)?.contents ?? '', /chosen: Item/);
    const line = source.split('\n')[6];
    assert.match(analyzer.getHover(entry, 7, line.indexOf('? a') + 3)?.contents ?? '', /a: Item/);
    assert.match(analyzer.getHover(entry, 7, line.indexOf(': b') + 3)?.contents ?? '', /b: Item/);
    assert.ok(analyzer.getCompletions(entry, 8, 'print(chosen.'.length + 1, source).some(i => i.label === 'value'));
    for (const [path, mod] of graph.modules) {
      const target = path.replace(/\.csc$/, '.js');
      writeFileSync(target, mod.jsCode + '\n//# sourceMappingURL=' + basename(target) + '.map\n');
      writeFileSync(target + '.map', JSON.stringify({ ...mod.sourceMap, file: basename(target), sources: [basename(path)] }));
    }
    const run = spawnSync(process.execPath, ['--enable-source-maps', entry.replace(/\.csc$/, '.js')], { encoding: 'utf8', env, timeout: 5000 });
    assert.notEqual(run.status, 0);
    assert.equal(run.stdout.trim(), '2\n7\n0\nCCGC');
    assert.match(run.stderr, /failure/);
    assert.match(run.stderr, /main\.csc/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
