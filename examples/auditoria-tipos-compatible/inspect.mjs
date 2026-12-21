import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { analyzeCompatibleTypes, createCompatibleCompiler } from '../../build/index.js';

const path = name => fileURLToPath(new URL(name,import.meta.url));
const compiler = createCompatibleCompiler();
const valid = compiler.checkTypesProject(path('./main.csc'));
assert.deepEqual(valid.diagnostics,[]);
assert.equal(valid.modules.length,3);
assert.equal(compiler.checkProject(path('./main.csc')).modules.size,2);
assert.equal(JSON.stringify(valid),JSON.stringify(analyzeCompatibleTypes(valid.semanticProject)));
const main=valid.moduleOf(path('./main.csc'));
const id=(name,space='value')=>main.symbols.find(s=>s.name===name&&s.space===space).typeId;
const ctor=valid.types[id('Fila')],inst=valid.types[id('Fila','type')];
assert.equal(ctor.kind,'class-constructor');
assert.equal(inst.kind,'class-instance');
assert.equal(ctor.instanceTypeId,inst.id);
assert.equal(valid.types[id('resultado')].name,'number');
const invalid=compiler.checkTypesProject(path('./negativo.csc'));
assert.deepEqual(invalid.diagnostics.map(d=>d.code),[
  'COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CLASS_READONLY',
]);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,2);
console.log('Auditoría I.4.I: grafo, tipos, API y checker optativo verificados; 3 incompatibilidades detectadas.');
