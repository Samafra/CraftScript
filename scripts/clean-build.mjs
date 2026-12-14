// Eliminar exclusivamente la salida generada para evitar distribuir JS obsoleto.
import { rmSync } from 'node:fs';
rmSync(new URL('../build', import.meta.url), { recursive: true, force: true });
