import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { Parser } from '../src/parser/parser.js';
import { TypeChecker } from '../src/checker/checker.js';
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
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, timeout: 5000 });
}

// Ejecutar un grafo real también con sus mapas de origen, conservando el
// JavaScript externo como ESM. No se toca la instalación local del usuario.
function fixture(files: Record<string, string>, run: (root: string, entry: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'craft-h2-final-'));
  try {
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
    run(root, join(root, 'main.csc'));
  } finally { rmSync(root, { recursive: true, force: true }); }
}

function executeGraph(entry: string) {
  const graph = compileProject(entry);
  for (const [path, mod] of graph.modules) {
    const target = path.replace(/\.csc$/, '.js');
    const mapName = basename(target) + '.map';
    writeFileSync(target, mod.jsCode + '\n//# sourceMappingURL=' + mapName + '\n');
    writeFileSync(target + '.map', JSON.stringify({
      ...mod.sourceMap, file: basename(target), sources: [basename(path)],
    }));
  }
  return spawnSync(process.execPath, ['--enable-source-maps', entry.replace(/\.csc$/, '.js')],
    { encoding: 'utf8', env, timeout: 5000 });
}

it('H.2.F: ejemplo conjunto, formateo y ejecución con las cinco ampliaciones', () => {
  const source = readFileSync(resolve('examples/integracion_h2.csc'), 'utf8');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  for (const program of [source, formatted]) {
    const run = execute(program);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), 'null\n0\n2\n1\n0\n1\n20\nPredeterminado\nnull\n3\nnull\n42');
  }
});

it('H.2.F: las llamadas indexadas conservan receptor, selección, omisión y orden incluso con await', () => {
  fixture({
    'native.js': `
      let trace="";
      const list=[0];
      Object.defineProperty(list,0,{get(){trace+="G";return function(n=2){
        trace+="C";return (this===list)+":"+arguments.length+":"+n;
      }}});
      export const get=()=>{trace+="R";return list;};
      export const maybe=(flag)=>{trace+="R";return flag?list:null;};
      export const index=()=>{trace+="I";return 0;};
      export const arg=()=>{trace+="A";return 0;};
      export const delayed=async()=>{trace+="D";return 7;};
      export const take=()=>{const t=trace;trace="";return t;};
    `,
    'main.csc': `
      type Callback = ((number|null)=)=>string;
      declare module "./native.js" {
        fn get():Callback[]; fn maybe(flag:boolean):Callback[]|null;
        fn index():number; fn arg():number;fn delayed():Promise<number>;fn take():string;
      }
      import {get,maybe,index,arg,delayed,take} from "./native.js";
      print(get()[index()]());print(take());
      print((get()[index()])(arg()));print(take());
      print(get()[index()]?.(null));print(take());
      print(maybe(false)?.[index()]?.(arg()));print(take());
      print((maybe(true)?.[index()])?.());print(take());
      let detached=get()[index()];print(detached());print(take());
      try {print(get()[99](arg()));}catch(err){print(take());}
      async fn main():Promise<void>{print(get()[index()](await delayed()));print(take());}
      main();
    `,
  }, (_root, entry) => {
    const run = executeGraph(entry);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), 'true:0:2\nRIGC\ntrue:1:0\nRIGAC\ntrue:1:null\nRIGC\nnull\nR\ntrue:0:2\nRIGC\nfalse:0:2\nRIGC\nR\ntrue:1:7\nRIGDC');
  });
});

