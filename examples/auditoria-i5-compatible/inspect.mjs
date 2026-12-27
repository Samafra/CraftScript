import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {analyzeCompatibleTypes,createCompatibleCompiler,loadProjectConfig} from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const main=path('./main.csc'),config=loadProjectConfig(main);
assert.equal(config.target,'es2022');
const compiler=createCompatibleCompiler({target:config.target});
const p=compiler.checkTypesProject(main);
assert.deepEqual(p.diagnostics,[]);
assert.equal(p.modules.length,3);
assert.equal(compiler.compileProject(main).modules.size,2);
assert.equal(JSON.stringify(p),JSON.stringify(analyzeCompatibleTypes(p.semanticProject)));
const module=p.moduleOf(main);
const type=(name,space='value')=>p.types[module.symbols.find(s=>s.name===name&&s.space===space).typeId];
assert.equal(type('Literal','type').value,42);
assert.deepEqual(type('Campos','type').properties.map(x=>[x.name,x.optional,x.readonly]),[['getId',false,true],['getNombre',true,false]]);
assert.equal(type('caja').kind,'class-instance');
for(const name of ['inferido','elegido','resultado','total'])assert.equal(type(name).name,'number');
assert.ok(p.types.some(t=>t.kind==='recursive-ref')&&p.types.some(t=>t.kind==='mapped')&&p.types.some(t=>t.kind==='key-conditional'));
const bad=compiler.checkTypesProject(path('./negativo.csc'));
assert.deepEqual(bad.diagnostics.map(d=>d.code),[
  ...Array(4).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'),'COMPATIBLE_NO_MATCHING_OVERLOAD','COMPATIBLE_TYPE_NOT_ASSIGNABLE',
]);
assert.equal(compiler.checkProject(path('./negativo.csc')).modules.size,2);
console.log('I.5.Q: auditoría integrada verificada; seis incompatibilidades detectadas.');
