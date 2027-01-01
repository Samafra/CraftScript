import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { it } from 'node:test';
import { classifyCompatibleModule, resolveCompatibleModule, createCompatibleCompiler,
  type CompatibleModuleMode, type CompatibleCompilerHost } from '../src/index.js';

const root = resolve('virtual', 'i6a');
const entry = join(root, 'app', 'src', 'main.csc');
function virtual(files: Record<string, string>) {
  const sources = new Map(Object.entries(files).map(([name, text]) => [join(root, name), text]));
  const host: CompatibleCompilerHost = {
    fileExists: path => sources.has(path),
    readFile(path) { assert.ok(sources.has(path), path); return sources.get(path)!; },
  };
  return { host, sources, get: (specifier: string, mode: CompatibleModuleMode = 'runtime') =>
    resolveCompatibleModule(entry, specifier, { host, mode }) };
}

it('I.6.A: clasificación pura, relativas históricas, paquetes y delegación sin IO', () => {
  assert.deepEqual(classifyCompatibleModule(entry, '../dep.csc'), { kind: 'local', path: join(root, 'app', 'dep.csc') });
  assert.deepEqual(classifyCompatibleModule(entry, '@scope/pkg/util'), { kind: 'package', packageName: '@scope/pkg', subpath: './util' });
  assert.deepEqual(classifyCompatibleModule(entry, 'pkg'), { kind: 'package', packageName: 'pkg', subpath: '.' });
  const never: CompatibleCompilerHost = { fileExists() { throw Error('IO inesperado'); }, readFile() { throw Error('IO inesperado'); } };
  for (const [specifier, reason] of [['fs', 'builtin'], ['node:fs', 'builtin'],
    ['./file.js', 'relative'], ['./x.csc?raw', 'relative'], ['https://example.test/x', 'url'],
    ['/tmp/x.csc', 'absolute'], ['C:/x.csc', 'absolute'], ['pkg/../other', 'unsupported'],
    ['pkg/%2e', 'unsupported'], ['@scope', 'unsupported'], ['pkg/node_modules/x', 'unsupported']]) {
    const result = resolveCompatibleModule(entry, specifier, { host: never, mode: 'runtime' });
    assert.equal(result.status, 'deferred', specifier); assert.equal(result.reason, reason);
    assert.deepEqual(result.consulted, []); assert.ok(Object.isFrozen(result.request));
  }
  assert.deepEqual(classifyCompatibleModule(entry,'#alias'),{kind:'delegated',reason:'package-import'});
  assert.equal(resolveCompatibleModule(entry, 'pkg', { host: never, mode: 'runtime', hasAttributes: true }).reason, 'attributes');
});

it('I.6.A: node_modules cercano, exports exactos y condiciones ordenadas, tipos independientes', () => {
  const pkg = 'app/node_modules/@scope/pkg/';
  const { get, sources } = virtual({
    [pkg+'package.json']: JSON.stringify({ exports: {
      '.': { types: './index.d.mts', import: { node: './node.mjs', default: './index.mjs' } },
      './sub': { default: './sub.mjs', types: './sub.d.ts' },
      './blocked': null, './pattern/*': './src/*.mjs',
    }, main: 'ignored.mjs', types: 'ignored.d.ts' }),
    [pkg+'index.d.mts']: '', [pkg+'node.mjs']: '', [pkg+'sub.mjs']: '', [pkg+'sub.d.ts']: '',
    'node_modules/@scope/pkg/package.json': JSON.stringify({ main: 'outer.mjs' }),
    'app/src/dep.mjs': '',
  });
  const runtime = get('@scope/pkg'), types = get('@scope/pkg', 'types');
  assert.equal(runtime.target, join(root, pkg, 'node.mjs'));
  assert.equal(types.target, join(root, pkg, 'index.d.mts'));
  assert.equal(types.manifest, join(root, pkg, 'package.json'));
  assert.equal(get('@scope/pkg/sub', 'types').status, 'deferred'); // default primero
  assert.equal(get('@scope/pkg/blocked').status, 'blocked');
  assert.equal(get('@scope/pkg/pattern/a').status, 'missing'); // I.6.C resuelve el patrón exacto
  assert.equal(get('./dep.mjs').target, join(root, 'app/src/dep.mjs'));
  assert.equal(get('./absent.csc').status, 'missing');
  assert.ok(Object.isFrozen(runtime) && Object.isFrozen(runtime.consulted));
  assert.deepEqual(get('@scope/pkg'), runtime);
  sources.delete(runtime.target!);
  assert.equal(get('@scope/pkg').status, 'missing'); // sin fallback al padre ni caché obsoleta
});