it('H.2.F: métodos de arrays externos seleccionados una vez, antes del callback', () => {
  fixture({
    'native.js': `
      let trace="";
      const items=[1,2];
      Object.defineProperty(items,"map",{get(){trace+="G";return Array.prototype.map;}});
      let reads=0;
      const weird=[1];
      Object.defineProperty(weird,"map",{get(){trace+="W";return reads++===0?undefined:Array.prototype.map;}});
      export const array=()=>items;
      export const maybe=(flag)=>flag?items:null;
      export const callback=()=>{trace+="A";return n=>{trace+="C";return n+1;};};
      export const broken=()=>weird;
      export const popper=()=>{const a=[1];Object.defineProperty(a,"pop",{get(){
        trace+="P";a.push(2);return Array.prototype.pop;
      }});return a;};
      export const take=()=>{const t=trace;trace="";return t;};
    `,
    'main.csc': `
      declare module "./native.js" {
        fn array():number[];fn maybe(flag:boolean):number[]|null;
        fn callback():(number)=>number;fn broken():number[];
        fn popper():number[];fn take():string;
      }
      import {array,maybe,callback,broken,popper,take} from "./native.js";
      print(array().map(callback())[0]);print(take());
      print(maybe(true)?.map(callback())[0]);print(take());
      print(maybe(false)?.map(callback())[0]);print(take());
      // El getter deliberadamente devuelve undefined una vez: no se relee.
      try {broken()?.map(callback());}catch(err){print(take());}
      print(popper().pop());print(take());
      print(popper()?.pop());print(take());
    `,
  }, (_root, entry) => {
    const run = executeGraph(entry);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), '2\nGACC\n2\nGACC\nnull\n\nWA\n2\nP\n2\nP');
  });
});

it('H.2.F: inferencia de flechas devueltas por callbacks antes del productor, también bloques y async', () => {
  const run = execute(`
    fn construir<T,U,R>(n:T,crear:(T)=>((U)=>R),producir:(T)=>U):R{
      return crear(n)(producir(n));
    }
    print(construir(123,(a)=>(b)=>b.length,(n)=>n.toString()));
    print(construir("hola",(a)=>{return (b)=>b+1;},(s)=>s.length));
    print(construir(42,(a)=>match(a){42=>(b)=>b.length,_=>(b)=>b.length+1},(n)=>n.toString()));
    struct Plan<T,U,R>{n:T;crear:(T)=>((U)=>R);producir:(T)=>U;}
    let p=Plan{crear:(a)=>(b)=>b.length,producir:(n)=>n.toString(),n:1234};
    print(p.crear(p.n)(p.producir(p.n)));
    async fn construirAsync<T,U,R>(n:T,crear:(T)=>Promise<(U)=>R>,producir:(T)=>U):Promise<R>{
      let cb=await crear(n);return cb(producir(n));
    }
    async fn main():Promise<void>{
      print(await construirAsync(12345,async(a)=>(b)=>b.length,(n)=>n.toString()));
    }
    main();
  `);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), '3\n5\n2\n4\n5');
  for (const source of [
    'fn f<T,U>(a:()=>((T)=>U),b:()=>((U)=>T)):void{} f(()=>(x)=>x,()=>(y)=>y);',
    'fn f<T,U>(a:()=>((T)=>U),b:()=>T):void{} f(()=>(x:string)=>x,()=>1);',
  ]) assert.throws(() => check(source), (err: unknown) =>
    err instanceof CraftError && err.phase === 'TypeChecker' && /inferir|incompatible/.test(err.message), source);
});

