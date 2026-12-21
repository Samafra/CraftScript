import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { emitEcmaSource } from '../src/index.js';

const cli = resolve('src/cli.ts');
const tsx = import.meta.resolve('tsx');
function file(path: string, text: string): void {
  mkdirSync(dirname(path), {recursive:true});
  writeFileSync(path,text,'utf8');
}
function fixture(action: (dir: string, project: string, temp: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(),'craft-cli-i2k-'));
  const project = join(dir,'proyecto con espacios');
  const temp = join(dir,'temp');
  mkdirSync(temp);
  file(join(project,'craftscript.json'),'{"profile":"compatible"}');
  try { action(dir,project,temp); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}
function env(temp: string): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {...process.env,TMPDIR:temp,TMP:temp,TEMP:temp,NO_COLOR:'1',NODE_DISABLE_COLORS:'1'};
  delete result.FORCE_COLOR;
  return result;
}
function craft(dir: string, temp: string, ...args: string[]) {
  return spawnSync(process.execPath,['--import',tsx,cli,...args],{cwd:dir,env:env(temp),encoding:'utf8',timeout:20000});
}
function execute(dir: string,temp: string,path: string) {
  return spawnSync(process.execPath,['--enable-source-maps',path],{cwd:dir,env:env(temp),encoding:'utf8',timeout:20000});
}
function clean(temp: string) {
  assert.deepEqual(readdirSync(temp).filter(name=>name.startsWith('craftscript-')),[]);
}

it('I.2.K: CLI compatible seleccionada por config, ciclo, reexports, literales dinámicos, ESM y mapas', () => fixture((dir,project,temp) => {
  const entry = join(project,'main.csc');
  const dep = join(project,'sub','módulo con espacio.csc');
  const bridge = join(project,'bridge.mjs');
  file(entry,'import {total} from "./bridge.mjs"; const d=await import("./sub/módulo con espacio.csc"); console.log(String(total()+d.extra));');
  file(bridge,'export {total} from "./sub/módulo con espacio.csc"; export const factor=2;');
  file(dep,'import {factor} from "../bridge.mjs"; export const extra=2; export function total(){return 20*factor;}');
  const check=craft(dir,temp,'check',entry,'--diagnostics-json');
  assert.equal(check.status,0,check.stderr);
  assert.deepEqual(JSON.parse(check.stdout),[]);
  assert.match(check.stderr,/dinámica/);
  const ast=craft(dir,temp,'check',entry,'--ast');
  assert.equal(ast.status,0,ast.stderr);
  assert.match(ast.stdout,/"kind": "ImportDeclaration"/);
  assert.match(ast.stdout,/3 módulo\(s\)/);
  const run=craft(dir,temp,'run',entry);
  assert.equal(run.status,0,run.stderr);
  assert.equal(run.stdout.trim(),'42');
  const dist=join(dir,'salida');
  const build=craft(dir,temp,'build',entry,'-o',dist);
  assert.equal(build.status,0,build.stderr);
  const js=join(dist,'main.mjs');
  const generated=readFileSync(js,'utf8');
  assert.match(generated,/import\("\.\/sub\/m%C3%B3dulo%20con%20espacio\.mjs"\)/);
  assert.match(readFileSync(join(dist,'bridge.mjs'),'utf8'),/m%C3%B3dulo%20con%20espacio\.mjs/);
  const built=execute(dir,temp,js);
  assert.equal(built.status,0,built.stderr);
  assert.equal(built.stdout,run.stdout);
  const map=JSON.parse(readFileSync(js+'.map','utf8'));
  assert.equal(map.version,3);
  assert.equal(map.file,'main.mjs');
  assert.equal(map.sourcesContent[0],readFileSync(entry,'utf8'));
  assert.ok(map.mappings.startsWith(';'));
  const again=craft(dir,temp,'build',entry,'-o',dist);
  assert.equal(again.status,0,again.stderr);
  clean(temp);
}));

it('I.2.K: run conserva resolución ESM de paquetes, aliases, JSON, JS relativo y dinámica calculada', () => fixture((dir,project,temp) => {
  const pkg=(base:string,n:number)=>{
    const root=join(base,'node_modules','fixture-esm');
    file(join(root,'package.json'),JSON.stringify({name:'fixture-esm',type:'module',exports:{'.':{import:'./value.mjs',require:'./value.cjs'}}}));
    file(join(root,'value.mjs'),`export const n=${n};`);
    file(join(root,'value.cjs'),'module.exports = {n:-99};');
  };
  file(join(project,'package.json'),JSON.stringify({type:'module',imports:{'#data':'./local.js'}}));
  pkg(project,10); pkg(join(project,'nested'),20);
  file(join(project,'local.js'),'export const n=3;');
  file(join(project,'data.json'),'{"n":4}');
  file(join(project,'nested','worker.csc'),'import {n} from "fixture-esm"; export const worker=n;');
  const entry=join(project,'main.csc');
  file(entry,`import {n} from "fixture-esm"; import {n as alias} from "#data";
import {worker} from "./nested/worker.csc"; import data from "./data.json" with {type:"json"};
const name="./local"+".js"; const dyn=await import(name);
const w=await import("./nested/"+"worker.csc"); console.log(String(n+alias+worker+data.n+dyn.n+w.worker-worker+2));`);
  let actualTemp=temp;
  if (process.platform !== 'win32') {
    actualTemp=join(dir,'temp-alias'); symlinkSync(temp,actualTemp,'dir');
  }
  const run=craft(dir,actualTemp,'run',entry);
  assert.equal(run.status,0,run.stderr);
  assert.equal(run.stdout.trim(),'42');
  clean(temp);
}));

