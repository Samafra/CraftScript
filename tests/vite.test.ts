import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { it } from 'node:test';
import { build, createServer, type InlineConfig, type Plugin } from 'vite';
import { createCompiler, createProjectCompiler, type CompilerHost, toCompilerDiagnostic } from '../src/index.js';
import { craftscriptVite } from '../src/vite.js';

// Evitar que el pool HTTP reutilice un socket de un Vite que acaba de cerrarse.
function request(url: string | URL) {
  return fetch(url, { signal: AbortSignal.timeout(10000), headers: { Connection: 'close' } });
}

const absentHost: CompilerHost = {
  fileExists: () => false,
  readFile: path => { throw Error('Lectura inesperada: ' + path); },
};
function file(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
async function fixture(action: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'craft-vite-'));
  try { await action(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

it('I.1.C: transformSource conserva enlaces CSC, mapas y dependencias sin escribir ni modificar overlays', () => {
  const root = resolve('virtual-vite');
  const main = join(root, 'main.csc');
  const dep = join(root, 'con espacio', 'value.csc');
  const extra = join(root, 'extra.csc');
  const source = 'import { value } from "./con espacio/value"; import { extra } from "./extra.csc"; export const result=value+extra;';
  const overlays = new Map([
    [main, 'const invalido: number = "x";'],
    [dep, 'import { extra } from "../extra"; export const value=extra;'],
    [extra, 'export const extra=21;'],
  ]);
  const compiler = createCompiler({ host: absentHost });
  const result = compiler.transformSource(source, main, overlays);
  assert.equal(result.filePath, main);
  assert.deepEqual(result.dependencies, [extra, dep]);
  assert.match(result.code, /from "\.\/con espacio\/value\.csc"/);
  assert.match(result.code, /from "\.\/extra\.csc"/);
  assert.deepEqual(result.map.sources, [main]);
  assert.deepEqual(result.map.sourcesContent, [source]);
  assert.ok(result.map.mappings.length);
  assert.equal(overlays.get(main), 'const invalido: number = "x";');
  // La emisión histórica al disco no cambia ni usa rutas CSC.
  const legacy = compiler.compileProject(main, new Map([...overlays, [main, source]]));
  assert.match(legacy.modules.get(main)!.jsCode, /from "\.\/con%20espacio\/value\.js"/);
  assert.match(legacy.modules.get(main)!.jsCode, /from "\.\/extra\.js"/);
});

it('I.1.C: la transformación sigue siendo segura respecto a tipos y perfil', () => {
  const compiler = createCompiler({ host: absentHost });
  const main = resolve('virtual-vite', 'main.csc');
  const dep = resolve('virtual-vite', 'bad.csc');
  assert.throws(() => compiler.transformSource('import { x } from "./bad"; print(x);', main,
    new Map([[dep, 'export const x:number="bad";']])), (error: unknown) => {
    const d = toCompilerDiagnostic(error);
    return d.code === 'TYPE_CHECKER_ERROR' && d.filePath === dep;
  });
  assert.throws(() => createCompiler({ profile: 'compatible' }), /todavía no está implementado/);
  const config = resolve('virtual-vite', 'craftscript.json');
  const host: CompilerHost = { fileExists: p => p === config, readFile: () => '{"profile":"compatible"}' };
  assert.throws(() => createProjectCompiler(main, { host }), /todavía no está implementado/);
});

function viteFixture(dir: string) {
  const main = join(dir, 'src', 'main.csc');
  const dep = join(dir, 'src', 'con espacio', 'value.csc');
  const js = join(dir, 'src', 'con espacio', 'value.js');
  const config = join(dir, 'craftscript.json');
  const text = [
    'declare module "./con espacio/value.js" { const jsValue: number; }',
    'declare module "fixture-esm" { const pkgValue: number; }',
    'import { value } from "./con espacio/value";',
    'import { jsValue } from "./con espacio/value.js";',
    'import { pkgValue } from "fixture-esm";',
    'export const result: number = value + jsValue + pkgValue;',
  ].join('\n');
  file(main, text);
  file(dep, 'export const value=20;');
  file(js, 'export const jsValue=15;');
  file(config, '{"profile":"native"}');
  file(join(dir, 'package.json'), '{"type":"module"}');
  file(join(dir, 'node_modules', 'fixture-esm', 'package.json'),
    '{"name":"fixture-esm","type":"module","exports":"./entry.js"}');
  file(join(dir, 'node_modules', 'fixture-esm', 'entry.js'), 'export const pkgValue=7;');
  file(join(dir, 'index.html'), '<!doctype html><script type="module" src="/src/main.csc"></script>');
  return { main, dep, js, config, text };
}

function buildConfig(dir: string, main: string, plugin: Plugin = craftscriptVite()): InlineConfig {
  return {
    root: dir,
    configFile: false,
    logLevel: 'silent',
    plugins: [plugin],
    build: {
      write: false, minify: false, sourcemap: true,
      lib: { entry: main, formats: ['es'], fileName: 'bundle' },
    },
  };
}

it('I.1.C: Vite build real empaqueta CSC, JS del mismo basename y un paquete ESM externo con mapas', async () => fixture(async dir => {
  const { main, dep, text } = viteFixture(dir);
  const built = await build(buildConfig(dir, main));
  const output = Array.isArray(built) ? built[0] : built;
  assert.ok(output && 'output' in output);
  const chunk = output.output.find(file => file.type === 'chunk');
  assert.ok(chunk?.type === 'chunk');
  assert.ok(chunk.map);
  const normalizedSources = chunk.map.sources.map(path => path.replaceAll('\\', '/'));
  assert.ok(normalizedSources.some(p => p.endsWith('/main.csc') || p === 'main.csc'));
  assert.ok(normalizedSources.some(p => p.endsWith('/value.csc')));
  assert.ok(normalizedSources.some(p => p.endsWith('/value.js')));
  assert.ok(chunk.map.sourcesContent?.includes(text));
  assert.ok(chunk.map.sourcesContent?.includes(readFileSync(dep, 'utf8')));
  const result = await import('data:text/javascript,' + encodeURIComponent(chunk.code));
  assert.equal(result.result, 42);
  // Ninguna salida ni modificación del usuario por una transformación en memoria.
  assert.equal(readFileSync(main, 'utf8'), text);
  assert.ok(!existsSync(join(dir, 'dist')));
}));

it('I.1.C: Vite build no oculta errores de configuración ni del módulo dependiente', async () => fixture(async dir => {
  const { main, dep, config, text } = viteFixture(dir);
  // I.3.L admite declare module en compatible; conservar la prueba
  // de selección de perfil con una declaración exclusivamente nativa.
  file(main, text+'\nstruct NativeOnly { value: number; }');
  file(config, '{"profile":"compatible"}');
  await assert.rejects(() => build(buildConfig(dir, main)), /PARSER_ERROR/);
  assert.ok(!existsSync(join(dir, 'dist')));
  const explicit = join(dir, 'native.json');
  file(explicit, '{"profile":"native"}');
  // configFile se interpreta desde root de Vite, no desde cwd.
  assert.ok(await build(buildConfig(dir, main, craftscriptVite({ configFile: 'native.json' }))));
  file(config, '{"profile":"native"}');
  file(dep, 'export const value:number="bad";');
  await assert.rejects(() => build(buildConfig(dir, main)), error => {
    const message = String(error);
    return /TYPE_CHECKER_ERROR/.test(message) && message.includes('value.csc');
  });
}));

it('I.1.C: servidor Vite real entrega ESM de CSC, rutas con espacios, source maps y respeta ?raw', async () => fixture(async dir => {
  const { text } = viteFixture(dir);
  file(join(dir, 'src', 'raw.csc'), '@ sin sintaxis válida');
  const server = await createServer({
    root: dir, configFile: false, logLevel: 'silent', plugins: [craftscriptVite()],
    // Evitar carreras de descubrimiento de deps en un cliente HTTP que no
    // ejecuta JS ni completa el crawl de un navegador.
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 0, strictPort: true },
  });
  try {
    await server.listen();
    const address = server.httpServer!.address();
    assert.ok(address && typeof address !== 'string');
    const base = 'http://127.0.0.1:' + address.port;
    const html = await request(base + '/');
    assert.equal(html.status, 200);
    assert.match(await html.text(), /src="\/src\/main\.csc"/);
    // Una entrada directa en index.html no lleva ?import.
    const response = await request(base + '/src/main.csc');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /javascript/);
    const code = await response.text();
    assert.match(code, /export const result/);
    assert.doesNotMatch(code, /declare module/);
    const depImport = /from "([^"]+value\.csc[^"]*)"/.exec(code)?.[1];
    assert.ok(depImport);
    const dep = await request(new URL(depImport, base));
    assert.equal(dep.status, 200);
    assert.match(await dep.text(), /export const value = 20/);
    const mapData = /sourceMappingURL=data:application\/json;base64,([A-Za-z0-9+/=]+)/.exec(code)?.[1];
    assert.ok(mapData);
    assert.ok(JSON.parse(Buffer.from(mapData, 'base64').toString('utf8')).sourcesContent.includes(text));
    const raw = await request(base + '/src/raw.csc?raw&import');
    assert.equal(raw.status, 200);
    assert.match(await raw.text(), /export default "@ sin sintaxis válida"/);
  } finally { await server.close(); }
}));

