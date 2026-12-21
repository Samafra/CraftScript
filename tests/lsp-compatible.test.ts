import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { it } from 'node:test';
import { createCompatibleCompiler, toCompilerDiagnostic, type CompilerDiagnostic } from '../src/index.js';
import { createCompatibleProjectHost } from '../src/compiler/compatible-host.js';
import { compatibleDiagnosticRange, type EditorRange } from '../src/lsp-compatible.js';

const uri = (path: string) => pathToFileURL(path).href;
const compatible = '{"profile":"compatible"}';
const native = '{"profile":"native"}';
function file(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
interface Diagnostic {
  code: string;
  source: string;
  message: string;
  data: CompilerDiagnostic;
  range: EditorRange;
  relatedInformation?: Array<{ location: { uri: string; range: EditorRange }; message: string }>;
}
interface Rpc {
  id?: number;
  method?: string;
  result?: unknown;
  error?: { code: number; data: CompilerDiagnostic; message: string };
  params?: { uri: string; diagnostics: Diagnostic[] };
}

async function fixture(action: (dir: string, client: ReturnType<typeof rpcClient>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'craft-lsp-compatible-'));
  const client = rpcClient(dir);
  try { await action(dir, client); }
  finally { client.close(); rmSync(dir, { recursive: true, force: true }); }
}
function rpcClient(dir: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', resolve('src/lsp.ts')], { stdio: ['pipe', 'pipe', 'pipe'] });
  const messages: Rpc[] = [];
  let buffer: Buffer = Buffer.alloc(0);
  let stderr = '';
  let nextId = 1;
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  child.stdout.on('data', chunk => {
    buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
    while (true) {
      const header = buffer.indexOf('\r\n\r\n');
      if (header < 0) break;
      const length = Number(/Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, header).toString())?.[1]);
      if (buffer.length < header + 4 + length) break;
      messages.push(JSON.parse(buffer.subarray(header + 4, header + 4 + length).toString()));
      buffer = buffer.subarray(header + 4 + length);
    }
  });
  const send = (method: string, params: object = {}, id?: number) => {
    const json = JSON.stringify({ jsonrpc: '2.0', method, params, ...(id === undefined ? {} : { id }) });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
  };
  send('initialize', { rootUri: uri(dir) });
  async function request(method: string, params: object = {}) {
    const id = nextId++;
    send(method, params, id);
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const response = messages.find(message => message.id === id);
      if (response) return response;
      if (child.exitCode !== null) assert.fail('LSP terminó: ' + stderr);
      await new Promise(r => setTimeout(r, 10));
    }
    assert.fail('Timeout LSP: ' + method + ': ' + stderr);
  }
  async function batch(action: () => void) {
    const start = messages.length;
    action();
    // Barrera JSON-RPC: el servidor procesa mensajes secuencialmente.
    assert.equal((await request('craftscript/testBarrier')).error?.code, -32601);
    return messages.slice(start).filter(m => m.method === 'textDocument/publishDiagnostics');
  }
  return {
    request, batch, close: () => child.kill(),
    open(path: string, text: string) {
      send('textDocument/didOpen', { textDocument: { uri: uri(path), text, version: 1 } });
    },
    change(path: string, text: string) {
      send('textDocument/didChange', { textDocument: { uri: uri(path), version: 2 }, contentChanges: [{ text }] });
    },
    save(path: string, text: string) { send('textDocument/didSave', { textDocument: { uri: uri(path) }, text }); },
    closeDoc(path: string) { send('textDocument/didClose', { textDocument: { uri: uri(path) } }); },
    watch(path: string, type: number) { send('workspace/didChangeWatchedFiles', { changes: [{ uri: uri(path), type }] }); },
  };
}
function diagnostics(messages: Rpc[], path: string): Diagnostic[] {
  const matching = messages.filter(message => message.params?.uri === uri(path));
  assert.ok(matching.length, 'Sin publicación para ' + path);
  return matching.at(-1)!.params!.diagnostics;
}
function diagnosticOf(run: () => unknown): CompilerDiagnostic {
  try { run(); } catch (error) { return toCompilerDiagnostic(error); }
  assert.fail('Se esperaba diagnóstico');
}

