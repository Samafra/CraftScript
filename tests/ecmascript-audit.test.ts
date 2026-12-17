import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { it } from 'node:test';
import { build, type InlineConfig } from 'vite';
import { createCompatibleCompiler, emitEcmaSource, emitTypeScriptSource, loadProjectConfig, toCompilerDiagnostic, type CompilerDiagnostic } from '../src/index.js';
import { createCompatibleProjectHost } from '../src/compiler/compatible-host.js';
import { craftscriptVite } from '../src/vite.js';
import { normalizeEcmaAst } from './ecmascript-ast-normalize.js';
import { parseEcmaSource } from '../src/parser/ecmascript-parser.js';

const path = resolve('virtual', 'i2n.mjs');
const compatible = '{"profile":"compatible"}';

function reference(sources: string[], runtime: boolean): Array<{ accepted: boolean; value?: string; error?: string }> {
  // Cada programa se analiza en un contexto aislado de referencia. Los
  // casos de ejecución son fixtures controlados sin acceso a Node/FS.
  const child = spawnSync(process.execPath, ['--experimental-vm-modules', '--input-type=module', '-e', `
    import { SourceTextModule, createContext } from 'node:vm';
    import { readFileSync } from 'node:fs';
    const sources = JSON.parse(readFileSync(0,'utf8'));
    const output = [];
    for (const source of sources) {
      let mod;
      try { mod = new SourceTextModule(source, {context:createContext({})}); }
      catch (error) {
        if (error.name !== 'SyntaxError') throw error;
        output.push({accepted:false}); continue;
      }
      if (!${runtime}) { output.push({accepted:true}); continue; }
      await mod.link(() => { throw new Error('Fixture sin dependencias externas'); });
      try {
        await mod.evaluate({timeout:1000});
        if(typeof mod.namespace.default !== 'string') throw new Error('Fixture sin resultado serializado');
        output.push({accepted:true, value:mod.namespace.default});
      } catch (error) { output.push({accepted:true,error:error.name}); }
    }
    process.stdout.write(JSON.stringify(output));
  `], { input: JSON.stringify(sources), encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const output = JSON.parse(child.stdout);
  assert.equal(output.length, sources.length);
  return output;
}

// Cruces de contextos poco frecuentes: se fijan en el corpus sin asumir
// que una única versión de V8 sea la especificación de todo ECMAScript.
// No se incluyen las diferencias de RegExp y destinos de llamada ya
// documentadas en I.2.G/H.
const syntaxCases = [
  'const a = async /*\n*/ x => x;',
  'const a = async /*\n*/ (x) => x;',
  'const a = async /*\n*/ function(){};',
  'async /*\n*/ function f(){}',
  'const a = (x)\n=> x;',
  String.raw`const a = \u0061sync x => x;`,
  String.raw`const get = 1; const obj = { \u0067et x(){return 1;} };`,
  String.raw`class C { \u0073tatic x=1; }`,
  String.raw`class C { static \u0073tatic(){} }`,
  String.raw`class C { \u0063onstructor(){} }`,
  String.raw`class C { get \u0063onstructor(){} }`,
  String.raw`class C { static \u0070rototype(){} }`,
  String.raw`const obj = { \u0061sync m(){} };`,
  'const obj = { __proto__:null, "__proto__":{} };',
  'const obj = { ["__proto__"]:null, "__proto__":{} };',
  'const {__proto__: x, "__proto__": y}=obj;',
  '({__proto__: x, "__proto__": y}=obj);',
  'let obj; ({a=1} = obj);',
  'const {x: x = 1} = obj;',
  'const obj = {x=1};',
  'const obj = { x: 1, x: 2 };',
  'let async; for (async of []) {}',
  'let async; for (async in {}) {}',
  'async function f(){let async; for await (async of []) {}}',
  'for (let of []) {}',
  'for (let of of []) {}',
  'for (let [x] = [] in {}) {}',
  'for (var x = 1 in {}) {}',
  'for (var x=0 of []) {}',
  'for (let x = (1 in {}) ; ; ) {}',
  'for (let x = 1 ? 2 in {} : 3; ; ) {}',
  'for (let x = 1 ? 2 : 3 in {}; ; ) {}',
  'for (let x = () => 1 in {}; ; ) {}',
  'for (let x = () => (1 in {}); ; ) {}',
  'for (let x = class extends (a in b) {}; ; ) {}',
  'for (let x = class extends (a in b) {m(){return 1 in {};}};;) {}',
  'for (let x = class extends (a in b) {[1 in {}](){}};;) {}',
  'for (let x = (a = 1 in {}) => a; ; ) {}',
  'for (let x = ({[1 in {}]: v}) => v; ; ) {}',
  'for (const x of a,b) {}',
  'for (const x in a,b) {}',
  'for (const x of (a,b)) {}',
  'function f(a = new.target){}',
  'const f = () => new.target;',
  'class C { x = new.target; static y = new.target; static { new.target; } }',
  'class C { x = arguments; }',
  'class C { x = (()=>arguments)(); }',
  'class C { x = function(){return arguments;}; }',
  'class C { [arguments](){} }',
  'function f(){ class C { [arguments](){} } }',
  'class C { static { await 1; } }',
  'class C { static { var await; } }',
  'class C { static { function f(){ let await=1; } } }',
  'class C { x = await 1; }',
  'async function f(){ class C { x = await 1; } }',
  'async function f(){ class C { [await 1](){} } }',
  'function* f(){ class C { x = yield 1; } }',
  'function* f(){ class C { [yield 1](){} } }',
  'class C { #x; m(){return #x in this;} }',
  'class C { #x; m(){return delete this.#x;} }',
  'class C { #x; m(){return delete (this.#x);} }',
  'class C { #x; m(){return delete (this?.#x);} }',
  'class C { #x; m(){return delete (this.#x,1);} }',
  'class C { #x; m(){return (#x) in this;} }',
  'class C { #x; m(){return 1 + #x in this;} }',
  'class C { #x; m(){return 1 === #x in this;} }',
  'let a; delete (a);',
  'let a; delete (a,1);',
  'let a; delete a?.b;',
  'let a; ++(a);',
  'let a; ([...(a)] = []);',
  'let a; ([...a,] = []);',
  'let a; ({...a,} = {});',
  'let a; ({...a.b} = {});',
  'const f = (...a,) => a;',
  'const f = (...[a]) => a;',
  'const f = (...{a}) => a;',
  'function f(...{a}){}',
  'const x = new import("x");',
  'const x = new import.meta.url;',
  'const x = new (import("x"));',
  'const x = new a?.b();',
  'const x = new a()?.b;',
  'const x = new a?.();',
  'const x = a?.b`x`;',
  'const x = (a?.b)`x`;',
  'const x = a?.b.c`x`;',
  'const x = new a`x`;',
  'const x = new a().b;',
  'const x = new new a;',
  'const x = a?.3:0;',
  'const x = import("x", {},);',
  'const x = import("x",);',
  'const x = import();',
  'import {} from "x" with {};',
  'export {} from "x" with {};',
  'export * as "str" from "x";',
  'export {"x" as y} from "x";',
  'export {"x" as y};',
  'export {x as "y"};const x=1;',
  'export default await 1;',
  'export default function(){};',
  'export default (function(){})',
  'export default class {}',
  'export default (class {})',
  'const x = 1; export {x as default};',
  'const x = 1; export {x as "default"}; export default 1;',
  String.raw`const x = 1; export {x as "\uD800"};`,
  String.raw`import {"\uD800" as x} from "x";`,
  String.raw`const x = 1; export {x as "\uD800\uDC00"};`,
  'label: function f(){}',
  'if (true) function f(){}',
  'if (true) let x=1;',
  'if(true) async function f(){}',
  'label: class C{}',
  'label: let x=1;',
  'outer: inner: for (;;) { continue outer; }',
  'outer: { inner: for (;;) { continue outer; } }',
  'outer: for(;;) { (()=>{break outer;})(); }',
  'const a = 1\u2028const b = 2',
  String.raw`const a = 1; "\8";`,
  String.raw`const a = "\00";`,
  'const a = 00;',
  'const a = 0_1;',
  'const a = .1_2;',
  'const a = 0xA_Bn;',
  'const a = 1e1_2;',
  'const a = 1e+1_2;',
  'const a = 1e+_2;',
  'const a = 0b102;',
  'const a = `\\8`;',
  'const a = t`\\8`;',
  'const a = /[a-z]/uv;',
  'const a = /x/d;',
  String.raw`const a = /[\q{ab}]/v;`,
  'const a = /[a--b]/v;',
];

it('I.2.N: auditoría sintáctica diferencial de contextos y estabilidad del emisor', () => {
  assert.equal(syntaxCases.length, 136);
  const oracle = reference(syntaxCases, false);
  assert.ok(oracle.some(r => r.accepted) && oracle.some(r => !r.accepted));
  const generated: string[] = [];
  syntaxCases.forEach((source, i) => {
    if (!oracle[i].accepted) {
      assert.throws(() => emitEcmaSource(source, path), e => {
        const d = toCompilerDiagnostic(e);
        return (d.code === 'PARSER_ERROR' || d.code === 'LEXER_ERROR') && d.filePath === path && !!d.line && !!d.column;
      }, source);
      return;
    }
    const emitted = emitEcmaSource(source, path);
    const typed = emitTypeScriptSource(source, path);
    assert.deepEqual(typed.ast, emitted.ast, source);
    assert.equal(typed.code, emitted.code, source);
    assert.deepEqual(normalizeEcmaAst(parseEcmaSource(emitted.code, path)), normalizeEcmaAst(emitted.ast), source);
    assert.equal(emitEcmaSource(emitted.code, path).code, emitted.code, source);
    generated.push(emitted.code);
  });
  assert.ok(reference(generated, false).every(r => r.accepted));
});

function runtimeCases() {
  const values = ['undefined', 'null', 'false', 'true', '0', '-0', 'NaN', 'Infinity', '""', '"0"', '2', '2n'];
  const serializer = `const encode=v=>JSON.stringify(v,(_k,x)=>typeof x==="undefined"?["undefined"]:typeof x==="bigint"?["bigint",String(x)]:typeof x==="number"&&(Number.isNaN(x)||!Number.isFinite(x)||Object.is(x,-0))?["number",Object.is(x,-0)?"-0":String(x)]:x);`;
  const cases: string[] = [];
  // Coerción, igualdad, cortocircuito y evaluación de getters.
  for (const left of values) for (const right of values) {
    cases.push(`${serializer} const a=${left}, b=${right}; let n=0; const tick=()=>{n++;return b;}; const result=[a==b,a===b,Object.is(a,b),a<b,a<=b,a||tick(),a&&tick(),a??tick()]; export default encode([result,n]);`);
  }
  for (const v of values) {
    cases.push(`${serializer} let n=0;const box={get x(){n++;return ${v};},set x(v){n+=2;}}; const result=box.x??=(n++,42); export default encode([result,n]);`);
    cases.push(`${serializer} let n=0;const a=${v};const x=a?.method?.(++n);export default encode([x,n]);`);
  }
  cases.push(
    serializer + 'let n=0;const obj={get a(){n++;return 21},[n++]:42}; const {a,...rest}=obj; export default encode([a,rest,n]);',
    serializer + 'let n=0;let a,b;const arr=[,2]; [a=++n,b]=arr; export default encode([a,b,n,0 in arr]);',
    serializer + 'class A{#n=20;get x(){return this.#n;} inc(){++this.#n;return this;}}class B extends A{get x(){return super.x*2;}}const b=new B;export default encode([b.inc().x,b instanceof A]);',
    serializer + 'const tag=(s,...v)=>[s.raw[0],s[0],v]; function f(x){return tag`a\\n${x}`;} export default encode([f(21),f(42)]);',
    serializer + 'function f(){let a=41;return eval("a+1");}const o={x:21, m(){return this.x*2;}};export default encode([f(),(o.m)(),o?.m()]);',
    serializer + 'async function* f(){yield 20;yield await 22;}let total=0;for await(const n of f())total+=n;export default encode(total);',
    serializer + 'let log=[];outer:for(let i=0;i<3;i++){try{if(i===1)continue outer;log.push(i);}finally{log.push("f");}}export default encode(log);',
    'const n=null; (n?.x).y; export default "no";',
    'const a=1; a++; export default "no";',
    'const arr=[1]; arr[0](); export default "no";',
    'const a=1n+1; export default String(a);',
  );
  return cases;
}

it('I.2.N: ejecución diferencial ECMAScript — valores especiales, efectos, clases, async y errores', () => {
  const sources = runtimeCases();
  assert.equal(sources.length, 179);
  const expected = reference(sources, true);
  assert.ok(expected.every(r => r.accepted));
  assert.ok(expected.some(r => r.error) && expected.some(r => r.value));
  const actual = reference(sources.map(source => {
    const emitted = emitEcmaSource(source, path);
    const typed = emitTypeScriptSource(source, path);
    assert.deepEqual(typed.ast, emitted.ast, source);
    assert.equal(typed.code, emitted.code, source);
    return emitted.code;
  }), true);
  for (let i = 0; i < sources.length; i++) assert.deepEqual(actual[i], expected[i], sources[i]);
});

function file(filePath: string, text: string) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, text);
}
async function fixture(action: (dir: string) => Promise<void>) {
  const temp = mkdtempSync(join(tmpdir(), 'craft-i2n-'));
  // Misma ruta física para comparar diagnósticos de los adaptadores incluso
  // bajo /var -> /private/var de Monterey.
  try { await action(realpathSync(temp)); }
  finally { rmSync(temp, { recursive: true, force: true }); }
}
const plainEnv = { ...process.env, FORCE_COLOR: '0' };
function cli(dir: string, ...args: string[]) {
  const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), resolve('src/cli.ts'), ...args],
    { cwd: dir, encoding: 'utf8', timeout: 20000, env: plainEnv });
  assert.ifError(result.error);
  return result;
}
function lspDiagnostic(dir: string, main: string): CompilerDiagnostic | undefined {
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { rootUri: pathToFileURL(dir).href } },
    { jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
      textDocument: { uri: pathToFileURL(main).href, languageId: 'craftscript', version: 1, text: readFileSync(main, 'utf8') },
    } },
  ].map(message => {
    const json = JSON.stringify(message);
    return `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`;
  }).join('');
  const child = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), resolve('src/lsp.ts')],
    { cwd: dir, input: messages, encoding: 'utf8', timeout: 20000, env: plainEnv });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const frames = child.stdout.split('\r\n\r\n').slice(1).map(frame => JSON.parse(frame.split('Content-Length:')[0]));
  const publication = frames.find(r => r.method === 'textDocument/publishDiagnostics');
  assert.equal(publication?.params.uri, pathToFileURL(main).href);
  assert.ok(Array.isArray(publication.params.diagnostics));
  return publication.params.diagnostics[0]?.data;
}
function viteConfig(dir: string, main: string): InlineConfig {
  return { root: dir, configFile: false, logLevel: 'silent', plugins: [craftscriptVite()],
    build: { target: 'esnext', write: false, minify: false, sourcemap: true, lib: { entry: main, formats: ['es'], fileName: 'bundle' } } };
}
function apiDiagnostic(main: string): CompilerDiagnostic {
  try {
    loadProjectConfig(main);
    createCompatibleCompiler({ host: createCompatibleProjectHost(main) }).checkProject(main);
  } catch (error) { return toCompilerDiagnostic(error, main); }
  assert.fail('Falta el diagnóstico de API');
}
async function parity(dir: string, main: string, code: string) {
  const expected = apiDiagnostic(main);
  assert.equal(expected.code, code);
  const checked = cli(dir, 'check', main, '--diagnostics-json');
  assert.equal(checked.status, 1, checked.stderr);
  assert.deepEqual(JSON.parse(checked.stdout), [expected]);
  assert.deepEqual(lspDiagnostic(dir, main), expected);
  await assert.rejects(() => build(viteConfig(dir, main)), error => {
    const e = error as { pluginCode?: string; id?: string; loc?: { file: string; line: number; column: number }; message: string };
    assert.equal(e.pluginCode, expected.code);
    // Rollup conserva id=importador para su contexto de transformación;
    // loc.file y el mensaje explícito son el origen real del diagnóstico.
    assert.equal(e.id, main);
    assert.ok(e.message.includes(expected.filePath!));
    assert.ok(e.message.includes(expected.message));
    if (expected.line !== undefined && expected.column !== undefined) {
      assert.deepEqual(e.loc, { file: expected.filePath, line: expected.line, column: expected.column - 1 });
    }
    return true;
  });
  const out = join(dir, 'never-written');
  assert.equal(cli(dir, 'build', main, '-o', out).status, 1);
  assert.equal(existsSync(out), false);
  assert.equal(cli(dir, 'run', main).status, 1);
}

