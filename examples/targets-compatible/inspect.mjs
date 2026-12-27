import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createCompatibleCompiler,loadProjectConfig,toCompilerDiagnostic} from '../../build/index.js';

const path=name=>fileURLToPath(new URL(name,import.meta.url));
const main=path('./main.csc'),config=loadProjectConfig(main);
assert.equal(config.target,'es2020');
const compiler=createCompatibleCompiler({target:config.target});
const project=compiler.compileProject(main);
assert.match(project.modules.get(path('./modelo.csc')).code,/valor \|\| \(valor = 42\)/);
const types=compiler.checkTypesProject(main);
assert.deepEqual(types.diagnostics,[]);
const module=types.moduleOf(main);
const type=name=>types.types[module.symbols.find(s=>s.name===name&&s.space==='value').typeId];
assert.equal(type('numero').name,'number');
assert.equal(type('literal').value,42);
assert.deepEqual(compiler.checkTypesProject(path('./negativo.csc')).diagnostics.map(d=>d.code),
  Array(3).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
assert.throws(()=>compiler.checkProject(path('./target-incompatible.csc')),error=>{
  const d=toCompilerDiagnostic(error);
  return d.code==='CODEGEN_ERROR'&&d.filePath===path('./target-incompatible.csc')&&d.message.includes('ES2022');
});
console.log('I.5.P: target ES2020, transformaciones y expresiones verificadas.');