it('I.2.M: la política de perfiles alcanza fuentes en memoria y la selección explícita prevalece', () => {
  const root = resolve('virtual-i2m');
  const main = join(root, 'main.csc');
  const dep = join(root, 'nested', 'dep.csc');
  const config = join(root, 'craftscript.json');
  const nestedConfig = join(dirname(dep), 'craftscript.json');
  const storage = new Map([[config, compatible], [nestedConfig, native]]);
  const host = { fileExists: (path: string) => storage.has(path), readFile: (path: string) => storage.get(path)! };
  const overlays = new Map([[main, 'import {n} from "./nested/dep.csc"; export const result=n*2;'],
    [dep, 'export const n=21;']]);
  const compiler = createCompatibleCompiler({ host: createCompatibleProjectHost(main, { host }) });
  assert.equal(diagnosticOf(() => compiler.checkProject(main, overlays)).code, 'PROFILE_MISMATCH');
  const explicit = createCompatibleCompiler({ host: createCompatibleProjectHost(main, { host, configFile: config }) });
  assert.equal(explicit.checkProject(main, overlays).modules.size, 2);
  storage.set(nestedConfig, compatible);
  assert.equal(compiler.checkProject(main, overlays).modules.size, 2);
});

it('I.2.M: rangos UTF-16 de editor distinguen CRLF, CR, LS/PS, caracteres astrales y EOF', () => {
  assert.deepEqual(compatibleDiagnosticRange('const 𐐀=1;\r\nconst x=;',2, 9), {
    start: { line: 1, character: 8 }, end: { line: 1, character: 9 },
  });
  assert.deepEqual(compatibleDiagnosticRange('a\r𐐀x', 2, 1), {
    start: { line: 1, character: 0 }, end: { line: 1, character: 3 },
  });
  assert.deepEqual(compatibleDiagnosticRange('x\u2028y\u2029𐐀', 3, 1), {
    start: { line: 0, character: 4 }, end: { line: 0, character: 6 },
  });
  assert.deepEqual(compatibleDiagnosticRange('x\n', 2, 1), {
    start: { line: 1, character: 0 }, end: { line: 1, character: 0 },
  });
  assert.deepEqual(compatibleDiagnosticRange('𐐀', 1, 2), {
    start: { line: 0, character: 0 }, end: { line: 0, character: 2 },
  });
});

it('I.2.M: LSP usa el parser compatible, no ejecuta ni inventa tipos, y preserva los diagnósticos del compilador', async () => fixture(async (dir, c) => {
  const main = join(dir, 'main.csc');
  file(join(dir, 'craftscript.json'), compatible);
  const good = 'import { external } from "not-installed";\nexport const f=({x=21}={})=>x*2;\nthrow new Error("no ejecutar");';
  file(main, good);
  assert.deepEqual(diagnostics(await c.batch(() => c.open(main, good)), main), []);
  const compiler = createCompatibleCompiler();
  for (const [source, code] of [
    ['const a=;', 'PARSER_ERROR'],
    ['const a=1; const a=2;', 'PARSER_ERROR'],
    ['const a=@;', 'LEXER_ERROR'],
    ['fn f():number{return 42;}', 'PARSER_ERROR'],
  ]) {
    const expected = diagnosticOf(() => compiler.checkProject(main, new Map([[main, source]])));
    const [diagnostic] = diagnostics(await c.batch(() => c.change(main, source)), main);
    assert.equal(diagnostic.code, code);
    assert.deepEqual(diagnostic.data, expected);
    assert.equal(diagnostic.range.start.line, expected.line! - 1);
    assert.equal(diagnostic.range.start.character, expected.column! - 1);
  }
  const pos = { textDocument: { uri: uri(main) }, position: { line: 0, character: 6 } };
  assert.deepEqual((await c.request('textDocument/completion', pos)).result, []);
  assert.equal((await c.request('textDocument/hover', pos)).result, null);
  assert.equal((await c.request('textDocument/definition', pos)).result, null);
  assert.deepEqual((await c.request('textDocument/formatting', { ...pos, text: good })).result, []);
  assert.equal((await c.request('textDocument/prepareRename', pos)).error?.data.code, 'PROFILE_NOT_IMPLEMENTED');
  assert.equal((await c.request('textDocument/rename', { ...pos, newName: 'other' })).error?.data.code, 'PROFILE_NOT_IMPLEMENTED');
  assert.deepEqual(diagnostics(await c.batch(() => c.change(main, good)), main), []);
  assert.equal(readFileSync(main, 'utf8'), good);
}));

