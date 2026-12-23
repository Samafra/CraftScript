import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const compiler=createCompatibleCompiler();
const p=compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(p.diagnostics,[]);
const m=p.moduleOf(path('./main.csc'));
const type=name=>p.types[m.symbols.find(s=>s.name===name).typeId];
for(const name of ['literal','limitado'])assert.equal(type(name).value,42);
for(const name of ['ampliado','elemento'])assert.equal(type(name).name,'number');
assert.equal(p.types[type('registro').properties[0].typeId].name,'number');
const bad=compiler.checkTypesProject(path('./negativo.csc'));
assert.deepEqual(bad.diagnostics.map(d=>d.code),[
  'COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CALL_ARITY'
]);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,2);
console.log('I.5.G: inferencia genérica, literales, restricciones y tres incompatibilidades verificadas.');
