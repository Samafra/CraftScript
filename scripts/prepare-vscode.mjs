// Ensambla un servidor autocontenido, sin dependencias de ejecución externas.
import { cpSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = join(root, 'vscode-craftscript', 'build');
rmSync(destination, { recursive: true, force: true });
mkdirSync(destination, { recursive: true });
cpSync(join(root, 'build'), destination, { recursive: true });
cpSync(join(root, 'LICENSE'), join(root, 'vscode-craftscript', 'LICENSE'));
cpSync(join(root, 'CHANGELOG.md'), join(root, 'vscode-craftscript', 'CHANGELOG.md'));
writeFileSync(join(destination, 'package.json'), '{"type":"module"}\n');
