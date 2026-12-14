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
import { formatCraftScript } from '../src/formatter/formatter.js';
import { SemanticAnalyzer } from '../src/checker/analyzer.js';
import { compileProject } from '../src/compiler.js';
import { CraftError } from '../src/utils/errors.js';

const parse = (source:string) => new Parser(new Lexer(source).tokenize()).parse();
const check = (source:string) => {
  const ast=parse(source), checker=new TypeChecker();
  checker.check(ast); return {ast,checker};
};
const env={...process.env, FORCE_COLOR:'0'};
function execute(source:string) {
  const {ast,checker}=check(source);
  const code=new Emitter(checker.nodeTypes,checker.declarationTypes).emit(ast);
  return spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',env,timeout:5000});
}
function expectOutput(source:string,expected:string) {
  const run=execute(source);
  assert.equal(run.status,0,run.stderr);
  assert.equal(run.stdout.trim(),expected);
}
function fixture(files:Record<string,string>,fn:(entry:string, root:string)=>void) {
  const root=mkdtempSync(join(tmpdir(),'craft-nullish-integration-'));
  try {
    writeFileSync(join(root,'package.json'),'{"type":"module"}');
    for (const [name,text] of Object.entries(files)) writeFileSync(join(root,name),text);
    fn(join(root,'main.csc'),root);
  } finally { rmSync(root,{recursive:true,force:true}); }
}
function graphRun(entry:string) {
  const graph=compileProject(entry);
  for (const [path,mod] of graph.modules) {
    const target=path.replace(/\.csc$/,'.js');
    writeFileSync(target,mod.jsCode+'\n//# sourceMappingURL='+basename(target)+'.map\n');
    writeFileSync(target+'.map',JSON.stringify({...mod.sourceMap,file:basename(target),sources:[basename(path)]}));
  }
  return spawnSync(process.execPath,['--enable-source-maps',entry.replace(/\.csc$/,'.js')],{encoding:'utf8',env,timeout:5000});
}

it('H.3.C: ejemplo de integración y formato conservan resultados',()=>{
  const source=readFileSync(resolve('examples/integracion_h3.csc'),'utf8');
  const formatted=formatCraftScript(source);
  assert.equal(formatCraftScript(formatted),formatted);
  for (const program of [source,formatted]) {
    expectOutput(program,'Anónimo\nfalse\n0\n0\n0\n6\n4\n12\n4\n30\n5\n0');
  }
});

it('H.3.C: ramas match sin guard y else-if no propagan refinamientos al padre ni a sus hermanas',()=>{
  const bad=[
    'let x:string|null=null;match(1){0=>x??="ok",_=>{print("skip");}} print(x.length);',
    'let x:number|null=null;match(1){0=>x??=1,_=>{print(x+1);}}',
    'fn f(b:boolean):number{let x:string|null=null;if(b){print("skip");}else if(x==null){return 0;}return x.length;}',
    'let x:number|null=null;match(2){1=>x??=1,_=>x??=2} print(x+1);',
  ];
  for (const source of bad) assert.throws(()=>check(source),(e:unknown)=>e instanceof CraftError&&e.phase==='TypeChecker',source);
  expectOutput('let x:string|null=null;match(1){1=>{x??="ok";print(x.length);},_=>{print("skip");}} print(x??"empty");','2\nok');
});

it('H.3.C: elección pura de flechas se difiere sin perder aridad, tipos o dependencias genéricas',()=>{
  const source=`
    fn apply<T,R>(cb:(T)=>R,n:T):R{return cb(n);}
    fn id<T>(n:T):T{return n;}
    struct Box<T,R>{cb:(T)=>R; value:T;}
    print(apply(null??null??((n)=>n+1),4));
    let box=Box{cb:null??((s)=>s.length),value:"abcd"};
    print(box.cb(box.value));
    print(apply(null??((n)=>n.toString()),5));
    print(apply(null??((n)=>n+1),6));
    let calls=0;
    fn get():((number)=>number)|null{calls++;return null;}
    fn arg():number{calls++;return 8;}
    print(apply(get()??((n)=>n+1),arg()));
    print(calls);
  `;
  expectOutput(source,'5\n4\n5\n7\n9\n2');
  for (const source of [
    'fn apply<T,R>(cb:(T)=>R,n:T):R{return cb(n);} apply(null??((s:string)=>s.length),1);',
    'fn apply<T,R>(cb:(T)=>R,n:T):R{return cb(n);} apply(null??((a,b)=>a),1);',
    'fn make<T,R>(cb:(T)=>R):R{throw "none";} make(null??((x)=>x));',
  ]) assert.throws(()=>check(source),/incompatible|inferir|parámetro|argumento/i);
});

it('H.3.C: callbacks alternativos de métodos de colecciones mantienen tipos, async y retorno void',()=>{
  expectOutput(`
    fn id<T>(n:T):T{return n;}
    let xs=[1,2,3];
    let twice=xs.map(null??((n)=>n*2));
    print(twice[2]); print(xs.map(null??id)[1]);
    print(xs.filter(null??((n)=>n>1)).length);
    let sum=0; xs.forEach(null??((n)=>{sum+=n;})); print(sum);
    async fn test():Promise<void>{let tasks=xs.map(null??(async(n)=>n+1));print(await tasks[2]);}
    test();
  `,'6\n2\n2\n6\n4');
  assert.throws(()=>check('let x=[1].map(null??((n)=>{print(n);}));'),/void/);
  assert.throws(()=>check('let x=[1].filter(null??((n)=>n+1));'),/incompatible|boolean/);
  assert.throws(()=>check('declare fn convert<T,R>(n:T):R; let x=[1].map(null??convert);'),/inferir/);
});

