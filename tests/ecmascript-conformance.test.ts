import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { createCompiler, emitEcmaProgram, parseEcmaSource, toCompilerDiagnostic } from '../src/index.js';

import { normalizeEcmaAst } from './ecmascript-ast-normalize.js';

const path = resolve('virtual', 'i2g.mjs');
const parse = (source: string) => parseEcmaSource(source, path);

// Se analiza cada fixture como módulo ESM independiente. El proceso de
// referencia no enlaza, evalúa ni resuelve módulos. No es una dependencia
// del parser de CraftScript, solo un oráculo para estos tests de desarrollo.
function reference(sources: string[]): boolean[] {
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', `
    import { SourceTextModule } from 'node:vm';
    import { readFileSync } from 'node:fs';
    const sources = JSON.parse(readFileSync(0, 'utf8'));
    const accepted = sources.map(source => {
      try { new SourceTextModule(source); return true; }
      catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return false;
      }
    });
    process.stdout.write(JSON.stringify(accepted));
  `], { input: JSON.stringify(sources), encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const accepted: boolean[] = JSON.parse(result.stdout);
  assert.equal(accepted.length, sources.length);
  assert.ok(accepted.every(v => typeof v === 'boolean'));
  return accepted;
}

function accepts(source: string): boolean {
  try { parse(source); return true; }
  catch (error) {
    const d = toCompilerDiagnostic(error);
    assert.ok(d.code === 'PARSER_ERROR' || d.code === 'LEXER_ERROR', source + ': ' + d.message);
    assert.equal(d.filePath, path, source);
    assert.ok(d.line! >= 1 && d.column! >= 1, source);
    return false;
  }
}

function expected(sources: string[], valid: boolean): void {
  const ref = reference(sources);
  sources.forEach((source, i) => {
    assert.equal(ref[i], valid, 'Referencia: ' + source);
    assert.equal(accepts(source), valid, 'CraftScript: ' + source);
  });
}

function differential(sources: string[], exceptions = new Set<string>()): void {
  const ref = reference(sources);
  const differences: string[] = [];
  const emitted: string[] = [];
  sources.forEach((source, i) => {
    const own = accepts(source);
    if (own && ref[i]) {
      const ast = parse(source);
      const code = emitEcmaProgram(ast, source, path).code;
      assert.deepEqual(normalizeEcmaAst(parse(code)), normalizeEcmaAst(ast), source + "\n" + code);
      emitted.push(code);
    }
    if (exceptions.has(source)) {
      // V8 acepta estos destinos de llamada durante el análisis; la
      // política del parser sigue rechazándolos. No se ejecutan para
      // producir el ReferenceError ni se silencian otras discrepancias.
      if (own) differences.push('Destino de llamada aceptado: ' + source);
    } else if (own !== ref[i]) {
      differences.push(`Node=${ref[i]} CraftScript=${own}: ${source}`);
    }
  });
  assert.equal(differences.length, 0, differences.slice(0, 15).join('\n'));
  const emittedRef = reference(emitted);
  emittedRef.forEach((valid, i) => assert.equal(valid, true, emitted[i]));
}

it('I.2.G: colisiones entre declaraciones léxicas, var, clases, funciones e imports', () => {
  expected([
    'let x;let x;', 'const x=1;var x;', 'let x;{var x;}', '{var x;} let x;',
    '{let x;var x;}', '{let x;{var x;}}', 'function f(){} function f(){}',
    'function f(){} class f{}', 'class f{} var f;', 'function f(){ {function g(){}function g(){}} }',
    'import {x as y} from "x"; let y;', 'import x from "x";{var x;}',
    'let a=1;let \\u0061=2;', 'let {a:x}=obj; let [x]=xs;',
    'const {a:[x]}=obj; {var {y:x}=obj;}',
    'const obj={m(){let x;{var x;}}};',
  ], false);
  expected([
    'var x;var x;', 'var x;{let x;}', '{let x;}{var x;}',
    'function f(){function g(){}function g(){}}',
    'function f(){var g;function g(){}}',
    'import x from "x";{let x;}', 'const C=class C{}; {class C{}}',
    'const {a:x,[key()]:y=1}=obj; const a=2;',
    'class C{static{function f(){} function f(){}}}',
    'class C{static{var f;function f(){}}}', 'class C{static{let x;}static{let x;}}',
  ], true);
});

it('I.2.G: reglas de parámetros, catch, switch y ámbitos de iteración', () => {
  expected([
    'function f(a){let a;}', 'function f({a}){const a=1;}',
    'function f([a]){class a{}}', 'const f=(a)=>{let a;};', 'class C{m(a){let a;}}',
    'class C{static {let a;{var a;}}}', 'try{}catch(e){let e;}',
    'try{}catch({e}){var e;}', 'try{}catch({e}){{var e;}}',
    'try{}catch(e){function e(){}}', 'for(let x=0;;){var x;}',
    'for(let x of y){var x;}', 'for(let {x} in y){if(x)var x;}',
    'switch(x){case 0:let y;case 1:let y;}',
    'switch(x){case 0:let y;case 1:var y;}',
    'switch(x){case 0:class y{} default:function y(){}}',
  ], false);
  expected([
    'function f(a){var a;}', 'function f(a){function a(){}}',
    'function f(a){{let a;}}', 'function f(a=()=>0){return a;}',
    'const f=(a)=>{function g(){let a;}};',
    'try{}catch(e){var e;}', 'try{}catch(e){{let e;}}',
    'try{}catch({e}){function f(){var e;}}',
    'for(let x in y){let x;}', 'for(var x of y){let x;}',
    'for(let x=0;;){function f(){var x;}}',
    'switch(x){case 0:{let y;}case 1:{let y;}}',
    'class C{static{var x;}static{let x;}} let x;',
  ], true);
});

it('I.2.G: exportaciones locales adelantadas, nombres únicos y reexportación sin resolver módulos', () => {
  expected([
    'export {missing};', 'export {x};{let x;}', 'export {x};function f(){var x;}',
    'export {x};class C{static{var x;}}', 'export const x=1;export {x};',
    'export default 1;export default 2;', 'export * as x from "a";export * as x from "b";',
    'export {foo as default} from "a";export default 1;',
    'export {"x" as "y"} from "a";export {z as y} from "b";',
    'export const {a:b}=x;export {b};',
    'let x; export {x as "a", x as "\\u0061"};',
    'export var x;export var x;', 'export {x as "default"} from "a";export default class{}',
  ], false);
  expected([
    'export {x}; let x;', 'export {x};{var x;}', 'export {x};for(var x of xs){}',
    'import x from "no-existe"; export {x};',
    'export * from "a";export * from "a";',
    'export {foo as default} from "no-existe";',
    'export default function f(){} export {f};',
    'export default class C{} export {C};','export default class {}',
    'export const [x]=a;export {x as y};',
    'let x; export {x as "a", x as "b"};', 'export {a as "😀"} from "a";',
    'export var x;var x;', 'export * as all from "no-existe";',
  ], true);
});

it('I.2.G: matriz diferencial de 5324 combinaciones de ámbitos', () => {
  const declarations = [
    'let a;', 'const a=1;', 'var a;', 'function a(){}', 'class a{}',
    'var {a}=o;', 'let [a]=o;', '{var a;}', '{let a;}', '{function a(){}}',
    'if (a) var a;', 'for(let a of xs){}', 'for(var a of xs){}',
    'for(let b of xs){var a;}', 'switch(a){case 0:var a;}', 'switch(a){case 0:let a;}',
    'try{}catch(e){var a;}', 'try{}catch(a){var a;}', 'try{}catch({a}){}',
    'class X{static{var a;}}', 'const f=()=>{var a;};', 'let {q:a}=obj;',
  ];
  const contexts = [
    '@', '{@}', 'function f(a){@}', 'function f(){@}', 'const f=(a)=>{@};',
    'class C{m(a){@}}', 'class C{static{@}}', 'try{}catch(a){@}',
    'try{}catch({a}){@}', 'for(let a of xs){@}', 'switch(a){case 0:@}',
  ];
  const sources = contexts.flatMap(context => declarations.flatMap(a => declarations.map(b => context.replace('@', a + b))));
  assert.equal(sources.length, 5324);
  differential(sources);
});

it('I.2.G: matriz diferencial de operadores, flechas, palabras contextuales y cobertura', () => {
  const sources = new Set<string>();
  const exceptions = new Set<string>();
  const add = (source: string, exception = false) => {
    sources.add(source);
    if (exception) exceptions.add(source);
  };
  const operands = [
    'x','a.b','a?.b','(a?.b).c','(a?.b)','a()','(a)','[]','{}','[x]','{x}','[...x]','{...x}',
    '[x=1]','{x=1}','(x=1)','x=>x','(x)=>x','async x=>x','async(x)=>x','function(){}','class{}',
    'new X','new X()','await x','/x/g','-x','++x','x++','x ** y','(x,y)','(a,b)=>a',
  ];
  for (const a of operands) {
    for (const b of ['x','x=>x','(x)=>x','async(x)=>x','a?.b','await x','-x','new X','/x/g']) {
      for (const op of ['+','**','??','||','&&','in','=',',','? y :']) {
        add('const r = ' + a + ' ' + op + ' ' + b + ';', a === 'a()' && op === '=');
      }
    }
    for (const op of ['++','--','delete ','typeof ','void ','await ']) {
      add('const r=' + op + a + ';', a === 'a()' && (op === '++' || op === '--'));
    }
    for (const end of ['++','--','= x','+= x','?.x','()','`t`','[x]']) {
      add('const r=' + a + end + ';', (a === 'a()' && ['++','--','= x','+= x'].includes(end))
        || (a === '++x' && end === '()'));
    }
  }
  for (const word of ['let','async','await','yield','eval','arguments','import','static','class','from','of','as','get',
    'set','using','accessor','interface','\\u0061','\\u0061sync','\\u006cet']) {
    for (const template of ['let @=1;','var @=1;','function @(){}','function f(@){}','class @{}',
      'const r=@=>@;','const r=async @=>@;','const r=(@)=>@;','const r=async(@)=>@;',
      'const r={@};','const r={@:1};','const r={@(){}};','class C{@;}','class C{@(){}}',
      'class C{static @;}','class C{#@;}','@: {break @;}','for (@ of y) {}','for (let @ of y) {}']) {
      add(template.replaceAll('@', word));
    }
  }
  for (const list of ['', '...a','...a,','...a,b','...a=1','a,','a,,','[a]','{a}','{a=1}','{a:b}',
    '{...a}','{...a.b}','{...{a}}','[...{a}]','[...a,]','[...a,b]','(a)','a.b','a?.b','a=1','a+=1',
    'a=async()=>await v','a=await v','a=function*(){yield v;}','a=class { [await v](){} }',
    'a=class { x=async()=>await v; }']) {
    for (const template of ['const f=(@)=>0;','const f=async(@)=>0;','function f(@){}',
      'async function f(@){}','function* f(@){}','const r=(@);','foo(@);','const [@]=list;','const obj={m(@){}};']) {
      add(template.replace('@', list));
    }
  }
  assert.equal(sources.size, 3661);
  assert.equal(exceptions.size, 16);
  differential([...sources], exceptions);
});

it('I.2.G: errores a través de ámbitos conservan coordenadas UTF-16 y diagnóstico público', () => {
  const examples = [
    { source: 'let x;\n{ var x; }', name: 'x', line: 2, column: 7 },
    { source: 'const 𐐀=1; const 𐐀=2;', name: '𐐀', line: 1, column: 19 },
    { source: 'export {a};\nconst b=1;', name: 'a', line: 1, column: 9 },
    { source: 'export default 1;\nexport default 2;', name: 'default', line: 2, column: 1 },
  ];
  for (const fixture of examples) {
    assert.throws(() => parse(fixture.source), error => {
      const d = toCompilerDiagnostic(error);
      assert.equal(d.code, 'PARSER_ERROR');
      assert.equal(d.filePath, path);
      assert.equal(d.line, fixture.line);
      assert.equal(d.column, fixture.column);
      assert.ok(d.message.includes(fixture.name));
      return true;
    });
  }
});

it('I.2.G: límites explícitos de referencia y sin dependencia de ejecución', () => {
  // I.2.H promueve las dos deudas anteriores a regresiones negativas.
  expected(['const x = /(/;', 'const x = /\\k<a>/u;'], false);

  const runtimeTargets = ['f()=1;', '++f();', 'f()++;', 'for(f() of xs){}'];
  // No dependemos de que una versión futura de Node siga aceptándolos.
  reference(runtimeTargets);
  for (const source of runtimeTargets) assert.equal(accepts(source), false);

  const source = 'import x from "missing"; export {x}; throw new Error("no ejecutar");';
  const ast = parse(source);
  assert.deepEqual(ast.body.map(node => node.kind), ['ImportDeclaration','ExportNamedDeclaration','ThrowStatement']);
  assert.throws(() => createCompiler({ profile: 'compatible' }), { name: 'CompilerProfileError' });
});

it('I.2.G: ejemplo CSC nativo sigue compilando y la API mantiene el AST sintáctico', () => {
  const source = readFileSync(new URL('../examples/parser-auditoria/main.csc', import.meta.url), 'utf8');
  const compiler = createCompiler({ profile: 'native' });
  assert.doesNotThrow(() => compiler.compileSource(source, resolve('examples/parser-auditoria/main.csc')));
  const ast = parse('export const [a,{b:c}]=xs; export {c as alias};');
  assert.equal(ast.body[0].kind, 'ExportNamedDeclaration');
  assert.equal(ast.body[1].kind, 'ExportNamedDeclaration');
});
