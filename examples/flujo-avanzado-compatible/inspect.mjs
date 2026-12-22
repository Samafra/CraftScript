import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const compiler=createCompatibleCompiler();
const p=compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(p.diagnostics,[]);
const m=p.modules[0];
for(const name of ['numero','listo'])
  assert.equal(p.types[m.symbols.find(s=>s.name===name).typeId].name,'number');
assert.ok(m.flows.some(g=>g.blocks.filter(b=>b.kind==='condition').length===2));
assert.ok(m.flows.some(g=>g.edges.some(e=>e.kind==='false')));
assert.equal(compiler.checkTypesProject(path('./negativo.csc')).diagnostics.length,3);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,1);
console.log('I.5.B: cortocircuito, asignación, discriminantes y 3 incompatibilidades verificados.');
