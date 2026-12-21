import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { it } from 'node:test';
import { build, createServer, type InlineConfig, type Plugin } from 'vite';
import { createCompatibleCompiler, toCompilerDiagnostic } from '../src/index.js';
import { craftscriptVite } from '../src/vite.js';

function file(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
async function fixture(action: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'craft-vite-compatible-'));
  try { await action(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const compatibleConfig = '{"profile":"compatible"}';

it('I.2.L: transformar una fuente virtual mantiene los specifiers, el mapa y el grafo sin escribir', () => {
  const main = resolve('virtual', 'main.csc');
  const dep = resolve('virtual', 'con espacio', 'dep.csc');
  const bridge = resolve('virtual', 'bridge.mjs');
  const source = 'import { answer } from "./con espacio/dep.csc"; export const result=answer;';
  const overlays = new Map([
    [main, 'export const incorrect = 1;'],
    [dep, 'export { answer } from "../bridge.mjs";'],
    [bridge, 'import "./main.csc"; export const answer=42;'],
  ]);
  const compiler = createCompatibleCompiler({ host: {
    fileExists: () => false, readFile: path => { throw Error('Lectura inesperada: ' + path); },
  } });
  const result = compiler.transformSource(source, main, overlays);
  assert.equal(result.filePath, main);
  assert.deepEqual(new Set(result.dependencies), new Set([dep, bridge]));
  assert.match(result.code, /from "\.\/con espacio\/dep\.csc"/);
  assert.equal(result.project.modules.size, 3);
  assert.deepEqual(result.map.sourcesContent, [source]);
  assert.deepEqual(result.map.sources, [main]);
  assert.ok(result.map.mappings);
  assert.equal(overlays.get(main), 'export const incorrect = 1;');
  assert.throws(() => compiler.transformSource(source, main, new Map([...overlays, [bridge, 'export const other=1;']])),
    (error: unknown) => {
      const d = toCompilerDiagnostic(error);
      return d.code === 'MODULE_LINK_ERROR' && d.filePath === main;
    });
});

function project(dir: string) {
  const main = join(dir, 'src', 'main.csc');
  const dep = join(dir, 'src', 'con espacio', 'dep.csc');
  const bridge = join(dir, 'src', 'bridge.mjs');
  const config = join(dir, 'craftscript.json');
  const bridgeSource = 'export const value=21;';
  const text = 'import {value} from "./con espacio/dep.csc"; export const result=[value].map(n=>n*2)[0];';
  file(main, text);
  file(dep, 'export {value} from "../bridge.mjs";');
  file(bridge, bridgeSource);
  file(config, compatibleConfig);
  file(join(dir, 'package.json'), '{"type":"module"}');
  file(join(dir, 'index.html'), '<!doctype html><script type="module" src="/src/main.csc"></script>');
  return { main, dep, bridge, config, text, bridgeSource };
}
function buildConfig(dir: string, main: string, plugin: Plugin = craftscriptVite()): InlineConfig {
  return { root: dir, configFile: false, logLevel: 'silent', plugins: [plugin],
    build: { write: false, sourcemap: true, minify: false,
      lib: { entry: main, formats: ['es'], fileName: 'bundle' } } };
}

it('I.2.L: build ESM real con reexports, ciclo, paquete, alias delegado, raw y source maps', async () => fixture(async dir => {
  const { main, dep, bridge } = project(dir);
  const source = 'import {value} from "./con espacio/dep.csc"; import {x} from "@alias"; import {y} from "fixture-esm"; import raw from "./raw.csc?raw"; export const result=value+x+y+raw.length;';
  file(main, source);
  file(bridge, 'import "./main.csc"; export const value=21;');
  file(join(dir, 'src', 'other.js'), 'export const x=10;');
  file(join(dir, 'src', 'raw.csc'), '@raw');
  file(join(dir, 'node_modules', 'fixture-esm', 'package.json'), '{"name":"fixture-esm","type":"module","exports":"./entry.js"}');
  file(join(dir, 'node_modules', 'fixture-esm', 'entry.js'), 'export const y=7;');
  const built = await build({ ...buildConfig(dir, main), resolve: { alias: { '@alias': join(dir, 'src', 'other.js') } } });
  const output = Array.isArray(built) ? built[0] : built;
  assert.ok(output && 'output' in output);
  const chunk = output.output.find(f => f.type === 'chunk');
  assert.ok(chunk?.type === 'chunk' && chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.ok(chunk.map.sourcesContent?.includes(readFileSync(bridge, 'utf8')));
  assert.equal((await import('data:text/javascript,' + encodeURIComponent(chunk.code))).result, 42);
  assert.equal(readFileSync(main, 'utf8'), source);
  assert.equal(readFileSync(dep, 'utf8'), 'export {value} from "../bridge.mjs";');
}));

it('I.2.L: Vite incorpora import dinámico literal CSC no perteneciente al grafo estático', async () => fixture(async dir => {
  const { main } = project(dir);
  file(main, 'export async function result(){const {value}=await import("./lazy.csc"); return value*2;}');
  file(join(dir, 'src', 'lazy.csc'), 'export const value=21;');
  const options = buildConfig(dir, main);
  const built = await build({ ...options, build: { ...options.build, write: true, outDir: join(dir, 'dist') } });
  const output = Array.isArray(built) ? built[0] : built;
  assert.ok(output && 'output' in output);
  const entry = output.output.find(f => f.type === 'chunk' && f.isEntry);
  assert.ok(entry?.type === 'chunk');
  assert.ok(output.output.some(f => f.type === 'chunk' && f.isDynamicEntry));
  const module = await import(pathToFileURL(join(dir, 'dist', entry.fileName)).href);
  assert.equal(await module.result(), 42);
}));

it('I.2.L: errores de enlace, parser y perfil son diagnósticos; configuración explícita gobierna el grafo', async () => fixture(async dir => {
  const { main, dep, bridge, bridgeSource } = project(dir);
  file(bridge, 'export const missing=21;');
  await assert.rejects(() => build(buildConfig(dir, main)), /MODULE_LINK_ERROR.*dep\.csc/s);
  file(bridge, 'export const value=;');
  await assert.rejects(() => build(buildConfig(dir, main)), /PARSER_ERROR.*bridge\.mjs/s);
  file(bridge, bridgeSource);
  file(join(dirname(dep), 'craftscript.json'), '{"profile":"native"}');
  await assert.rejects(() => build(buildConfig(dir, main)), /PROFILE_MISMATCH/);
  file(join(dir, 'alternate.json'), compatibleConfig);
  assert.ok(await build(buildConfig(dir, main, craftscriptVite({ configFile: 'alternate.json' }))));
}));

it('I.2.L: se rechaza un alias Vite que contradice un enlace local ya comprobado', async () => fixture(async dir => {
  const { main } = project(dir);
  const other = join(dir, 'src', 'other.csc');
  file(other, 'export const value=99;');
  await assert.rejects(() => build({ ...buildConfig(dir, main), resolve: {
    alias: [{ find: './con espacio/dep.csc', replacement: other }],
  } }), /MODULE_LINK_ERROR.*destino distinto/s);
}));

it('I.2.L: no se comprueba dos veces con distinta identidad un módulo físico enlazado', async () => fixture(async dir => {
  const { main, bridge } = project(dir);
  const alternate = join(dir, 'src', 'alternate.mjs');
  symlinkSync(bridge, alternate, 'file');
  file(main, 'import {value} from "./bridge.mjs"; import {value as other} from "./alternate.mjs"; export const result=value+other;');
  await assert.rejects(() => build(buildConfig(dir, main)), /MODULE_LINK_ERROR.*mismo archivo físico/s);
}));

it('I.2.L: HTTP real desde raíz simbólica, mapas, raw, url e invalidación al editar, borrar y restaurar dependencias y config', async () => fixture(async dir => {
  const physical = join(realpathSync(dir), 'physical');
  const alias = join(realpathSync(dir), 'alias');
  const { bridge, config, text, bridgeSource } = project(physical);
  symlinkSync(physical, alias, process.platform === 'win32' ? 'junction' : 'dir');
  file(join(physical, 'src', 'raw.csc'), '@raw');
  const server = await createServer({
    root: alias, configFile: false, logLevel: 'silent', plugins: [craftscriptVite()],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 5189, strictPort: false, fs: { allow: ['.'] } },
  });
  try {
    await server.listen();
    const address = server.httpServer!.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port;
    const url = base + '/src/main.csc';
    const request = (url: string) => fetch(url, { signal: AbortSignal.timeout(10000), headers: { Connection: 'close' } });
    const initial = await request(url);
    assert.equal(initial.status, 200);
    assert.match(initial.headers.get('content-type') ?? '', /javascript/);
    const code = await initial.text();
    const map = /sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)/.exec(code)?.[1];
    assert.ok(map);
    assert.ok(JSON.parse(Buffer.from(map, 'base64').toString('utf8')).sourcesContent.includes(text));
    const depImport = /from "([^"]+dep\.csc[^"]*)"/.exec(code)?.[1];
    assert.ok(depImport);
    const depResponse = await request(new URL(depImport, base).href);
    assert.equal(depResponse.status, 200);
    assert.match(await depResponse.text(), /bridge\.mjs/);
    const raw = await request(base + '/src/raw.csc?raw&import');
    assert.equal(raw.status, 200);
    assert.match(await raw.text(), /export default "@raw"/);
    const urlImport = await request(base + '/src/raw.csc?url&import');
    assert.equal(urlImport.status, 200);
    assert.match(await urlImport.text(), /export default "\/src\/raw\.csc"/);
    async function waitForStatus(status: number) {
      const deadline = Date.now() + 10000;
      let observed = 0;
      while (Date.now() < deadline) {
        const response = await request(url);
        observed = response.status;
        const body = await response.text();
        if (observed === status) return body;
        await new Promise(r => setTimeout(r, 100));
      }
      assert.fail(`Esperaba HTTP ${status}, último resultado ${observed}`);
    }
    await new Promise(r => setTimeout(r, 200));
    file(join(alias, 'src', 'bridge.mjs'), 'export const other=21;');
    assert.match(await waitForStatus(500), /MODULE_LINK_ERROR/);
    file(bridge, bridgeSource);
    assert.match(await waitForStatus(200), /export const result/);
    rmSync(bridge);
    assert.match(await waitForStatus(500), /MODULE_LINK_ERROR/);
    file(bridge, bridgeSource);
    assert.match(await waitForStatus(200), /export const result/);
    file(config, '{"profile":"invalido"}');
    assert.match(await waitForStatus(500), /INVALID_PROFILE/);
    file(config, compatibleConfig);
    assert.match(await waitForStatus(200), /export const result/);
  } finally { await server.close(); }
}));

it('I.2.L: el ejemplo HTML compatible calcula 42 y ejecuta el callback', async () => {
  const built = await build({
    root: resolve('examples/vite-compatible'), configFile: false, logLevel: 'silent',
    plugins: [craftscriptVite()], build: { write: false, sourcemap: true, minify: false },
  });
  const result = Array.isArray(built) ? built[0] : built;
  assert.ok(result && 'output' in result);
  const html = result.output.find(f => f.type === 'asset' && f.fileName === 'index.html');
  assert.ok(html?.type === 'asset');
  assert.match(String(html.source), /assets\/[^"]+\.js/);
  const chunk = result.output.find(f => f.type === 'chunk');
  assert.ok(chunk?.type === 'chunk');
  const label = { textContent: '' };
  let click: (() => void) | undefined;
  const button = { addEventListener(event: string, handler: () => void) {
    assert.equal(event, 'click');
    click = handler;
  } };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement() { return { relList: { supports: () => true } }; },
    getElementById(id: string) { return id === 'resultado' ? label : button; },
  } });
  try {
    await import('data:text/javascript,' + encodeURIComponent(chunk.code));
    assert.equal(label.textContent, '42');
    label.textContent = '';
    assert.ok(click);
    click();
    assert.equal(label.textContent, '42');
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

it('I.3.A: Vite transforma CSC con anotaciones y enlaza dependencias sin delegar tipos a esbuild', async () => fixture(async dir => {
  const { main, dep }=project(dir);
  const source='import {value} from "./con espacio/dep.csc"; export const result:number=((n:number):number=>n*2)(value);';
  file(main,source); file(dep,'export const value:number=21;');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output && 'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk' && chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,42);
  file(dep,'export const value: =21;');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*dep\.csc/s);
}));

it('I.3.B: Vite empaqueta objetos/tuplas y elimina alias de un módulo CSC exclusivamente de tipos', async () => fixture(async dir => {
  const { main, dep }=project(dir);
  const source='import "./types.csc"; import {value} from "./con espacio/dep.csc"; type Pair=readonly [number,number]; const pair:Pair=[value,21]; export const result:{n:number}={n:pair[0]+pair[1]};';
  file(main,source);
  file(join(dirname(main),'types.csc'),'export type Only={readonly n:number};');
  file(dep,'type Box={n:number}; const box:Box={n:21}; export const value=box.n;');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output && 'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk' && chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.deepEqual((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,{n:42});
  file(dep,'type Box={n:}; export const value=21;');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*dep\.csc/s);
}));

it('I.3.C: Vite empaqueta callbacks y firmas de método compatibles sin pasar tipos a JS', async () => fixture(async dir => {
  const { main, dep }=project(dir);
  const source='import {value} from "./con espacio/dep.csc"; type API={run(n:number,cb:(n:number)=>number):number}; const api:API={run(n,cb){return cb(n);}}; export const result:number=api.run(value,(n:number):number=>n*2);';
  file(main,source);
  file(dep,'type F=()=>number; const f:F=()=>21; export const value=f();');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output && 'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk' && chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,42);
  file(dep,'type F=()=>; export const value=21;');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*dep\.csc/s);
}));

