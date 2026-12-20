import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveCompatibleSource } from '../../build/index.js';

const path = fileURLToPath(new URL('./main.csc', import.meta.url));
const result = resolveCompatibleSource(readFileSync(path, 'utf8'), path);
assert.deepEqual(result.diagnostics, []);
assert.equal(result.aliases.length, 2);
assert.ok(result.aliases.every(a => a.target.status === 'resolved'));
assert.equal(result.aliases[0].target.symbolId, result.aliases[1].target.symbolId);
for (const [name, space] of [['Tipo', 'type'], ['doble', 'value']]) {
  const ref = result.references.find(r => r.path.join('.') === 'Publico.' + name);
  assert.equal(ref.target.status, 'resolved');
  assert.equal(ref.target.matchedSpace, space);
  assert.equal(result.symbols[ref.target.symbolId].name, name);
  assert.equal(ref.qualifiedTailDeferred, false);
}
assert.equal(result.references.find(r => r.path.join('.') === 'resultado.valor').target.status, 'deferred-member');
console.log('Resolución I.4.C: miembros y alias locales correctos.');
