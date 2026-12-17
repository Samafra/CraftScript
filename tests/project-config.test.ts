import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { it } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  createCompiler, createProjectCompiler, compileProject, loadProjectConfig,
  toCompilerDiagnostic, type CompilerDiagnostic, type CompilerHost,
} from '../src/index.js';

const configName = 'craftscript.json';
const good = 'export const result=6*7;';
const root = resolve('virtual-project');
const entry = join(root, 'src', 'main.csc');
const config = join(root, configName);

function hostWith(entries: Array<[string, string]> = []) {
  const sources = new Map(entries);
  const reads: string[] = [];
  const host: CompilerHost = {
    fileExists: path => sources.has(path),
    readFile(path) {
      reads.push(path);
      if (!sources.has(path)) throw Error('Lectura inesperada: ' + path);
      return sources.get(path)!;
    },
  };
  return { host, sources, reads };
}

function diagnosticOf(action: () => unknown): CompilerDiagnostic {
  try { action(); } catch (error) { return toCompilerDiagnostic(error); }
  assert.fail('Se esperaba un diagnóstico');
}

function fixture<T>(action: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'craft-config-'));
  try { return action(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function file(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const cli = resolve('src/cli.ts');
const lsp = resolve('src/lsp.ts');
const tsx = import.meta.resolve('tsx');
const plainEnv = { ...process.env, NO_COLOR: '1', NODE_DISABLE_COLORS: '1' };
delete (plainEnv as NodeJS.ProcessEnv).FORCE_COLOR;
function craft(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, ['--import', tsx, cli, ...args], {
    cwd, env: plainEnv, encoding: 'utf8', timeout: 10000,
  });
}

it('I.1.B: busca desde el archivo, usa el config más cercano y no combina padres', () => {
  const { host, sources, reads } = hostWith([[entry, good]]);
  assert.deepEqual(loadProjectConfig(entry, { host }), { profile: 'native' });
  sources.set(config, '{"profile":"compatible"}');
  const nested = join(dirname(entry), configName);
  sources.set(nested, '\uFEFF{}');
  assert.deepEqual(loadProjectConfig(entry, { host }), { profile: 'native', filePath: nested });
  assert.doesNotThrow(() => createProjectCompiler(entry, { host }).compileProject(entry));
  sources.delete(nested);
  assert.deepEqual(loadProjectConfig(entry, { host }), { profile: 'compatible', filePath: config });
  reads.length = 0;
  const diagnostic = diagnosticOf(() => createProjectCompiler(entry, { host }));
  assert.equal(diagnostic.code, 'PROFILE_NOT_IMPLEMENTED');
  assert.equal(diagnostic.filePath, config);
  assert.deepEqual(reads, [config]); // no se toca el código con el perfil no disponible.
});

it('I.1.B: el archivo explícito es autoritativo y no cae al config implícito si falta', () => {
  const selected = join(root, 'other.json');
  const { host, sources } = hostWith([[entry, good], [config, '{"profile":"compatible"}'], [selected, '{"profile":"native"}']]);
  assert.equal(loadProjectConfig(entry, { host, configFile: selected }).filePath, selected);
  const compiler = createProjectCompiler(entry, { host, configFile: selected });
  assert.ok(compiler.compileProject(entry).modules.get(entry)?.exports.has('result'));
  sources.delete(selected);
  const missing = diagnosticOf(() => createProjectCompiler(entry, { host, configFile: selected }));
  assert.equal(missing.code, 'CONFIG_NOT_FOUND');
  assert.equal(missing.filePath, selected);
});

it('I.1.B: rechaza JSON inválido, valores de perfil inválidos y opciones desconocidas', () => {
  const { host, sources } = hostWith();
  for (const [source, code] of [
    ['', 'INVALID_CONFIG'], ['{', 'INVALID_CONFIG'], ['[]', 'INVALID_CONFIG'], ['null', 'INVALID_CONFIG'],
    ['{"profile":"native", "typo":1}', 'INVALID_CONFIG'], ['{"__proto__":{}}', 'INVALID_CONFIG'],
    ['{"profile":"Native"}', 'INVALID_PROFILE'], ['{"profile":null}', 'INVALID_PROFILE'],
    ['{"profile":{"toString":1}}', 'INVALID_PROFILE'], ['{"profile":false}', 'INVALID_PROFILE'],
  ]) {
    sources.set(config, source);
    const diagnostic = diagnosticOf(() => loadProjectConfig(entry, { host }));
    assert.equal(diagnostic.code, code, source);
    assert.equal(diagnostic.phase, 'Configuration');
    assert.equal(diagnostic.filePath, config);
    assert.equal(diagnostic.line, undefined);
  }
});

it('I.1.B: distingue lectura fallida de configuración ausente', () => {
  const failure = new Error('EACCES simulado');
  const host: CompilerHost = {
    fileExists() { throw failure; },
    readFile() { throw failure; },
  };
  assert.equal(diagnosticOf(() => loadProjectConfig(entry, { host })).code, 'CONFIG_READ_ERROR');
  host.fileExists = path => path === config;
  assert.equal(diagnosticOf(() => loadProjectConfig(entry, { host })).code, 'CONFIG_READ_ERROR');
});

it('I.1.B: el grafo automático no compila módulos de otro perfil de manera silenciosa', () => {
  const dep = join(root, 'lib', 'dep.csc');
  const depConfig = join(dirname(dep), configName);
  const source = 'import { value } from "../lib/dep"; export const result=value*2;';
  const { host, sources, reads } = hostWith([
    [config, '{"profile":"native"}'], [entry, source],
    [dep, 'export const value=21;'], [depConfig, '{"profile":"compatible"}'],
  ]);
  const compiler = createProjectCompiler(entry, { host });
  const diagnostic = diagnosticOf(() => compiler.compileProject(entry));
  assert.equal(diagnostic.code, 'PROFILE_NOT_IMPLEMENTED');
  assert.equal(diagnostic.filePath, depConfig);
  assert.ok(!reads.includes(dep));
  sources.set(depConfig, '{"profile":"native"}');
  assert.ok(compiler.compileProject(entry).modules.has(dep));
  sources.set(config, '{"profile":"compatible"}');
  assert.equal(diagnosticOf(() => compiler.compileSource(source, entry)).code, 'PROFILE_NOT_IMPLEMENTED');
  assert.equal(diagnosticOf(() => compiler.parseSource(source, entry)).code, 'PROFILE_NOT_IMPLEMENTED');
  assert.equal(diagnosticOf(() => compiler.formatSource(source, entry)).code, 'PROFILE_NOT_IMPLEMENTED');
  // La API de nivel bajo fija explícitamente el perfil y no consulta configs.
  assert.ok(createCompiler({ host }).compileProject(entry).modules.has(dep));
});

it('I.1.B: los diagnósticos preservan fase, posición, origen y errores de infraestructura', () => {
  const { host } = hostWith();
  const c = createCompiler({ host });
  for (const [source, code] of [
    ['@', 'LEXER_ERROR'], ['const = 1;', 'PARSER_ERROR'], ['const x:number="x";', 'TYPE_CHECKER_ERROR'],
  ]) {
    const diagnostic = diagnosticOf(() => c.compileSource(source, entry));
    assert.equal(diagnostic.code, code);
    assert.equal(diagnostic.severity, 'error');
    assert.equal(diagnostic.filePath, entry);
    assert.equal(diagnostic.line, 1);
    assert.ok(diagnostic.column! > 0);
    assert.deepEqual(JSON.parse(JSON.stringify(diagnostic)), diagnostic);
  }
  assert.equal(diagnosticOf(() => c.formatSource('let =;', entry)).code, 'PARSER_ERROR');
  assert.equal(diagnosticOf(() => c.formatSource('let =;', entry)).filePath, entry);
  assert.equal(toCompilerDiagnostic(new Error('Host defectuoso')).code, 'INFRASTRUCTURE_ERROR');
  assert.equal(toCompilerDiagnostic(new Error('Host defectuoso')).line, undefined);
});

it('I.2.K: CLI selecciona sintaxis compatible sin degradar a nativo y reserva fmt', () => fixture(dir => {
  const project = join(dir, 'project');
  const main = join(project, 'src', 'main.csc');
  const settings = join(project, configName);
  const nativeOnly = 'fn calc():number{return 6*7;} print(calc());';
  file(main, nativeOnly);
  const out = join(dir, 'output');
  file(settings, '{"profile":"compatible"}');
  for (const args of [
    ['run', main], ['build', main, '-o', out], ['check', main],
  ]) {
    const result = craft(dir, ...args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /PARSER_ERROR/);
    assert.ok(result.stderr.includes(main));
    assert.equal(result.stdout, '');
  }
  assert.ok(!existsSync(out));
  assert.equal(readFileSync(main, 'utf8'), nativeOnly);
  const fmt = craft(dir, 'fmt', main);
  assert.equal(fmt.status, 1);
  assert.match(fmt.stderr, /PROFILE_NOT_IMPLEMENTED/);
  assert.ok(fmt.stderr.includes(settings));
  const explicit = join(dir, 'selected.json');
  file(explicit, '{"profile":"native"}');
  const run = craft(dir, 'run', main, '--project', 'selected.json');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), '42');
  const missing = craft(dir, 'check', main, '--project', 'missing.json', '--diagnostics-json');
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout)[0].code, 'CONFIG_NOT_FOUND');
  file(settings, '{"profile":"native"}');
  const check = craft(dir, 'check', main, '--diagnostics-json');
  assert.equal(check.status, 0, check.stderr);
  assert.deepEqual(JSON.parse(check.stdout), []);
  assert.equal(craft(dir, 'check', main, '--diagnostics-json', '--ast').status, 1);
  assert.equal(craft(dir, 'run', main, '--diagnostics-json').status, 1);
  assert.doesNotThrow(() => compileProject(main));
}));

