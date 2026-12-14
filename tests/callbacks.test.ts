import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { Parser } from '../src/parser/parser.js';
import { TypeChecker } from '../src/checker/checker.js';
import { typeToString } from '../src/checker/types.js';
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

it('H.2.E: inferencia contextual de entradas y retorno genérico, alias y agrupaciones', () => {
  const source = `
    type Transformar<T,R> =(T)=>R;
    export fn aplicar<T,R>(n:T,cb:Transformar<T,R>):R{return cb(n);}
    export let texto=aplicar(123,((n)=>n.toString()));
    export let longitud=aplicar("hola",(s)=>{return s.length;});
    export let valor=aplicar(2,(n:number):number=>n*21);
    fn producir<T>(cb:()=>T):T{return cb();}
    export let b=producir(()=>true);
    fn elegir<T>(cb:(T=)=>T):T{return cb();}
    print(texto);print(longitud);print(valor);print(b);print(elegir((n=9)=>n));
    fn par<T,R>(n:T,cb:(T)=>[T,R]):[T,R]{return cb(n);}
    let p=par(7,(n)=>[n,n.toString()]);print(p[0]);print(p[1]);
  `;
  const symbols=check(source);
  assert.equal(typeToString(symbols.get('texto')!.type),'string');
  assert.equal(typeToString(symbols.get('longitud')!.type),'number');
  assert.equal(typeToString(symbols.get('valor')!.type),'number');
  assert.equal(typeToString(symbols.get('b')!.type),'boolean');
  assert.equal(execute(source),'123\n4\n42\ntrue\n9\n7\n7');
  const formatted=formatCraftScript(source);
  assert.equal(formatCraftScript(formatted),formatted);
  assert.equal(execute(formatted),execute(source));
  for (const [source,message] of [
    ['fn f<T>(cb:(T)=>T):T {return cb(cb());} ', /argumento/],
    ['fn f<T>(cb:(T)=>T):void{} f((n)=>n);', /inferir/],
    ['fn f<T>(cb:()=>T):void{} f(()=>{print(1);});', /void/],
    ['fn f<T,R>(x:T,cb:(T)=>R):R{return cb(x);} f(1,(s:string)=>s);', /incompatible/],
    ['fn f<T>(cb:(T)=>T):void{} f<string>((n:number)=>n);', /incompatible/],
  ] as const) invalid(source,message);
});

it('H.2.E: resuelve dependencias de callbacks y conserva el orden de evaluación', () => {
  assert.equal(execute(`
    fn invertir<T,U,R>(n:T,segundo:(U)=>R,primero:(T)=>U):R{
      return segundo(primero(n));
    }
    let count=0;
    fn next(n:number):number{count=count*10+n;return n;}
    fn aplicar<T,U,R>(a:T,primero:(T)=>U,b:number,segundo:(U)=>R):R{
      print(b);return segundo(primero(a));
    }
    print(aplicar(next(1),(n)=>{count=count*10+3;return n.toString();},next(2),(s)=>s.length));
    print(count);
    print(invertir(123,(s)=>s.length,(n)=>n.toString()));
    fn rec<T>(v:T,k:number):T{if(k==0){return v;}return rec(v,k-1);}
    print(rec("ok",2));
  `),'2\n1\n123\n3\nok');
  invalid('fn f<T,R>(a:(T)=>R,b:(R)=>T):void{} f((x)=>x,(y)=>y);',/inferir/);
  invalid('fn f<T,R>(n:T,cb:(T)=>R,txt:string):R{return cb(n);} let x:string|null="a"; fn clear():number{x=null;return 0;} if(x!=null){f(clear(),(n)=>n,x);}',/incompatible|null/);
  invalid('fn f<T,R>(n:T,cb:(T)=>R):R{return cb(n);} let x:string|null="a"; if(x!=null){f(1,(n)=>x.length);}',/null/);
});

it('H.2.E: especialización contextual de funciones genéricas como valores y callbacks', () => {
  assert.equal(execute(`
    fn id<T>(n:T):T{return n;}
    fn aplicar<T,R>(n:T,cb:(T)=>R):R{return cb(n);}
    print(aplicar(17,id));print(aplicar("hola",id));
    let f:(number)=>number=id;print(f(42));
    let g:((string)=>string)|null=id;print(g?.("ok"));
    fn guardar<T>(v:T):T{return v;}
    let poly=guardar(id);print(poly(9));print(poly("a"));
    fn wrapped<T>(x:T):T{return aplicar(x,id);}
    print(wrapped(11));
    fn vacio<T>():T[]{return [];}
    let crear:()=>number[]=vacio;print(crear().length);
    fn use<T>(n:T,cb:(T)=>T):T{return cb(n);}
    print(use<number>(8,id));
    fn porDefecto(cb:(number)=>number=id):number{return cb(6);}
    print(porDefecto());
    fn choose<T>(n?:T):T|null{return n;}
    let opcional:(number?)=>number|null=choose;print(opcional());print(opcional(2));
    struct Contenedor{cb:(number)=>number;}
    let c=Contenedor{cb:id};print(c.cb(4));
  `),'17\nhola\n42\nok\n9\na\n11\n0\n8\n6\nnull\n2\n4');
  for (const bad of [
    'fn id<T>(n:T):T{return n;} let f:(number)=>string=id;',
    'fn id<T>(n:T):T{return n;} let f:(number?)=>number|null=id;',
    'fn f<T>():T[]{return [];} fn use<R>(cb:()=>R[]):R[]{return cb();} use(f);',
    'fn id<T>(n:T):T{return n;} let f:()=>number=id;',
    'fn f<T>(n:number):number{return n;} let cb:(number)=>number=f;',
  ]) invalid(bad,/incompatible|asignar|inferir/);
});

