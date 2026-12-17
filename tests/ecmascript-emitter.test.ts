import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompiler, emitEcmaProgram, emitEcmaSource, parseEcmaSource, toCompilerDiagnostic } from '../src/index.js';
import { normalizeEcmaAst } from './ecmascript-ast-normalize.js';

const path = resolve('virtual', 'emission.mjs');
function roundTrip(source: string, filePath = path) {
  const result = emitEcmaSource(source, filePath);
  assert.deepEqual(normalizeEcmaAst(parseEcmaSource(result.code, filePath)), normalizeEcmaAst(result.ast), result.code);
  assert.equal(emitEcmaSource(result.code, filePath).code, result.code);
  return result;
}
function execute(source: string): string {
  const child = spawnSync(process.execPath, ['--input-type=module', '-'], {
    input: source, encoding: 'utf8', timeout: 10000, env: { ...process.env, FORCE_COLOR: '0' },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr + '\n' + source);
  return child.stdout.trim();
}
function compare(source: string, expected: unknown) {
  const emitted = roundTrip(source);
  const stdout = execute(source);
  assert.equal(stdout, JSON.stringify(expected));
  assert.equal(execute(emitted.code), stdout);
}
it('I.2.I: operadores, huecos, literales, agrupación y cortocircuito conservan su ejecución', () => {
  compare(`
    let x = 2, hits = 0, n = null;
    const tick = () => ++hits;
    x **= 3; n ??= tick(); n ??= tick(); n ||= tick(); n &&= tick();
    const arr = [, undefined,,];
    const obj = {x: 2, m(...a){return this.x + a.reduce((s,v)=>s+v,0);}};
    const nil = null;
    let stopped = false; try { (nil?.x).y; } catch { stopped = true; }
    console.log(JSON.stringify([
      0 == false, 0 === false, undefined === null, null ?? 42, false ?? 3,
      x, n, hits, arr.length, 0 in arr, 1 in arr, 2 in arr,
      (obj.m)(1,2), obj?.m(4), nil?.m(tick()) ?? 7, stopped, delete nil?.x,
      1 .toString(), 1e3.toString(), 0xAA, 1_000, 9007199254740993n.toString(),
      + +x, - -x, 2 ** 3 ** 2, (-2) ** 2, 8 / /x/.test("x"), typeof missing,
      hits, (()=>{}).name
    ]));
  `, [true,false,false,42,false,8,2,2,3,false,true,false,5,6,7,true,true,'1','1000',170,1000,'9007199254740993',8,8,512,4,8,'undefined',2,'']);
});
it('I.2.I: declaraciones, patrones, ASI, control, funciones asíncronas y generadores', () => {
  compare(`
    const {a: [first,, third = 9], ...rest} = {a:[1], extra:4};
    let [x,y] = [2,3]; ({x,y} = {x:y,y:x});
    let total = 0;
    outer: for (const [k,v] of [[1,2],[2,3],[3,4]]) {
      if(k===2) continue outer; total += v;
    }
    for (const k in rest) total += rest[k];
    do total++; while(total<11);
    while(total<12) total++;
    switch(total){case 12: total+=2; break; default: total=0;}
    try {throw {message:'x'};} catch ({message}) {total+=message.length;} finally {total++;}
    function asi(){return
      123;}
    function* gen(){yield 1; yield* [2,3];}
    async function f({v=5}={},...args){return await v + args.length;}
    console.log(JSON.stringify([first,third,x,y,total,asi()===undefined,[...gen()],await f({},1,2)]));
  `, [1,9,3,2,16,true,[1,2,3],7]);
});
it('I.2.I: clases, this/super, campos privados, static, métodos y plantillas', () => {
  compare(`
    class Base {m(){return 10;} }
    class Derived extends Base {
      #x = 2; static count = 0; static { this.count++; }
      constructor(...a){super(...a); this.#x++;}
      get value(){return this.#x;}
      set value(v){this.#x=v;}
      m(){return super.m()+this.#x;}
      has(o){return #x in o;}
      *values(){yield this.#x;}
    }
    const a = new Derived; a.value=4;
    const tag = (s,...v)=>[s.raw[0],s[0],v[0]];
    const obj = {get a(){return 5;}, ['m'](){return this.a;}};
    console.log(JSON.stringify([a.m(),a.has(a),a.has({}),Derived.count,[...a.values()],obj.m(),
      tag\`hello\\n\${3}\`, \`a\${a.value}b\`, /(?<x>a+)\\k<x>/u.test('aaaa')]));
  `, [14,true,false,1,[4],5,['hello\\n','hello\n',3],'a4b',true]);
});
it('I.2.I: enlaces ESM, import dinámico, atributos y reexportaciones permanecen ejecutables', () => {
  const temp = mkdtempSync(join(tmpdir(), 'craftscript-emit-'));
  try {
    const fixtures = {
      'dep.mjs': 'export let n=2; export function inc(){n++;} export default 5; export const extra=7;',
      'bridge.mjs': 'export {default as d, n, inc} from "./dep.mjs"; export * as all from "./dep.mjs"; export * from "./dep.mjs";',
      'main.mjs': 'import {d,n,inc,all,extra} from "./bridge.mjs"; import data from "./data.json" with {type:"json"}; inc(); const dyn=await import("./dep.mjs"); console.log(JSON.stringify([d,n,all.n,extra,dyn.n,data.ok,new URL(import.meta.url).protocol]));',
    };
    for (const variant of ['original','emitted']) {
      const dir = join(temp,variant); mkdirSync(dir);
      writeFileSync(join(dir,'data.json'), '{"ok":true}');
      for (const [name, source] of Object.entries(fixtures)) {
        const file = join(dir,name);
        writeFileSync(file, variant === 'original' ? source : roundTrip(source,file).code);
      }
      const child = spawnSync(process.execPath,[join(dir,'main.mjs')],{encoding:'utf8',timeout:10000});
      assert.ifError(child.error); assert.equal(child.status,0,child.stderr);
      assert.equal(child.stdout.trim(),'[5,3,3,7,3,true,"file:"]');
    }
  } finally { rmSync(temp,{recursive:true,force:true}); }
});
it('I.2.I: emite desde el árbol sin modificarlo ni copiar el texto de entrada', () => {
  const source = '// comentario\nexport const n=2;';
  const ast = parseEcmaSource(source,path);
  const decl = ast.body[0];
  assert.ok(decl.kind === 'ExportNamedDeclaration' && decl.declaration?.kind === 'VariableDeclaration');
  const literal = decl.declaration.declarations[0].init;
  assert.ok(literal?.kind === 'Literal');
  literal.raw = '42'; literal.value = 42;
  const snapshot = structuredClone(ast);
  const result = emitEcmaProgram(ast,source,path);
  assert.deepEqual(ast,snapshot);
  assert.equal(result.code,'export const n = 42;\n');
  assert.equal(result.map.sourcesContent?.[0],source);
  assert.equal(result.map.file,'emission.mjs');
});
it('I.2.I: mapa V3 consumible por Node, ruta y línea de error originales', () => {
  const dir = mkdtempSync(join(tmpdir(),'craftscript-emit-map-'));
  try {
    const original = join(dir,'entrada.csc');
    const output = join(dir,'salida.mjs');
    const source = '// comentario\r\n\r\nfunction f(){\r\n  throw new Error("mapa");\r\n}\r\nf();';
    const result = emitEcmaSource(source,original,{outputFile:output});
    assert.equal(result.map.version,3);
    assert.deepEqual(result.map.sources,[original]);
    assert.deepEqual(result.map.sourcesContent,[source]);
    assert.equal(result.map.file,'salida.mjs');
    writeFileSync(original,source);
    writeFileSync(output,result.code+'//# sourceMappingURL=salida.mjs.map\n');
    writeFileSync(output+'.map',JSON.stringify(result.map));
    const child = spawnSync(process.execPath,['--enable-source-maps',output],{encoding:'utf8',timeout:10000});
    assert.ifError(child.error);
    assert.equal(child.status,1);
    assert.ok(child.stderr.includes(original+':4:'),child.stderr);
    assert.ok(child.stderr.includes('Error: mapa'),child.stderr);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
it('I.2.I: rechaza sintaxis fuera del parser y no habilita el perfil compatible', () => {
  for (const source of ['const n:number=1;', 'export {missing};', 'const r=/(/;']) {
    assert.throws(()=>emitEcmaSource(source,path), (error: unknown) => {
      const d = toCompilerDiagnostic(error);
      return d.filePath === path && ['PARSER_ERROR','LEXER_ERROR'].includes(d.code);
    });
  }
  assert.throws(()=>createCompiler({profile:'compatible'}));
});
