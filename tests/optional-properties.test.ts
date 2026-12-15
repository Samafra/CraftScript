import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { Parser } from '../src/parser/parser.js';
import { TypeChecker } from '../src/checker/checker.js';
import { isOptionalField, isRecordType, typeToString } from '../src/checker/types.js';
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
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env });
}

it('G.5: sintaxis, formato y distinción entre opcional y obligatorio anulable', () => {
  const source = `
    export struct User { id:number; name?:string; email:string|null; }
    export interface Profile { name?:string; email:string|null; }
    declare struct External { flag?:boolean; }
    declare module "./api.js" { struct Options { path?:string; } }
  `;
  const ast = parse(source);
  const stmt = ast.body[0];
  assert.ok(stmt.kind === 'Export' && stmt.declaration.kind === 'StructDecl');
  assert.equal(stmt.declaration.fields[0].optional, undefined);
  assert.equal(stmt.declaration.fields[1].optional, true);
  assert.equal(stmt.declaration.fields[2].optional, undefined);
  const exports = check(source);
  for (const name of ['User', 'Profile']) {
    const type = exports.get(name)!.type;
    assert.ok(isRecordType(type));
    assert.equal(isOptionalField(type, 'name'), true);
    assert.equal(isOptionalField(type, 'email'), false);
    assert.equal(typeToString(type.fields.get('name')!), 'string | null');
    assert.equal(typeToString(type.fields.get('email')!), 'string | null');
  }
  const formatted = formatCraftScript(source);
  assert.match(formatted, /name\?: string/);
  assert.equal(formatCraftScript(formatted), formatted);
  assert.doesNotThrow(() => check(formatted));
  for (const bad of ['struct A { a??: number; }', 'fn f(a?: number,b:number): void {}',
    'interface A { fn f?(): void; }', 'let x=1; print(x ? 2);']) {
    assert.throws(() => parse(bad), (err: unknown) => err instanceof CraftError && err.phase === 'Parser', bad);
  }
  // H.4.A admite la sintaxis ternaria pero mantiene el requisito boolean.
  assert.doesNotThrow(() => parse('let x=1; print(x ? 2 : 3);'));
  invalid('let x=1; print(x ? 2 : 3);', /boolean/);
  invalid('struct A { x?:void; }', /void/);
  invalid('struct A { x?:number; x:number; }', /duplicado/);
  invalid('struct A { x?:string; y:string|null; } let a=A{};', /obligatorio 'y'/);
});

it('G.5: lecturas, valores falsy, escrituras, desestructuración, métodos y spread', () => {
  const run = execute(`
    struct User {
      id:number; name?:string; flag?:boolean; count?:number;
      callback?: (number) => number;
      fn setName(name:string):void { this.name=name; }
      fn upper():string { const name=this.name; if(name!=null){return name.toUpperCase();} return "none"; }
    }
    let u=User{id:1};
    print(u.name); print(u.flag); print(u.count); print(u.upper());
    u.setName("ada"); print(u.upper());
    u.flag=false; u.count=0; u.name="";
    print(u.flag); print(u.count); print(u.name=="");
    let calls=0;
    fn get():User { calls++; return u; }
    let assigned=get().name="next"; print(assigned); print(calls);
    let {name:alias, id} = get(); print(alias); print(id); print(calls);
    u.callback = (x:number) => x+1;
    const cb=u.callback; if(cb!=null){print(cb(2));}
    let c=User{...u,name:null}; print(c.name); print(u.name);
    print(c.count); print(c.flag);
    struct Special { constructor?:string; toString?:number; __proto__?:string; }
    let special=Special{}; print(special.constructor); print(special.toString); print(special.__proto__);
    special.__proto__="safe"; print(special.__proto__);
  `);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'null\nnull\nnull\nnone\nADA\nfalse\n0\ntrue\nnext\n1\nnext\n1\n2\n3\nnull\nnext\n0\nfalse\nnull\nnull\nnull\nsafe');
});

it('G.5: tipos incompatibles, campos obligatorios y alias mutables', () => {
  for (const [source, message] of [
    ['struct A { x?:string; } let a=A{x:1};', /incompatible/],
    ['struct A { x?:string; } let a=A{}; a.x=1;', /incompatible|asignar/],
    ['struct A { x?:string; } let a=A{}; print(a.x.length);', /null/],
    ['struct A { x?:number; } let a=A{}; a.x++;', /number|incremento|null/],
    ['struct A { x?:number[]; } let a=A{}; a.x.push(1);', /null/],
    ['struct A { cb?: (number)=>number; } let a=A{}; a.cb(1);', /null/],
    ['struct A { x?:string; } interface B { x:string|null; } let b:B=A{};', /asignar/],
    ['struct A { x:string; } interface B { x?:string; } let b:B=A{x:"s"};', /asignar/],
    ['struct A { id:number; } interface B { x?:string; } let b:B=A{id:1};', /asignar/],
    ['struct A { x?:string; } struct B { x:string|null; } let b=B{...A{}};', /opcional.*obligatorio/],
    ['interface A { x?:string; } interface B { x?:number; } type C=A&B;', /Intersección incompatible/],
  ] as const) invalid(source, message);
  assert.doesNotThrow(() => check(`
    struct A { x:string|null; }
    interface B { x?:string; }
    let a=A{x:null}; let b:B=a; b.x="ok"; b.x=null;
  `));
});

