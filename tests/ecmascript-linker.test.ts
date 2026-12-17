import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { it } from 'node:test';
import { createCompatibleCompiler, createCompiler, toCompilerDiagnostic, type CompilerHost } from '../src/index.js';

const base = resolve('virtual', 'i2j');
const path = (name: string) => join(base, name);
function fixture(files: Record<string, string>) {
  const sources = new Map(Object.entries(files).map(([name, text]) => [path(name), text]));
  const reads: string[] = [], exists: string[] = [];
  const host: CompilerHost = {
    fileExists(file) { exists.push(file); return sources.has(file); },
    readFile(file) {
      reads.push(file);
      if (!sources.has(file)) throw Error('Lectura inesperada: ' + file);
      return sources.get(file)!;
    },
  };
  return { sources, reads, exists, compiler: createCompatibleCompiler({ host }) };
}

it('I.2.J: pipeline compatible independiente, fuente en memoria y mapa', async () => {
  const { compiler, reads, exists } = fixture({ 'main.csc': 'const n: number = 1;' });
  assert.equal(compiler.profile, 'compatible');
  assert.equal(Object.isFrozen(compiler), true);
  assert.equal(compiler.parseSource('import x from "./absent.csc";', path('main.csc')).kind, 'Program');
  const mod = compiler.compileSource('export const answer=0==false ? 42 : 0;', path('main.csc'));
  assert.equal(mod.ast.kind, 'Program');
  assert.deepEqual(mod.map.sources, [path('main.csc')]);
  assert.deepEqual(mod.exports.get('answer'), {kind:'resolved', filePath:path('main.csc'), bindingName:'answer'});
  assert.equal((await import('data:text/javascript,' + encodeURIComponent(mod.code))).answer, 42);
  assert.deepEqual(reads, []);
  assert.deepEqual(exists, []);
  assert.throws(() => createCompiler({profile:'compatible'}), e => toCompilerDiagnostic(e).code === 'PROFILE_NOT_IMPLEMENTED');
});

it('I.2.J: grafo, overrides, imports transitivos y nombres de binding decodificados', () => {
  const { compiler, reads, exists, sources } = fixture({
    'main.csc': 'import {n, alias, "x-y" as strange} from "./bridge.csc"; import "./empty.csc"; export {n,alias,strange};',
    'bridge.csc': 'import {n as v} from "./dep.mjs"; export {v as n,v as alias,v as "x-y"}; export * from "./dep.mjs";',
    'dep.mjs': 'export const n=1;',
  });
  const overrides = new Map([
    [path('dep.mjs'), 'export const {a: \\u006e, arr:[b]}={a:21,arr:[5]};'],
    [path('empty.csc'), ''],
  ]);
  const project = compiler.compileProject(path('main.csc'), overrides);
  assert.equal(project.modules.size, 4);
  assert.equal(reads.filter(p => p === path('bridge.csc')).length, 1);
  assert.equal(reads.includes(path('dep.mjs')), false);
  assert.equal(exists.includes(path('empty.csc')), false);
  assert.equal(project.modules.get(path('empty.csc'))!.code, '');
  assert.match(project.modules.get(path('main.csc'))!.code, /"\.\/bridge\.csc"/);
  const binding = {kind:'resolved', filePath:path('dep.mjs'), bindingName:'n'};
  assert.deepEqual(project.resolveExport(path('main.csc'),'strange'), binding);
  assert.deepEqual(project.modules.get(path('main.csc'))!.bindings.map(x => x.resolution), [binding,binding,binding]);
  assert.deepEqual(project.resolveExport(path('bridge.csc'),'b'), {kind:'resolved',filePath:path('dep.mjs'),bindingName:'b'});
  sources.set(path('dep.mjs'), 'export const missing=0;');
  assert.throws(() => compiler.compileProject(path('main.csc'), new Map([[path('empty.csc'),'']])),
    e => toCompilerDiagnostic(e).code === 'MODULE_LINK_ERROR');
  assert.deepEqual(project.resolveExport(path('main.csc'),'n'), binding);
});

