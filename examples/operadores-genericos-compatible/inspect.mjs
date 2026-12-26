import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const compiler=createCompatibleCompiler();
const p=compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(p.diagnostics,[]);
const module=p.moduleOf(path('./main.csc'));
const type=(name,space='value')=>p.types[module.symbols.find(s=>s.name===name&&s.space===space).typeId];
assert.equal(type('inferido').name,'number');
for(const name of ['literal','explicito','directo','valor','restringido']){
  assert.equal(type(name).kind,'literal',name);assert.equal(type(name).value,42,name);
}
const keys=type('Campo','type');assert.equal(keys.kind,'union');
assert.deepEqual(keys.members.map(id=>p.types[id].value).sort(),['etiqueta','id']);
const model=p.moduleOf(path('./modelo.csc'));
const generic=p.types[model.symbols.find(s=>s.name==='Valor'&&s.space==='type').typeId];
assert.equal(generic.kind,'generic');assert.equal(p.types[generic.bodyTypeId].kind,'indexed-access');
const bad=compiler.checkTypesProject(path('./negativo.csc'));
assert.deepEqual(bad.diagnostics.map(d=>d.code),Array(5).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
assert.deepEqual(bad.diagnostics.map(d=>d.operation),['type-argument','type-argument','type-argument','argument','initializer']);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,2);
console.log('I.5.K: operadores dependientes, especializaciones y cinco incompatibilidades verificadas.');
