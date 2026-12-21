import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const compiler=createCompatibleCompiler();
const p=compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(p.diagnostics,[]);
const m=p.modules[0];
assert.equal(p.types[m.symbols.find(s=>s.name==='numero').typeId].name,'number');
const graph=m.flows.find(g=>g.ownerKind==='FunctionDeclaration');
assert.ok(graph.edges.some(e=>e.kind==='true'));
assert.ok(graph.edges.some(e=>e.kind==='false'));
assert.ok(graph.edges.some(e=>e.kind==='return'));
assert.equal(compiler.checkTypesProject(path('./negativo.csc')).diagnostics.length,2);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,1);
console.log('I.5.A: CFG, refinamiento y 2 incompatibilidades verificados.');
