import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { it } from 'node:test';
import {
  createCompiler, compileProject, CompilerProfileError, CraftError,
  type CompilerHost, type CompilerProfile,
} from '../src/index.js';

const base = resolve('virtual-project');
const main = join(base, 'main.csc');
const dep = join(base, 'dep.csc');

// No usa disco: incluso las rutas de fuentes nunca existen físicamente.
function virtualHost(entries: [string, string][] = []) {
  const sources = new Map(entries);
  const reads: string[] = [];
  const exists: string[] = [];
  const host: CompilerHost = {
    fileExists(path) {
      exists.push(path);
      return sources.has(path);
    },
    readFile(path) {
      reads.push(path);
      if (!sources.has(path)) throw Error('Lectura inesperada: ' + path);
      return sources.get(path)!;
    },
  };
  return { host, sources, reads, exists };
}

it('I.1.A: el perfil nativo explícito conserva el resultado del punto de entrada histórico', () => {
  const path = resolve('examples/hola.csc');
  const compiler = createCompiler();
  assert.equal(compiler.profile, 'native');
  assert.equal(Reflect.set(compiler, 'profile', 'compatible'), false);
  assert.equal(compiler.profile, 'native');
  assert.deepEqual(createCompiler({ profile: 'native' }).compileProject(path), compileProject(path));
});

