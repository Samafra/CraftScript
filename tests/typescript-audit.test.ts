import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { it } from 'node:test';

const { hasTypeScriptDiagnostic } = await import(
  pathToFileURL(resolve('scripts/audit-diagnostics.mjs')).href
) as { hasTypeScriptDiagnostic(stdout: string, stderr: string): boolean };

it('I.0: reconoce TS2322 con ANSI entre la palabra error y el código, en los dos canales', () => {
  // Reproduce el diagnóstico real de TypeScript 7 observado en macOS.
  const colored = '\x1b[96mmain.ts\x1b[0m:\x1b[93m1\x1b[0m:\x1b[93m14\x1b[0m - \x1b[91merror\x1b[0m\x1b[90m TS2322: \x1b[0mType string is not assignable to type number.\n';
  assert.doesNotMatch(colored, /error TS\d+:/);
  assert.equal(hasTypeScriptDiagnostic(colored, ''), true);
  assert.equal(hasTypeScriptDiagnostic('', colored), true);
  assert.equal(hasTypeScriptDiagnostic('main.ts(1,14): error TS2322: incompatibilidad', ''), true);
  assert.equal(hasTypeScriptDiagnostic('', 'Error: spawn tsc ENOENT'), false);
  assert.equal(hasTypeScriptDiagnostic('error', ' TS2322:'), false); // no unir canales
});

it('I.0: el oráculo TypeScript real se reconoce en modo pretty y en modo plano', () => {
  const root = mkdtempSync(join(tmpdir(), 'craftscript-ts-diagnostic-'));
  try {
    const source = join(root, 'main.ts');
    writeFileSync(source, 'export const n:number="x";\n');
    const tsc = resolve('node_modules/typescript/bin/tsc');
    const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: '1', TERM: 'xterm-256color' };
    delete env.NO_COLOR;
    delete env.NODE_DISABLE_COLORS;
    for (const pretty of ['true', 'false']) {
      const result = spawnSync(process.execPath, [tsc, '--noEmit', '--strict',
        '--pretty', pretty, source], { cwd: root, env, encoding: 'utf8', timeout: 25_000 });
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      assert.notEqual(result.status, 0, 'El oráculo debe rechazar la asignación');
      assert.match(result.stdout + result.stderr, /TS2322:/);
      assert.equal(hasTypeScriptDiagnostic(result.stdout, result.stderr), true);
      if (pretty === 'false') assert.doesNotMatch(result.stdout, /\x1b\[/);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