it('I.2.M: buffers CSC nuevos y modificados revalidan importadores; al cerrar se restaura el disco', async () => fixture(async (dir, c) => {
  const main = join(dir, 'main.csc');
  const dep = join(dir, 'con espacio', 'dep.csc');
  file(join(dir, 'craftscript.json'), compatible);
  const source = 'import {n} from "./con espacio/dep.csc"; export const result=n*2;';
  const good = 'export const n=21;';
  const bad = 'export const other=21;';
  assert.equal(diagnostics(await c.batch(() => c.open(main, source)), main)[0].code, 'MODULE_LINK_ERROR');
  const opened = await c.batch(() => c.open(dep, good));
  assert.deepEqual(diagnostics(opened, dep), []);
  assert.deepEqual(diagnostics(opened, main), []);
  const changed = await c.batch(() => c.change(dep, bad));
  assert.deepEqual(diagnostics(changed, dep), []);
  assert.match(diagnostics(changed, main)[0].message, /Exportación inexistente/);
  file(dep, good);
  const saved = await c.batch(() => c.save(dep, good));
  assert.deepEqual(diagnostics(saved, main), []);
  await c.batch(() => c.change(dep, bad));
  const closed = await c.batch(() => c.closeDoc(dep));
  assert.deepEqual(diagnostics(closed, dep), []);
  assert.deepEqual(diagnostics(closed, main), []);
  assert.equal(readFileSync(dep, 'utf8'), good);
}));

it('I.2.M: MJS transitivos cerrados — error localizado, alta/baja y recuperación sin revalidar archivos ajenos', async () => fixture(async (dir, c) => {
  const main = join(dir, 'main.csc');
  const dep = join(dir, 'dep.csc');
  const bridge = join(dir, 'bridge.mjs');
  file(join(dir, 'craftscript.json'), compatible);
  const text = 'import {n} from "./dep.csc"; export const result=n*2;';
  file(dep, 'export {n} from "./bridge.mjs";');
  file(bridge, 'export const n=21;');
  assert.deepEqual(diagnostics(await c.batch(() => c.open(main, text)), main), []);
  assert.deepEqual(await c.batch(() => c.watch(join(dir, 'unrelated.mjs'), 2)), []);
  const invalid = 'const 𐐀=1;\u2028export const n=;';
  file(bridge, invalid);
  const [diagnostic] = diagnostics(await c.batch(() => c.watch(bridge, 2)), main);
  assert.equal(diagnostic.code, 'PARSER_ERROR');
  assert.deepEqual(diagnostic.range.start, { line: 0, character: 0 });
  assert.equal(diagnostic.data.filePath, bridge);
  assert.equal(diagnostic.data.line, 2);
  assert.equal(diagnostic.relatedInformation?.[0].location.uri, uri(bridge));
  assert.deepEqual(diagnostic.relatedInformation?.[0].location.range.start, { line: 0, character: invalid.lastIndexOf(';') });
  rmSync(bridge);
  assert.equal(diagnostics(await c.batch(() => c.watch(bridge, 3)), main)[0].code, 'MODULE_LINK_ERROR');
  file(bridge, 'export const n=21;');
  assert.deepEqual(diagnostics(await c.batch(() => c.watch(bridge, 1)), main), []);
}));

it('I.2.M: MJS abierto aporta overlays sin recibir diagnósticos propios, incluso al guardar antes del debounce', async () => fixture(async (dir, c) => {
  const main = join(dir, 'main.csc');
  const dep = join(dir, 'dep.mjs');
  file(join(dir, 'craftscript.json'), compatible);
  file(dep, 'export const n=21;');
  const text = 'import {n} from "./dep.mjs"; export const result=n*2;';
  assert.deepEqual(diagnostics(await c.batch(() => c.open(main, text)), main), []);
  const opened = await c.batch(() => c.open(dep, 'export const other=21;'));
  assert.equal(opened.length, 1);
  assert.equal(diagnostics(opened, main)[0].code, 'MODULE_LINK_ERROR');
  const saved = await c.batch(() => c.save(dep, 'export const n=21;'));
  assert.equal(saved.length, 1);
  assert.deepEqual(diagnostics(saved, main), []);
  const pos = { textDocument: { uri: uri(dep) }, position: { line: 0, character: 13 } };
  assert.deepEqual((await c.request('textDocument/completion', pos)).result, []);
  assert.equal((await c.request('textDocument/hover', pos)).result, null);
  assert.equal((await c.request('textDocument/definition', pos)).result, null);
  assert.deepEqual((await c.request('textDocument/formatting', pos)).result, []);
  assert.equal((await c.request('textDocument/prepareRename', pos)).result, null);
  assert.equal((await c.request('textDocument/rename', { ...pos, newName: 'other' })).result, null);
  await c.batch(() => c.change(dep, 'export const n=;'));
  const closed = await c.batch(() => c.closeDoc(dep));
  assert.equal(closed.length, 1);
  assert.deepEqual(diagnostics(closed, main), []);
}));

