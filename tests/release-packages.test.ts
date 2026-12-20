import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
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

it('H: metadatos de Finder solo se excluyen del build local y de su copia al VSIX', () => {
  const temp = mkdtempSync(join(tmpdir(), 'craft-release-finder-'));
  try {
    const source = join(temp, 'build');
    const destination = join(temp, 'extension', 'build');
    mkdirSync(join(source, 'binder'), { recursive: true });
    writeFileSync(join(source, 'index.js'), 'export {};');
    writeFileSync(join(source, 'index.d.ts'), 'export {};');
    writeFileSync(join(source, 'binder', 'model.js'), 'export {};');
    writeFileSync(join(source, 'binder', 'model.d.ts'), 'export {};');
    writeFileSync(join(source, '.DS_Store'), 'Finder');
    writeFileSync(join(source, 'binder', '.DS_Store'), 'Finder anidado');
    writeFileSync(join(source, 'inesperado.txt'), 'no se debe ocultar');
    const helper = pathToFileURL(resolve('scripts/release-files.mjs')).href;
    const code = `import assert from 'node:assert/strict';
      import {filesIn,copyLocalBuild} from ${JSON.stringify(helper)};
      const [source,destination] = process.argv.slice(1);
      const local = filesIn(source,{localBuild:true});
      const strict = filesIn(source);
      assert.deepEqual([...local.keys()].sort(), [
        'binder/model.d.ts','binder/model.js','index.d.ts','index.js','inesperado.txt'
      ]);
      assert.deepEqual([...strict.keys()].filter(name=>name.endsWith('.DS_Store')).sort(),
        ['.DS_Store','binder/.DS_Store']);
      copyLocalBuild(source,destination);
      assert.deepEqual(filesIn(destination),local);
      assert.equal(strict.get('.DS_Store').toString(),'Finder');
      assert.equal(strict.get('binder/.DS_Store').toString(),'Finder anidado');
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', code, source, destination], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
