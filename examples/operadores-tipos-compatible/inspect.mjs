import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const compiler=createCompatibleCompiler();
const p=compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(p.diagnostics,[]);
const module=p.moduleOf(path('./main.csc'));
const type=(name,space='value')=>p.types[module.symbols.find(s=>s.name===name&&s.space===space).typeId];
for(const name of ['resultado','posicion','detalle','primero'])assert.equal(type(name).name,'number',name);
assert.equal(type('ValorConfig','type').kind,'literal');
assert.equal(type('literal').value,42);
const keys=type('Campo','type');
assert.equal(keys.kind,'union');
assert.deepEqual(keys.members.map(id=>p.types[id]).map(t=>t.literalKind+':'+t.value).sort(),
  ['number:0','string:detalle','string:etiqueta','string:id']);
const bad=compiler.checkTypesProject(path('./negativo.csc'));
assert.deepEqual(bad.diagnostics.map(d=>d.code),[
  ...Array(3).fill('COMPATIBLE_INVALID_TYPE_INDEX'),...Array(2).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE')
]);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,1);
console.log('I.5.J: claves, índices, literales y cinco incompatibilidades verificadas.');
