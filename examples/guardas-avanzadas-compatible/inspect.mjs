import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createCompatibleCompiler } from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const compiler=createCompatibleCompiler();
const p=compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(p.diagnostics,[]);
const m=p.modules[0];
for(const name of ['resultado','afirmado','campo','propiedad'])
  assert.equal(p.types[m.symbols.find(s=>s.name===name&&s.space==='value'&&p.types[s.typeId].kind==='keyword').typeId].name,'number');
for(const [name,kind] of [['esTexto','is'],['afirmarNumero','asserts-is']])
  assert.equal(p.types[m.symbols.find(s=>s.name===name).typeId].predicate.kind,kind);
assert.equal(compiler.checkTypesProject(path('./negativo.csc')).diagnostics.length,4);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,1);
console.log('I.5.E: cuatro guardas avanzadas y cuatro incompatibilidades verificadas.');