it('H.3.C: el contrato declarado sobrevive al refinamiento exacto a null',()=>{
  const source=`
    let xs:number[]|null=null;
    if(xs==null){let list=(xs)??[];list.push(2);print(list[0]);}
    let cb:((number)=>number)|null=null;
    if(cb==null){let fnc=cb??((n)=>n+1);print(fnc(5));}
  `;
  expectOutput(source,'2\n6');
  assert.throws(()=>check('let v=null??[];'),/inferir/);
});

const nativeDecl=`
declare module "./native.js" {
  struct Box { value?:number; cb?: (number)=>number; required:number; }
  const box:Box; const values:(number|null)[];
  fn register(cb:()=>void):void; fn log():string;
}
import {box,values,register,log} from "./native.js";
let x:string|null=null;
fn clear():void{x=null;}
register(clear);
x??="ok";
`;
const nativeJs=`
let effect=()=>{}, trace="";
export function register(f){effect=f;}
export function log(){return trace;}
export const box={
  get value(){trace+="V";effect();return null;},
  get cb(){trace+="G";effect();return function(n){trace+="C";return n;};},
  get required(){effect();return 0;}, set required(v){trace+="S";effect();}
};
export const values=[null];
Object.defineProperty(values,0,{get(){trace+="I";effect();return null;},set(v){trace+="W";effect();}});
`;
it('H.3.C: getters y setters JS invalidan hechos antes del siguiente operando o argumento',()=>{
  fixture({'native.js':nativeJs,'main.csc':nativeDecl},(entry)=>{
    for (const suffix of [
      'print(box?.value??0);print(x.length);',
      'print(box?.cb?.(x.length)??0);',
      'print(box.value??x.length);',
      'print(values?.[0]??x.length);',
      'box.required=1;print(x.length);',
      'box.required++;print(x.length);',
      'values[0]??=2;print(x.length);',
      'let {value}=box;print(x.length);',
      'let [first]=values;print(x.length);',
      'struct Local{value?:number; name:string;} let copy=Local{...box,name:x};',
      'let copy:(number|null)[]=[...values];print(x.length);',
      'for(let n in values){print(x.length);}',
      'if(x!=null && (box?.value??0)==0){print(x.length);}',
    ]) {
      writeFileSync(entry,nativeDecl+suffix);
      assert.throws(()=>compileProject(entry),(e:unknown)=>e instanceof CraftError&&e.phase==='TypeChecker',suffix);
    }
    writeFileSync(entry,nativeDecl+`
      const saved=x;
      print(box?.cb?.(saved.length)??0);
      print(x??"cleared");
      print(values?.[0]??8);
      print(log());
    `);
    const run=graphRun(entry);
    assert.equal(run.status,0,run.stderr);
    assert.equal(run.stdout.trim(),'2\ncleared\n8\nGCI');
  });
});

it('H.3.C: combinación de await, defaults y slots conserva cortocircuito y mapas de origen',()=>{
  fixture({'main.csc':[
    'struct S{xs?: (number|null)[];}',
    'fn fallback(s?:S):number {return s?.xs?.[2]??5;}',
    'async fn value(n:number=3):Promise<number>{return n;}',
    'async fn main():Promise<void>{',
    '  print(fallback());',
    '  let s=S{xs:[null]};',
    '  let xs=s.xs??[];',
    '  print(xs[0]??=await value());',
    '  print(fallback(s));',
    '}',
    'main();',
  ].join('\n')},entry=>{
    const run=graphRun(entry);
    assert.notEqual(run.status,0);
    assert.equal(run.stdout.trim(),'5\n3');
    assert.match(run.stderr,/RangeError/);
    assert.match(run.stderr,/main\.csc:2:/);
    assert.match(run.stderr,/main\.csc:9:/);
  });
});

it('H.3.C: LSP conserva tipos de callbacks coalescidos y de resultados inferidos',()=>{
  fixture({'main.csc':[
    'fn apply<T,R>(cb:(T)=>R,n:T):R{return cb(n);}',
    'let result=apply(null??((n)=>n+1),4);',
    'let mapped=[1,2].map(null??((x)=>x.toString()));',
    'print(result); print(mapped[0]);',
  ].join('\n')},entry=>{
    const source=readFileSync(entry,'utf8');
    const lines=source.split('\n');
    const analyzer=new SemanticAnalyzer(compileProject(entry).modules);
    const hover=(line:number,part:string)=>analyzer.getHover(entry,line,lines[line-1].indexOf(part)+1)?.contents??'';
    assert.match(hover(2,'result'),/result: number/);
    assert.match(hover(2,'n)=>'),/n: number/);
    assert.match(hover(3,'mapped'),/mapped: string\[\]/);
    assert.match(hover(3,'x)=>'),/x: number/);
    assert.match(hover(3,'map('),/\(method\) map: \(\(number\) => string\) => string\[\]/);
  });
});
