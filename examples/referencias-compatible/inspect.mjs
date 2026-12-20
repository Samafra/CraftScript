import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveCompatibleSource } from '../../build/index.js';

const path = fileURLToPath(new URL('./main.csc', import.meta.url));
const result = resolveCompatibleSource(readFileSync(path, 'utf8'), path);
assert.deepEqual(result.diagnostics, []);
const datos = result.references.filter(r => r.name === 'Datos');
assert.deepEqual(datos.map(r => r.matchedSpace), ['type', 'value', 'type']);
assert.ok(datos.every(r => r.status === 'resolved' && r.symbolId === datos[0].symbolId));
assert.equal(result.references.find(r => r.name === 'base').status, 'resolved');
assert.equal(result.references.find(r => r.name === 'console').status, 'unresolved');
assert.equal(result.references.filter(r => r.status !== 'resolved').length, 1);
console.log('Resolución I.4.B: referencias locales correctas; console pendiente de librerías.');