it('I.2.N: API, CLI, Vite y LSP mantienen el mismo diagnóstico para sintaxis, enlace y configuración', async () => fixture(async dir => {
  const main = join(dir, 'main.csc');
  const dep = join(dir, 'dep', 'dep.csc');
  const config = join(dir, 'craftscript.json');
  file(config, compatible);
  file(main, 'import {n} from "./dep/dep.csc"; export const result=n*2;');
  file(dep, 'export const n=@;');
  await parity(dir, main, 'LEXER_ERROR');
  file(dep, 'export const n=;');
  await parity(dir, main, 'PARSER_ERROR');
  file(dep, 'export const other=1;');
  await parity(dir, main, 'MODULE_LINK_ERROR');
  rmSync(dep);
  await parity(dir, main, 'MODULE_LINK_ERROR');
  file(dep, 'export const n=21;');
  file(join(dirname(dep), 'craftscript.json'), '{"profile":"native"}');
  await parity(dir, main, 'PROFILE_MISMATCH');
  rmSync(join(dirname(dep), 'craftscript.json'));
  file(config, '{');
  await parity(dir, main, 'INVALID_CONFIG');
}));

it('I.2.N: una única identidad física y base relativa coherente en todos los adaptadores', async () => fixture(async dir => {
  const main = join(dir, 'main.csc');
  const dep = join(dir, 'dep.mjs');
  const alias = join(dir, 'alias.mjs');
  file(join(dir, 'craftscript.json'), compatible);
  file(dep, 'export const n=21;');
  symlinkSync(dep, alias, 'file');
  file(main, 'import {n} from "./dep.mjs"; import {n as other} from "./alias.mjs"; export const result=n+other;');
  await parity(dir, main, 'MODULE_LINK_ERROR');
  // Un único alias en el mismo directorio no crea un segundo módulo.
  file(main, 'import {n} from "./alias.mjs"; export const result=n*2;');
  assert.equal(cli(dir, 'check', main, '--diagnostics-json').status, 0);
  assert.equal(lspDiagnostic(dir, main), undefined);
  assert.ok(await build(viteConfig(dir, main)));
  // Enlace de archivo que cambia la base de importación relativa.
  const target = join(dir, 'physical', 'dep.mjs');
  file(target, 'export {n} from "./sibling.mjs";');
  file(join(dir, 'physical', 'sibling.mjs'), 'export const n=99;');
  file(join(dir, 'sibling.mjs'), 'export const n=21;');
  rmSync(alias);
  symlinkSync(target, alias, 'file');
  await parity(dir, main, 'MODULE_LINK_ERROR');
  // Un alias CSC no debe ocultar la configuración física de su fuente.
  file(join(dir, 'physical', 'craftscript.json'), '{"profile":"native"}');
  const nativeSource = join(dir, 'physical', 'native.csc');
  file(nativeSource, 'export const n=21;');
  const cscAlias = join(dir, 'alias.csc');
  symlinkSync(nativeSource, cscAlias, 'file');
  file(main, 'import {n} from "./alias.csc"; export const result=n*2;');
  await parity(dir, main, 'PROFILE_MISMATCH');
}));