it('I.2.J: ciclos ESM de imports/exports y enlaces vivos se ejecutan sin falso rechazo', () => {
  const files = {
    'a.mjs': 'import {get} from "./b.mjs"; export let n=20; export function inc(){n++;} export function total(){inc(); return get()*2;}',
    'b.mjs': 'import {n} from "./a.mjs"; export function get(){return n;}',
    'main.mjs': 'import {total} from "./a.mjs"; console.log(String(total()));',
  };
  const { compiler, reads } = fixture(files);
  const checked = compiler.checkProject(path('main.mjs'));
  assert.equal(checked.modules.size,3);
  assert.ok(!('code' in checked.modules.get(path('a.mjs'))!));
  const compiled = compiler.compileProject(path('main.mjs'));
  assert.equal(reads.filter(x => x === path('a.mjs')).length,2);
  const dir = mkdtempSync(join(tmpdir(),'craftscript-i2j-'));
  try {
    for (const [file, mod] of compiled.modules) writeFileSync(join(dir,basename(file)),mod.code);
    const child = spawnSync(process.execPath,[join(dir,'main.mjs')],{encoding:'utf8',timeout:10000});
    assert.ifError(child.error); assert.equal(child.status,0,child.stderr); assert.equal(child.stdout.trim(),'42');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it('I.2.J: stars, default, prioridad explícita, diamante y ambigüedad no solicitada', () => {
  const { compiler } = fixture({
    'main.mjs': 'export * from "./left.mjs"; export * from "./right.mjs"; export {q} from "./left.mjs"; export * as ns from "./dep.mjs";',
    'dep.mjs': 'export let n=1; export default 99;',
    'left.mjs': 'export {n} from "./dep.mjs"; export let q=2; export let collision=3;',
    'right.mjs': 'import {n as x} from "./dep.mjs"; export {x as n}; export let q=4; export let collision=5;',
  });
  const project = compiler.checkProject(path('main.mjs'));
  const exports = project.modules.get(path('main.mjs'))!.exports;
  assert.deepEqual(exports.get('n'),{kind:'resolved',filePath:path('dep.mjs'),bindingName:'n'});
  assert.deepEqual(exports.get('q'),{kind:'resolved',filePath:path('left.mjs'),bindingName:'q'});
  assert.deepEqual(exports.get('collision'),{kind:'ambiguous'});
  assert.deepEqual(exports.get('ns'),{kind:'resolved',filePath:path('dep.mjs'),bindingName:null,namespaceExport:{filePath:path('main.mjs'),name:'ns'}});
  assert.equal(exports.has('default'),false);
  assert.deepEqual(project.resolveExport(path('main.mjs'),'default'),{kind:'missing'});
  assert.throws(() => compiler.compileSource('import {collision} from "./main.mjs";',path('consumer.mjs')),
    e => /ambigua/.test(toCompilerDiagnostic(e).message));
  assert.throws(() => compiler.compileSource('import d from "./main.mjs";',path('consumer.mjs')),
    e => /inexistente/.test(toCompilerDiagnostic(e).message));
});

it('I.2.J: un default por expresión es binding propio; un default con nombre es alias vivo', () => {
  const { compiler } = fixture({
    'main.mjs': 'export {default as n} from "./named.mjs"; export {default as e} from "./expr.mjs";',
    'named.mjs': 'export default function fn(){} export {fn};',
    'expr.mjs': 'export let x=1; export default x;',
  });
  const project=compiler.checkProject(path('main.mjs'));
  assert.deepEqual(project.resolveExport(path('main.mjs'),'n'),{kind:'resolved',filePath:path('named.mjs'),bindingName:'fn'});
  assert.deepEqual(project.resolveExport(path('main.mjs'),'e'),{kind:'resolved',filePath:path('expr.mjs'),bindingName:'*default*'});
});

it('I.2.J: dependencias delegadas y nombres inciertos nunca se marcan como comprobados', () => {
  const { compiler, reads, exists } = fixture({
    'main.mjs': 'import {unknown, known} from "./bridge.mjs"; import z from "pkg"; import "./file.js"; import "./noext"; import "./a.mjs?raw"; import "./a\\n.mjs"; import a from "./attr.mjs" with {type:"json"}; const promise=import("./dynamic.mjs"); export {z};',
    'bridge.mjs': 'export * from "external"; export const known=1;',
  });
  const p = compiler.compileProject(path('main.mjs'));
  assert.deepEqual(reads,[path('main.mjs'),path('bridge.mjs')]);
  assert.deepEqual(exists,[path('main.mjs'),path('bridge.mjs')]);
  const main = p.modules.get(path('main.mjs'))!;
  assert.deepEqual(main.bindings.map(b => b.resolution.kind),['deferred','resolved','deferred','deferred']);
  assert.deepEqual(main.requests.map(r=>r.target),[path('bridge.mjs'),null,null,null,null,null,null]);
  assert.equal(p.resolveExport(path('main.mjs'),'z').kind,'deferred');
  assert.equal(p.resolveExport(path('bridge.mjs'),'any').kind,'deferred');
  assert.equal(p.resolveExport(path('bridge.mjs'),'default').kind,'missing');
  assert.match(main.code,/import\("\.\/dynamic\.mjs"\)/);
  assert.throws(()=>p.resolveExport(path('external.mjs'),'x'),/no pertenece/);
});

it('I.2.J: los errores de enlace, de parser y de host conservan fase y origen', () => {
  const { compiler, sources } = fixture({
    'main.mjs': 'import "./dep.mjs";',
    'dep.mjs': '\nexport {missing as x} from "./leaf.mjs";',
    'leaf.mjs': 'export const present=1;',
  });
  assert.throws(() => compiler.compileProject(path('main.mjs')), error => {
    const d = toCompilerDiagnostic(error);
    return d.code === 'MODULE_LINK_ERROR' && d.phase === 'ModuleLinker' && d.filePath === path('dep.mjs')
      && d.line === 2 && d.column === 9 && /inexistente/.test(d.message);
  });
  sources.delete(path('leaf.mjs'));
  assert.throws(() => compiler.compileProject(path('main.mjs')), error => {
    const d = toCompilerDiagnostic(error);
    return d.code === 'MODULE_LINK_ERROR' && d.filePath === path('dep.mjs') && d.line === 2 && /No se encontró/.test(d.message);
  });
  sources.set(path('leaf.mjs'),'export const =1;');
  assert.throws(() => compiler.compileProject(path('main.mjs')), e => {
    const d=toCompilerDiagnostic(e); return d.code === 'PARSER_ERROR' && d.filePath === path('leaf.mjs');
  });
  const failure = new Error('disco');
  const broken = createCompatibleCompiler({host:{fileExists:()=>true,readFile:()=>{throw failure;}}});
  assert.throws(()=>broken.compileProject(path('main.mjs')),e=>e===failure && toCompilerDiagnostic(e).code==='INFRASTRUCTURE_ERROR');
});

it('I.2.J: no confunde la resolución de módulos con ejecución, globals o tipos', () => {
  const { compiler } = fixture({});
  const mod = compiler.compileSource('export const x=1; x=2; undefinedGlobal(); throw new Error("no ejecutar");',path('main.mjs'));
  assert.match(mod.code,/undefinedGlobal\(\)/);
  assert.throws(()=>compiler.compileSource('const x:number=1;',path('main.mjs')),
    e=>toCompilerDiagnostic(e).code==='PARSER_ERROR');
});

// Oráculo de enlace (sin evaluación). Todos los specifiers de esta
// matriz son .mjs relativos, incluidos los ciclos y los alias de namespace.
function reference(fixtures: Record<string,string>[]): boolean[] {
  const child = spawnSync(process.execPath,['--experimental-vm-modules','--input-type=module','-e',`
    import { SourceTextModule } from 'node:vm';
    import { readFileSync } from 'node:fs';
    import { basename } from 'node:path';
    const fixtures=JSON.parse(readFileSync(0,'utf8'));
    const results=[];
    for(const files of fixtures) {
      try {
        const modules=new Map(Object.entries(files).map(([name,source])=>[name,new SourceTextModule(source,{identifier:name})]));
        await modules.get('main.mjs').link(id => modules.get(basename(id)));
        results.push(true);
      } catch(error) {
        if(!(error instanceof SyntaxError)) throw error;
        results.push(false);
      }
    }
    process.stdout.write(JSON.stringify(results));
  `],{input:JSON.stringify(fixtures),encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024});
  assert.ifError(child.error); assert.equal(child.status,0,child.stderr);
  return JSON.parse(child.stdout);
}

it('I.2.J: matriz diferencial de enlace ESM sin ejecutar el programa', () => {
  const variants = [
    'export * from "./dep.mjs";',
    'export * from "./other.mjs";',
    'export {x as x} from "./dep.mjs";',
    'import {x as v} from "./dep.mjs"; export {v as x};',
    'export * as x from "./dep.mjs";',
    'import * as ns from "./dep.mjs"; export {ns as x};',
    'export const x=3;',
    'export {default as x} from "./dep.mjs";',
    'export {missing as x} from "./dep.mjs";',
  ];
  const fixtures: Record<string,string>[] = [];
  for (const a of variants) for (const b of variants) for (const use of [
    'import {x} from "./bridge.mjs";','import d from "./bridge.mjs";','import * as ns from "./bridge.mjs";',
    'export {x} from "./bridge.mjs";',
  ]) fixtures.push({
    'dep.mjs':'export const x=1; export default 2;',
    'other.mjs':'export const x=2;',
    'a.mjs':a,'b.mjs':b,
    'bridge.mjs':'export * from "./a.mjs"; export * from "./b.mjs";',
    'main.mjs':use,
  });
  const cyclic = [
    'export * from "./b.mjs";',
    'export {x} from "./b.mjs";',
    'export * from "./b.mjs"; export const x=1;',
    'import {x as y} from "./b.mjs"; export {y as x};',
  ];
  for (const a of cyclic) for (const b of cyclic.map(s=>s.replaceAll('./b.mjs','./a.mjs'))) {
    fixtures.push({'main.mjs':'import {x} from "./a.mjs";','a.mjs':a,'b.mjs':b});
    fixtures.push({'main.mjs':'import * as ns from "./a.mjs";','a.mjs':a,'b.mjs':b});
  }
  // Dos rutas a la misma declaración de namespace no son ambiguas.
  // Dos declaraciones del mismo namespace sí lo son en Node 22/24.
  for (const second of ['a','b']) fixtures.push({
    'dep.mjs':'export const x=1;',
    'source.mjs':'export * as a from "./dep.mjs"; export * as b from "./dep.mjs";',
    'left.mjs':'export {a as x} from "./source.mjs";',
    'right.mjs':`export {${second} as x} from "./source.mjs";`,
    'bridge.mjs':'export * from "./left.mjs"; export * from "./right.mjs";',
    'main.mjs':'import {x} from "./bridge.mjs";',
  });
  const ref = reference(fixtures);
  assert.equal(ref.length,fixtures.length);
  const differences: string[] = [];
  fixtures.forEach((files,i) => {
    const {compiler}=fixture(files);
    let ok=true;
    try { compiler.checkProject(path('main.mjs')); } catch(error) {
      assert.equal(toCompilerDiagnostic(error).code,'MODULE_LINK_ERROR',JSON.stringify(files));
      ok=false;
    }
    if(ok!==ref[i]) differences.push(`Node=${ref[i]} CraftScript=${ok}: ${JSON.stringify(files)}`);
  });
  assert.equal(differences.length,0,differences.slice(0,10).join('\n'));
});
