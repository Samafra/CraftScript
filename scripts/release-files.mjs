// Inventario estricto de archivos regulares; la excepción de Finder se
// aplica exclusivamente a la salida local, nunca a los paquetes instalados.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

export function filesIn(directory, { localBuild = false } = {}) {
  const result = new Map();
  function visit(current) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else {
        assert.ok(entry.isFile(), `Entrada no regular en el paquete: ${path}`);
        // Finder puede recrear este archivo incluso después de limpiar build.
        if (localBuild && entry.name === '.DS_Store') continue;
        result.set(relative(directory, path).split(sep).join('/'), readFileSync(path));
      }
    }
  }
  visit(directory);
  return result;
}

// Copiar el mismo inventario local que comprueba el verificador de release,
// sin arrastrar metadatos de Finder ni ocultar otros archivos imprevistos.
export function copyLocalBuild(source, destination) {
  for (const [name, bytes] of filesIn(source, { localBuild: true })) {
    const path = join(destination, ...name.split('/'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  }
}