it('I.2.K: build reubica activos relativos delegados, no altera paquetes y deja sus fuentes intactas', () => fixture((dir,project,temp) => {
  file(join(project,'asset con espacios.js'),'export const n=20;');
  file(join(project,'package.json'),'{"type":"module"}');
  file(join(project,'data.json'),'{"n":21}');
  const entry=join(project,'main.csc');
  file(entry,'import {n} from "./asset con espacios.js"; import data from "./data.json" with {type:"json"}; const d=await import("./asset con espacios.js"); console.log(String(n+data.n+(d.n===n?1:0)));');
  let dist=join(dir,'fuera','otra carpeta');
  if(process.platform!=='win32') {
    const physical=join(dir,'physical-out');
    mkdirSync(physical);
    mkdirSync(dirname(dist),{recursive:true});
    symlinkSync(physical,dist,'dir');
  }
  const single=join(dist,'renombrado.mjs');
  const result=craft(dir,temp,'build',entry,'-o',single,'--no-map');
  assert.equal(result.status,0,result.stderr);
  assert.equal(existsSync(single+'.map'),false);
  assert.doesNotMatch(readFileSync(single,'utf8'),/sourceMappingURL/);
  assert.match(readFileSync(single,'utf8'),/asset%20con%20espacios\.js/);
  const built=execute(dir,temp,single);
  assert.equal(built.status,0,built.stderr);
  assert.equal(built.stdout.trim(),'42');
  assert.equal(readFileSync(join(project,'asset con espacios.js'),'utf8'),'export const n=20;');
}));

it('I.2.K: diagnósticos JSON del enlace y parser sin ejecutar código, fmt sigue reservado', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc');
  const marker=join(project,'marker');
  file(dep,'export const n=21;');
  file(main,`import {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(marker)},"oops"); import {absent} from "./dep.csc";`);
  const result=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(result.status,1);
  const [diagnostic]=JSON.parse(result.stdout);
  assert.equal(diagnostic.code,'MODULE_LINK_ERROR');
  assert.equal(diagnostic.filePath,main);
  assert.ok(diagnostic.column>0);
  assert.equal(existsSync(marker),false);
  const out=join(dir,'out');
  assert.equal(craft(dir,temp,'build',main,'-o',out).status,1);
  assert.equal(existsSync(out),false);
  assert.equal(craft(dir,temp,'run',main).status,1);
  assert.equal(existsSync(marker),false);
  file(main,'const n: = 1;');
  const invalid=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(invalid.status,1);
  assert.equal(JSON.parse(invalid.stdout)[0].code,'PARSER_ERROR');
  const formatter=craft(dir,temp,'fmt',main,'--check');
  assert.equal(formatter.status,1);
  assert.match(formatter.stderr,/PROFILE_NOT_IMPLEMENTED/);
  assert.equal(readFileSync(main,'utf8'),'const n: = 1;');
  file(main,`import {writeFileSync} from "node:fs"; writeFileSync(${JSON.stringify(marker)},"oops");`);
  const delegated=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(delegated.status,0,delegated.stderr);
  assert.deepEqual(JSON.parse(delegated.stdout),[]);
  assert.match(delegated.stderr,/delegada/);
  assert.equal(existsSync(marker),false);
  clean(temp);
}));

it('I.2.K: configuración explícita autoritativa, rechazo de mezcla .csc y .mjs como ECMAScript', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc');
  const nested=join(project,'native');
  const settings=join(nested,'craftscript.json');
  file(settings,'{"profile":"native"}');
  file(join(nested,'dep.csc'),'export const n=21;');
  file(join(nested,'extra.mjs'),'export const m=21;');
  file(main,'import {n} from "./native/dep.csc"; import {m} from "./native/extra.mjs"; console.log(String(n+m));');
  const check=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(check.status,1);
  const [diagnostic]=JSON.parse(check.stdout);
  assert.equal(diagnostic.code,'PROFILE_MISMATCH');
  assert.equal(diagnostic.filePath,settings);
  const run=craft(dir,temp,'run',main,'--project',join(project,'craftscript.json'));
  assert.equal(run.status,0,run.stderr);
  assert.equal(run.stdout.trim(),'42');
  file(main,'import {m} from "./native/extra.mjs"; console.log(String(m*2));');
  const js=craft(dir,temp,'run',main);
  assert.equal(js.status,0,js.stderr);
  assert.equal(js.stdout.trim(),'42');
  clean(temp);
}));

