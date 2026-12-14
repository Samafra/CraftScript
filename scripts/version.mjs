// package.json es la única fuente de verdad. npm version actualiza el lock;
// este script sincroniza el manifiesto de VS Code sin crear commits ni tags.
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, root), 'utf8'));
const manifest = read('package.json');
const lock = read('package-lock.json');
const extensionPath = new URL('vscode-craftscript/package.json', root);
const extension = read('vscode-craftscript/package.json');

if (process.argv[2] === '--sync') {
  extension.version = manifest.version;
  writeFileSync(extensionPath, JSON.stringify(extension, null, 2) + '\n');
}
if (lock.version !== manifest.version || lock.packages[''].version !== manifest.version ||
    extension.version !== manifest.version) {
  console.error('Versiones desincronizadas: ejecuta npm install --package-lock-only y npm run sync:version.');
  process.exitCode = 1;
}
