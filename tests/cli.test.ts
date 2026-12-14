import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';

const cli = resolve('src/cli.ts');
const tsx = import.meta.resolve('tsx');

function fixture(run: (root: string, temp: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'craft-cli-test-'));
  const temp = join(root, 'temp');
  mkdirSync(temp);
  try {
    run(root, temp);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function file(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

// console.log colorea números con FORCE_COLOR aunque stdout esté capturado.
// Los tests comparan texto exacto, no una representación decorada de Node.
// No alteramos process.env ni la configuración de colores de CraftScript.
function plainEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra, NO_COLOR: '1', NODE_DISABLE_COLORS: '1' };
  delete env.FORCE_COLOR;
  return env;
}

function craft(cwd: string, temp: string, ...args: string[]) {
  // La carga absoluta de tsx permite ejecutar craftc desde un cwd distinto
  // al del compilador, igual que el binario instalado.
  return spawnSync(process.execPath, ['--import', tsx, cli, ...args], {
    cwd, encoding: 'utf8', env: plainEnv({ TMPDIR: temp, TMP: temp, TEMP: temp }),
  });
}

function assertClean(temp: string): void {
  assert.deepEqual(readdirSync(temp).filter(name => name.startsWith('craftscript-')), []);
}

function packageFixture(dir: string, answer: number): void {
  file(join(dir, 'package.json'), JSON.stringify({
    name: 'fixture-esm', type: 'module',
    exports: { '.': { import: './esm.mjs', require: './cjs.cjs' }, './public': './esm.mjs' },
  }));
  file(join(dir, 'esm.mjs'), `export const answer = ${answer};`);
  file(join(dir, 'cjs.cjs'), 'module.exports = { answer: -999 };');
}