it('H.2.E: compatibilidad contravariante y covariante sin perder aridad o invariancia mutable', () => {
  assert.equal(execute(`
    fn amplio(x:number|null):number{if(x==null){return 0;}return x;}
    let seguro:(number)=>number|null=amplio;print(seguro(8));
    fn usar(cb:(number)=>number|null):number|null{return cb(6);}
    print(usar(amplio));
    fn doble(n:number,factor:number=2):number{return n*factor;}
    let nuevo:(number)=>number=doble;print(nuevo(5));
    fn texto(s:string):string{return s;}
    let literal:("hola")=>string|null=texto;print(literal("hola"));
  `),'8\n6\n10\nhola');
  for (const bad of [
    'fn f(n:number):number{return n;} let g:(number|null)=>number=f;',
    'fn f(n:number):number|null{return n;} let g:(number)=>number=f;',
    'fn f(n:number):number{return n;} let g:(number,number?)=>number=f;',
    'fn f(n:number=1):number{return n;} let g:(number?)=>number=f;',
    'interface I{cb:(number)=>number;} struct S{cb:(number|null)=>number;} let s:I=S{cb:(n)=>1};',
    'let a:((number|null)=>number)[]=[(n)=>1];let b:((number)=>number)[]=a;',
  ]) invalid(bad,/incompatible|asignar/);
});

it('H.2.E: callbacks devueltos, cierres y campos de structs genéricos', () => {
  assert.equal(execute(`
    struct Operacion<T,R> {
      dato:T; accion:(T)=>R;
      fn ejecutar():R{return this.accion(this.dato);}
    }
    let op=Operacion{accion:(n)=>n.toString(),dato:123};print(op.ejecutar());
    fn id<T>(n:T):T{return n;}
    let op2=Operacion{dato:4,accion:id};print(op2.ejecutar());
    fn crear<T,R>(n:T,fabrica:(T)=>((T)=>R)):(T)=>R{return fabrica(n);}
    let f=crear(4,(a)=>(b)=>a+b);print(f(5));
    let g=crear(7,(a)=>{return (b)=>a*b;});print(g(3));
    fn captura<T>(v:T):(T)=>T{return (n)=>v;}
    fn aplicar<T,R>(n:T,cb:(T)=>R):R{return cb(n);}
    let h=aplicar("guardado",captura);print(h("otro"));
    struct Caja<T>{x:T;fn copiar():Caja<T>{return Caja{x:this.x};}}
    let c=Caja{x:12};print(c.copiar().x);
    struct Doble<T,U,R>{valor:T; segundo:(U)=>R; primero:(T)=>U;}
    let d=Doble{segundo:(s)=>s.length,primero:(n)=>n.toString(),valor:500};
    print(d.segundo(d.primero(d.valor)));
  `),'123\n4\n9\n21\nguardado\n12\n3');
  invalid('struct S<T,R>{dato:T;cb:(T)=>R;} let s=S{cb:(s:string)=>s,dato:42};',/incompatible/);
  invalid('struct S<T>{cb:(T)=>T;} let s=S{cb:(n)=>n};',/inferir/);
  invalid('fn crear<T,R>(n:T,cb:(T)=>((T)=>R)):(T)=>R{return cb(n);} crear(1,(a)=>(b:string)=>b);',/incompatible/);
});

