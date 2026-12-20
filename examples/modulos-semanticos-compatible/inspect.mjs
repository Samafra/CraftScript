import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path = fileURLToPath(new URL('./main.csc', import.meta.url));
const compiler = createCompatibleCompiler();
const project = compiler.resolveProject(path);
assert.deepEqual(project.diagnostics, []);
assert.equal(project.modules.length, 4);
assert.equal(compiler.checkProject(path).modules.size, 3);

const main = project.moduleOf(path);
const expected = [['Registro', 'modelo.csc', 'Registro', 'type'], ['Datos.doble', 'datos.csc', 'doble', 'value']];
for (const [name, file, symbol, space] of expected) {
  const ref = main.binding.references.find(r => r.path.join('.') === name);
  const linked = main.references[ref.id];
  assert.equal(linked.resolution.status, 'resolved');
  assert.equal(linked.matchedSpace, space);
  const target = linked.resolution.target;
  assert.equal(target.filePath, fileURLToPath(new URL('./' + file, import.meta.url)));
  assert.equal(project.moduleOf(target.filePath).binding.symbols[target.symbolId].name, symbol);
}
console.log('Resolución I.4.D: 4 módulos semánticos, 3 de ejecución; símbolos enlazados correctamente.');
