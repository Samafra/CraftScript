import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { it } from 'node:test';

const verifier = resolve('scripts/verify-release.mjs');
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const cliName = `craftscript-${version}.tgz`;
const vsixName = `craftscript-lang-${version}.vsix`;

it('H: hashes versionados y rechazo de artefactos modificados antes de instalar', () => {
  const temp = mkdtempSync(join(tmpdir(), 'craft-release-checksum-'));
  try {
    const cli = Buffer.from('tarball de prueba');
    const vsix = Buffer.from('vsix de prueba');
    const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
    writeFileSync(join(temp, cliName), cli);
    writeFileSync(join(temp, vsixName), vsix);
    const expected = `${hash(cli)}  ${cliName}\n${hash(vsix)}  ${vsixName}\n`;
    const checksums = join(temp, `SHA256SUMS-${version}.txt`);
    writeFileSync(checksums, expected);
    // Importar el helper real sin ejecutar instalación o regenerar dist.
    const code = `import {releasePaths,checksumText,verifyChecksums} from ${JSON.stringify(pathToFileURL(verifier).href)};
      const p=releasePaths(process.argv[1]);verifyChecksums(p);process.stdout.write(checksumText(p));`;
    const verified = spawnSync(process.execPath, ['--input-type=module', '-e', code, temp], { encoding: 'utf8' });
    assert.equal(verified.status, 0, verified.stderr);
    assert.equal(verified.stdout, expected);
    writeFileSync(join(temp, vsixName), 'paquete alterado');
    const corrupt = spawnSync(process.execPath, [verifier, '--dir', temp], { encoding: 'utf8' });
    assert.equal(corrupt.status, 1, corrupt.stderr);
    assert.match(corrupt.stderr, /SHA-256 no coinciden/);
    assert.doesNotMatch(corrupt.stdout, /instalación aislada/);
    // Repetir con el tarball ausente: no se puede aprobar una pareja parcial.
    rmSync(join(temp, cliName));
    const missing = spawnSync(process.execPath, [verifier, '--dir', temp], { encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /ENOENT/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

it('H: versión y changelog comunes, extracción como dependencia exclusiva de desarrollo', () => {
  const root = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const extension = JSON.parse(readFileSync('vscode-craftscript/package.json', 'utf8'));
  assert.equal(root.version, lock.version);
  assert.equal(root.version, lock.packages[''].version);
  assert.equal(root.version, extension.version);
  assert.ok(root.files.includes('CHANGELOG.md'));
  assert.ok(root.files.includes('ARQUITECTURA.md'));
  assert.ok(readFileSync('CHANGELOG.md', 'utf8').includes(`## ${version} `));
  assert.equal(root.devDependencies.yauzl, lock.packages[''].devDependencies.yauzl);
  assert.equal(root.devDependencies.yauzl, lock.packages['node_modules/yauzl'].version);
  assert.equal(lock.packages['node_modules/yauzl'].dev, true);
  assert.equal(Object.keys(root.dependencies ?? {}).length, 0);
});
