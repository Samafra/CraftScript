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
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], {encoding:'utf8', env, timeout:5000});
}
const expectOutput = (source: string, output: string) => {
  const result = execute(source);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), output);
};
function fixture(main: string, files: Record<string,string>, fn: (entry:string, root:string)=>void) {
  const root = mkdtempSync(join(tmpdir(), 'craft-nullish-assign-'));
  try {
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    for (const [name,text] of Object.entries(files)) writeFileSync(join(root,name),text);
    const entry=join(root,'main.csc'); writeFileSync(entry,main);
    fn(entry,root);
  } finally { rmSync(root,{recursive:true,force:true}); }
}
function graphRun(entry:string) {
  const graph=compileProject(entry);
  for (const [path,mod] of graph.modules) writeFileSync(path.replace(/\.csc$/,'.js'),mod.jsCode);
  return spawnSync(process.execPath,[entry.replace(/\.csc$/,'.js')],{encoding:'utf8',env,timeout:5000});
}

it('H.3.B: token indivisible, precedencia, asociación derecha y destinos sintácticos', ()=>{
  const tokens=new Lexer('a?.b??c??=d?').tokenize();
  assert.deepEqual(tokens.filter(t=>[TokenType.OPTIONAL_DOT,TokenType.NULLISH,TokenType.NULLISH_ASSIGN,TokenType.QUESTION].includes(t.type))
    .map(t=>[t.type,t.lexeme,t.column]),[
      [TokenType.OPTIONAL_DOT,'?.',2],[TokenType.NULLISH,'??',5],[TokenType.NULLISH_ASSIGN,'??=',8],[TokenType.QUESTION,'?',12],
    ]);
  const stmt=parse('a??=b??=c??1+2;').body[0];
  assert.ok(stmt.kind==='ExprStmt' && stmt.expression.kind==='Assign' && stmt.expression.operator==='??=');
  const right=stmt.expression.value;
  assert.ok(right.kind==='Assign' && right.operator==='??=' && right.value.kind==='Binary' && right.value.operator==='??');
  for(const bad of ['a?.b??=1;','a?.[0]??=1;','a?.b.c??=1;','f()??=2;','(a??b)??=1;',
    'a?? = 1;','a? ?=1;','a??=;','1??=2;','a??==2;']){
    assert.throws(()=>parse(bad),(e:unknown)=>e instanceof CraftError&&e.phase==='Parser',bad);
  }
  assert.equal(formatCraftScript('a??=b??1; // ??=\n'),'a ??= b ?? 1; // ??=\n');
});

it('H.3.B: ejemplo integrado, resultados y formato idempotente', ()=>{
  const source=readFileSync(resolve('examples/asignacion_coalescencia.csc'),'utf8');
  const formatted=formatCraftScript(source);
  assert.equal(formatCraftScript(formatted),formatted);
  for(const program of [source,formatted]){
    expectOutput(program,'43\n1\nAnónimo\nfalse\n0\n1\n42\n1\n0\n2\nCraftScript\n7\n6\n0');
  }
  expectOutput('let x:string|null="";print((x??="bad")=="");let y:boolean|null=false; print(y??=true);','true\nfalse');
});

it('H.3.B: tipos del resultado, literal, callback contextual, genérico y array vacío', ()=>{
  const source=`
    let x:number|null=null; let result=x??=4; let again=x??=null;
    let known:number=3; let kept=known??=4;
    let only:null=null; let still:null=only??=null;
    let literal:"a"|"b"|null=null; let choice:"a"|"b"=literal??="a";
    let items:number[]|null=null; items??=[]; items.push(3);
    let list=items??=[]; let cell=list[0];
    let row:[number,string]|null=null; let pair=row??=[1,"a"];
    let f:((number)=>number)|null=null; f??=(n)=>n*2; let value=f(3);
    fn fill<T>(x:T|null,y:T):T{return x??=y;}
    fn optional(n?:number):number{n??=1;return n+1;}
    print(result);print(kept);print(cell);print(pair[1]);print(value);print(fill<number>(null,42));print(optional());
  `;
  const {ast,checker}=check(source);
  const types=Object.fromEntries(ast.body.flatMap(stmt=>stmt.kind==='VarDecl'
    ? [[stmt.name,typeToString(checker.declarationTypes.get(stmt)!)]] : []));
  assert.equal(types.result,'number');
  // Un valor usado dentro de un inicializador no instala hechos posteriores.
  assert.equal(types.again,'number | null');
  assert.equal(types.kept,'number');
  assert.equal(types.list,'number[]');
  assert.equal(types.pair,'[number, string]');
  expectOutput(source,'4\n3\n3\na\n6\n42\n2');
});