it('I.2.K: salida explícita, colisiones y fuentes protegidas sin escrituras parciales', () => fixture((dir,project,temp) => {
  const entry=join(project,'main.csc'), dep=join(project,'dep.csc');
  file(entry,'import {n} from "./dep.csc"; console.log(String(n));');
  file(dep,'export const n=42;');
  const ambiguous=join(dir,'single.mjs');
  const bad=craft(dir,temp,'build',entry,'-o',ambiguous);
  assert.equal(bad.status,1);
  assert.match(bad.stderr,/solo se admite para un módulo/);
  assert.equal(existsSync(ambiguous),false);
  assert.equal(craft(dir,temp,'build',entry,'-o',join(dir,'no.js')).status,1);

  const out=join(dir,'outputs');
  file(join(out,'dep.mjs'),'// ajeno');
  const protect=craft(dir,temp,'build',entry,'-o',out);
  assert.equal(protect.status,1);
  assert.match(protect.stderr,/no generado/);
  assert.equal(existsSync(join(out,'main.mjs')),false);
  assert.equal(readFileSync(join(out,'dep.mjs'),'utf8'),'// ajeno');

  file(join(project,'dep.mjs'),'export const other=1;');
  file(entry,'import {n} from "./dep.csc"; import {other} from "./dep.mjs"; console.log(n+other);');
  const collision=join(dir,'collision');
  const collide=craft(dir,temp,'build',entry,'-o',collision);
  assert.equal(collide.status,1);
  assert.match(collide.stderr,/Colisión/);
  assert.equal(existsSync(collision),false);
  assert.equal(craft(dir,temp,'run',entry).status,1);
  clean(temp);

  const original=join(project,'source.mjs');
  const text='// Generado automáticamente por CraftScript (fuente del usuario)\nexport const n=42;';
  file(original,text);
  const overwrite=craft(dir,temp,'build',original,'-o',original);
  assert.equal(overwrite.status,1);
  assert.match(overwrite.stderr,/sobrescribiría una fuente/);
  assert.equal(readFileSync(original,'utf8'),text);
  if(process.platform!=='win32') {
    const hard=join(dir,'hard.mjs'); linkSync(original,hard);
    const protectedHard=craft(dir,temp,'build',original,'-o',hard);
    assert.equal(protectedHard.status,1);
    assert.match(protectedHard.stderr,/enlaces físicos/);
    const alias=join(dir,'alias.mjs'); symlinkSync(original,alias);
    assert.equal(craft(dir,temp,'build',original,'-o',alias).status,1);
    assert.equal(readFileSync(original,'utf8'),text);
  }
}));

it('I.2.K: Source Maps de run y build tras marca y reescritura, limpieza incluso al fallar Node', () => fixture((dir,project,temp) => {
  const entry=join(project,'main.csc'), dep=join(project,'archivo con espacio.csc');
  file(entry,'import {crash} from "./archivo con espacio.csc";\ncrash();');
  file(dep,'// comentario\n\nexport function crash(){\n  throw new Error("mapa I.2.K");\n}');
  let aliasTemp=temp;
  if(process.platform!=='win32') {
    aliasTemp=join(dir,'deep','nested','temp-alias');
    mkdirSync(dirname(aliasTemp),{recursive:true});
    symlinkSync(temp,aliasTemp,'dir');
  }
  const run=craft(dir,aliasTemp,'run',entry);
  assert.equal(run.status,1);
  assert.match(run.stderr,/mapa I\.2\.K/);
  assert.ok(run.stderr.includes(realpathSync(dep)+':4:') || run.stderr.includes(pathToFileURL(realpathSync(dep)).href+':4:'),run.stderr);
  clean(temp);
  const out=join(dir,'dist con espacio');
  assert.equal(craft(dir,temp,'build',entry,'-o',out).status,0);
  const built=execute(dir,temp,join(out,'main.mjs'));
  assert.equal(built.status,1);
  assert.ok(built.stderr.includes(realpathSync(dep)+':4:') || built.stderr.includes(pathToFileURL(realpathSync(dep)).href+':4:'),built.stderr);
}));

it('I.2.K: un literal dinámico .csc ajeno al grafo no genera un enlace inválido en build', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc');
  file(main,'if (false) await import("./lazy.csc"); console.log("42");');
  file(join(project,'lazy.csc'),'export const n=42;');
  // No se adelanta el efecto de un import dinámico durante run.
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr);
  assert.equal(run.stdout.trim(),'42');
  const out=join(dir,'out');
  const build=craft(dir,temp,'build',main,'-o',out);
  assert.equal(build.status,1);
  assert.match(build.stderr,/CODEGEN_ERROR/);
  assert.match(build.stderr,/grafo estático/);
  assert.equal(existsSync(out),false);
  clean(temp);
}));

it('I.2.K: reescritura de specifiers es opt-in y no modifica el AST ni literales ordinarios', () => {
  const source='import x from "./dep.csc"; const s="./dep.csc"; export {x}; const p=import("./dep.csc");';
  const original=emitEcmaSource(source,'main.csc');
  const rewritten=emitEcmaSource(source,'main.csc',{
    rewriteModuleSpecifier(node,kind) {
      assert.equal(node.value,'./dep.csc');
      assert.ok(kind==='static'||kind==='dynamic');
      return './dep.mjs';
    },
  });
  assert.equal(original.code.includes('./dep.mjs'),false);
  assert.deepEqual(rewritten.ast,original.ast);
  assert.match(rewritten.code,/from "\.\/dep\.mjs"/);
  assert.match(rewritten.code,/const s = "\.\/dep\.csc"/);
  assert.match(rewritten.code,/import\("\.\/dep\.mjs"\)/);
  assert.equal(rewritten.map.sourcesContent[0],source);
});

it('I.3.A: CLI check, run, AST y build borran tipos CSC y conservan los mapas originales', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc');
  const source='import {f} from "./dep.csc"; const n:number=f(21); console.log(n);';
  file(main,source); file(dep,'export function f(n:number):number{return n*2;}');
  const checked=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(checked.status,0,checked.stderr); assert.deepEqual(JSON.parse(checked.stdout),[]);
  const ast=craft(dir,temp,'check',main,'--ast');
  assert.equal(ast.status,0,ast.stderr); assert.match(ast.stdout,/TsTypeAnnotation/);
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr); assert.equal(run.stdout.trim(),'42');
  const out=join(dir,'out');
  const built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  const emitted=join(out,'main.mjs');
  assert.equal(execute(dir,temp,emitted).stdout.trim(),'42');
  assert.deepEqual(JSON.parse(readFileSync(emitted+'.map','utf8')).sourcesContent,[source]);
  assert.doesNotMatch(readFileSync(emitted,'utf8'),/:\s*number/);
  clean(temp);
}));