it('I.3.D: Vite empaqueta clases con interfaces y propaga un error de extensión CSC', async () => fixture(async dir => {
  const { main, dep }=project(dir);
  const source='import {value} from "./con espacio/dep.csc"; interface A { n:number } interface B extends A { result():number } class C implements B { n=value; result():number{return this.n*2;} } export const result=new C().result();';
  file(main,source);
  file(dep,'export interface Only { n:number } export const value=21;');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output && 'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk' && chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,42);
  file(dep,'export interface Only extends {} export const value=21;');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*dep\.csc/s);
}));

it('I.3.E: Vite empaqueta llamadas, clases y flechas genéricas CSC e invalida tipos mal formados', async () => fixture(async dir => {
  const { main, dep }=project(dir);
  const source='import {value} from "./con espacio/dep.csc"; interface Box<T>{value:T} class Holder<T> implements Box<T>{value:T;constructor(v:T){this.value=v;}} const f=<T>(v:T):T=>v; export const result=new Holder<number>(f<number>(value)).value;';
  file(main,source);
  file(dep,'type Id<T>=T; export const value:Id<number>=42;');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output && 'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk' && chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,42);
  file(dep,'type Id<T extends>=T; export const value=42;');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*dep\.csc/s);
}));

it('I.3.F: Vite empaqueta tipos condicionales y mapeados sin resolver import() de tipos', async () => fixture(async dir => {
  const { main, dep }=project(dir);
  const source='import {value} from "./con espacio/dep.csc"; type A=import("./missing.csc").Only; type M<T>={ [K in keyof T]:T[K] }; type R<T>=T extends {n:infer U}?U:never; const data:M<{n:number}>={n:value}; export const result:R<typeof data>=data.n*2;';
  file(main,source);
  file(dep,'type Keys<T>=keyof T; export const value=21;');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output && 'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk' && chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,42);
  file(dep,'type Keys<T>=T extends string?; export const value=21;');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*dep\.csc/s);
}));