it('H.3.B: contratos de escritura, const, receptores nulos y tuplas heterogéneas', ()=>{
  for(const [source,message] of [
    ['const x:number|null=null; x??=1;',/constante/],
    ['const x=1; x??=1;',/constante/],
    ['let x:number|null=null; x??="bad";',/asignar/],
    ['let x:number=0; x??="bad";',/asignar/],
    ['fn f():void{} let x:number|null=null; x??=f();',/asignar/],
    ['struct S{n?:number;} let s:S|null=null; s.n??=1;',/null/],
    ['struct S{n?:number;} let s=S{}; s.n??="bad";',/asignar/],
    ['struct S{fn f():number{return 1;}} let s=S{}; s.f??=1;',/campo/],
    ['let xs:(number|null)[]=[null]; xs.length??=1;',/solo lectura/],
    ['let t:[number|null,string|null]=[null,null]; let i=0; t[i]??=1;',/heterogénea/],
    ['let t:[number|null]=[null]; t[1]??=1;',/fuera de rango/],
    ['let t:(number|null)[]|null=null; t[0]??=1;',/null/],
    ['let x:number|null=null; let v:number=x??=null;',/asignar/],
  ] as const){
    assert.throws(()=>check(source),(e:unknown)=>e instanceof CraftError&&e.phase==='TypeChecker'&&message.test(e.message),source);
  }
  fixture('import {x} from "./lib"; x??=1;',{'lib.csc':'export let x:number|null=null;'},entry=>{
    assert.throws(()=>compileProject(entry),/constante/);
  });
});

it('H.3.B: refinamiento local tras el statement, invalidación y caminos que no ejecutan la escritura', ()=>{
  expectOutput(`
    let x:number|null=null; x??=2; print(x+1);
    x??=null; print(x+1); x=null; x??=4;print(x+1);
    let y:string|null=null; if(y==null){y??="a";print(y.toUpperCase());}
    let z:number|null=null; (z??=7); print(z+1);
  `,'3\n3\n5\nA\n8');
  for(const source of [
    'let x:number|null=null; x??=1; x=null; print(x+1);',
    'let x:string|null=null; fn clear():void{x=null;} x??="a"; clear(); print(x.length);',
    'let x:number|null=null; let b=false; if(b){x??=1;} print(x+1);',
    'let x:number|null=null; let b=false; print(b&&((x??=1)==1)); print(x+1);',
    'let x:number|null=null; x??=1; fn f():number{return x+1;}',
    'let x:number|null=null; x??=1; let b=true; while(b){print(x+1);x=null;b=false;}',
    'struct S{n?:number;} let s=S{};let x:number|null=null;x??=1;s.n??=2;print(x+1);',
    'struct S{n?:number;} let s=S{};let x:number|null=null;x??=1;s.n??=x+1;',
  ]){
    assert.throws(()=>check(source),(e:unknown)=>e instanceof CraftError&&e.phase==='TypeChecker',source);
  }
});