it('I.1.A: un perfil no implementado o desconocido falla antes de acceder al host', () => {
  const { host, reads, exists } = virtualHost();
  for (const [profile, code] of [
    ['compatible', 'PROFILE_NOT_IMPLEMENTED'],
    ['otro', 'INVALID_PROFILE'],
    [null, 'INVALID_PROFILE'],
  ] as const) {
    assert.throws(() => createCompiler({ profile: profile as CompilerProfile, host }),
      (error: unknown) => error instanceof CompilerProfileError && error.code === code);
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(exists, []);
});

it('I.1.A: el parser independiente no consulta el host ni verifica tipos', () => {
  const { host, reads, exists } = virtualHost();
  const compiler = createCompiler({ host });
  const source = 'const value: number = "bad";';
  const parsed = compiler.parseSource(source, main);
  assert.equal(parsed.ast.kind, 'Program');
  assert.equal(parsed.ast.body.length, 1);
  assert.throws(() => compiler.compileSource(source, main),
    (error: unknown) => error instanceof CraftError && error.phase === 'TypeChecker' && error.filePath === main);
  assert.deepEqual(reads, []);
  assert.deepEqual(exists, []);
});

it('I.1.A: la fuente en memoria ofrece JavaScript ejecutable y mapa sin leer ni escribir archivos', async () => {
  const { host, reads, exists } = virtualHost([[main, 'const incompatible: number = "x";']]);
  const source = 'export const result: number = 6 * 7;';
  const mod = createCompiler({ host }).compileSource(source, main);
  assert.equal(mod.filePath, main);
  assert.equal(mod.sourceMap.file, 'main.js');
  assert.deepEqual(mod.sourceMap.sources, [main]);
  assert.deepEqual(mod.sourceMap.sourcesContent, [source]);
  assert.ok(mod.exports.has('result'));
  const js = await import('data:text/javascript,' + encodeURIComponent(mod.jsCode));
  assert.equal(js.result, 42);
  assert.deepEqual(reads, []);
  assert.deepEqual(exists, []);
});

it('I.1.A: un grafo virtual comparte módulos y da prioridad a overrides, incluso vacíos', () => {
  const left = join(base, 'left.csc');
  const right = join(base, 'sub', 'right.csc');
  const empty = join(base, 'empty.csc');
  const entrySource = 'import { left } from "./left"; import { right } from "./sub/right.csc"; export const result=left+right;';
  const { host, reads, exists } = virtualHost([
    [main, entrySource],
    [left, 'import { value } from "./dep"; export const left=value;'],
    [right, 'import { value } from "../dep.csc"; export const right=value;'],
    [dep, 'export const value=21;'],
  ]);
  const compiler = createCompiler({ host });
  const graph = compiler.compileProject(main);
  assert.equal(graph.commonRoot, base);
  assert.equal(graph.entryPath, main);
  assert.deepEqual([...graph.modules.keys()], [dep, left, right, main]);
  assert.equal(reads.filter(path => path === dep).length, 1);
  assert.match(graph.modules.get(left)!.jsCode, /from ["']\.\/dep\.js["']/);
  reads.length = 0;
  exists.length = 0;
  const overrides = new Map([[dep, 'export const value=99;'], [empty, '']]);
  const overlaid = compiler.compileProject(main, overrides);
  assert.match(overlaid.modules.get(dep)!.jsCode, /99/);
  assert.equal(reads.includes(dep), false);
  assert.equal(exists.includes(dep), false);
  assert.equal(compiler.compileProject(empty, overrides).modules.get(empty)!.sourceMap.sourcesContent[0], '');
  assert.equal(reads.includes(empty), false);
  assert.equal(exists.includes(empty), false);
  assert.match(graph.modules.get(dep)!.jsCode, /21/);
});

it('I.1.A: compileSource resuelve dependencias y no reutiliza resultados obsoletos entre llamadas', () => {
  const { host, sources, reads } = virtualHost([[dep, 'export const value=21;']]);
  const compiler = createCompiler({ host });
  const source = 'import { value } from "./dep"; export const result:number = value*2;';
  assert.match(compiler.compileSource(source, main).jsCode, /value/);
  sources.set(dep, 'export const value="bad";');
  assert.throws(() => compiler.compileSource(source, main),
    (error: unknown) => error instanceof CraftError && error.phase === 'TypeChecker' && error.filePath === main);
  sources.set(dep, 'export const value=7;');
  assert.doesNotThrow(() => compiler.compileSource(source, main));
  assert.deepEqual(reads, [dep, dep, dep]);
});

it('I.1.A: diagnósticos sintácticos y semánticos preservan archivo y coordenadas del módulo real', () => {
  const { host, sources } = virtualHost();
  const compiler = createCompiler({ host });
  const source = 'import { value } from "./dep"; export const result=value;';
  for (const [content, phase] of [
    ['@', 'Lexer'],
    ['export const = 1;', 'Parser'],
    ['export const value: number = "bad";', 'TypeChecker'],
  ] as const) {
    sources.set(dep, content);
    assert.throws(() => compiler.compileSource(source, main),
      (error: unknown) => error instanceof CraftError &&
        error.phase === phase && error.filePath === dep && error.line === 1 && error.column > 0);
  }
  assert.throws(() => compiler.parseSource('@', main),
    (error: unknown) => error instanceof CraftError && error.phase === 'Lexer' && error.filePath === main);
});

it('I.1.A: imports ausentes y ciclos fallan, y corregir el host permite recompilar', () => {
  const source = 'import { value } from "./dep"; export const result=value;';
  const { host, sources } = virtualHost();
  const compiler = createCompiler({ host });
  assert.throws(() => compiler.compileSource(source, main),
    (error: unknown) => error instanceof CraftError && error.filePath === main && /No se encontró el módulo/.test(error.message));
  sources.set(dep, 'import { result } from "./main"; export const value=result;');
  assert.throws(() => compiler.compileSource(source, main),
    (error: unknown) => error instanceof CraftError && error.filePath === dep && /circular/.test(error.message));
  sources.set(dep, 'export const value=21;');
  assert.ok(compiler.compileSource(source, main).exports.has('result'));
});

it('I.1.A: los fallos de infraestructura se propagan sin convertirse en errores de sintaxis', () => {
  const failure = new Error('Fallo del almacenamiento');
  const compiler = createCompiler({ host: { fileExists: () => true, readFile: () => { throw failure; } } });
  assert.throws(() => compiler.compileProject(main), (error: unknown) => error === failure);
});
