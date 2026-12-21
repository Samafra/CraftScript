import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path = name => fileURLToPath(new URL(name, import.meta.url));
const compiler = createCompatibleCompiler();
const valid = compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(valid.diagnostics, []);
const main = valid.moduleOf(path('./main.csc'));
const type = name => valid.types[main.symbols.find(s => s.name === name && s.space === 'value').typeId];
assert.equal(type('total').name, 'number');
assert.equal(type('exacta').value, 42);
assert.equal(type('mutable').name, 'number');
const invalid = compiler.checkTypesProject(path('./negativo.csc'));
assert.equal(invalid.diagnostics.length, 1);
assert.equal(invalid.diagnostics[0].code, 'COMPATIBLE_TYPE_NOT_ASSIGNABLE');
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size, 2);
console.log('Tipos I.4.E: number, literal 42 y asignabilidad comprobados; caso negativo detectado.');