describe('Auditoría D: módulos y CLI', () => {
  it('run y build resuelven paquetes ESM locales respetando exports desde un cwd ajeno', () => fixture((root, temp) => {
    const project = join(root, 'project con espacio');
    file(join(project, 'package.json'), '{"type":"module"}');
    packageFixture(join(project, 'node_modules', 'fixture-esm'), 42);
    const entry = join(project, 'main.csc');
    const source = `
      declare module "fixture-esm" { const answer: number; }
      declare module "fixture-esm/public" { const answer: number; }
      import { answer } from "fixture-esm";
      import { answer as sub } from "fixture-esm/public";
      print(answer + sub);
    `;
    file(entry, source);
    const run = craft(root, temp, 'run', entry);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), '84');
    const out = join(project, 'dist', 'renamed.js');
    const build = craft(root, temp, 'build', entry, '-o', out);
    assert.equal(build.status, 0, build.stderr);
    const built = spawnSync(process.execPath, [out], { cwd: root, encoding: 'utf8', env: plainEnv() });
    assert.equal(built.status, 0, built.stderr);
    assert.equal(built.stdout, run.stdout);
    assert.equal(readFileSync(entry, 'utf8'), source);
    assertClean(temp);
  }));

  it('run conserva el origen de cada módulo, aliases de package.json y JS relativo', () => fixture((root, temp) => {
    const project = join(root, 'project');
    file(join(project, 'package.json'), JSON.stringify({
      name: 'fixture-project', type: 'module', exports: './local.mjs',
      imports: { '#local': './local.mjs' },
    }));
    file(join(project, 'local.mjs'), 'export const value = 5;');
    packageFixture(join(project, 'node_modules', 'fixture-esm'), 10);
    packageFixture(join(project, 'nested', 'node_modules', 'fixture-esm'), 20);

    file(join(project, 'nested', 'worker.csc'), `
      declare module "fixture-esm" { const answer: number; }
      import { answer } from "fixture-esm";
      export const nested = answer;
    `);
    const main = join(project, 'main.csc');
    file(main, `
      declare module "fixture-esm" { const answer: number; }
      declare module "#local" { const value: number; }
      declare module "fixture-project" { const value: number; }
      declare module "./local.mjs" { const value: number; }
      import { answer } from "fixture-esm";
      import { value as a } from "#local";
      import { value as b } from "fixture-project";
      import { value as c } from "./local.mjs";
      import { nested } from "./nested/worker";
      print(answer + nested + a + b + c);
    `);

    // macOS suele usar un alias /var -> /private/var para el temporal.
    // Reproducir esa canonicalización también en las pruebas POSIX.
    let effectiveTemp = temp;
    if (process.platform !== 'win32') {
      effectiveTemp = join(root, 'alias-temp');
      symlinkSync(temp, effectiveTemp, 'dir');
    }
    const result = craft(root, effectiveTemp, 'run', main);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '45');
    assertClean(temp);
  }));

  it('run limpia los temporales y propaga fallos, códigos y señales del hijo', () => fixture((root, temp) => {
    const main = join(root, 'main.csc');
    for (const [source, expected] of [
      ['print("ok");', 0],
      ['throw "fallo deliberado";', 1],
      ['declare struct Process { fn exit(code: number): void; } declare const process: Process; process.exit(7);', 7],
      ['declare module "missing-craft-fixture" { const x: number; } import { x } from "missing-craft-fixture"; print(x);', 1],
      ['let = ;', 1],
    ] as const) {
      file(main, source);
      const result = craft(root, temp, 'run', main);
      assert.equal(result.status, expected, result.stderr);
      assertClean(temp);
      assert.equal(readFileSync(main, 'utf8'), source);
    }
    if (process.platform !== 'win32') {
      file(main, 'declare struct Process { pid: number; fn kill(pid: number, signal: string): boolean; } declare const process: Process; process.kill(process.pid, "SIGTERM");');
      const signaled = craft(root, temp, 'run', main);
      assert.equal(signaled.status, 143, signaled.stderr);
      assert.match(signaled.stderr, /SIGTERM/);
      assertClean(temp);
    }
  }));

  it('build conserva los enlaces de un grafo multiarchivo y rechaza una salida .js ambigua sin escribir', () => fixture((root, temp) => {
    file(join(root, 'package.json'), '{"type":"module"}');
    const main = join(root, 'src', 'deep', 'main.csc');
    file(main, 'import { x } from "../lib #%.csc"; import { y } from "../worker.js"; print(x + y);');
    file(join(root, 'src', 'lib #%.csc'), 'export const x = 7;');
    file(join(root, 'src', 'worker.js.csc'), 'export const y = 8;');
    const out = join(root, 'out');
    const rejected = craft(root, temp, 'build', main, '-o', join(out, 'entry.js'));
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.match(rejected.stderr, /multiarchivo/);
    assert.equal(existsSync(out), false);

    const build = craft(root, temp, 'build', main, '-o', out);
    assert.equal(build.status, 0, build.stderr);
    const generated = join(out, 'deep', 'main.js');
    assert.ok(existsSync(join(out, 'lib #%.js')));
    assert.ok(existsSync(join(out, 'worker.js.js')));
    assert.match(readFileSync(generated, 'utf8'), /lib%20%23%25\.js/);
    const direct = spawnSync(process.execPath, ['--enable-source-maps', generated], { encoding: 'utf8', cwd: root, env: plainEnv() });
    assert.equal(direct.status, 0, direct.stderr);
    const run = craft(root, temp, 'run', main);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, direct.stdout);
    assert.equal(run.stdout.trim(), '15');
    assertClean(temp);
  }));

  it('build renombra una entrada única, aplica --no-map y no sobrescribe código ajeno', () => fixture((root, temp) => {
    file(join(root, 'package.json'), '{"type":"module"}');
    const main = join(root, 'main.csc');
    file(main, 'print(1);');
    const out = join(root, 'dist', 'name #%.js');
    let build = craft(root, temp, 'build', main, '--out', out);
    assert.equal(build.status, 0, build.stderr);
    assert.match(readFileSync(out, 'utf8'), /sourceMappingURL=name%20%23%25\.js\.map/);
    const map = JSON.parse(readFileSync(out + '.map', 'utf8'));
    assert.equal(map.file, 'name #%.js');
    assert.equal(map.sources[0], '../main.csc');

    file(main, 'print(2);');
    build = craft(root, temp, 'build', main, '-o', out, '--no-map');
    assert.equal(build.status, 0, build.stderr);
    assert.doesNotMatch(readFileSync(out, 'utf8'), /sourceMappingURL/);
    // --no-map no elimina archivos existentes.
    assert.equal(existsSync(out + '.map'), true);
    const clean = join(root, 'dist', 'clean.js');
    assert.equal(craft(root, temp, 'build', main, '--no-map', '-o', clean).status, 0);
    assert.equal(existsSync(clean + '.map'), false);

    const unrelated = join(root, 'dist', 'user.js');
    file(unrelated, 'export const userCode = 123;');
    const rejected = craft(root, temp, 'build', main, '-o', unrelated);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /no generado/);
    assert.equal(readFileSync(unrelated, 'utf8'), 'export const userCode = 123;');
    assert.equal(existsSync(unrelated + '.map'), false);
    // La URL del mapa debe funcionar también con nombres que contienen
    // espacios y caracteres reservados de URL.
    file(main, 'const a: number[] = []; print(a[0]);');
    assert.equal(craft(root, temp, 'build', main, '-o', out).status, 0);
    const failed = spawnSync(process.execPath, ['--enable-source-maps', out], { encoding: 'utf8', env: plainEnv() });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /main\.csc:1/);
  }));

  it('rechaza opciones de build en otros comandos y comprueba archivos externos sin alterar el specifier', () => fixture((root, temp) => {
    file(join(root, 'package.json'), '{"type":"module"}');
    const main = join(root, 'main.csc');
    const original = 'declare module "./helper.mjs" { const x: number; } import { x } from "./helper.mjs"; print(x);';
    file(main, original);
    file(join(root, 'helper.mjs'), 'export const x = 3;');
    const out = join(root, 'main.js');
    const illegal = [
      ['run', main, '-o', out],
      ['run', main, '--no-map'],
      ['check', main, '--out', out],
      ['fmt', main, '--no-map'],
    ];
    for (const args of illegal) {
      const result = craft(root, temp, ...args);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Opción desconocida/);
      assert.equal(readFileSync(main, 'utf8'), original);
    }
    const build = craft(root, temp, 'build', main, '-o', out);
    assert.equal(build.status, 0, build.stderr);
    assert.match(readFileSync(out, 'utf8'), /from "\.\/helper\.mjs";/);
    const direct = spawnSync(process.execPath, [out], { encoding: 'utf8', cwd: root, env: plainEnv() });
    const run = craft(root, temp, 'run', main);
    assert.equal(direct.status, 0, direct.stderr);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, direct.stdout);
    assert.equal(run.stdout.trim(), '3');
    file(join(root, 'helper.csc'), 'export const y = 2;');
    file(main, 'declare module "./helper.js" { const x: number; } import { x } from "./helper.js"; import { y } from "./helper.csc"; print(x + y);');
    const ambiguous = craft(root, temp, 'run', main);
    assert.equal(ambiguous.status, 1);
    assert.match(ambiguous.stderr, /colisiona/);
    assertClean(temp);
  }));
});
