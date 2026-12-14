import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { Parser } from '../src/parser/parser.js';
import { TypeChecker } from '../src/checker/checker.js';
import { typeToString } from '../src/checker/types.js';
import { compileProject } from '../src/compiler.js';
import { SemanticAnalyzer } from '../src/checker/analyzer.js';
import { Emitter } from '../src/codegen/emitter.js';
import { formatCraftScript } from '../src/formatter/formatter.js';
import { CraftError } from '../src/utils/errors.js';

const parse = (source: string) => new Parser(new Lexer(source).tokenize()).parse();
const check = (source: string) => new TypeChecker().check(parse(source));
const invalid = (source: string, message: RegExp) => assert.throws(() => check(source),
  (err: unknown) => err instanceof CraftError && err.phase === 'TypeChecker' && message.test(err.message), source);
const env = { ...process.env, FORCE_COLOR: '0' };
function execute(source: string) {
  const ast = parse(source); const checker = new TypeChecker(); checker.check(ast);
  const code = new Emitter(checker.nodeTypes, checker.declarationTypes).emit(ast);
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, timeout: 5000 });
}

it('Auditoría G: composición de las cinco ampliaciones, formato y rechazo de mutaciones inválidas', () => {
  const source = readFileSync(resolve('examples/tipos_avanzados.csc'), 'utf8');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  for (const program of [source, formatted]) {
    const run = execute(program);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), 'ADA\n7\nSin datos');
  }
  for (const [suffix, expected] of [
    ['registro.datos = ["desconocido", "Ada"];', /incompatible/],
    ['registro.datos = ["abierto", 1];', /incompatible/],
    ['print(registro.datos[0]);', /null/],
    ['const par=registro.datos; if(par!=null){par[0]="otro";}', /asignar/],
    ['const par=registro.datos; if(par!=null){par.push("cerrado");}', /longitud fija/],
    ['interface Obligatorio { datos: Datos<string>|null; } let destino:Obligatorio=registro;', /asignar/],
  ] as const) invalid(source + '\n' + suffix, expected);
});

it('Auditoría G: no se reinstalan refinamientos obsoletos en condiciones anidadas', () => {
  for (const [source, expected] of [
    ['let x:"a"|"b"|"c"="c"; fn reset():boolean {x="a";return true;} if(x!="a" && (reset() && x!="b")) { let y:"c"=x; print(y); }', /asignar/],
    ['let x:"a"|"b"|null="a"; fn reset():boolean {x=null;return true;} if(x!=null && (reset() && x!="b")) { print(x.toUpperCase()); }', /null/],
    ['let x:"a"|"b"|null="a"; fn reset():boolean {x=null;return false;} if(x==null || (reset() || x=="b")) {} else { print(x.toUpperCase()); }', /null/],
    ['let x:"a"|"b"|null="a"; if(x!=null && ([1].some((n)=>{x=null;return true;}) && x!="b")) {print(x.toUpperCase());}', /null/],
    ['let x:"a"|"b"|null="a"; async fn reset():Promise<boolean>{x=null;return true;} async fn go():Promise<void>{if(x!=null && ((await reset()) && x!="b")){print(x.toUpperCase());}}', /null/],
    ['let x:"a"|"b"|null="a"; fn reset():boolean {x=null;return true;} while(x!=null && (reset() && x!="b")) { print(x.toUpperCase()); }', /null/],
  ] as const) invalid(source, expected);
  // Hechos nuevos tras la llamada y snapshots const siguen siendo válidos.
  const run = execute(`
    let x:"a"|"b"|null="a";
    fn change():boolean {x="b";return true;}
    if(x!=null && (change() && x=="b")) {let b:"b"=x;print(b);}
    const snapshot:"a"|"b"|null="a";
    if(snapshot!=null && (change() && snapshot!="b")) {let a:"a"=snapshot;print(a);}
    let y:"a"|"b"|null="a";
    if(y!=null && y!="b") {let a:"a"=y;print(a);}
  `);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'b\na\na');
});

it('Auditoría G: void inferido no puede eludir la prohibición de argumentos genéricos', () => {
  const noop = 'fn noop():void {} ';
  for (const source of [
    'fn f<T>(x:T):void {} f(noop());',
    'fn f<T>(x:T):T[] { return []; } let result=f(noop());',
    'fn f<T>(x:T):T { return x; } f<void>(noop());',
    'struct Box<T>{ cb?:()=>T; } let box=Box{cb:noop};',
    'fn f<T>(cb:()=>T):void {} f(noop);',
    'fn f<T>(x:T):[T] {return [x];} f(noop());',
  ]) invalid(noop + source, /void/);
  assert.doesNotThrow(() => check(noop + `
    struct Work { call?:()=>void; }
    let task=Work{ call:noop };
    fn f<T>(x:T):T {return x;}
    async fn job():Promise<void>{}
    let promised:Promise<void> = f(job());
    let saved:()=>void = f(noop);
    let pair:[()=>void,Promise<void>] = [saved,promised];
  `));
});