it('I.2.N: run conserva identidad y binding vivo al volver desde JS delegado; Vite coincide con Node', async () => fixture(async dir => {
  const example = resolve('examples/auditoria-ecmascript');
  for (const name of ['craftscript.json', 'package.json', 'main.csc', 'estado.mjs', 'puente.js'])
    file(join(dir, name), readFileSync(join(example, name), 'utf8'));
  const entry = join(dir, 'main.csc');
  file(join(dir, 'main.mjs'), readFileSync(entry, 'utf8'));
  const oracle = spawnSync(process.execPath, [join(dir, 'main.mjs')], { cwd: dir, encoding: 'utf8', env: plainEnv });
  assert.equal(oracle.status, 0, oracle.stderr);
  assert.equal(oracle.stdout.trim(), 'Auditoría ECMAScript: 42');
  const run = cli(dir, 'run', entry);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, oracle.stdout);
  assert.deepEqual(JSON.parse(cli(dir, 'check', entry, '--diagnostics-json').stdout), []);
  assert.equal(lspDiagnostic(dir, entry), undefined);
  const built = await build(viteConfig(dir, entry));
  const output = Array.isArray(built) ? built[0] : built;
  assert.ok(output && 'output' in output);
  const chunk = output.output.find(f => f.type === 'chunk');
  assert.ok(chunk?.type === 'chunk');
  const viteFile = join(dir, 'vite.mjs');
  file(viteFile, chunk.code);
  const executed = spawnSync(process.execPath, [viteFile], { cwd: dir, encoding: 'utf8', env: plainEnv });
  assert.equal(executed.status, 0, executed.stderr);
  assert.equal(executed.stdout, oracle.stdout);
  // build sin bundler conserva JS ajeno; no prometer identidad cruzada
  // que solo run (loader) y Vite (bundler) pueden garantizar en este caso.
  const standalone = cli(dir, 'build', entry, '-o', join(dir, 'out'));
  assert.equal(standalone.status, 0, standalone.stderr);
  assert.match(standalone.stderr, /puede crear una segunda instancia/);
}));

