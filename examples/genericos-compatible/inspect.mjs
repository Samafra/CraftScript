import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const compiler=createCompatibleCompiler();
const p=compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(p.diagnostics,[]);
const m=p.moduleOf(path('./main.csc'));
const type=name=>p.types[m.symbols.find(s=>s.name===name).typeId];
assert.equal(type('CajaNumero').kind,'object');
assert.equal(type('ParNumero').kind,'object');
for(const name of ['resultado','aplicacion'])assert.equal(type(name).name,'number');
assert.equal(type('literal').value,42);
assert.equal(type('especializada').kind,'function');
const bad=compiler.checkTypesProject(path('./negativo.csc'));
assert.deepEqual(bad.diagnostics.map(d=>d.code),[
  'COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_ARGUMENT_ARITY',
  'COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE'
]);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,2);
console.log('I.5.F: sustitución explícita, restricciones, defaults y cinco incompatibilidades verificadas.');