it('I.6.A: autorreferencia, legacy explícito, ausencia, errores y límites conservadores', () => {
  const { get } = virtual({
    'app/package.json': JSON.stringify({ name: 'self', exports: { '.': './self.mjs' } }),
    'app/self.mjs': '',
    'node_modules/self/package.json': JSON.stringify({ main: './other.mjs' }),
    'node_modules/legacy/package.json': JSON.stringify({ main: 'dist/main.js', typings: 'dist/index.d.ts' }),
    'node_modules/legacy/dist/main.js': '', 'node_modules/legacy/dist/index.d.ts': '',
    'node_modules/bad/package.json': '{',
    'node_modules/escape/package.json': JSON.stringify({ exports: './nested/../outside.mjs' }),
    'node_modules/mixed/package.json': JSON.stringify({ exports: { '.': './index.mjs', default: './other.mjs' } }),
    'node_modules/array/package.json': JSON.stringify({ exports: { import: ['./a.mjs'], default: './b.mjs' } }),
    'node_modules/versions/package.json': JSON.stringify({ types: 'index.d.ts', typesVersions: {} }),
    'node_modules/closed/package.json': JSON.stringify({ exports: { '.': './index.mjs' } }),
    'node_modules/conditional/package.json': JSON.stringify({ exports: { 'module-sync': './sync.mjs', default: './index.mjs' } }),
  });
  assert.equal(get('self').target, join(root, 'app/self.mjs'));
  assert.equal(get('legacy').target, join(root, 'node_modules/legacy/dist/main.js'));
  assert.equal(get('legacy', 'types').target, join(root, 'node_modules/legacy/dist/index.d.ts'));
  assert.equal(get('legacy/sub').status, 'deferred');
  assert.equal(get('unknown').status, 'missing');
  for (const pkg of ['bad', 'escape', 'mixed']) assert.equal(get(pkg).status, 'invalid-manifest', pkg);
  assert.equal(get('array').status,'missing');
  assert.equal(get('conditional').status,'deferred');
  assert.equal(get('versions', 'types').reason, 'types-versions');
  assert.equal(get('closed/sub').status, 'blocked');
  const error = Error('EACCES');
  assert.throws(() => resolveCompatibleModule(entry, 'pkg', {
    mode: 'runtime', host: { fileExists() { return true; }, readFile() { throw error; } },
  }), e => e === error);
});

it('I.6.A: grafo histórico sin lecturas de paquetes; el resolver inspecciona el contrato sin ejecutar', () => {
  const noIO: CompatibleCompilerHost = { fileExists() { throw Error('IO inesperado'); }, readFile() { throw Error('IO inesperado'); } };
  const compiler = createCompatibleCompiler({ host: noIO });
  const overrides = new Map([[entry, 'import {v} from "pkg"; import type {T} from "pkg"; export const x:T=v;']]);
  const runtime = compiler.checkProject(entry, overrides);
  assert.equal(runtime.modules.get(entry)!.requests[0].target, null);
  const semantic = compiler.resolveProject(entry, overrides);
  assert.equal(semantic.modules.length, 1);
  assert.ok(semantic.modules[0].requests.every(r => r.target === null));
});

it('I.6.A: contrato real de paquete, contrastado con Node y TypeScript sin ejecutar durante resolución', () => {
  const dir = mkdtempSync(join(tmpdir(), 'craftscript-i6a-'));
  try {
    function put(path: string, content: string) {
      const full = join(dir, path); mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, content);
    }
    put('main.mts', 'import { answer } from "fixture"; const n: 42=answer; console.log(n);');
    put('node_modules/fixture/package.json', JSON.stringify({ type: 'module', exports: {
      '.': { types: './index.d.mts', import: './index.mjs' },
      './bad': './directory.mjs',
    } }));
    put('node_modules/fixture/index.mjs', 'export const answer=42;');
    put('node_modules/fixture/index.d.mts', 'export declare const answer: 42;');
    mkdirSync(join(dir, 'node_modules/fixture/directory.mjs'));
    const importer = join(dir, 'main.mts');
    const runtime = resolveCompatibleModule(importer, 'fixture', { mode: 'runtime' });
    const types = resolveCompatibleModule(importer, 'fixture', { mode: 'types' });
    assert.equal(runtime.target, join(dir, 'node_modules/fixture/index.mjs'));
    assert.equal(types.target, join(dir, 'node_modules/fixture/index.d.mts'));
    assert.equal(resolveCompatibleModule(importer, 'fixture/bad', { mode: 'runtime' }).status, 'missing');
    const node = spawnSync(process.execPath, ['--input-type=module', '-e', 'import {answer} from "fixture"; console.log(answer);'], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' }, timeout: 15000 });
    assert.ifError(node.error); assert.equal(node.status, 0, node.stderr); assert.equal(node.stdout.trim(), '42');
    const ts = spawnSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '--ignoreConfig', '--strict',
      '--noEmit', '--target', 'es2022', '--module', 'nodenext', '--pretty', 'false', importer],
      { cwd: dir, encoding: 'utf8', timeout: 25000 });
    assert.ifError(ts.error); assert.equal(ts.status, 0, ts.stdout+ts.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
