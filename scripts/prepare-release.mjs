// Generación local de una candidata. No publica, etiqueta, instala globalmente
// ni altera ramas. Solo mueve artefactos a dist cuando ambos han sido probados.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, manifest, releasePaths, checksumText, verifyArtifactPair, npm, successful } from './verify-release.mjs';

const dist = join(root, 'dist');
mkdirSync(dist, { recursive: true });
const staging = mkdtempSync(join(dist, '.candidate-'));
const paths = releasePaths(staging);
try {
  assert.equal(process.argv.length, 2, 'Uso: npm run release:prepare');
  for (const script of ['check:release', 'typecheck', 'build', 'test']) {
    successful(npm(['run', script], { stdio: 'inherit' }), script);
  }
  successful(npm(['pack', '--pack-destination', staging], { stdio: 'inherit' }), 'npm pack');
  successful(npm(['run', 'package:vscode', '--', '--out-dir', staging], { stdio: 'inherit' }), 'package:vscode');
  await verifyArtifactPair(paths, { compareBuild: true });
  writeFileSync(paths.checksums, checksumText(paths));
  const destination = releasePaths(dist);
  // Mover las sumas al final: si falla un movimiento, release:verify nunca
  // aprobará una pareja incompleta o mezclada con una anterior.
  for (const key of ['cli', 'vsix', 'checksums']) renameSync(paths[key], destination[key]);
  console.log(`Candidata ${manifest.version} preparada localmente:\n${Object.values(destination).join('\n')}`);
} catch (error) {
  console.error(`Preparación de release: ${error.message}`);
  process.exitCode = 1;
} finally {
  rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
}
