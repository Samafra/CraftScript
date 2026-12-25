import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const compiler=createCompatibleCompiler();
const p=compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(p.diagnostics,[]);
const m=p.moduleOf(path('./main.csc'));
const type=name=>p.types[m.symbols.find(s=>s.name===name&&s.space==='value').typeId];
for(const name of ['numero','especifico','metodo'])assert.equal(type(name).name,'number');
assert.equal(type('texto').name,'string');
assert.equal(type('derivada').classId,type('CajaEspecial').classId);
assert.deepEqual(type('elegir').literalPriority,[false,true]);
const bad=compiler.checkTypesProject(path('./negativo.csc'));
assert.deepEqual(bad.diagnostics.map(d=>d.code),[
  ...Array(4).fill('COMPATIBLE_NO_MATCHING_OVERLOAD'),'COMPATIBLE_TYPE_NOT_ASSIGNABLE'
]);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,2);
console.log('I.5.H: sobrecargas, prioridad literal, constructores y cinco incompatibilidades verificadas.');