it('H.2.F: contratos de defaults, omisión, null, opcionales y callbacks se comprueban conjuntamente', () => {
  const run = execute(`
    type Accion<T,R> =(T=)=>R;
    struct S<T,R>{cb?:Accion<T,R>;}
    fn ejecutar<T,R>(s?:S<T,R>):R|null{return s?.cb?.();}
    let llamadas=0;
    fn next():number{llamadas+=1;return llamadas;}
    let n=S<number,number>{cb:(v=next())=>v};
    print(ejecutar<number,number>());print(llamadas);
    print(ejecutar(S<number,number>{}));print(llamadas);
    print(ejecutar(n));print(llamadas);
    print(n.cb?.(0));print(llamadas);
    fn show(x:number|null=9):number|null{return x;}
    let y:((number|null)=)=>number|null=show;
    print(y());print(y(null));
    fn id<T>(n:T):T{return n;}
    fn aplicar<T,R>(n:T,cb:(T)=>R):R{return cb(n);}
    print(aplicar(7,id));
  `);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'null\n0\nnull\n0\n1\n1\n0\n1\n9\nnull\n7');
  assert.doesNotThrow(() => check('fn f<T>(cb:(T=)=>T):T{return cb();} f((n=1)=>n);'));
  for (const [source, message] of [
    ['struct S{cb?:(number=)=>number;} let s=S{}; s.cb?.(null);', /incompatible/],
    ['struct S{cb?:(number)=>number;} let s:S|null=null; s?.cb?.();', /argumento/],
    ['struct S{cb?:(number=)=>number;} let s=S{}; s.cb();', /null/],
    ['fn f(n:number=1):number{return n;} let g:(number?)=>number=f;', /asignar/],
    ['fn f<T>(cb:(T?)=>T|null):T|null{return cb();} f<number>((n:number=1)=>n);', /incompatible/],
    ['async fn get():Promise<number>{return 1;} async fn f(n:number=await get()):Promise<number>{return n;}', /await/],
  ] as const) {
    assert.throws(() => check(source), (error: unknown) =>
      error instanceof CraftError && error.phase === 'TypeChecker' && message.test(error.message), source);
  }
  for (const source of ['fn f(n?:number=1):void{}','fn f(n:number=1,m:number):void{}','let s=[1];s?.[0]=2;']) {
    assert.throws(() => parse(source), (error: unknown) => error instanceof CraftError && error.phase === 'Parser', source);
  }
});

it('H.2.F: los errores en un valor por defecto conservan la línea .csc y los límites de índices', () => {
  fixture({
    'main.csc': [
      'fn calcular(xs: ((number=)=>number)[] = [],',
      '  n: number = xs[5]()) : number {',
      '  return n;',
      '}',
      'print(calcular());',
    ].join('\n'),
  }, (_root, entry) => {
    const run = executeGraph(entry);
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /RangeError/);
    assert.match(run.stderr, /main\.csc:2:/);
    assert.match(run.stderr, /main\.csc:5:/);
  });
});

it('H.2.F: el LSP muestra el método nativo y los tipos de callbacks devueltos', () => {
  fixture({
    'main.csc': [
      'fn construir<T,U,R>(n:T,crear:(T)=>((U)=>R),producir:(T)=>U):R{return crear(n)(producir(n));}',
      'let x=construir(123,(a)=>(b)=>b.length,(n)=>n.toString());',
      'fn id<T>(n:T):T{return n;}',
      'let values:number[]|null=[1,2];',
      'let result=values?.map(id);',
      'let funcs:((number=)=>number)[]=[(n=3)=>n];',
      'let found=funcs.find((f)=>f()==3);',
      'print(found?.());',
    ].join('\n'),
  }, (_root, entry) => {
    const source = readFileSync(entry, 'utf8');
    const analyzer = new SemanticAnalyzer(compileProject(entry).modules);
    const lines = source.split('\n');
    const hover = (line: number, part: string) =>
      analyzer.getHover(entry, line, lines[line-1].indexOf(part)+1)?.contents ?? '';
    assert.match(hover(2,'b)=>'),/b: string/);
    assert.match(hover(5,'map('),/\(method\) map: \(\(number\) => number\) => number\[\]/);
    assert.match(hover(5,'result='),/result: number\[\] \| null/);
    assert.match(hover(7,'find('),/\(method\) find: .*=> \(\(number=\) => number\) \| null/);
    const completions = analyzer.getCompletions(entry,7,lines[6].indexOf('.find')+2,source);
    assert.match(completions.find(item=>item.label==='find')?.detail??'',/=> \(\(number=\) => number\) \| null$/);
    const def = analyzer.getDefinition(entry,2,lines[1].indexOf('b.length')+1);
    assert.equal(def?.column,lines[1].indexOf('b)=>')+1);
  });
});