it('I.1.C: al editar un CSC dependiente, la recarga invalida tipos del importador y permite recuperarse', async () => fixture(async dir => {
  const { dep } = viteFixture(dir);
  const server = await createServer({
    root: dir, configFile: false, logLevel: 'silent', plugins: [craftscriptVite()],
    // El caso comprueba invalidación y diagnóstico, no optimización de npm.
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 0, strictPort: true },
  });
  try {
    await server.listen();
    const address = server.httpServer!.address();
    assert.ok(address && typeof address !== 'string');
    const url = 'http://127.0.0.1:' + address.port + '/src/main.csc';
    const initial = await request(url);
    assert.equal(initial.status, 200);
    assert.match(initial.headers.get('content-type') ?? '', /javascript/);
    const code = await initial.text();
    assert.match(code, /export const result/);
    assert.doesNotMatch(code, /declare module/);
    // Esperar al watcher y sondear la URL original (sin cache-busting).
    const waitForStatus = async (status: number) => {
      const deadline = Date.now() + 10000;
      let observed = 0;
      while (Date.now() < deadline) {
        const response = await request(url);
        observed = response.status;
        const body = await response.text();
        if (observed === status) return body;
        await new Promise(resolveWait => setTimeout(resolveWait, 100));
      }
      assert.fail(`Esperaba HTTP ${status}, último resultado ${observed}`);
    };
    await new Promise(resolveWait => setTimeout(resolveWait, 200));
    file(dep, 'export const value="bad";');
    assert.match(await waitForStatus(500), /TYPE_CHECKER_ERROR/);
    file(dep, 'export const value=20;');
    assert.match(await waitForStatus(200), /export const result/);
  } finally { await server.close(); }
}));

