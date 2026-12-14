// Usar la versión de VSCE fijada en el lockfile, sin publicar en Marketplace.
import { mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const args = process.argv.slice(2);
assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--out-dir' && args[1]),
  'Uso: npm run package:vscode -- [--out-dir directorio]');
const directory = args.length ? resolve(args[1]) : join(root, 'dist');
const out = join(directory, `craftscript-lang-${version}.vsix`);
mkdirSync(directory, { recursive: true });
const cli = join(root, 'node_modules', '@vscode', 'vsce', 'vsce');
const result = spawnSync(process.execPath, [cli, 'package', '--no-dependencies', '--out', out], {
  cwd: join(root, 'vscode-craftscript'), stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
