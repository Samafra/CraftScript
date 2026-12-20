import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bindCompatibleSource } from '../../build/index.js';

const path = fileURLToPath(new URL('./main.csc', import.meta.url));
const model = bindCompatibleSource(readFileSync(path, 'utf8'), path);
assert.deepEqual(model.diagnostics, []);
const datos = model.ownSymbol(model.rootScopeId, 'Datos', 'type');
assert.ok(datos);
assert.equal(datos.id, model.ownSymbol(model.rootScopeId, 'Datos', 'value').id);
assert.equal(datos.declarations.length, 2);
const estado = model.ownSymbol(model.rootScopeId, 'Estado', 'namespace');
assert.ok(estado);
const bodies = model.scopes.filter(s => s.kind === 'namespace-body' && s.ownerSymbolId === estado.id);
assert.equal(bodies.length, 2);
assert.equal(bodies[0].sharedScopeId, bodies[1].sharedScopeId);
assert.notEqual(model.ownSymbol(bodies[0].id, 'privado', 'value').id,
  model.ownSymbol(bodies[1].id, 'privado', 'value').id);
assert.ok(model.ownSymbol(bodies[0].sharedScopeId, 'doble', 'value'));
console.log('Binder I.4.A: 0 diagnósticos; valor/tipo y ámbitos correctos.');
