import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const compiler=createCompatibleCompiler();
const p=compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(p.diagnostics,[]);
const m=p.modules[0];
assert.equal(p.types[m.symbols.find(s=>s.name==='error').typeId].name,'unknown');
for(const name of ['numero','resultado'])
  assert.equal(p.types[m.symbols.find(s=>s.name===name).typeId].name,'number');
assert.ok(m.flows.some(g=>g.blocks.some(b=>b.kind==='catch')&&g.edges.some(e=>e.kind==='throw')));
assert.ok(m.flows.some(g=>g.blocks.some(b=>b.kind==='finally')&&g.edges.some(e=>e.kind==='continue')));
assert.equal(compiler.checkTypesProject(path('./negativo.csc')).diagnostics.length,3);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,1);
console.log('I.5.D: excepciones, finally, saltos y 3 incompatibilidades verificados.');