it('I.2.N: build sin delegados, run, Vite y Node preservan un grafo cíclico y el import dinámico literal', async () => fixture(async dir => {
  const main = join(dir, 'main.csc');
  const bridge = join(dir, 'bridge.mjs');
  const dep = join(dir, 'dep.csc');
  file(join(dir, 'craftscript.json'), compatible);
  const source = 'import {inc,n} from "./bridge.mjs"; inc(); const dyn=await import("./dep.csc"); export const result=n+dyn.n; console.log(String(result));';
  file(main, source);
  file(bridge, 'export {inc,n} from "./dep.csc"; export const start=20;');
  file(dep, 'import {start} from "./bridge.mjs"; export let n=20; export function inc(){n=start+1;}');
  // Referencia ESM directa de las mismas fuentes (sin reescribir texto de usuario).
  const ref = join(dir, 'reference');
  file(join(ref, 'main.mjs'), source.replace('./dep.csc', './dep.mjs'));
  file(join(ref, 'bridge.mjs'), readFileSync(bridge, 'utf8').replace('./dep.csc', './dep.mjs'));
  file(join(ref, 'dep.mjs'), readFileSync(dep, 'utf8'));
  const execute = (p: string) => spawnSync(process.execPath, [p], { cwd: dir, encoding: 'utf8', env: plainEnv });
  const expected = execute(join(ref, 'main.mjs'));
  assert.equal(expected.status, 0, expected.stderr);
  assert.equal(expected.stdout.trim(), '42');
  const run = cli(dir, 'run', main);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, expected.stdout);
  const out = join(dir, 'out');
  const standalone = cli(dir, 'build', main, '-o', out);
  assert.equal(standalone.status, 0, standalone.stderr);
  assert.doesNotMatch(standalone.stderr, /puede crear una segunda instancia/);
  const compiled = execute(join(out, 'main.mjs'));
  assert.equal(compiled.status, 0, compiled.stderr);
  assert.equal(compiled.stdout, expected.stdout);
  assert.equal(lspDiagnostic(dir, main), undefined);
  const config = viteConfig(dir, main);
  const viteOut = join(dir, 'vite');
  const outputs = await build({ ...config, build: { ...config.build, outDir: viteOut, write: true } });
  const output = Array.isArray(outputs) ? outputs[0] : outputs;
  assert.ok(output && 'output' in output);
  const entryChunk = output.output.find(f => f.type === 'chunk' && f.isEntry);
  assert.ok(entryChunk?.type === 'chunk');
  // Vite emite .mjs sin package.json type:module en la raíz.
  const bundled = execute(join(viteOut, entryChunk.fileName));
  assert.equal(bundled.status, 0, bundled.stderr);
  assert.equal(bundled.stdout, expected.stdout);
}));