it('I.3.B: CLI construye grafo con alias estructurales y módulos exclusivamente de tipos', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc'), empty=join(project,'types.csc');
  const source='import "./types.csc"; import {f} from "./dep.csc"; type Pair=[number,number?]; const n:Pair=[40,2]; console.log(f(n));';
  file(main,source); file(dep,'export type Row=readonly [number,number?]; export function f([n,m]:Row):number{return n+(m??0);}');
  const typesOnly='export type Shape={readonly value:number};'; file(empty,typesOnly);
  const checked=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(checked.status,0,checked.stderr); assert.deepEqual(JSON.parse(checked.stdout),[]);
  const ast=craft(dir,temp,'check',main,'--ast');
  assert.equal(ast.status,0,ast.stderr); assert.match(ast.stdout,/TsTypeAliasDeclaration/); assert.match(ast.stdout,/TsTupleType/);
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr); assert.equal(run.stdout.trim(),'42');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  const emitted=join(out,'main.mjs');
  assert.equal(execute(dir,temp,emitted).stdout.trim(),'42');
  assert.deepEqual(JSON.parse(readFileSync(emitted+'.map','utf8')).sourcesContent,[source]);
  assert.doesNotMatch(readFileSync(join(out,'types.mjs'),'utf8'),/export type|Shape/);
  assert.deepEqual(JSON.parse(readFileSync(join(out,'types.mjs.map'),'utf8')).sourcesContent,[typesOnly]);
  file(main,'import {Shape} from "./types.csc"; console.log(Shape);');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr); assert.equal(JSON.parse(bad.stdout)[0].code,'MODULE_LINK_ERROR');
  clean(temp);
}));

it('I.3.C: CLI conserva AST de callbacks/firma y ejecuta el grafo con borrado de tipos', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc');
  const source='import {apply} from "./dep.csc"; type F=(n:number)=>number; const f:F=(n:number):number=>n*2; console.log(apply(21,f));';
  const dependency='export type F=(n:number)=>number; export function apply(n:number,cb:F):number{return cb(n);}';
  file(main,source); file(dep,dependency);
  const checked=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(checked.status,0,checked.stderr); assert.deepEqual(JSON.parse(checked.stdout),[]);
  const ast=craft(dir,temp,'check',main,'--ast');
  assert.equal(ast.status,0,ast.stderr); assert.match(ast.stdout,/TsFunctionType/); assert.match(ast.stdout,/TsSignatureParameter/);
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr); assert.equal(run.stdout.trim(),'42');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  const emitted=join(out,'main.mjs');
  assert.equal(execute(dir,temp,emitted).stdout.trim(),'42');
  assert.deepEqual(JSON.parse(readFileSync(join(out,'dep.mjs.map'),'utf8')).sourcesContent,[dependency]);
  assert.doesNotMatch(readFileSync(join(out,'dep.mjs'),'utf8'),/export type|:number/);
  file(dep,'type F=(n:)=>number; export const apply=()=>0;');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr); assert.equal(JSON.parse(bad.stdout)[0].code,'PARSER_ERROR');
  assert.equal(JSON.parse(bad.stdout)[0].filePath,dep);
  clean(temp);
}));

it('I.3.D: CLI conserva interfaces y clases en el AST y borra contratos de tipos al construir', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc'), only=join(project,'types.csc');
  const source='import "./types.csc"; import {value} from "./dep.csc"; interface A { n:number } interface B extends A {} class Row implements B { n=value; } console.log(new Row().n);';
  const dependency='export interface Only { n:number } export const value=42;';
  file(main,source); file(dep,dependency); file(only,'export default interface Shape { x:number }');
  const checked=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(checked.status,0,checked.stderr); assert.deepEqual(JSON.parse(checked.stdout),[]);
  const ast=craft(dir,temp,'check',main,'--ast');
  assert.equal(ast.status,0,ast.stderr); assert.match(ast.stdout,/TsInterfaceDeclaration/); assert.match(ast.stdout,/"implements"/);
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr); assert.equal(run.stdout.trim(),'42');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  assert.equal(execute(dir,temp,join(out,'main.mjs')).stdout.trim(),'42');
  assert.deepEqual(JSON.parse(readFileSync(join(out,'main.mjs.map'),'utf8')).sourcesContent,[source]);
  assert.doesNotMatch(readFileSync(join(out,'main.mjs'),'utf8'),/interface |implements /);
  file(main,'import {Only} from "./dep.csc"; console.log(Only);');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr); assert.equal(JSON.parse(bad.stdout)[0].code,'MODULE_LINK_ERROR');
  clean(temp);
}));

