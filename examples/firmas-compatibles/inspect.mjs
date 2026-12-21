import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path = name => fileURLToPath(new URL(name, import.meta.url));
const compiler = createCompatibleCompiler();
const valid = compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(valid.diagnostics, []);
const main = valid.moduleOf(path('./main.csc'));
const type = name => valid.types[main.symbols.find(s => s.name === name && s.space === 'value').typeId];
assert.equal(type('identidad').kind, 'function');
assert.equal(type('resultado').name, 'number');
assert.equal(type('calculadora').kind, 'object');
assert.equal(valid.types[type('calculadora').properties[0].typeId].kind, 'function');
const invalid = compiler.checkTypesProject(path('./negativo.csc'));
assert.deepEqual(invalid.diagnostics.map(d => d.code), [
  'COMPATIBLE_TYPE_NOT_ASSIGNABLE', 'COMPATIBLE_TYPE_NOT_ASSIGNABLE',
  'COMPATIBLE_CALL_ARITY', 'COMPATIBLE_ABSTRACT_CONSTRUCT',
]);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size, 1);
console.log('Firmas I.4.G: parámetros, métodos, retornos y llamadas comprobados; 4 incompatibilidades detectadas.');