interface Rpc {
  id?: number;
  method?: string;
  result?: unknown;
  error?: { code: number; message: string; data?: CompilerDiagnostic };
  params?: { uri?: string; diagnostics?: Array<{ code: string; data: CompilerDiagnostic; message: string; range: { start: {line: number; character: number} } }> };
}

it('I.1.B: API, CLI JSON y LSP comparten diagnóstico del módulo importado y reparan perfil en caliente', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'craft-config-lsp-'));
  const server = spawn(process.execPath, ['--import', tsx, lsp], {
    stdio: ['pipe', 'pipe', 'pipe'], env: plainEnv,
  });
  const messages: Rpc[] = [];
  let buffer: Buffer = Buffer.alloc(0);
  server.stdout.on('data', chunk => {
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
  function send(message: object) {
    const json = JSON.stringify({ jsonrpc: '2.0', ...message });
    server.stdin.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
  }
  async function waitFor(predicate: (m: Rpc) => boolean, after = 0) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const msg = messages.slice(after).find(predicate);
      if (msg) return msg;
      await new Promise(resolveWait => setTimeout(resolveWait, 10));
    }
    assert.fail('Timeout esperando el servidor LSP');
  }
  try {
    const main = join(dir, 'main.csc');
    const dep = join(dir, 'dep.csc');
    const settings = join(dir, configName);
    const text = 'import { value } from "./dep"; print(value);';
    file(main, text);
    file(dep, '\nexport const value:number="bad";');
    file(settings, '{"profile":"native"}');
    const uri = pathToFileURL(main).href;
    const settingsUri = pathToFileURL(settings).href;
    const sameDiagnostic = diagnosticOf(() => compileProject(main));
    const cliResult = craft(dir, 'check', main, '--diagnostics-json');
    assert.equal(cliResult.status, 1);
    assert.deepEqual(JSON.parse(cliResult.stdout), [sameDiagnostic]);
    send({ id: 1, method: 'initialize', params: { rootUri: pathToFileURL(dir).href } });
    send({ method: 'textDocument/didOpen', params: { textDocument: { uri, text } } });
    const isDiagnostic = (m: Rpc) => m.method === 'textDocument/publishDiagnostics' && m.params?.uri === uri;
    const bad = await waitFor(isDiagnostic);
    const d = bad.params!.diagnostics![0];
    assert.equal(d.code, 'TYPE_CHECKER_ERROR');
    assert.deepEqual(d.data, sameDiagnostic);
    assert.equal(d.data.filePath, dep);
    assert.equal(d.data.line, 2);
    assert.deepEqual(d.range.start, { line: 0, character: 0 });

    const start = messages.length;
    file(dep, 'export const value=21;');
    file(settings, '{"profile":"compatible"}');
    send({ method: 'workspace/didChangeWatchedFiles', params: { changes: [{ uri: settingsUri, type: 2 }] } });
    const incompatible = await waitFor(isDiagnostic, start);
    const configDiagnostic = incompatible.params!.diagnostics![0];
    assert.equal(configDiagnostic.code, 'PROFILE_NOT_IMPLEMENTED');
    assert.equal(configDiagnostic.data.filePath, settings);
    assert.deepEqual(diagnosticOf(() => createProjectCompiler(main)), configDiagnostic.data);
    const doc = { textDocument: { uri }, position: { line: 0, character: 9 } };
    send({ id: 2, method: 'textDocument/completion', params: doc });
    send({ id: 3, method: 'textDocument/hover', params: doc });
    send({ id: 4, method: 'textDocument/definition', params: doc });
    send({ id: 5, method: 'textDocument/formatting', params: { textDocument: { uri }, text: 'let x=1;' } });
    send({ id: 6, method: 'textDocument/prepareRename', params: doc });
    assert.deepEqual((await waitFor(m => m.id === 2)).result, []);
    assert.equal((await waitFor(m => m.id === 3)).result, null);
    assert.equal((await waitFor(m => m.id === 4)).result, null);
    assert.deepEqual((await waitFor(m => m.id === 5)).result, []);
    assert.equal((await waitFor(m => m.id === 6)).error?.data?.code, 'PROFILE_NOT_IMPLEMENTED');

    const beforeRepair = messages.length;
    rmSync(settings);
    send({ method: 'workspace/didChangeWatchedFiles', params: { changes: [{ uri: settingsUri, type: 3 }] } });
    assert.deepEqual((await waitFor(isDiagnostic, beforeRepair)).params!.diagnostics, []);
    send({ id: 7, method: 'textDocument/completion', params: doc });
    assert.ok(((await waitFor(m => m.id === 7)).result as Array<{ label: string }>).some(item => item.label === 'fn'));
  } finally {
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