it('I.3.G: Vite empaqueta predicados y aserciones sin cargar imports exclusivos de tipos', async () => fixture(async dir => {
  const { main, dep }=project(dir);
  const source='import {value,isNumber} from "./con espacio/dep.csc"; const raw=value() as import("./missing.csc").Only; export const result=(isNumber(raw)?<number>raw!:0) satisfies number;';
  file(main,source);
  file(dep,'export function value():unknown{return 42;} export function isNumber(v:unknown):v is number{return typeof v==="number";}');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output && 'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk' && chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,42);
  file(dep,'export function value():unknown{return 42;} export function isNumber(v:unknown):v is {}');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*dep\.csc/s);
}));

it('I.3.H: Vite omite tipos de cláusula y conserva dependencias inline solo de tipos', async () => fixture(async dir => {
  const { main, dep }=project(dir);
  const source='import type {Missing} from "./missing.csc"; import {type Only,value} from "./con espacio/dep.csc"; export type * from "./missing2.csc"; export {type Only}; export const result=value*2;';
  file(main,source);
  file(dep,'export type Only=number; export const value=21;');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output && 'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk' && chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,42);
  file(main,'import {type Missing} from "./missing.csc"; export const result=42;');
  await assert.rejects(()=>build(buildConfig(dir,main)),/MODULE_LINK_ERROR.*missing\.csc/s);
}));