it('I.3.E: CLI ejecuta y construye genéricos entre módulos conservando AST y mapas', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc');
  const source='import {identity} from "./dep.csc"; interface Box<T>{value:T} const f=<T>(v:T):T=>v; const box:Box<number>={value:identity<number>(f<number>(42))}; console.log(box.value);';
  const dependency='export type Only<T>=T[]; export function identity<T>(v:T):T{return v;}';
  file(main,source); file(dep,dependency);
  const checked=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(checked.status,0,checked.stderr); assert.deepEqual(JSON.parse(checked.stdout),[]);
  const ast=craft(dir,temp,'check',main,'--ast');
  assert.equal(ast.status,0,ast.stderr); assert.match(ast.stdout,/TsTypeParameterList/); assert.match(ast.stdout,/TsTypeArgumentList/);
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr); assert.equal(run.stdout.trim(),'42');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  assert.equal(execute(dir,temp,join(out,'main.mjs')).stdout.trim(),'42');
  assert.deepEqual(JSON.parse(readFileSync(join(out,'main.mjs.map'),'utf8')).sourcesContent,[source]);
  assert.doesNotMatch(readFileSync(join(out,'main.mjs'),'utf8'),/<(?:T|number)>/);
  file(dep,'export function identity<T extends>(v:T):T{return v;}');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr); assert.equal(JSON.parse(bad.stdout)[0].code,'PARSER_ERROR');
  clean(temp);
}));

it('I.3.F: CLI borra tipos avanzados y conserva sus nodos y mapas sin enlazar imports de tipo', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc');
  const source='import {value} from "./dep.csc"; type A=import("./missing.csc").Only; type M<T>={-readonly [K in keyof T]-?:T[K]}; type R<T>=T extends {n:infer U}?U:never; const data:M<{n:number}>={n:value}; const result:R<typeof data>=data.n*2; console.log(result);';
  file(main,source); file(dep,'export const value=21;');
  const checked=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(checked.status,0,checked.stderr); assert.deepEqual(JSON.parse(checked.stdout),[]);
  const ast=craft(dir,temp,'check',main,'--ast');
  assert.equal(ast.status,0,ast.stderr);
  for(const kind of ['TsConditionalType','TsMappedType','TsIndexedAccessType','TsImportType','TsInferType']) assert.match(ast.stdout,new RegExp(kind));
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr); assert.equal(run.stdout.trim(),'42');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  assert.equal(execute(dir,temp,join(out,'main.mjs')).stdout.trim(),'42');
  assert.deepEqual(JSON.parse(readFileSync(join(out,'main.mjs.map'),'utf8')).sourcesContent,[source]);
  assert.doesNotMatch(readFileSync(join(out,'main.mjs'),'utf8'),/missing\.csc|infer U|keyof/);
  file(dep,'type T={ [K in string]: }; export const value=21;');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr); assert.equal(JSON.parse(bad.stdout)[0].code,'PARSER_ERROR');
  assert.equal(JSON.parse(bad.stdout)[0].filePath,dep);
  clean(temp);
}));

it('I.3.G: CLI conserva aserciones y predicados en AST, ejecuta y construye con mapas', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc');
  const source='import {ensure} from "./dep.csc"; let v!:unknown; v=21; ensure(v); const n=<number>v!; const r=(n*2 as number) satisfies number; console.log(r);';
  file(main,source); file(dep,'export function ensure(v:unknown):asserts v is number{if(typeof v!=="number")throw Error("number");}');
  const checked=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(checked.status,0,checked.stderr); assert.deepEqual(JSON.parse(checked.stdout),[]);
  const ast=craft(dir,temp,'check',main,'--ast');
  assert.equal(ast.status,0,ast.stderr);
  for(const kind of ['TsTypeAssertion','TsNonNullExpression','TsAsExpression','TsSatisfiesExpression']) assert.match(ast.stdout,new RegExp(kind));
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr); assert.equal(run.stdout.trim(),'42');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  assert.equal(execute(dir,temp,join(out,'main.mjs')).stdout.trim(),'42');
  assert.deepEqual(JSON.parse(readFileSync(join(out,'main.mjs.map'),'utf8')).sourcesContent,[source]);
  assert.doesNotMatch(readFileSync(join(out,'main.mjs'),'utf8'),/satisfies|as number|<number>|v!/);
  file(dep,'export function ensure(v:unknown):asserts v is {}');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr); assert.equal(JSON.parse(bad.stdout)[0].code,'PARSER_ERROR');
  assert.equal(JSON.parse(bad.stdout)[0].filePath,dep);
  clean(temp);
}));

it('I.3.H: CLI omite cláusulas de tipo y mantiene los efectos de specifiers inline', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc'), side=join(project,'side.csc');
  const source='import type {T} from "./missing.csc"; import {type T as X,value} from "./dep.csc"; import {type T as Y} from "./side.csc"; export type * from "./missing2.csc"; const r:T=value*2; console.log(r);';
  file(main,source); file(dep,'export type T=number; export const value=21;'); file(side,'export type T=number; console.log("efecto");');
  const checked=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(checked.status,0,checked.stderr); assert.deepEqual(JSON.parse(checked.stdout),[]);
  const ast=craft(dir,temp,'check',main,'--ast');
  assert.equal(ast.status,0,ast.stderr); assert.match(ast.stdout,/"typeOnly": true/);
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr); assert.equal(run.stdout.trim(),'efecto\n42');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  assert.equal(execute(dir,temp,join(out,'main.mjs')).stdout.trim(),'efecto\n42');
  assert.deepEqual(JSON.parse(readFileSync(join(out,'main.mjs.map'),'utf8')).sourcesContent,[source]);
  assert.doesNotMatch(readFileSync(join(out,'main.mjs'),'utf8'),/missing|type T/);
  file(main,'import {type T} from "./missing.csc";');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr); assert.equal(JSON.parse(bad.stdout)[0].code,'MODULE_LINK_ERROR');
  clean(temp);
}));