it('I.2.M: cambio de perfil, configuración anidada y JSON sin guardar respetan la política del grafo', async () => fixture(async (dir, c) => {
  const main = join(dir, 'main.csc');
  const dep = join(dir, 'nested', 'dep.csc');
  const config = join(dir, 'craftscript.json');
  const childConfig = join(dirname(dep), 'craftscript.json');
  file(config, compatible);
  const text = 'import {n} from "./nested/dep.csc"; export const result=n*2;';
  const depText = 'export const n=21;';
  await c.batch(() => c.open(dep, depText));
  assert.deepEqual(diagnostics(await c.batch(() => c.open(main, text)), main), []);
  file(childConfig, native);
  assert.equal(diagnostics(await c.batch(() => c.watch(childConfig, 1)), main)[0].code, 'PROFILE_MISMATCH');
  assert.deepEqual(await c.batch(() => c.open(childConfig, compatible)), []);
  file(childConfig, '{');
  assert.equal(diagnostics(await c.batch(() => c.watch(childConfig, 2)), main)[0].code, 'INVALID_CONFIG');
  rmSync(childConfig);
  assert.deepEqual(diagnostics(await c.batch(() => c.watch(childConfig, 3)), main), []);
  file(config, native);
  // El mismo documento vuelve a recibir diagnósticos reales del checker
  // nativo; I.3.A interpreta la anotación pero no comprueba el tipo.
  const nativeText = 'const n:number="bad";';
  const nativeMessages = await c.batch(() => { c.watch(config, 2); c.change(main, nativeText); });
  assert.equal(diagnostics(nativeMessages, main)[0].code, 'TYPE_CHECKER_ERROR');
  file(config, compatible);
  assert.deepEqual(diagnostics(await c.batch(() => c.watch(config, 2)), main), []);
  assert.deepEqual(diagnostics(await c.batch(() => c.change(main, text)), main), []);
  await c.batch(() => c.closeDoc(main));
  assert.deepEqual(await c.batch(() => c.change(dep, 'export const other=1;')).then(m => m.filter(x => x.params?.uri === uri(main))), []);
}));

it('I.3.A: LSP valida anotaciones CSC en buffers y recupera errores de tipo sintácticos', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {f} from "./dep.csc"; const n:number=f(21);';
  const valid='export const f=(n:number):number=>n*2;';
  file(main,source); file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const bad='export const f=(n:):number=>n*2;';
  const messages=await c.batch(()=>c.change(dep,bad));
  assert.equal(diagnostics(messages,dep)[0].code,'PARSER_ERROR');
  assert.equal(diagnostics(messages,main)[0].code,'PARSER_ERROR');
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
}));

it('I.3.B: LSP valida alias estructurales de buffers CSC y no publica tipos como valores exportados', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {f} from "./dep.csc"; type Pair=[number,number]; const row:Pair=[40,2]; const n:number=f(row);';
  const valid='export type Row=readonly [number,number]; export const f=([x,y]:Row):number=>x+y;';
  file(main,source); file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const invalid='export type Row={ x: }; export const f=()=>0;';
  const messages=await c.batch(()=>c.change(dep,invalid));
  assert.equal(diagnostics(messages,dep)[0].code,'PARSER_ERROR');
  assert.equal(diagnostics(messages,main)[0].code,'PARSER_ERROR');
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
  const badImport=await c.batch(()=>c.change(main,'import {Row} from "./dep.csc"; console.log(Row);'));
  assert.equal(diagnostics(badImport,main)[0].code,'MODULE_LINK_ERROR');
  assert.deepEqual(diagnostics(await c.batch(()=>c.change(main,source)),main),[]);
}));