it('I.3.I: Vite empaqueta clases abstractas sin emitir sus firmas ni declaraciones ambientales', async () => fixture(async dir => {
  const { main, dep }=project(dir);
  const source='import {Base} from "./con espacio/dep.csc"; class C extends Base { override result():number{return this.n*2;} } export const result=new C().result();';
  file(main,source);
  file(dep,'export abstract class Base { protected readonly n=21; abstract result():number; } export declare const invisible:number;');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output && 'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk' && chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,42);
  file(dep,'export abstract class Base { abstract result():; }');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*dep\.csc/s);
}));

it('I.3.J: Vite empaqueta sobrecargas y propiedades de constructor derivado', async () => fixture(async dir => {
  const { main, dep }=project(dir);
  const source='import {Base,twice} from "./con espacio/dep.csc"; class C extends Base{constructor(x:number);constructor(public value:number){super();}} export const result=twice(new C(21).value);';
  file(main,source);
  file(dep,'export class Base{} export function twice(x:number):number; export function twice(x:any){return x*2;}');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output && 'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk' && chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,42);
  file(main,'import {Base} from "./con espacio/dep.csc"; class C extends Base{constructor(public x:number){}}');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*main\.csc/s);
}));

it('I.3.K: Vite empaqueta enum ESM fusionado con valores y mapas originales', async () => fixture(async dir => {
  const {main,dep}=project(dir);
  const source='import {Status} from "./con espacio/dep.csc"; export const result=Status.Done; export const reverse=Status[42];';
  file(main,source);
  file(dep,'export enum Status{Start=21} export enum Status{Done=Start*2}');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output&&'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk'&&chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  const result=await import('data:text/javascript,'+encodeURIComponent(chunk.code));
  assert.equal(result.result,42);assert.equal(result.reverse,'Done');
  file(dep,'export enum Status{Start="x",Done}');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*dep\.csc/s);
}));