it('H.3.B: ESM, getters/setters, herencia de opcionales, índices y orden de await', ()=>{
  fixture(`
    declare module "./native.js" {
      struct S{own?:number; absent?:number; required:number|null;}
      fn obj():S; fn arr(): (number|null)[]; fn idx():number;
      fn arg():number; fn log():string; fn reset():void; fn own():boolean;
      fn asyncArg():Promise<number>;
    }
    import {obj,arr,idx,arg,log,reset,own,asyncArg} from "./native.js";
    print(obj().own??=arg());print(log());reset();
    print(obj().own??=arg());print(log());reset();
    print(obj().absent??=arg());print(log());print(own());reset();
    print(obj().required??=arg());print(log());reset();
    print(arr()[idx()]??=arg());print(log());reset();
    print(arr()[idx()]??=arg());print(log());reset();
    async fn test():Promise<void>{print(arr()[1]??=await asyncArg());print(log());}
    test();
  `,{'native.js':`
    let trace="", stored=undefined, regular=null, slot=null;
    const proto={get absent(){trace+="P";return 99;},set absent(v){trace+="Q";}};
    const object=Object.create(proto);
    Object.defineProperties(object,{own:{get(){trace+="G";return stored;},set(v){trace+="S";stored=v;}},required:{get(){trace+="G";return regular;},set(v){trace+="S";regular=v;}}});
    const values=[null,null];
    Object.defineProperty(values,0,{get(){trace+="G";return slot;},set(v){trace+="S";slot=v;}});
    export function obj(){trace+="O";return object;} export function arr(){trace+="A";return values;}
    export function idx(){trace+="I";return 0;} export function arg(){trace+="R";return 0;}
    export function log(){return trace;} export function reset(){trace="";}
    export function own(){return Object.hasOwn(object,"absent")&&object.absent===0;}
    export async function asyncArg(){trace+="W";return 9;}
  `},entry=>{
    const run=graphRun(entry);assert.equal(run.status,0,run.stderr);
    assert.equal(run.stdout.trim(),'0\nOGRS\n0\nOG\n0\nOR\ntrue\n0\nOGRS\n0\nAIGRS\n0\nAIG\n9\nAW');
  });
});

it('H.3.B: no se rellenan huecos o índices fuera de rango y se revalida el slot tras el RHS', ()=>{
  for(const [source,output] of [
    ['let xs:(number|null)[]=[null]; fn rhs():number{print("rhs");return 2;} print(xs[2]??=rhs());',''],
    ['let xs:(number|null)[]=[null]; fn rhs():number{print("rhs");xs.pop();return 2;} print(xs[0]??=rhs());','rhs'],
  ] as const){
    const run=execute(source);
    assert.notEqual(run.status,0); assert.match(run.stderr,/RangeError/); assert.equal(run.stdout.trim(),output);
  }
  fixture('declare module "./native.js"{fn xs(): (number|null)[];} import {xs} from "./native.js"; fn rhs():number{print("rhs");return 1;} print(xs()[0]??=rhs());',
    {'native.js':'export function xs(){return new Array(1);}'},entry=>{
      const run=graphRun(entry);assert.notEqual(run.status,0);assert.match(run.stderr,/RangeError/);assert.equal(run.stdout.trim(),'');
    });
  fixture('declare module "./native.js"{fn xs(): (number|null)[];} import {xs} from "./native.js"; fn rhs():number{print("rhs");return 1;} print(xs()[0]??=rhs());',
    {'native.js':'export function xs(){return [undefined];}'},entry=>{
      const run=graphRun(entry);assert.notEqual(run.status,0);assert.match(run.stderr,/RangeError/);assert.equal(run.stdout.trim(),'');
    });
});

it('H.3.B: LSP muestra el tipo resultante y conserva definición/completado', ()=>{
  fixture('struct S{n?:number;} let s=S{};\nlet value=s.n??=2;\nlet label:string|null=null;\nlabel??="a";\nprint(label.length);\nprint(value);',{},entry=>{
    const source=readFileSync(entry,'utf8');
    const analyzer=new SemanticAnalyzer(compileProject(entry).modules);
    assert.match(analyzer.getHover(entry,2,5)?.contents??'',/value: number/);
    assert.match(analyzer.getHover(entry,5,7)?.contents??'',/label: string/);
    const def=analyzer.getDefinition(entry,6,7);
    assert.equal(def?.line,2);
    assert.ok(analyzer.getCompletions(entry,5,'print(label.'.length+1,source).some(item=>item.label==='length'));
  });
});