it('I.3.C: LSP valida firmas de callback no guardadas, propaga diagnóstico y se recupera', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {apply} from "./dep.csc"; type F=(n:number)=>number; const f:F=n=>n*2; const result:number=apply(21,f);';
  const valid='export type F=(n:number)=>number; export function apply(n:number,cb:F):number{return cb(n);}';
  file(main,source); file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const invalid='export type F=(n:number)=>; export const apply=()=>0;';
  const messages=await c.batch(()=>c.change(dep,invalid));
  assert.equal(diagnostics(messages,dep)[0].code,'PARSER_ERROR');
  assert.equal(diagnostics(messages,main)[0].code,'PARSER_ERROR');
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
  const semanticOnly='import {apply} from "./dep.csc"; type F=(n:number)=>number; const f:F="texto";';
  assert.deepEqual(diagnostics(await c.batch(()=>c.change(main,semanticOnly)),main),[]);
}));

it('I.3.D: el LSP valida interfaces de buffers, propaga errores y distingue exportaciones de valor', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {value} from "./dep.csc"; interface Base { n:number } interface A extends Base {} class B implements A { n=value; } const b:A=new B();';
  const valid='export interface Only { n:number } export const value=42;';
  file(main,source); file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const invalid='export interface Only extends {} export const value=42;';
  const messages=await c.batch(()=>c.change(dep,invalid));
  assert.equal(diagnostics(messages,dep)[0].code,'PARSER_ERROR');
  assert.equal(diagnostics(messages,main)[0].code,'PARSER_ERROR');
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
  const badImport=await c.batch(()=>c.change(main,'import {Only} from "./dep.csc"; console.log(Only);'));
  assert.equal(diagnostics(badImport,main)[0].code,'MODULE_LINK_ERROR');
  assert.deepEqual(diagnostics(await c.batch(()=>c.change(main,source)),main),[]);
}));

it('I.3.E: LSP valida genéricos en buffers, propaga diagnóstico y se recupera', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {id} from "./dep.csc"; interface Box<T>{value:T} const b:Box<number>={value:id<number>(42)};';
  const valid='export function id<T>(v:T):T{return v;}';
  file(main,source); file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const invalid='export function id<T extends>(v:T):T{return v;}';
  const messages=await c.batch(()=>c.change(dep,invalid));
  assert.equal(diagnostics(messages,dep)[0].code,'PARSER_ERROR');
  assert.equal(diagnostics(messages,main)[0].code,'PARSER_ERROR');
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.change(main,'interface A<T extends number>{value:T} const a:A<string>={value:"x"};')),main),[]);
}));

it('I.3.F: LSP valida tipos avanzados en buffers y se recupera sin enlazar referencias solo de tipo', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {value} from "./dep.csc"; type A=import("./missing.csc").Only; type M<T>={ [K in keyof T]:T[K] }; const data:M<{n:number}>={n:value};';
  const valid='type R<T>=T extends {n:infer U}?U:never; export const value:R<{n:number}>=42;';
  file(main,source); file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const invalid='type R<T>=T extends {n:infer U}?; export const value=42;';
  const messages=await c.batch(()=>c.change(dep,invalid));
  assert.equal(diagnostics(messages,dep)[0].code,'PARSER_ERROR');
  assert.equal(diagnostics(messages,main)[0].code,'PARSER_ERROR');
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
}));

it('I.3.G: LSP valida aserciones y predicados en buffers y recupera el grafo', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {ensure} from "./dep.csc"; const v:unknown=42; ensure(v); const r=(<number>v!) satisfies number;';
  const valid='export function ensure(v:unknown):asserts v is number{if(typeof v!=="number")throw Error("number");}';
  file(main,source); file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const invalid='export function ensure(v:unknown):asserts v is ;';
  const messages=await c.batch(()=>c.change(dep,invalid));
  assert.equal(diagnostics(messages,dep)[0].code,'PARSER_ERROR');
  assert.equal(diagnostics(messages,main)[0].code,'PARSER_ERROR');
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.change(main,'const v="x" as number;')),main),[]);
}));

it('I.3.H: LSP ignora dependencias de cláusulas de tipo, valida grafo mixto y se recupera', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import type {T} from "./missing.csc"; import {type Only,value} from "./dep.csc"; export type {T}; const r:T=value;';
  const valid='export type Only=number; export const value=42;';
  file(main,source); file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const invalid='export type Only=number; export const other=42;';
  const messages=await c.batch(()=>c.change(dep,invalid));
  assert.equal(diagnostics(messages,main)[0].code,'MODULE_LINK_ERROR');
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,main),[]);
  const bad=await c.batch(()=>c.change(main,'import {type T} from "./missing.csc";'));
  assert.equal(diagnostics(bad,main)[0].code,'MODULE_LINK_ERROR');
  assert.deepEqual(diagnostics(await c.batch(()=>c.change(main,source)),main),[]);
}));

