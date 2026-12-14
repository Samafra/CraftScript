import { readFileSync } from 'node:fs';

// La versión vive en el manifiesto del paquete, tanto en el código fuente
// como en el CLI instalado y en el servidor incluido en la extensión.
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
export const VERSION = manifest.version;