it('I.3.I: CLI conserva modificadores en AST y borra declaraciones ambientales en el grafo', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc');
  const source='import {Base} from "./dep.csc"; class C extends Base { public override result():number{return this.n*2;} } console.log(new C().result());';
  const dependency='export abstract class Base { protected readonly n=21; abstract result():number; } export declare const invisible:number;';
  file(main,source); file(dep,dependency);
  const ast=craft(dir,temp,'check',dep,'--ast');
  assert.equal(ast.status,0,ast.stderr);
  for(const kind of ['TsClassMethodSignature','TsAmbientVariableDeclaration','"abstract": true','"readonly"']) assert.ok(ast.stdout.includes(kind));
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr); assert.equal(run.stdout.trim(),'42');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  assert.equal(execute(dir,temp,join(out,'main.mjs')).stdout.trim(),'42');
  assert.deepEqual(JSON.parse(readFileSync(join(out,'dep.mjs.map'),'utf8')).sourcesContent,[dependency]);
  assert.doesNotMatch(readFileSync(join(out,'dep.mjs'),'utf8'),/abstract|readonly|invisible/);
  file(main,'import {invisible} from "./dep.csc"; console.log(invisible);');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr); assert.equal(JSON.parse(bad.stdout)[0].code,'MODULE_LINK_ERROR');
  clean(temp);
}));

it('I.3.J: CLI exporta solo las implementaciones y ejecuta propiedades de constructor', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc');
  const source='import {C,twice} from "./dep.csc"; console.log(twice(new C(21).value));';
  const dependency='export function twice(x:number):number; export function twice(x:any){return x*2;} export class C{constructor(x:number);constructor(public readonly value:number){}}';
  file(main,source); file(dep,dependency);
  const ast=craft(dir,temp,'check',dep,'--ast');
  assert.equal(ast.status,0,ast.stderr);
  for (const kind of ['TsFunctionOverloadDeclaration','TsClassMethodOverload','TsParameterProperty']) assert.ok(ast.stdout.includes(kind));
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr); assert.equal(run.stdout.trim(),'42');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  assert.equal(execute(dir,temp,join(out,'main.mjs')).stdout.trim(),'42');
  assert.deepEqual(JSON.parse(readFileSync(join(out,'dep.mjs.map'),'utf8')).sourcesContent,[dependency]);
  assert.match(readFileSync(join(out,'dep.mjs'),'utf8'),/this\.value = value;/);
  file(dep,'export function twice(x:number):number;');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr); assert.equal(JSON.parse(bad.stdout)[0].code,'PARSER_ERROR');
  clean(temp);
}));

it('I.3.K: CLI conserva AST enum y emite valor y asignación inversa ESM', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc');
  const source='import {Status} from "./dep.csc"; console.log(Status.Done,Status[42]);';
  const dependency='export enum Status{Start=21} export enum Status{Done=Start*2} export declare enum Gone{A}';
  file(main,source);file(dep,dependency);
  const ast=craft(dir,temp,'check',dep,'--ast');
  assert.equal(ast.status,0,ast.stderr);assert.match(ast.stdout,/TsEnumDeclaration/);
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 Done');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  assert.equal(execute(dir,temp,join(out,'main.mjs')).stdout.trim(),'42 Done');
  assert.deepEqual(JSON.parse(readFileSync(join(out,'dep.mjs.map'),'utf8')).sourcesContent,[dependency]);
  assert.doesNotMatch(readFileSync(join(out,'dep.mjs'),'utf8'),/Gone/);
  file(dep,'export const enum Status{Done=42}');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr);assert.equal(JSON.parse(bad.stdout)[0].code,'PARSER_ERROR');
  clean(temp);
}));

it('I.3.L: CLI conserva AST namespace y ejecuta fusiones ESM', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc');
  const source='import {N} from "./dep.csc"; console.log(N.inc(),N.value);';
  const dependency='export namespace N{export let value=41;} export namespace N{export function inc(){return ++value;}} declare module "vendor"{export const x:number;}';
  file(main,source);file(dep,dependency);
  const ast=craft(dir,temp,'check',dep,'--ast');
  assert.equal(ast.status,0,ast.stderr);assert.match(ast.stdout,/TsNamespaceDeclaration/);
  assert.match(ast.stdout,/TsAmbientModuleDeclaration/);
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42 42');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  assert.equal(execute(dir,temp,join(out,'main.mjs')).stdout.trim(),'42 42');
  assert.deepEqual(JSON.parse(readFileSync(join(out,'dep.mjs.map'),'utf8')).sourcesContent,[dependency]);
  assert.doesNotMatch(readFileSync(join(out,'dep.mjs'),'utf8'),/vendor/);
  file(dep,'export namespace N{export type Only=number;}');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr);
  assert.match(bad.stdout,/N/);
  clean(temp);
}));

it('I.3.M: CLI enlaza alias de valor y elimina las referencias ambientales legacy', () => fixture((dir,project,temp) => {
  const main=join(project,'main.csc'), dep=join(project,'dep.csc');
  const source='import {Alias} from "./dep.csc"; console.log(Alias.value);';
  const dependency='namespace N{export const value=42;} export import Alias=N; import type Missing=require("./missing.csc"); declare module "vendor"{function f():void;export = f;}';
  file(main,source);file(dep,dependency);
  const ast=craft(dir,temp,'check',dep,'--ast');
  assert.equal(ast.status,0,ast.stderr);assert.match(ast.stdout,/TsImportEqualsDeclaration/);
  assert.match(ast.stdout,/TsExportAssignment/);
  const run=craft(dir,temp,'run',main);
  assert.equal(run.status,0,run.stderr);assert.equal(run.stdout.trim(),'42');
  const out=join(dir,'out'), built=craft(dir,temp,'build',main,'-o',out);
  assert.equal(built.status,0,built.stderr);
  assert.equal(execute(dir,temp,join(out,'main.mjs')).stdout.trim(),'42');
  assert.deepEqual(JSON.parse(readFileSync(join(out,'dep.mjs.map'),'utf8')).sourcesContent,[dependency]);
  assert.doesNotMatch(readFileSync(join(out,'dep.mjs'),'utf8'),/require|vendor|missing/);
  file(dep,'export import Alias=require("missing");');
  const bad=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(bad.status,1,bad.stderr);
  assert.match(bad.stdout,/PARSER_ERROR.*CommonJS/s);
  clean(temp);
}));

