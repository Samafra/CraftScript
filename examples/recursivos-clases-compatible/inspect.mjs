import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createCompatibleCompiler} from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const compiler=createCompatibleCompiler();
const p=compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(p.diagnostics,[]);
const module=p.moduleOf(path('./main.csc'));
const type=(name,space='value')=>p.types[module.symbols.find(s=>s.name===name&&s.space===space).typeId];
assert.equal(type('Numero','type').value,42);
assert.equal(type('caja').kind,'class-instance');
assert.equal(p.types[type('caja').typeArgumentIds[0]].name,'number');
assert.equal(type('resultado').name,'number');
assert.ok(p.types.some(t=>t.kind==='recursive'));
const bad=compiler.checkTypesProject(path('./negativo.csc'));
assert.deepEqual(bad.diagnostics.map(d=>d.code),Array(3).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,2);
console.log('I.5.O: recursión guardada, clases genéricas e inferencia verificadas.');