it('I.3.L: Vite empaqueta namespaces fusionados y omite módulos ambientales', async () => fixture(async dir => {
  const {main,dep}=project(dir);
  const source='import {N} from "./con espacio/dep.csc"; export const result=N.inc(); export const value=N.value;';
  file(main,source);
  file(dep,'declare module "vendor"{import type {X} from "./missing.csc";export const value:X;} export namespace N{export let value=41;} export namespace N{export function inc(){return ++value;}}');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output&&'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk'&&chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  const result=await import('data:text/javascript,'+encodeURIComponent(chunk.code));
  assert.equal(result.result,42);assert.equal(result.value,42);
  file(dep,'export namespace N{export const {value}={value:42};}');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*dep\.csc/s);
}));

it('I.3.M: Vite empaqueta alias interno sin introducir dependencias require', async () => fixture(async dir => {
  const {main,dep}=project(dir);
  const source='import {Alias} from "./con espacio/dep.csc"; export const result=Alias.value;';
  file(main,source);
  file(dep,'namespace N{export const value=42;} export import Alias=N; import type Model=require("missing"); declare module "vendor"{function f():void;export = f;}');
  const built=await build(buildConfig(dir,main));
  const output=Array.isArray(built)?built[0]:built;
  assert.ok(output&&'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk'&&chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  const result=await import('data:text/javascript,'+encodeURIComponent(chunk.code));
  assert.equal(result.result,42);
  file(dep,'export import Alias=require("pkg");');
  await assert.rejects(()=>build(buildConfig(dir,main)),/PARSER_ERROR.*CommonJS/s);
}));

it('I.4.A: la transformación Vite conserva la canalización ESM sin activar el binder',async()=>fixture(async dir=>{
  const {main,dep}=project(dir);
  const source='import {value} from "./con espacio/dep.csc"; type A=number;type A=string;export const result=value*2;';
  file(main,source);file(dep,'export const value=21;');
  const built=await build(buildConfig(dir,main)),output=Array.isArray(built)?built[0]:built;
  assert.ok(output&&'output' in output);
  const chunk=output.output.find(f=>f.type==='chunk');
  assert.ok(chunk?.type==='chunk'&&chunk.map);
  assert.ok(chunk.map.sourcesContent?.includes(source));
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,42);
}));

it('I.4.I: Vite mantiene el checker optativo aislado incluso ante tipos incompatibles',async()=>fixture(async dir=>{
  const main=join(dir,'main.csc'),source='export const result:number="42";';
  file(join(dir,'craftscript.json'),compatibleConfig);file(main,source);
  assert.deepEqual(createCompatibleCompiler().checkTypesProject(main).diagnostics.map(d=>d.code),['COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
  const built=await build(buildConfig(dir,main)),output=Array.isArray(built)?built[0]:built;
  assert.ok('output' in output);
  const chunk=output.output.find(v=>v.type==='chunk');assert.ok(chunk&&chunk.type==='chunk');
  assert.equal((await import('data:text/javascript,'+encodeURIComponent(chunk.code))).result,'42');
  assert.ok(chunk.map?.sourcesContent?.includes(source));
}));