it('Auditoría G: recursión estructural exacta y expansión no demostrable sin desbordamiento', () => {
  // Una referencia mutable a N no puede convertirse en una interfaz que
  // permitiría escribir una implementación diferente de A en N.next.
  invalid(`
    interface A<T>{ next?:A<T>; value:T; }
    struct N<T>{ next?:N<T>; value:T; }
    let n=N<number>{value:4}; let a:A<number> = n;
  `, /asignar/);
  // Dos interfaces recursivas sí pueden demostrar compatibilidad al
  // repetir exactamente la pareja de instancias, sin expandirla otra vez.
  assert.doesNotThrow(() => check(`
    interface A<T>{ next?:A<T>; value:T; }
    interface B<T>{ next?:B<T>; value:T; }
    declare const a: A<number>; let b: B<number> = a;
    let again:A<number> = b;
    struct Chain<T> { next?:Chain<T[]>; value:T; }
    let chain=Chain<number>{value:2}; print(chain.value);
  `));
  invalid('interface A<T>{ next?:A<T>; value:T; } interface B<T>{ next?:B<T>; value:T; } declare const a:A<number>; let b:B<string> = a;', /asignar/);
  invalid('interface A<T>{next?:A<T[]>;} interface B<T>{next?:B<T[]>;} declare const a:A<number>; let b:B<number> = a;', /asignar/);
  invalid('interface A<T>{next?:A<[T,T]>;} interface B<T>{next?:B<[T,T]>;} declare const a:A<number>; let b:B<number> = a;', /asignar/);
});

it('Auditoría G: interoperabilidad, aliases de importación y navegación por identidad de registro', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-advanced-'));
  try {
    const first = join(root, 'first.csc'); const second = join(root, 'second.csc'); const entry = join(root, 'main.csc');
    const firstText = 'export struct Item<T> { field?:T; fn describe():string{return "first";} }';
    const secondText = `export type State = ("open" | "closed" | 0) & string;
export type Row<T> = [State,T];
export struct Item<T> {
  field?:T;
  fn   describe():string{return "second";}
}
export interface Id { id:number; }
export interface Payload<T>{ data?:Row<T>; }
export type View<T> = Id & Payload<T>;`;
    const source = `import { Item as First } from "./first";
import { Item as Second, State, Row, View } from "./second";
declare module "./native.js" { struct Native { id:number; data?:Row<string>; } fn get():Native; }
import { get } from "./native.js";
let one=First<number>{field:3};
let two=Second<Row<string>>{field:["open","Ada"]};
print(two.field);
print(two.describe());
const row=two.field;
if(row!=null){let [state,name]=row;print(match(state){"open"=>name.toUpperCase(),"closed"=>name});}
let remote:View<string> = get();
print(remote.data);
remote.data=["closed","Bob"];
const data=remote.data;if(data!=null){print(data[1]);}
print(one.field);`;
    writeFileSync(first,firstText);writeFileSync(second,secondText);writeFileSync(entry,source);
    writeFileSync(join(root,'package.json'),'{"type":"module"}');
    writeFileSync(join(root,'native.js'),'export function get(){return {id:9,data:undefined};}');
    const project = compileProject(entry);
    for (const [path, mod] of project.modules) writeFileSync(path.replace(/\.csc$/, '.js'),mod.jsCode);
    const run = spawnSync(process.execPath,[join(root,'main.js')],{encoding:'utf8',env,timeout:5000});
    assert.equal(run.status,0,run.stderr);
    assert.equal(run.stdout.trim(),"[ 'open', 'Ada' ]\nsecond\nADA\nnull\nBob\n3");
    const analyzer = new SemanticAnalyzer(project.modules);
    assert.deepEqual(analyzer.getDefinition(entry,7,12),{filePath:second,line:4,column:3,length:5});
    assert.deepEqual(analyzer.getDefinition(entry,8,12),{filePath:second,line:5,column:8,length:8});
    assert.equal(analyzer.getDefinition(entry,15,12)?.filePath,first);
    assert.match(analyzer.getHover(entry,7,12)?.contents ?? '', /field: \["open" \| "closed", string\] \| null/);
    const completions=analyzer.getCompletions(entry,7,11,source);
    assert.equal(completions.find(item=>item.label==='field')?.detail,'["open" | "closed", string] | null (opcional)');
    assert.equal(typeToString(project.modules.get(second)!.exports.get('State')!.type),'"open" | "closed"');
    // La proyección de tipos y el enlace ESM se conservan tras formatear el grafo.
    const overrides = new Map([[first,formatCraftScript(firstText)],[second,formatCraftScript(secondText)],[entry,formatCraftScript(source)]]);
    for (const [path, mod] of compileProject(entry,overrides).modules) writeFileSync(path.replace(/\.csc$/, '.js'),mod.jsCode);
    const formattedRun = spawnSync(process.execPath,[join(root,'main.js')],{encoding:'utf8',env,timeout:5000});
    assert.equal(formattedRun.status,0,formattedRun.stderr);
    assert.equal(formattedRun.stdout,run.stdout);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

it('Auditoría G: reutilizar el checker tras éxito o error no conserva tipos, símbolos ni alias', () => {
  const checker = new TypeChecker();
  const first = parse('export type State="a"; export struct Box { value?:State; } let box=Box{};');
  checker.check(first);
  assert.ok(checker.fieldTypes.size && checker.declarationTypes.size && checker.aliasOccurrences.length);
  assert.throws(() => checker.check(parse('export type State="b"; let x:State="a";')), /asignar/);
  const exports = checker.check(parse('export type State="c"; let x:State="c";'));
  assert.equal(typeToString(exports.get('State')!.type),'"c"');
  assert.equal(checker.fieldTypes.size,0);
  assert.equal(checker.declarationTypes.size,1);
  assert.equal(checker.aliasOccurrences.length,2);
  assert.throws(() => checker.check(parse('let leaked=Box{};')), /no está declarado|no existe/);
});
