import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const compiler=createCompatibleCompiler();
const p=compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(p.diagnostics,[]);
const module=p.moduleOf(path('./main.csc'));
for(const name of ['desdeVariable','desdeLlamada','desdeConstructor','desdeObjeto','desdeContrato','desdeTupla','directo']){
  const fact=module.symbols.find(s=>s.name===name&&s.space==='value');
  assert.ok(fact,name);assert.equal(p.types[fact.typeId].name,'number',name);
}
const bad=compiler.checkTypesProject(path('./negativo.csc'));
assert.deepEqual(bad.diagnostics.map(d=>d.code),Array(4).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
assert.deepEqual(bad.diagnostics.map(d=>d.operation),['initializer','argument','argument','satisfies']);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,2);
console.log('I.5.I: seis parámetros contextuales y cuatro incompatibilidades verificadas.');
