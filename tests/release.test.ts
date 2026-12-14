import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { it } from 'node:test';
import { compileProject } from '../src/compiler.js';
import { formatCraftScript } from '../src/formatter/formatter.js';
import { VERSION } from '../src/version.js';

it('Auditoría F: versión única, ejemplos clasificados, sintaxis JS y equivalencia de formato', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const extension = JSON.parse(readFileSync('vscode-craftscript/package.json', 'utf8'));
  assert.equal(VERSION, pkg.version);
  assert.equal(lock.version, VERSION);
  assert.equal(lock.packages[''].version, VERSION);
  assert.equal(extension.version, VERSION);
  assert.equal(pkg.license, extension.license);
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0);

  const temp = mkdtempSync(join(tmpdir(), 'craft-release-'));
  const env = { ...process.env, NO_COLOR: '1' };
  delete (env as NodeJS.ProcessEnv).FORCE_COLOR;
  try {
    writeFileSync(join(temp, 'package.json'), '{"type":"module"}');
    const examples = resolve('examples');
    const positives = readdirSync(examples).filter(file => file.endsWith('.csc') && file !== 'error_runtime.csc');
    const failed = resolve('examples/negativos/push_tipo_incompatible.csc');
    assert.throws(() => compileProject(failed), /incompatible/);
    const files = [...positives, 'error_runtime.csc'];
    // Formatear todos los módulos en memoria, también los importados.
    const overrides = new Map(files.map(file => {
      const path = join(examples, file);
      const formatted = formatCraftScript(readFileSync(path, 'utf8'));
      assert.equal(formatCraftScript(formatted), formatted, file);
      return [path, formatted];
    }));

    for (const file of files) {
      const path = join(examples, file);
      const project = compileProject(path);
      const formatted = compileProject(path, overrides);
      for (const [modulePath, mod] of project.modules) {
        assert.ok(mod.jsCode.startsWith(`// Generado automáticamente por CraftScript v${VERSION}\n`));
        // La salida puede contener coordenadas de origen para los errores
        // de acceso a arrays. Comparar comportamiento, no esas coordenadas.
        for (const source of [mod, formatted.modules.get(modulePath)!]) {
          const syntax = spawnSync(process.execPath, ['--input-type=module', '--check'], {
            input: source.jsCode, encoding: 'utf8', env,
          });
          assert.equal(syntax.status, 0, `${file}: ${syntax.stderr}`);
        }
      }
      const run = (graph: ReturnType<typeof compileProject>) => {
        for (const [modulePath, mod] of graph.modules) {
          const output = relative(graph.commonRoot, modulePath).replace(/\.csc$/, '.js');
          writeFileSync(join(temp, output), mod.jsCode);
        }
        return spawnSync(process.execPath, [join(temp, basename(path, '.csc') + '.js')], {
          cwd: temp, env, encoding: 'utf8', timeout: 5000,
        });
      };
      const originalRun = run(project);
      const formattedRun = run(formatted);
      if (file === 'error_runtime.csc') {
        assert.notEqual(originalRun.status, 0);
        assert.notEqual(formattedRun.status, 0);
        assert.match(originalRun.stderr, /RangeError/);
        assert.match(formattedRun.stderr, /RangeError/);
      } else {
        assert.equal(originalRun.status, 0, `${file}: ${originalRun.stderr}`);
        assert.equal(formattedRun.status, 0, `${file}: ${formattedRun.stderr}`);
        assert.equal(formattedRun.stdout, originalRun.stdout, file);
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