it('I.4.A: CLI --symbols es unitario, serializable y opt-in',()=>fixture((dir,project,temp)=>{
  const main=join(project,'main.csc');
  file(main,'import {X} from "./absent.csc";type Score=number;const Score=42;function f(a:number){var b=2;return a+b;}');
  const bound=craft(dir,temp,'check',main,'--symbols');
  assert.equal(bound.status,0,bound.stderr);
  const model=JSON.parse(bound.stdout);
  assert.deepEqual(model.diagnostics,[]);
  assert.deepEqual(model.symbols.find((s:{name:string})=>s.name==='Score').spaces,['value','type']);
  assert.ok(model.scopes.some((s:{kind:string})=>s.kind==='parameters'));
  assert.ok(model.symbols.find((s:{name:string})=>s.name==='X').declarations[0].alias);
  assert.equal(craft(dir,temp,'check',main,'--diagnostics-json').status,1);
  file(main,'type A=number;type A=string;const result=42;');
  const invalid=craft(dir,temp,'check',main,'--symbols');
  assert.equal(invalid.status,1,invalid.stderr);
  assert.equal(JSON.parse(invalid.stdout).diagnostics[0].code,'BINDER_DUPLICATE_DECLARATION');
  const normal=craft(dir,temp,'check',main,'--diagnostics-json');
  assert.equal(normal.status,0,normal.stderr);assert.deepEqual(JSON.parse(normal.stdout),[]);
  assert.equal(craft(dir,temp,'check',main,'--symbols','--ast').status,1);
  assert.equal(craft(dir,temp,'check',main,'--symbols','--diagnostics-json').status,1);
  assert.equal(craft(dir,temp,'run',main,'--symbols').status,1);
  file(join(project,'craftscript.json'),'{"profile":"native"}');
  const native=craft(dir,temp,'check',main,'--symbols');
  assert.equal(native.status,1);assert.match(native.stderr,/perfil compatible/);
  clean(temp);
}));

it('I.4.B: CLI --references opt-in, mundo cerrado y flags incompatibles',()=>fixture((dir,project,temp)=>{
  const main=join(project,'main.csc');
  file(main,'import {X} from "./absent.csc";const n=42;function f(){return n+X+globalName;}');
  const bound=craft(dir,temp,'check',main,'--references');
  assert.equal(bound.status,0,bound.stderr);
  const model=JSON.parse(bound.stdout);
  assert.deepEqual(model.diagnostics,[]);
  assert.deepEqual(model.references.map((r:{status:string})=>r.status),['resolved','deferred-alias','unresolved']);
  assert.equal(craft(dir,temp,'check',main,'--diagnostics-json').status,1);
  const strict=craft(dir,temp,'check',main,'--references','--strict-local');
  assert.equal(strict.status,1,strict.stderr);
  assert.equal(JSON.parse(strict.stdout).diagnostics[0].code,'BINDER_UNRESOLVED_REFERENCE');
  for(const flag of ['--symbols','--ast','--diagnostics-json']) {
    assert.equal(craft(dir,temp,'check',main,'--references',flag).status,1);
  }
  assert.equal(craft(dir,temp,'check',main,'--strict-local').status,1);
  assert.equal(craft(dir,temp,'run',main,'--references').status,1);
  file(main,'const n=42;console.log(n);');
  assert.equal(craft(dir,temp,'run',main).stdout.trim(),'42');
  file(join(project,'craftscript.json'),'{"profile":"native"}');
  const native=craft(dir,temp,'check',main,'--references');
  assert.equal(native.status,1);assert.match(native.stderr,/perfil compatible/);
  clean(temp);
}));

it('I.4.C: CLI --references muestra miembros, alias y origen del diagnóstico; check habitual intacto',()=>fixture((dir,project,temp)=>{
  const main=join(project,'main.csc');
  file(main,'namespace N{export const x=42;const secret=1;} import A=N;const n=A.x;const bad=N.secret;');
  const inspected=craft(dir,temp,'check',main,'--references');
  assert.equal(inspected.status,0,inspected.stderr);
  const model=JSON.parse(inspected.stdout);
  assert.equal(model.aliases.length,1);
  assert.equal(model.aliases[0].target.status,'resolved');
  const target=model.references.find((r:{path:string[]})=>r.path.join('.')==='A.x').target;
  assert.equal(model.symbols[target.symbolId].name,'x');
  assert.equal(model.references.find((r:{path:string[]})=>r.path.join('.')==='N.secret').target.status,'private-member');
  const strict=craft(dir,temp,'check',main,'--references','--strict-local');
  assert.equal(strict.status,1,strict.stderr);
  assert.equal(JSON.parse(strict.stdout).diagnostics[0].code,'BINDER_PRIVATE_MEMBER');
  assert.equal(craft(dir,temp,'check',main,'--diagnostics-json').status,0);
  file(main,'declare module "vendor" {import A=B;import B=A;export = A;}');
  const cycle=craft(dir,temp,'check',main,'--references');
  assert.equal(cycle.status,1,cycle.stderr);
  assert.deepEqual(JSON.parse(cycle.stdout).diagnostics.map((d:{code:string})=>d.code),Array(2).fill('BINDER_ALIAS_CYCLE'));
  assert.equal(craft(dir,temp,'check',main,'--diagnostics-json').status,0);
  clean(temp);
}));