it('H.2.E: arrays y tuplas, callbacks genéricos, agrupaciones y aridad efectiva', () => {
  assert.equal(execute(`
    fn id<T>(n:T):T{return n;}
    let a=[1,2,3].map(id);print(a[2]);
    let b=[1,2,3].map(((n)=>n*3));print(b[2]);
    let tupla:[number,string]=[7,"hola"];let copy=tupla.map(id);print(copy[0]);print(copy[1]);
    fn existe<T>(n:T):boolean{return true;}
    print(a.filter(existe).length);print(a.find(existe));print(a.some(existe));print(a.every(existe));
    let total=0; a.forEach(((n)=>{total+=n;}));print(total);
    fn echo<T>(n:T,extra:T=n):T{return extra;}
    print(a.map(echo)[1]);
    let nullable:number[]|null=null;print(nullable?.map(id)?.length);
  `),'3\n9\n7\nhola\n3\n1\ntrue\ntrue\n6\n2\nnull');
  for (const [source,message] of [
    ['fn id<T>(n:T):T{return n;} let a=[1]; a.filter(id);',/callback/],
    ['fn only(n:string):string{return n;} let a=[1]; a.map(only);',/callback/],
    ['let a=[1]; a.map(((n,x:number)=>n));',/1 argumento/],
    ['async fn pred(n:number):Promise<boolean>{return true;} let a=[1]; a.some(pred);',/callback/],
  ] as const) invalid(source,message);
});

it('H.2.E: callbacks async, resultados Promise y cadenas opcionales', () => {
  assert.equal(execute(`
    async fn aplicar<T,R>(n:T,cb:(T)=>Promise<R>):Promise<R>{return await cb(n);}
    async fn id<T>(n:T):Promise<T>{return n;}
    fn sync<T,R>(n:T,cb:(T)=>R):R{return cb(n);}
    async fn main():Promise<void>{
      print(await aplicar(21,async (n)=>n*2));
      print(await aplicar("hola",async (s)=>{return s.length;}));
      print(await aplicar(12,id));
      print(await sync(3,id));
      let tasks=[1,2].map(id);print(await tasks[1]);
      let more=[3,4].map(async (n)=>n+1);print(await more[1]);
      let cb:((number)=>Promise<number>)|null=id;print(await cb?.(6));
      cb=null;print(await cb?.(7));
    }
    main();
  `),'42\n4\n12\n3\n2\n5\n6\nnull');
  invalid('async fn f<T,R>(x:T,cb:(T)=>Promise<R>):Promise<R>{return cb(x);} f(1,(n)=>n);',/incompatible/);
  invalid('fn f<T>(cb:()=>Promise<T>):void{} f(async()=>{return;});',/void/);
});

it('H.2.E: módulos ESM y especialización de callbacks externos', () => {
  const root=mkdtempSync(join(tmpdir(),'craft-callback-'));
  try{
    const entry=join(root,'main.csc');const lib=join(root,'lib.csc');
    writeFileSync(join(root,'package.json'),'{"type":"module"}');
    writeFileSync(join(root,'native.js'),'export const id=n=>n;export const use=(n,cb)=>cb(n);');
    writeFileSync(lib,'export fn mapOne<T,R>(n:T,cb:(T)=>R):R{return cb(n); }');
    writeFileSync(entry,`
      declare module "./native.js" {fn id<T>(n:T):T;fn use<T,R>(n:T,cb:(T)=>R):R;}
      import {id,use} from "./native.js";import {mapOne} from "./lib";
      print(mapOne(42,id));print(use("hola",(s)=>s.length));print(use(6,id));
    `);
    const project=compileProject(entry);
    for(const [path,mod] of project.modules) writeFileSync(path.replace(/\.csc$/,'.js'),mod.jsCode);
    const run=spawnSync(process.execPath,[entry.replace(/\.csc$/,'.js')],{encoding:'utf8',env});
    assert.equal(run.status,0,run.stderr);
    assert.equal(run.stdout.trim(),'42\n4\n6');
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('H.2.E: tipos inferidos, hover, completado y definición LSP', () => {
  const root=mkdtempSync(join(tmpdir(),'craft-callback-lsp-'));
  try{
    const entry=join(root,'main.csc');
    const source='fn aplicar<T,R>(x:T,cb:(T)=>R):R{return cb(x);}\nlet r=aplicar("hola",(s)=>s.length);\nlet a=[1,2];\nlet b=a.map(((n)=>n*2));\nprint(b[0]);';
    writeFileSync(entry,source);
    const project=compileProject(entry);
    const analyzer=new SemanticAnalyzer(project.modules);
    const lines=source.split('\n');
    const hover=(line:number,part:string)=>analyzer.getHover(entry,line,lines[line-1].indexOf(part)+1)?.contents??'';
    assert.match(hover(2,'s)=>'),/s: string/);
    assert.match(hover(2,'r='),/r: number/);
    assert.match(hover(4,'n)=>'),/n: number/);
    assert.match(hover(4,'b='),/b: number\[\]/);
    const def=analyzer.getDefinition(entry,2,lines[1].indexOf('s.length')+1);
    assert.equal(def?.column,lines[1].indexOf('s)=>')+1);
    const completions=analyzer.getCompletions(entry,4,lines[3].indexOf('.map')+2,source);
    assert.match(completions.find(item=>item.label==='map')?.detail??'',/item: number/);
    assert.ok(completions.some(item=>item.label==='forEach'));
    assert.ok(completions.some(item=>item.label==='every'));
  }finally{rmSync(root,{recursive:true,force:true});}
});
