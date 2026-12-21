import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path = name => fileURLToPath(new URL(name, import.meta.url));
const compiler = createCompatibleCompiler();
const valid = compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(valid.diagnostics, []);
const main = valid.moduleOf(path('./main.csc'));
const type = (name, space='value') => valid.types[main.symbols.find(s => s.name === name && s.space === space).typeId];
const instance = type('Fila','type'), ctor = type('Fila');
assert.equal(instance.kind,'class-instance');
assert.equal(ctor.kind,'class-constructor');
assert.equal(ctor.instanceTypeId,instance.id);
assert.equal(type('fila').id,instance.id);
assert.equal(type('resultado').name,'number');
assert.equal(instance.members.find(m=>m.name==='id').readonly,true);
assert.equal(ctor.members.find(m=>m.name==='categoria').static,true);
const invalid = compiler.checkTypesProject(path('./negativo.csc'));
assert.deepEqual(invalid.diagnostics.map(d=>d.code),[
  'COMPATIBLE_CLASS_ABSTRACT_MEMBER','COMPATIBLE_ABSTRACT_CONSTRUCT','COMPATIBLE_TYPE_NOT_ASSIGNABLE',
  'COMPATIBLE_CLASS_READONLY','COMPATIBLE_CLASS_MEMBER_ACCESS'
]);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,1);
console.log('Clases I.4.H: instancia, constructor, miembros y herencia comprobados; 5 incompatibilidades detectadas.');