it('I.3.I: LSP valida firmas abstractas en buffers y recupera el grafo', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {Base} from "./dep.csc"; class C extends Base { override result():number{return this.n*2;} }';
  const valid='export abstract class Base { protected readonly n=21; abstract result():number; } export declare const invisible:number;';
  file(main,source); file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const messages=await c.batch(()=>c.change(dep,'export abstract class Base { abstract result():; }'));
  assert.equal(diagnostics(messages,dep)[0].code,'PARSER_ERROR');
  assert.equal(diagnostics(messages,main)[0].code,'PARSER_ERROR');
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
}));

it('I.3.J: LSP diagnostica sobrecargas sin implementación y recupera consumidores', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {C,f} from "./dep.csc"; const result=f(new C(42).value);';
  const valid='export function f(x:number):number; export function f(x:any){return x;} export class C{constructor(x:number);constructor(public value:number){}}';
  file(main,source); file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const messages=await c.batch(()=>c.change(dep,'export function f(x:number):number; export class C{}'));
  assert.equal(diagnostics(messages,dep)[0].code,'PARSER_ERROR');
  assert.equal(diagnostics(messages,main)[0].code,'PARSER_ERROR');
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
}));

it('I.3.K: LSP valida enum fusionado en buffers y recupera consumidores', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {Status} from "./dep.csc"; const result=Status.Done;';
  const valid='export enum Status{Start=21} export enum Status{Done=Start*2}';
  file(main,source);file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const messages=await c.batch(()=>c.change(dep,'export enum Status{Start="x",Done}'));
  assert.equal(diagnostics(messages,dep)[0].code,'PARSER_ERROR');
  assert.equal(diagnostics(messages,main)[0].code,'PARSER_ERROR');
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
}));

it('I.3.L: LSP diferencia namespace de valor/tipo y recupera consumidores', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {N} from "./dep.csc"; const result=N.value;';
  const valid='export namespace N{export const value=42;} export namespace N{export type T=number;}';
  file(main,source);file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const messages=await c.batch(()=>c.change(dep,'export namespace N{export type T=number;}'));
  assert.ok(diagnostics(messages,main).length>0);
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
}));

it('I.3.M: LSP diagnostica alias no demostrable y recupera consumidores', async () => fixture(async (dir,c) => {
  const main=join(dir,'main.csc'), dep=join(dir,'dep.csc');
  file(join(dir,'craftscript.json'),compatible);
  const source='import {Alias} from "./dep.csc"; const result=Alias.value;';
  const valid='namespace N{export const value=42;} export import Alias=N;';
  file(main,source);file(dep,valid);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(dep,valid)),dep),[]);
  const messages=await c.batch(()=>c.change(dep,'namespace N{export type T=number;} export import Alias=N;'));
  assert.equal(diagnostics(messages,dep)[0].code,'PARSER_ERROR');
  assert.ok(diagnostics(messages,main).length>0);
  const recovered=await c.batch(()=>c.change(dep,valid));
  assert.deepEqual(diagnostics(recovered,dep),[]);
  assert.deepEqual(diagnostics(recovered,main),[]);
}));

it('I.4.A: el binder opt-in no modifica la validación histórica del LSP',async()=>fixture(async(dir,c)=>{
  const main=join(dir,'main.csc');
  file(join(dir,'craftscript.json'),compatible);
  const text='type A=number;type A=string;export const value=42;';
  file(main,text);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,text)),main),[]);
  const messages=await c.batch(()=>c.change(main,'const value=;'));
  assert.equal(diagnostics(messages,main)[0].code,'PARSER_ERROR');
  assert.deepEqual(diagnostics(await c.batch(()=>c.change(main,text)),main),[]);
}));

it('I.4.I: LSP compatible conserva diagnósticos históricos, no activa checker optativo',async()=>fixture(async(dir,c)=>{
  const main=join(dir,'main.csc'),source='const n:number="bad";';
  file(join(dir,'craftscript.json'),compatible);file(main,source);
  assert.deepEqual(createCompatibleCompiler().checkTypesProject(main).diagnostics.map(d=>d.code),['COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
  assert.deepEqual(diagnostics(await c.batch(()=>c.open(main,source)),main),[]);
  assert.equal(diagnostics(await c.batch(()=>c.change(main,'const n: = 42;')),main)[0].code,'PARSER_ERROR');
  assert.deepEqual(diagnostics(await c.batch(()=>c.change(main,source)),main),[]);
}));