// Simular /var -> /private/var de macOS incluso en Linux. Ambos modos
// deben usar el compilador, no la respuesta estática 200 de Vite.
for (const explicitAllow of [false, true]) {
  it(`I.1.C: raíz simbólica con fs.allow ${explicitAllow ? 'explícito' : 'por defecto'} sirve ESM y revalida dependencias`,
    async () => fixture(async dir => {
      const parent = realpathSync(dir);
      const physical = join(parent, 'physical', 'project');
      const alias = join(parent, 'alias');
      const { dep } = viteFixture(physical);
      mkdirSync(join(parent, 'allowed'));
      symlinkSync(physical, alias, process.platform === 'win32' ? 'junction' : 'dir');
      const server = await createServer({
        root: alias, configFile: false, logLevel: 'silent', plugins: [craftscriptVite()],
        optimizeDeps: { noDiscovery: true, include: [] },
        server: {
          host: '127.0.0.1', port: 0, strictPort: true,
          ...(explicitAllow ? { fs: { allow: ['.', '../allowed'], deny: ['**/private.csc'] } } : {}),
        },
      });
      try {
        await server.listen();
        const normalize = (path: string) => path.replaceAll('\\', '/');
        assert.equal(server.config.root, normalize(physical));
        assert.equal(server.config.server.fs.strict, true);
        const allow = server.config.server.fs.allow;
        assert.ok(allow.includes(normalize(physical)));
        assert.ok(!allow.includes(normalize(parent)));
        if (explicitAllow) {
          assert.ok(allow.includes(normalize(join(parent, 'allowed'))));
          assert.ok(!allow.includes(normalize(join(parent, 'physical'))));
          assert.ok(server.config.server.fs.deny.includes('**/private.csc'));
        }
        const address = server.httpServer!.address();
        assert.ok(address && typeof address !== 'string');
        const url = 'http://127.0.0.1:' + address.port + '/src/main.csc';
        const initial = await request(url);
        assert.equal(initial.status, 200);
        assert.match(initial.headers.get('content-type') ?? '', /javascript/);
        const code = await initial.text();
        assert.match(code, /export const result/);
        assert.doesNotMatch(code, /declare module/);
        assert.match(code, /sourceMappingURL=data:application\/json;base64,/);
        const waitForStatus = async (status: number) => {
          const deadline = Date.now() + 10000;
          let observed = 0;
          while (Date.now() < deadline) {
            const response = await request(url);
            observed = response.status;
            const body = await response.text();
            if (observed === status) {
              if (status === 200) assert.match(response.headers.get('content-type') ?? '', /javascript/);
              return body;
            }
            await new Promise(resolveWait => setTimeout(resolveWait, 100));
          }
          assert.fail(`Esperaba HTTP ${status}, último resultado ${observed}`);
        };
        await new Promise(resolveWait => setTimeout(resolveWait, 200));
        // Editar por el alias (como lo haría el usuario en su editor).
        file(join(alias, 'src', 'con espacio', 'value.csc'), 'export const value="bad";');
        assert.match(await waitForStatus(500), /TYPE_CHECKER_ERROR/);
        // Restaurar por la ruta física: deben observarse ambas escrituras.
        file(dep, 'export const value=20;');
        assert.match(await waitForStatus(200), /export const result/);
      } finally { await server.close(); }
    }));
}

it('I.1.C: el ejemplo HTML de navegador empaqueta y ejecuta el cálculo y el callback', async () => {
  const built = await build({
    root: resolve('examples/vite-app'),
    configFile: false, logLevel: 'silent', plugins: [craftscriptVite()],
    build: { write: false, sourcemap: true, minify: false },
  });
  const result = Array.isArray(built) ? built[0] : built;
  assert.ok(result && 'output' in result);
  const html = result.output.find(file => file.type === 'asset' && file.fileName === 'index.html');
  assert.ok(html?.type === 'asset');
  assert.match(String(html.source), /assets\/[^"]+\.js/);
  const chunk = result.output.find(file => file.type === 'chunk');
  assert.ok(chunk?.type === 'chunk');
  const label = { textContent: '' };
  let click: (() => void) | undefined;
  const button = { addEventListener(event: string, handler: () => void) {
    assert.equal(event, 'click');
    click = handler;
  } };
  // DOM mínimo simulado; no requiere instalar un navegador en npm ni
  // equipara la comprobación JS de esta prueba con una validación visual.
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