it('I.4.D: CLI --semantic-project recorre tipos, comprueba perfil y mantiene check/run históricos',()=>fixture((dir,project,temp)=>{
  const main=join(project,'main.csc'),dep=join(project,'dep.csc'),types=join(project,'types.csc');
  file(main,'import {n} from "./dep.csc";import type {T} from "./types.csc";const result:T=n;console.log(result);');
  file(dep,'export const n=42;');file(types,'export type T=number;');
  const valid=craft(dir,temp,'check',main,'--semantic-project');
  assert.equal(valid.status,0,valid.stderr);
  const model=JSON.parse(valid.stdout);
  assert.equal(model.modules.length,3);assert.deepEqual(model.diagnostics,[]);
  const entry=model.modules[0];
  assert.equal(entry.references.find((r:{referenceId:number})=>entry.binding.references[r.referenceId].name==='T').resolution.target.filePath,types);
  assert.equal(craft(dir,temp,'run',main).stdout.trim(),'42');
  const strict=craft(dir,temp,'check',main,'--semantic-project','--strict-local');
  assert.equal(strict.status,1,strict.stderr);
  assert.equal(JSON.parse(strict.stdout).diagnostics[0].code,'BINDER_UNRESOLVED_REFERENCE');
  file(main,'import type {T} from "./absent.csc";type X=T;export const n=42;');
  const absent=craft(dir,temp,'check',main,'--semantic-project');
  assert.equal(absent.status,1,absent.stderr);
  assert.equal(JSON.parse(absent.stdout).diagnostics[0].code,'SEMANTIC_MODULE_NOT_FOUND');
  assert.equal(craft(dir,temp,'check',main,'--diagnostics-json').status,0);
  for(const flag of ['--symbols','--references','--ast','--diagnostics-json'])
    assert.equal(craft(dir,temp,'check',main,'--semantic-project',flag).status,1);
  assert.equal(craft(dir,temp,'run',main,'--semantic-project').status,1);
  file(join(project,'craftscript.json'),'{"profile":"native"}');
  const native=craft(dir,temp,'check',main,'--semantic-project');
  assert.equal(native.status,1);assert.match(native.stderr,/perfil compatible/);
  clean(temp);
}));

it('I.4.E: CLI --types opt-in, diagnósticos JSON, configuración y compatibilidad histórica',()=>fixture((dir,project,temp)=>{
  const main=join(project,'main.csc'),dep=join(project,'dep.csc');
  file(dep,'export type T=number;export const n=42;');
  file(main,'import type {T} from "./dep.csc";import {n} from "./dep.csc";const a:T=n;const b:string=n;');
  const typed=craft(dir,temp,'check',main,'--types');
  assert.equal(typed.status,1,typed.stderr);
  const model=JSON.parse(typed.stdout);
  assert.equal(model.modules.length,2);
  assert.equal(model.diagnostics.length,1);
  assert.equal(model.diagnostics[0].code,'COMPATIBLE_TYPE_NOT_ASSIGNABLE');
  assert.equal(model.types[model.diagnostics[0].sourceTypeId].value,42);
  assert.equal(craft(dir,temp,'check',main).status,0);
  file(main,'import type {T} from "./dep.csc";const a:T=42;');
  assert.equal(craft(dir,temp,'check',main,'--types','--strict-local').status,0);
  for(const flag of ['--symbols','--references','--semantic-project','--ast','--diagnostics-json'])
    assert.equal(craft(dir,temp,'check',main,'--types',flag).status,1);
  assert.equal(craft(dir,temp,'run',main,'--types').status,1);
  file(join(project,'craftscript.json'),'{"profile":"native"}');
  const native=craft(dir,temp,'check',main,'--types');
  assert.equal(native.status,1);assert.match(native.stderr,/requiere el perfil compatible/);
}));

it('I.4.F: --types serializa formas estructurales, detecta errores y no activa checker habitual',()=>fixture((dir,project,temp)=>{
  const main=join(project,'main.csc'),dep=join(project,'dep.csc');
  file(dep,'export interface Base{readonly id:number;} export type Row=Base&{name:string};');
  file(main,'import type {Row} from "./dep.csc";const row:Row={id:1,name:"ok"};const tuple:readonly [number,string?]=[1];const bad:Row={id:1};');
  const typed=craft(dir,temp,'check',main,'--types');
  assert.equal(typed.status,1,typed.stderr);
  const model=JSON.parse(typed.stdout);
  assert.equal(model.modules.length,2);
  assert.equal(model.diagnostics.length,1);
  assert.equal(model.diagnostics[0].code,'COMPATIBLE_TYPE_NOT_ASSIGNABLE');
  const entry=model.modules[0];
  const tuple=model.types[entry.symbols.find((s:{name:string})=>s.name==='tuple').typeId];
  assert.equal(tuple.kind,'tuple');assert.equal(tuple.readonly,true);assert.equal(tuple.elements[1].optional,true);
  assert.equal(craft(dir,temp,'check',main).status,0);
}));