it('G.5: genéricos, alias, intersecciones y garantía de presencia', () => {
  const run = execute(`
    type Alias<T> = Box<T>;
    struct Box<T> { value?:T; }
    interface Optional<T> { value?:T; }
    interface Required<T> { value:T|null; }
    struct Full { value:number|null; id:number; }
    type Both = Optional<number> & Required<number>;
    let first=Box<number>{};
    let second=Box{value:4};
    let view:Optional<number> =second;
    let alias:Alias<number> =first;
    print(alias.value); print(view.value);
    let combined:Both=Full{value:3,id:1};
    let required:Required<number> =combined;
    let projected=Full{...required,id:2};
    print(projected.value);
    let copy=Box{...second}; print(copy.value);
    struct Lists { list?:number[]; pair?:[number,string]; }
    let lists=Lists{list:[1,2],pair:[3,"x"]};
    const pair=lists.pair; if(pair!=null){print(pair[1]);}
  `);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'null\n4\n3\n4\nx');
  invalid('struct B<T>{ value?:T; } let b=B{};', /inferir/);
  invalid('struct B<T>{ value?:T; } let b=B{value:null};', /inferir/);
  invalid('interface A {x?:number;} interface B {x?:number;} struct C {x:number|null;} fn f(x:A&B):C {return C{...x};}', /opcional.*obligatorio/);
});

it('G.5: JS externo, campos propios, spread seguro y evaluación única', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-optional-'));
  try {
    const entry = join(root, 'main.csc');
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'native.js'), `
      const prototype = { name: 123, toString: 77, __proto__: null };
      const object = Object.create(prototype);
      object.id=8; object.flag=false; object.count=0; object.empty=""; object.missing=undefined;
      let calls=0;
      export function get(){calls++;return object;}
      export function verify(){return Object.getPrototypeOf(object)===prototype && Object.hasOwn(object,"__proto__") && calls===4;}
    `);
    writeFileSync(entry, `
      declare module "./native.js" {
        struct External { id:number; name?:string; flag?:boolean; count?:number; empty?:string; missing?:string; toString?:string; __proto__?:string; }
        fn get():External; fn verify():boolean;
      }
      import { get, verify } from "./native.js";
      print(get().name);
      let native=get(); print(native.id); print(native.missing); print(native.toString); print(native.__proto__);
      print(native.flag); print(native.count); print(native.empty=="");
      let {missing:alias,id}=get(); print(alias); print(id);
      get().__proto__="own"; print(native.__proto__);
      print(verify());
      struct Local { id:number; name?:string; missing?:string; }
      let copied=Local{name:"keep",...native}; print(copied.name); print(copied.missing);
      struct Hidden { id:number; name:number; }
      interface OnlyId { id:number; }
      let hidden:OnlyId=Hidden{id:1,name:99};
      let safe=Local{...hidden}; print(safe.name);
    `);
    const project = compileProject(entry);
    const output = join(root, 'main.js');
    writeFileSync(output, project.modules.get(entry)!.jsCode);
    const run = spawnSync(process.execPath, [output], { encoding: 'utf8', env });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), 'null\n8\nnull\nnull\nnull\nfalse\n0\ntrue\nnull\n8\nown\ntrue\nkeep\nnull\nnull');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('G.5: import/export, hover, definición, completado y tipos desestructurados', () => {
  const root = mkdtempSync(join(tmpdir(), 'craft-optional-lsp-'));
  try {
    const lib = join(root, 'types.csc'); const entry = join(root, 'main.csc');
    writeFileSync(lib, 'export struct User {\n  name?:string;\n  id:number;\n}\n');
    const source = 'import { User } from "./types";\nlet user=User{id:1};\nprint(user.name);\nlet {name:alias}=user;\nprint(alias);';
    writeFileSync(entry, source);
    const project = compileProject(entry);
    const analyzer = new SemanticAnalyzer(project.modules);
    assert.match(analyzer.getHover(lib, 2, 4)?.contents ?? '', /name: string \| null/);
    assert.match(analyzer.getHover(entry, 3, 13)?.contents ?? '', /name: string \| null/);
    assert.match(analyzer.getHover(entry, 5, 8)?.contents ?? '', /alias: string \| null/);
    assert.equal(analyzer.getDefinition(entry, 3, 13)?.filePath, lib);
    const completions = analyzer.getCompletions(entry, 3, 12, source);
    assert.equal(completions.find(item => item.label === 'name')?.detail, 'string | null (opcional)');
    assert.equal(completions.find(item => item.label === 'id')?.detail, 'number');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
