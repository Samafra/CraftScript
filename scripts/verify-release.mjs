// Verificación local de paquetes propios. No instala nada global ni consulta
// el registro npm: instala el tarball en un prefijo temporal sin lifecycle.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import yauzl from 'yauzl';
import { filesIn } from './release-files.mjs';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
export const extensionManifest = JSON.parse(readFileSync(join(root, 'vscode-craftscript', 'package.json'), 'utf8'));

export function releasePaths(directory = join(root, 'dist')) {
  const { name, version } = manifest;
  assert.match(version, /^\d+\.\d+\.\d+$/, 'La versión común de CLI/VSIX debe ser numérica');
  return {
    cli: join(directory, `${name}-${version}.tgz`),
    vsix: join(directory, `${extensionManifest.name}-${version}.vsix`),
    checksums: join(directory, `SHA256SUMS-${version}.txt`),
  };
}

export function plainEnvironment() {
  const env = { ...process.env, NO_COLOR: '1', NODE_DISABLE_COLORS: '1' };
  // Las pruebas del producto instalado no deben depender de tsx, loaders ni
  // NODE_PATH procedentes del proyecto que construyó los paquetes.
  delete env.FORCE_COLOR;
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  return env;
}

export function npm(args, options = {}) {
  const cli = process.env.npm_execpath;
  // npm run proporciona la ruta absoluta de npm-cli.js también en Windows.
  // Evitar shell=true preserva rutas con espacios y caracteres especiales.
  if (!cli && process.platform === 'win32') {
    throw new Error('Ejecuta este script mediante npm run en Windows');
  }
  return spawnSync(cli ? process.execPath : 'npm', cli ? [cli, ...args] : args, {
    cwd: root, encoding: 'utf8', env: plainEnvironment(), timeout: 300000,
    maxBuffer: 8 * 1024 * 1024, ...options,
  });
}

export function successful(result, label) {
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${label}:\n${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  return result.stdout ?? '';
}

function node(args, cwd, options = {}, executable = process.execPath) {
  return spawnSync(executable, args, {
    cwd, encoding: 'utf8', env: plainEnvironment(), timeout: 30000,
    maxBuffer: 8 * 1024 * 1024, ...options,
  });
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function checksumText(paths) {
  return [paths.cli, paths.vsix].map(path => `${sha256(path)}  ${basename(path)}\n`).join('');
}

export function verifyChecksums(paths) {
  assert.equal(readFileSync(paths.checksums, 'utf8'), checksumText(paths),
    'Los SHA-256 no coinciden con la pareja de paquetes de esta versión');
}

// El VSIX es un ZIP: leerlo realmente, no comprobar el directorio de
// preparación. Limitar tamaño, nombres y enlaces antes de extraerlo.
async function readVsix(path) {
  const zip = await new Promise((accept, reject) => {
    yauzl.open(path, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (err, file) =>
      err ? reject(err) : accept(file));
  });
  return new Promise((accept, reject) => {
    const result = new Map();
    const seen = new Set();
    let failure;
    let ended = false;
    let total = 0;
    const fail = err => { failure ??= err; zip.close(); };
    zip.on('error', fail);
    zip.on('close', () => failure ? reject(failure) : ended ? accept(result) : reject(new Error('VSIX incompleto')));
    zip.on('end', () => { ended = true; });
    zip.on('entry', async entry => {
      try {
        const name = entry.fileName;
        const directory = name.endsWith('/');
        const parts = (directory ? name.slice(0, -1) : name).split('/');
        assert.ok(parts.every(part => part && part !== '.' && part !== '..' && !/[\\:\0]/.test(part)), `Ruta VSIX no válida: ${name}`);
        assert.ok(!seen.has(name.toLowerCase()), `Ruta VSIX duplicada: ${name}`);
        seen.add(name.toLowerCase());
        assert.ok(seen.size <= 256, 'Demasiadas entradas en VSIX');
        assert.notEqual((entry.externalFileAttributes >>> 16) & 0o170000, 0o120000, 'Enlace simbólico en VSIX');
        if (directory) { zip.readEntry(); return; }
        total += entry.uncompressedSize;
        assert.ok(entry.uncompressedSize <= 8 * 1024 * 1024 && total <= 32 * 1024 * 1024, 'VSIX demasiado grande');
        const stream = await new Promise((accept, reject) =>
          zip.openReadStream(entry, (err, input) => err ? reject(err) : accept(input)));
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        assert.equal(bytes.length, entry.uncompressedSize, `Tamaño VSIX incorrecto: ${name}`);
        result.set(name, bytes);
        zip.readEntry();
      } catch (error) { fail(error); }
    });
    zip.readEntry();
  });
}

function exactNames(actual, expected, label) {
  assert.deepEqual([...actual].sort(), [...expected].sort(), label);
}

function frames(messages) {
  return messages.map(message => {
    const json = JSON.stringify(message);
    return `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`;
  }).join('');
}

function decodeFrames(output) {
  const bytes = Buffer.from(output);
  const responses = [];
  let pos = 0;
  while (pos < bytes.length) {
    const end = bytes.indexOf('\r\n\r\n', pos);
    assert.ok(end >= 0, 'Cabecera JSON-RPC incompleta');
    const header = bytes.subarray(pos, end).toString('ascii');
    const length = /^Content-Length: (\d+)$/i.exec(header);
    assert.ok(length, 'Cabecera JSON-RPC inválida');
    const start = end + 4;
    pos = start + Number(length[1]);
    assert.ok(pos <= bytes.length, 'Respuesta JSON-RPC incompleta');
    responses.push(JSON.parse(bytes.subarray(start, pos).toString('utf8')));
  }
  return responses;
}

// Consumir el paquete por su nombre desde fuera del repositorio. La API
// no puede iniciar el CLI, depender de tsx ni delegar en TypeScript.
function smokeApi(install) {
  const script = join(install, 'api-check.mjs');
  writeFileSync(script, `
import assert from 'node:assert/strict';
import { createCompiler, createCompatibleCompiler, createProjectCompiler, loadProjectConfig, toCompilerDiagnostic, bindCompatibleSource, bindCompatibleProgram, resolveCompatibleSource, resolveCompatibleProgram, resolveCompatibleProject, analyzeCompatibleTypes, checkCompatibleTypesProject, classifyCompatibleModule, resolveCompatibleModule, parseCompatibleDeclarationSource, isCompatibleLibrary, emitCompatibleDeclarations,
  CompilerProfileError, CraftError, formatCraftScript, scanSource, createContextualScanner, parseEcmaSource, parseTypeScriptSource, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource, TokenType } from 'craftscript';
import { resolve } from 'node:path';
import { craftscriptVite } from 'craftscript/vite';
assert.equal(craftscriptVite().name, 'craftscript');
assert.ok(isCompatibleLibrary('es-core'));
assert.ok(isCompatibleLibrary('dom'));
assert.ok(!isCompatibleLibrary('unknown-library'));
assert.ok(emitCompatibleDeclarations('export const answer=42;', 'api.csc').code.includes('answer: 42'));
assert.ok(createCompatibleCompiler().emitDeclarations('export function double(n:number):number{return n*2;}', 'api.csc').code.includes('double(n: number): number;'));
// I.6.A: el paquete instalado expone contratos diferentes de ejecución y tipos.
const packageRuntime = resolveCompatibleModule(resolve('api-check.mjs'), 'craftscript', { mode: 'runtime' });
const packageTypes = resolveCompatibleModule(resolve('api-check.mjs'), 'craftscript', { mode: 'types' });
assert.equal(packageRuntime.target, resolve('node_modules/craftscript/build/index.js'));
assert.equal(packageTypes.target, resolve('node_modules/craftscript/build/index.d.ts'));
assert.equal(parseCompatibleDeclarationSource('export function double(n:number):number;', 'api.d.ts').body[0].kind, 'TsAmbientFunctionDeclaration');
assert.equal(classifyCompatibleModule(resolve('api-check.mjs'), 'node:fs').kind, 'delegated');
assert.equal(resolveCompatibleModule(resolve('api-check.mjs'), 'craftscript/private', { mode: 'runtime' }).status, 'blocked');
const scanned = scanSource('0x2A === 4_2; 9007199254740993n', 'virtual.ts', 'compatible');
assert.deepEqual(scanned.slice(0, -1).map(t => t.type),
  [TokenType.NUMBER, TokenType.STRICT_EQ, TokenType.NUMBER, TokenType.SEMICOLON, TokenType.BIGINT]);
assert.equal(scanned[0].literal, 42);
assert.equal(scanned[4].literal, '9007199254740993');
assert.equal(scanned[4].raw, '9007199254740993n');
const contextual = createContextualScanner('/a[b/]c/gi >>=x', 'virtual.ts');
const mark = contextual.checkpoint();
assert.equal(contextual.peek().type, TokenType.SLASH);
assert.deepEqual(contextual.next('regexp').regexp, { pattern: 'a[b/]c', flags: 'gi' });
assert.equal(contextual.peek().type, TokenType.SHIFT_RIGHT_ASSIGN);
assert.equal(contextual.next('type-close').raw, '>');
assert.equal(contextual.next('type-close').raw, '>');
assert.equal(contextual.next().raw, '=');
contextual.restore(mark);
assert.equal(contextual.next('regexp').type, TokenType.REGEXP);
const typedSource = 'export const result:number=((n:number):number=>n*2)(21);';
const typedAst = parseTypeScriptSource(typedSource, 'virtual.csc');
const typedEmission = emitTypeScriptSource(typedSource, 'virtual.csc');
assert.deepEqual(typedEmission.ast, typedAst);
assert.equal(typedAst.body[0].declaration.declarations[0].typeAnnotation.type.kind, 'TsKeywordType');
assert.equal((await import('data:text/javascript,' + encodeURIComponent(typedEmission.code))).result, 42);
assert.deepEqual(typedEmission.map.sourcesContent, [typedSource]);
assert.throws(() => parseEcmaSource(typedSource, 'virtual.csc'), CraftError);
assert.equal(createCompatibleCompiler().compileSource(typedSource, 'virtual.csc').code, typedEmission.code);
const structuralSource = 'export type Shape={readonly value:number}; type Pair=readonly [number,number?]; const [a,b]:Pair=[40,2]; export const result:Shape={value:a+(b??0)};';
const structuralAst = parseTypeScriptSource(structuralSource, 'virtual.csc');
assert.equal(structuralAst.body[0].kind, 'TsTypeAliasDeclaration');
assert.equal(structuralAst.body[0].exported, true);
assert.equal(structuralAst.body[0].type.members[0].readonly, true);
assert.equal(structuralAst.body[1].type.type.kind, 'TsTupleType');
const structuralModule = createCompatibleCompiler().compileSource(structuralSource, 'virtual.csc');
assert.deepEqual([...structuralModule.exports.keys()], ['result']);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(structuralModule.code))).result.value, 42);
assert.deepEqual(structuralModule.map.sourcesContent, [structuralSource]);
const typesOnly = createCompatibleCompiler().compileSource('export type Only={n:number};', 'virtual.csc');
assert.equal(typesOnly.code, '');
assert.equal(typesOnly.exports.size, 0);
assert.throws(() => parseEcmaSource(structuralSource, 'virtual.csc'), CraftError);
const callbackSource = 'export type Callback=(n:number)=>number; type API={run(n:number,cb:Callback):number}; const api:API={run(n,cb){return cb(n);}}; export const result=api.run(21,(n:number):number=>n*2);';
const callbackAst = parseTypeScriptSource(callbackSource, 'virtual.csc');
assert.equal(callbackAst.body[0].type.kind, 'TsFunctionType');
assert.equal(callbackAst.body[0].type.params[0].kind, 'TsSignatureParameter');
assert.equal(callbackAst.body[1].type.members[0].kind, 'TsMethodSignature');
const callbackModule = createCompatibleCompiler().compileSource(callbackSource, 'virtual.csc');
assert.deepEqual([...callbackModule.exports.keys()], ['result']);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(callbackModule.code))).result, 42);
assert.deepEqual(callbackModule.map.sourcesContent, [callbackSource]);
assert.throws(() => parseEcmaSource(callbackSource, 'virtual.csc'), CraftError);
const interfaceSource = 'export interface A { n:number } export default interface B extends A { next():this } class C implements A { n=42; } export const result=new C().n;';
const interfaceAst = parseTypeScriptSource(interfaceSource, 'virtual.csc');
assert.equal(interfaceAst.body[1].kind, 'TsInterfaceDeclaration');
assert.equal(interfaceAst.body[1].defaultExport, true);
assert.equal(interfaceAst.body[1].extends[0].name[0].name, 'A');
assert.equal(interfaceAst.body[1].body.members[0].returnType.kind, 'TsThisType');
assert.equal(interfaceAst.body[2].implements[0].name[0].name, 'A');
const interfaceModule = createCompatibleCompiler().compileSource(interfaceSource, 'virtual.csc');
assert.deepEqual([...interfaceModule.exports.keys()], ['result']);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(interfaceModule.code))).result, 42);
assert.deepEqual(interfaceModule.map.sourcesContent, [interfaceSource]);
assert.throws(() => parseEcmaSource(interfaceSource, 'virtual.csc'), CraftError);
const genericSource = 'export type Box<T>=T[]; export function id<T>(v:T):T{return v;} const fn=id<number>; export const result=fn(id<number>(42));';
const genericAst = parseTypeScriptSource(genericSource, 'virtual.csc');
assert.equal(genericAst.body[0].typeParameters.kind, 'TsTypeParameterList');
assert.equal(genericAst.body[0].typeParameters.params[0].id.name, 'T');
assert.equal(genericAst.body[1].declaration.typeParameters.params[0].id.name, 'T');
assert.equal(genericAst.body[2].declarations[0].init.kind, 'TsInstantiationExpression');
assert.equal(genericAst.body[2].declarations[0].init.typeArguments.types[0].kind, 'TsKeywordType');
const genericModule = createCompatibleCompiler().compileSource(genericSource, 'virtual.csc');
assert.deepEqual([...genericModule.exports.keys()], ['id', 'result']);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(genericModule.code))).result, 42);
assert.deepEqual(genericModule.map.sourcesContent, [genericSource]);
assert.throws(() => parseEcmaSource(genericSource, 'virtual.csc'), CraftError);
const advancedSource = 'export type M<T>={-readonly [K in keyof T]-?:T[K]}; type R<T>=T extends {n:infer U}?U:never; type Only=typeof import("./missing.csc").value; const data:M<{n:number}>={n:21}; export const result:R<typeof data>=data.n*2;';
const advancedAst = parseTypeScriptSource(advancedSource, 'virtual.csc');
assert.equal(advancedAst.body[0].type.kind, 'TsMappedType');
assert.equal(advancedAst.body[0].type.type.kind, 'TsIndexedAccessType');
assert.equal(advancedAst.body[1].type.kind, 'TsConditionalType');
assert.equal(advancedAst.body[2].type.kind, 'TsImportType');
const advancedModule = createCompatibleCompiler().compileSource(advancedSource, 'virtual.csc');
assert.deepEqual([...advancedModule.exports.keys()], ['result']);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(advancedModule.code))).result, 42);
assert.deepEqual(advancedModule.map.sourcesContent, [advancedSource]);
assert.throws(() => parseEcmaSource(advancedSource, 'virtual.csc'), CraftError);
const assertionSource = 'export function ensure(v:unknown):asserts v is number{if(typeof v!=="number")throw Error("number");} let v!:unknown; v=42; ensure(v); export const result=(<number>v! as number) satisfies number;';
const assertionAst = parseTypeScriptSource(assertionSource, 'virtual.csc');
assert.equal(assertionAst.body[0].declaration.returnType.type.kind, 'TsTypePredicate');
assert.equal(assertionAst.body[1].declarations[0].definite, true);
assert.equal(assertionAst.body[4].declaration.declarations[0].init.kind, 'TsSatisfiesExpression');
const assertionModule = createCompatibleCompiler().compileSource(assertionSource, 'virtual.csc');
assert.deepEqual([...assertionModule.exports.keys()], ['ensure','result']);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(assertionModule.code))).result, 42);
assert.deepEqual(assertionModule.map.sourcesContent, [assertionSource]);
assert.throws(() => parseEcmaSource(assertionSource, 'virtual.csc'), CraftError);
const typeModuleSource = 'import type {T} from "./absent.csc"; export type * as Only from "./other.csc"; const value:T=42; export {type T,value as result};';
const typeModuleAst = parseTypeScriptSource(typeModuleSource, 'virtual.csc');
assert.equal(typeModuleAst.body[0].typeOnly, true);
assert.equal(typeModuleAst.body[1].typeOnly, true);
assert.equal(typeModuleAst.body[3].specifiers[0].typeOnly, true);
const typeModule = createCompatibleCompiler().compileSource(typeModuleSource, 'virtual.csc');
assert.deepEqual([...typeModule.exports.keys()], ['result']);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(typeModule.code))).result, 42);
assert.deepEqual(typeModule.map.sourcesContent, [typeModuleSource]);
assert.throws(() => parseEcmaSource(typeModuleSource, 'virtual.csc'), CraftError);
const declarationsSource = 'export declare const ignored:number; export abstract class Base{protected readonly n=21; abstract result():number;} class C extends Base{override result():number{return this.n*2;}} export const result=new C().result();';
const declarationsAst = parseTypeScriptSource(declarationsSource, 'virtual.csc');
assert.equal(declarationsAst.body[0].kind, 'TsAmbientVariableDeclaration');
assert.equal(declarationsAst.body[1].declaration.abstract, true);
assert.equal(declarationsAst.body[1].declaration.body.body[1].kind, 'TsClassMethodSignature');
const declarationsModule = createCompatibleCompiler().compileSource(declarationsSource, 'virtual.csc');
assert.deepEqual([...declarationsModule.exports.keys()], ['Base','result']);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(declarationsModule.code))).result, 42);
assert.deepEqual(declarationsModule.map.sourcesContent, [declarationsSource]);
assert.throws(() => parseEcmaSource(declarationsSource, 'virtual.csc'), CraftError);
const overloadSource = 'export function f(x:number):number; export function f(x:any){return x*2;} export class C{constructor(x:number);constructor(public readonly value:number){}} export const result=f(new C(21).value);';
const overloadAst = parseTypeScriptSource(overloadSource, 'virtual.csc');
assert.equal(overloadAst.body[0].kind, 'TsFunctionOverloadDeclaration');
assert.equal(overloadAst.body[2].declaration.body.body[0].kind, 'TsClassMethodOverload');
assert.equal(overloadAst.body[2].declaration.body.body[1].value.params[0].parameterProperty.kind, 'TsParameterProperty');
const overloadModule = createCompatibleCompiler().compileSource(overloadSource, 'virtual.csc');
assert.deepEqual([...overloadModule.exports.keys()], ['f','C','result']);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(overloadModule.code))).result, 42);
assert.deepEqual(overloadModule.map.sourcesContent, [overloadSource]);
assert.throws(() => parseEcmaSource(overloadSource, 'virtual.csc'), CraftError);
const enumSource = 'export enum Status{Start=21} export enum Status{Done=Start*2} export declare enum Invisible{A=1} export const result=Status.Done;';
const enumAst = parseTypeScriptSource(enumSource, 'virtual.csc');
assert.equal(enumAst.body[0].kind, 'TsEnumDeclaration');
assert.equal(enumAst.body[0].members[0].kind, 'TsEnumMember');
const enumModule = createCompatibleCompiler().compileSource(enumSource, 'virtual.csc');
assert.deepEqual([...enumModule.exports.keys()], ['Status','result']);
const enumInstance = await import('data:text/javascript,' + encodeURIComponent(enumModule.code));
assert.equal(enumInstance.result, 42);
assert.equal(enumInstance.Status[42], 'Done');
assert.deepEqual(enumModule.map.sourcesContent, [enumSource]);
assert.throws(() => parseEcmaSource(enumSource, 'virtual.csc'), CraftError);
assert.throws(() => parseTypeScriptSource('const enum E{A}', 'virtual.csc'), CraftError);



const genericScanner = createContextualScanner('<<T>>=x', 'virtual.csc');
assert.equal(genericScanner.peek().raw, '<<');
assert.equal(genericScanner.next('type-open').raw, '<');
assert.equal(genericScanner.next('type-open').raw, '<');
assert.equal(genericScanner.next().raw, 'T');
assert.equal(genericScanner.next('type-close').raw, '>');
assert.equal(genericScanner.next('type-close').raw, '>');
assert.equal(genericScanner.next().raw, '=');
const ast = parseEcmaSource('export const result=2 ** 3 ** 2; if(result) /a/.test("a");', 'virtual.ts');
assert.deepEqual(ast.body.map(n => n.kind), ['ExportNamedDeclaration', 'IfStatement']);
const power = ast.body[0].declaration.declarations[0].init;
assert.equal(power.operator, '**');
assert.equal(power.right.operator, '**');
assert.equal(ast.body[1].consequent.expression.callee.object.literalKind, 'regexp');
assert.throws(() => parseEcmaSource('const x=1 ?? 2 || 3;', 'virtual.ts'), error => {
  const diagnostic = toCompilerDiagnostic(error);
  return diagnostic.code === 'PARSER_ERROR' && diagnostic.filePath === resolve('virtual.ts');
});
const moduleAst = parseEcmaSource('import d,{x as y} from "inexistente"; export default async (a=2,...xs)=>await import(d); function* g(){yield* [1];}', 'modulo.mjs');
assert.deepEqual(moduleAst.body.map(n => n.kind), ['ImportDeclaration', 'ExportDefaultDeclaration', 'FunctionDeclaration']);
assert.equal(moduleAst.body[0].specifiers[1].local.name, 'y');
const arrow = moduleAst.body[1].declaration;
assert.equal(arrow.kind, 'ArrowFunctionExpression');
assert.equal(arrow.async, true);
assert.deepEqual(arrow.params.map(p => p.kind), ['AssignmentPattern', 'RestElement']);
assert.equal(arrow.body.argument.kind, 'ImportExpression');
assert.equal(moduleAst.body[2].body.body[0].expression.delegate, true);
assert.throws(() => parseEcmaSource('function f(){await x;}', 'modulo.mjs'), error => {
  const d = toCompilerDiagnostic(error);
  return d.code === 'PARSER_ERROR' && d.filePath === resolve('modulo.mjs');
});
const patternsAst = parseEcmaSource('const [a,...rest]=xs; for(const {x=2} of rows){switch(x){case 1:break;}} try{}catch({message}){}', 'control.mjs');
assert.deepEqual(patternsAst.body.map(n => n.kind), ['VariableDeclaration', 'ForOfStatement', 'TryStatement']);
assert.equal(patternsAst.body[0].declarations[0].id.kind, 'ArrayPattern');
assert.equal(patternsAst.body[0].declarations[0].id.elements[1].kind, 'RestElement');
assert.equal(patternsAst.body[1].left.declarations[0].id.kind, 'ObjectPattern');
assert.equal(patternsAst.body[1].body.body[0].cases[0].kind, 'SwitchCase');
assert.equal(patternsAst.body[2].handler.param.kind, 'ObjectPattern');
assert.throws(() => parseEcmaSource('const n={a=1};', 'control.mjs'), error => {
  const d = toCompilerDiagnostic(error);
  return d.code === 'PARSER_ERROR' && d.filePath === resolve('control.mjs');
});
const classAst = parseEcmaSource('export class C extends B{#x=1;static{this.n=1;}constructor(){super();}get x(){return this.#x;}} const c=new C();', 'clases.mjs');
assert.deepEqual(classAst.body.map(n => n.kind), ['ExportNamedDeclaration', 'VariableDeclaration']);
const cls = classAst.body[0].declaration;
assert.equal(cls.kind, 'ClassDeclaration');
assert.equal(cls.superClass.name, 'B');
assert.deepEqual(cls.body.body.map(n => n.kind), ['PropertyDefinition', 'StaticBlock', 'MethodDefinition', 'MethodDefinition']);
assert.equal(cls.body.body[0].key.kind, 'PrivateIdentifier');
assert.equal(cls.body.body[2].methodKind, 'constructor');
assert.equal(classAst.body[1].declarations[0].init.kind, 'NewExpression');
assert.throws(() => parseEcmaSource('class X{m(){return this.#missing;}}', 'clases.mjs'), error => {
  const d = toCompilerDiagnostic(error);
  return d.code === 'PARSER_ERROR' && d.filePath === resolve('clases.mjs');
});
const auditAst = parseEcmaSource('export {x}; const x=1; {let x=2;}', 'auditoria.mjs');
assert.deepEqual(auditAst.body.map(n => n.kind), ['ExportNamedDeclaration', 'VariableDeclaration', 'BlockStatement']);
for (const invalid of ['let x;{var x;}', 'export {missing};', 'export default 1;export default 2;']) {
  assert.throws(() => parseEcmaSource(invalid, 'auditoria.mjs'), error => {
    const d = toCompilerDiagnostic(error);
    return d.code === 'PARSER_ERROR' && d.filePath === resolve('auditoria.mjs');
  });
}
const em = emitEcmaSource('export const answer=2**3+34;', 'emission.mjs', {outputFile:'dist/result.mjs'});
assert.equal(em.map.file, 'result.mjs');
assert.deepEqual(em.map.sourcesContent, ['export const answer=2**3+34;']);
assert.equal(emitEcmaProgram(em.ast, em.map.sourcesContent[0], em.filePath).code, em.code);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(em.code))).answer, 42);
const compatible = createCompatibleCompiler();
const binderSource='type Score=number;const Score=42;type T=number;type T=string;';
const binderAst=parseTypeScriptSource(binderSource,'virtual.csc');
const binder=bindCompatibleProgram(binderAst,'virtual.csc');
assert.deepEqual(binder.ownSymbol(binder.rootScopeId,'Score','type').spaces,['value','type']);
assert.equal(binder.symbolOfDeclaration(binderAst.body[0].id),binder.ownSymbol(binder.rootScopeId,'Score','value').id);
assert.equal(binder.diagnostics[0].code,'BINDER_DUPLICATE_DECLARATION');
assert.equal(JSON.stringify(compatible.bindSource(binderSource,'virtual.csc')),JSON.stringify(bindCompatibleSource(binderSource,'virtual.csc')));
const referenceSource='type X=number;const X=42;const y:X=X;';
const referenceAst=parseTypeScriptSource(referenceSource,'virtual.csc');
const resolved=resolveCompatibleProgram(referenceAst,'virtual.csc',{strictLocal:true});
assert.deepEqual(resolved.references.map(r=>[r.matchedSpace,r.status]),[['type','resolved'],['value','resolved']]);
assert.deepEqual(resolved.diagnostics,[]);
assert.equal(JSON.stringify(resolved),JSON.stringify(resolveCompatibleSource(referenceSource,'virtual.csc',{strictLocal:true})));
assert.equal(JSON.stringify(resolved),JSON.stringify(compatible.resolveSource(referenceSource,'virtual.csc',{strictLocal:true})));
const qualifiedSource='namespace N{export class C{} export const x=42;} import A=N;type T=A.C;const result=A.x;';
const qualified=compatible.resolveSource(qualifiedSource,'virtual.csc',{strictLocal:true});
assert.deepEqual(qualified.diagnostics,[]);
assert.equal(qualified.aliases.length,1);
assert.equal(qualified.aliasOf(qualified.aliases[0].symbolId,qualified.aliases[0].declarationIndex),qualified.aliases[0]);
for(const [p,space,name] of [['A.C','type','C'],['A.x','value','x']]) {
  const ref=qualified.references.find(r=>r.path.join('.')===p);
  assert.equal(ref.target.status,'resolved');
  assert.equal(ref.target.matchedSpace,space);
  assert.equal(qualified.symbols[ref.target.symbolId].name,name);
}
const cyclic=compatible.resolveSource('declare module "vendor" { import A=B;import B=A;export = A; }','virtual.csc');
assert.deepEqual(cyclic.diagnostics.map(d=>d.code),['BINDER_ALIAS_CYCLE','BINDER_ALIAS_CYCLE']);
const semanticMain=resolve('semantic-main.csc'),semanticDep=resolve('semantic-dep.csc'),semanticType=resolve('semantic-type.csc');
const semanticSources=new Map([
  [semanticMain,'import {x} from "./semantic-dep.csc";import type {T} from "./semantic-type.csc";const n:T=x;'],
  [semanticDep,'export const x=42;'],
  [semanticType,'export type T=number;'],
]);
const semantic=compatible.resolveProject(semanticMain,semanticSources,{strictLocal:true});
assert.deepEqual(semantic.diagnostics,[]);
assert.equal(semantic.modules.length,3);
assert.equal(compatible.checkProject(semanticMain,semanticSources).modules.size,2);
assert.equal(semantic.resolveExport(semanticType,'T').target.filePath,semanticType);
const semanticUnit=semantic.moduleOf(semanticMain);
assert.equal(semanticUnit.references[0].resolution.target.filePath,semanticType);
assert.equal(semanticUnit.references[1].resolution.target.filePath,semanticDep);
assert.equal(JSON.stringify(semantic),JSON.stringify(resolveCompatibleProject(semanticMain,undefined,semanticSources,{strictLocal:true})));
const typedGraph=compatible.checkTypesProject(semanticMain,semanticSources);
assert.deepEqual(typedGraph.diagnostics,[]);
const typedUnit=typedGraph.moduleOf(semanticMain);
assert.equal(typedGraph.types[typedUnit.symbols.find(s=>s.name==='n'&&s.space==='value').typeId].name,'number');
assert.equal(JSON.stringify(typedGraph),JSON.stringify(analyzeCompatibleTypes(typedGraph.semanticProject)));
const typedBadSources=new Map(semanticSources);
typedBadSources.set(semanticMain,'import {x} from "./semantic-dep.csc";const n:string=x;');
const typedBad=checkCompatibleTypesProject(semanticMain,undefined,typedBadSources);
assert.equal(typedBad.diagnostics[0].code,'COMPATIBLE_TYPE_NOT_ASSIGNABLE');
assert.equal(compatible.checkProject(semanticMain,typedBadSources).modules.size,2);
const structuralTypes=compatible.checkTypesProject(semanticMain,new Map([
  [semanticMain,'import type {Row} from "./semantic-type.csc";const row:Row={id:1,label:"ok"};const tuple:readonly [number,string?]=[1];const bad:Row={id:1};'],
  [semanticType,'export interface Base{readonly id:number;} export type Row=Base&{label:string};'],
]));
assert.equal(structuralTypes.diagnostics.length,1);
assert.equal(structuralTypes.diagnostics[0].code,'COMPATIBLE_TYPE_NOT_ASSIGNABLE');
const structuralTypeUnit=structuralTypes.moduleOf(semanticMain);
const structuralType=(name)=>structuralTypes.types[structuralTypeUnit.symbols.find(s=>s.name===name&&s.space==='value').typeId];
assert.equal(structuralType('row').kind,'intersection');
assert.equal(structuralType('tuple').kind,'tuple');
assert.equal(structuralType('tuple').readonly,true);
const i4gTypes=compatible.checkTypesProject(semanticMain,new Map([
  [semanticMain,'import {f} from "./semantic-dep.csc";const answer=f(42);f("bad");f();'],
  [semanticDep,'export function f(n:number):number{return n;}'],
]));
const i4gSymbols=i4gTypes.moduleOf(semanticMain).symbols;
const i4gFunction=i4gTypes.types[i4gSymbols.find(s=>s.name==='f'&&s.space==='value').typeId];
assert.equal(i4gFunction.kind,'function');assert.equal(i4gFunction.parameters.length,1);
assert.equal(i4gTypes.types[i4gFunction.returnTypeId].name,'number');
assert.equal(i4gTypes.types[i4gSymbols.find(s=>s.name==='answer').typeId].name,'number');
assert.deepEqual(i4gTypes.diagnostics.map(d=>d.code),['COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CALL_ARITY']);
const i4hTypes=compatible.checkTypesProject(semanticMain,new Map([
  [semanticMain,'import {C} from "./semantic-dep.csc";const c=new C(42);const answer=c.get();c.id=1;new C("bad");'],
  [semanticDep,'export class Base{constructor(public readonly id:number){}}export class C extends Base{get():number{return this.id;}}'],
]));
const i4hSymbols=i4hTypes.moduleOf(semanticMain).symbols;
const i4hCtor=i4hTypes.types[i4hSymbols.find(s=>s.name==='C'&&s.space==='value').typeId];
const i4hInstance=i4hTypes.types[i4hSymbols.find(s=>s.name==='C'&&s.space==='type').typeId];
assert.equal(i4hCtor.kind,'class-constructor');assert.equal(i4hInstance.kind,'class-instance');
assert.equal(i4hCtor.instanceTypeId,i4hInstance.id);
assert.equal(i4hInstance.members.find(m=>m.name==='id').readonly,true);
assert.equal(i4hTypes.types[i4hSymbols.find(s=>s.name==='answer').typeId].name,'number');
assert.deepEqual(i4hTypes.diagnostics.map(d=>d.code),['COMPATIBLE_CLASS_READONLY','COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
const i4iTypes=compatible.checkTypesProject(semanticMain,new Map([
  [semanticMain,'type W={x?:number};type Callable={(n:number):number};type I={a?:number}&{b?:number};type S={a:number};const ok:I={a:1};const bad:W={} as Callable;class Base{}class Child extends Base{override toString():string{return "ok";}}'],
]));
const i4iId=name=>i4iTypes.moduleOf(semanticMain).symbols.find(s=>s.name===name&&s.space==='type').typeId;
assert.equal(i4iTypes.isAssignable(i4iId('Callable'),i4iId('W')),'no');
assert.equal(i4iTypes.isAssignable(i4iId('S'),i4iId('I')),'yes');
assert.deepEqual(i4iTypes.diagnostics.map(d=>d.code),['COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
assert.equal(JSON.stringify(i4iTypes),JSON.stringify(analyzeCompatibleTypes(i4iTypes.semanticProject)));

assert.equal(compatible.profile, 'compatible');
const entryJs = resolve('i2j-main.mjs');
const depJs = resolve('i2j-dep.mjs');
const virtualGraph = new Map([
  [entryJs, 'export {n as answer} from "./i2j-dep.mjs";'],
  [depJs, 'export const n=42;'],
]);
const linked = compatible.checkProject(entryJs, virtualGraph);
assert.deepEqual(linked.resolveExport(entryJs, 'answer'), {kind:'resolved', filePath:depJs, bindingName:'n'});
assert.equal('code' in linked.modules.get(entryJs), false);
const transformedCompatible = compatible.transformSource(virtualGraph.get(entryJs), entryJs, virtualGraph);
assert.deepEqual(transformedCompatible.dependencies, [depJs]);
assert.deepEqual(transformedCompatible.map.sourcesContent, [virtualGraph.get(entryJs)]);
assert.equal(transformedCompatible.project.resolveExport(entryJs, 'answer').kind, 'resolved');
const compatibleGraph = compatible.compileProject(entryJs, virtualGraph);
assert.equal(compatibleGraph.modules.get(entryJs).bindings[0].resolution.kind, 'resolved');
assert.equal((await import('data:text/javascript,'+encodeURIComponent(compatibleGraph.modules.get(depJs).code))).n, 42);
assert.throws(() => compatible.compileProject(entryJs, new Map([
  [entryJs, 'export {missing} from "./i2j-dep.mjs";'], [depJs, 'export const n=42;'],
])), error => {
  const d = toCompilerDiagnostic(error);
  return d.code === 'MODULE_LINK_ERROR' && d.filePath === entryJs;
});
const regexBackslash = String.fromCharCode(92);
const regexPattern = '(?<letra>' + regexBackslash + 'p{L}+)' + regexBackslash + 'k<letra>';
const regexpAst = parseEcmaSource('const r=/' + regexPattern + '/u; const s=/[[a-z]--[aeiou]]/v;', 'regexp.mjs');
assert.deepEqual(regexpAst.body[0].declarations[0].init.value, { pattern: regexPattern, flags: 'u' });
assert.deepEqual(regexpAst.body[1].declarations[0].init.value, { pattern: '[[a-z]--[aeiou]]', flags: 'v' });
for (const invalid of ['const r=/(/;', 'const r=/a{4,2}/;', 'const r=/' + regexBackslash + 'k<a>/u;', 'const r=/[a&&&]/v;']) {
  assert.throws(() => parseEcmaSource(invalid, 'regexp.mjs'), error => {
    const d = toCompilerDiagnostic(error);
    return d.code === 'PARSER_ERROR' && d.filePath === resolve('regexp.mjs');
  });
}
const compiler = createCompiler({ profile: 'native' });
const source = 'export const result: number = 6 * 7;';
const mod = compiler.compileSource(source, 'virtual.csc');
assert.equal(mod.sourceMap.sourcesContent[0], source);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(mod.jsCode))).result, 42);
assert.equal(compiler.parseSource(source, 'virtual.csc').ast.kind, 'Program');
const transformed = compiler.transformSource(source, 'virtual.csc');
assert.deepEqual(transformed.dependencies, []);
assert.equal((await import('data:text/javascript,' + encodeURIComponent(transformed.code))).result, 42);
assert.throws(() => compiler.compileSource('const x:number="x";', 'virtual.csc'), CraftError);
assert.throws(() => createCompiler({ profile: 'compatible' }), CompilerProfileError);
assert.equal(formatCraftScript('let x=1;'), 'let x = 1;\\n');
const configPath = resolve('craftscript.json');
const host = { fileExists: path => path === configPath, readFile: () => '{"profile":"compatible"}' };
assert.equal(loadProjectConfig('virtual.csc', { host }).profile, 'compatible');
assert.throws(() => createProjectCompiler('virtual.csc', { host }), error => {
  const d = toCompilerDiagnostic(error);
  return d.code === 'PROFILE_NOT_IMPLEMENTED' && d.filePath === configPath;
});
process.stdout.write('API OK');
`);
  assert.equal(successful(node([script], install), 'API instalada'), 'API OK');

  // tsc solo verifica las definiciones públicas durante la preparación
  // y verificación del paquete; no está instalado en el prefijo aislado.
  const typed = join(install, 'api-check.mts');
  writeFileSync(typed, `
import { createCompiler, createCompatibleCompiler, createProjectCompiler, loadProjectConfig, toCompilerDiagnostic, bindCompatibleSource, bindCompatibleProgram, resolveCompatibleSource, resolveCompatibleProgram, resolveCompatibleProject, analyzeCompatibleTypes, checkCompatibleTypesProject, classifyCompatibleModule, resolveCompatibleModule, parseCompatibleDeclarationSource, emitCompatibleDeclarations,
  scanSource, createContextualScanner, parseEcmaSource, parseTypeScriptSource, emitEcmaProgram, emitEcmaSource, emitTypeScriptSource, TokenType, type ScannedToken,
  type CompatibleResolution, type BinderReference, type ReferenceOptions, type ReferenceTarget, type ReferenceSegment, type AliasResolution, type TargetStatus,
  type CompatibleTypeProject, type CompatibleType, type CompatibleTypedModule, type CompatibleNodeType, type CompatibleTypeOptions, type CompatibleAssignability, type CompatibleProperty, type CompatibleTupleElement, type CompatibleSignatureType, type CompatibleSignatureParameter, type CompatibleCallDiagnostic, type CompatibleClassInstanceType, type CompatibleClassConstructorType, type CompatibleClassMember, type CompatibleClassDiagnostic,
  type SemanticProject, type SemanticModule, type SemanticResolution, type SemanticReference, type SemanticTarget, type SemanticProjectOptions,
  type EcmaEmitOptions, type EcmaEmitResult, type EcmaSourceEmission, type TsType, type TsTypeAnnotation, type TsParameterSyntax,
  type TsTypeParameterList, type TsTypeParameter, type TsTypeArgumentList, type TsInstantiationExpression, type TsTypeParameterModifier,
  type TsAsExpression, type TsSatisfiesExpression, type TsTypeAssertion, type TsNonNullExpression, type TsConstType,
  type TsAssertionExpression, type TsReturnType, type TsReturnTypeAnnotation, type TsTypePredicate,
  type TsClassModifier, type TsClassMemberSyntax, type TsClassPropertySignature, type TsClassMethodSignature,
  type TsEnumDeclaration, type TsEnumMember,
  type TsFunctionOverloadDeclaration, type TsClassMethodOverload, type TsParameterProperty, type TsParameterPropertyModifier,
  type TsAmbientVariableDeclaration, type TsAmbientFunctionDeclaration, type TsAmbientClassDeclaration, type TsAmbientVariable, type TsAmbientDeclaration,
  type TsIndexedAccessType, type TsTypeOperator, type TsTypeQuery, type TsImportType, type TsImportTypeAttributes,
  type TsConditionalType, type TsInferType, type TsTemplateLiteralType, type TsMappedType, type TsMappedModifier, type TsComputedTypeKey, type TsPropertyKey,
  type TsInterfaceDeclaration, type TsThisType, type TsTypeReference, type TsTypeAliasDeclaration, type TsObjectType, type TsPropertySignature, type TsIndexSignature, type TsObjectMember,
  type TsTupleType, type TsTupleElement, type TsReadonlyType,
  type TsSignature, type TsSignatureParameter, type TsFunctionType, type TsConstructorType,
  type TsMethodSignature, type TsCallSignature, type TsConstructSignature,
  type CompatibleCompiler, type CompatibleCompilerOptions, type EcmaLinkedProject, type EcmaCompiledProject,
  type CompatibleBinding, type BinderScope, type BinderSymbol, type BinderDiagnostic, type BinderSpace,
  type EcmaLinkedModule, type EcmaCompiledModule, type EcmaTransformedModule, type EcmaExportResolution, type EcmaModuleRequest, type EcmaBindingCheck,
  type EcmaProgram, type EcmaExpression, type EcmaBinaryOperator,
  type EcmaParameter, type EcmaImportDeclaration, type EcmaImportBinding, type EcmaExportDeclaration,
  type EcmaBindingTarget, type EcmaArrayPattern, type EcmaPatternElement, type EcmaForOf, type EcmaCatchClause,
  type EcmaClassDeclaration, type EcmaClassElement, type EcmaPrivateIdentifier, type EcmaNewExpression,
  type ContextualScanner, type ScannerCheckpoint, type EcmaLexicalGoal,
  type RegExpLexeme, type EcmaTemplateSegment,
  type CompilerHost, type CompilerOptions, type CompiledModule, type CompilerDiagnostic, type ProjectConfig, type TransformedModule,
  type CompatibleModuleSpecifier, type CompatibleModuleResolution, type CompatibleModuleResolutionOptions, type CompatibleLibrary, type CompatibleDeclarationEmission, type CompatibleDeclarationOptions } from 'craftscript';
const host: CompilerHost = { fileExists: () => false, readFile: () => { throw Error('missing'); } };
const options: CompilerOptions = { profile: 'native', host };
const resolverOptions: CompatibleModuleResolutionOptions = { mode: 'types', host };
const moduleRequest: CompatibleModuleSpecifier = classifyCompatibleModule('virtual.csc', 'pkg');
const moduleResolution: CompatibleModuleResolution = resolveCompatibleModule('virtual.csc', 'pkg', resolverOptions);
const emissionOptions: CompatibleDeclarationOptions = {};
const declarationEmission: CompatibleDeclarationEmission = emitCompatibleDeclarations('export const n=42;', 'api.csc', emissionOptions);
const declarationAst: EcmaProgram = parseCompatibleDeclarationSource('export declare const n:42;', 'api.d.ts');
const declarationOptions: SemanticProjectOptions = { externalDeclarations: true };
const tokens: ScannedToken[] = scanSource('0x2a', 'virtual.ts', 'compatible');
const tokenKind: TokenType = tokens[0].type;
const offset: number = tokens[0].start;
const typedAst: EcmaProgram = parseTypeScriptSource('const n:number=42;', 'virtual.csc');
const typedBody = typedAst.body[0];
if (typedBody.kind !== 'VariableDeclaration') throw Error('AST TypeScript');
const annotation: TsTypeAnnotation | undefined = typedBody.declarations[0].typeAnnotation;
const syntax: TsParameterSyntax = { typeAnnotation: annotation };
const type: TsType | undefined = syntax.typeAnnotation?.type;
const typedEmission: EcmaSourceEmission = emitTypeScriptSource('const n:number=42;', 'virtual.csc');
const structuralTree = parseTypeScriptSource('export type T={readonly n:number; [k:string]:number}; type U=readonly [number];', 'virtual.csc');
const structuralDeclaration = structuralTree.body[0];
if (structuralDeclaration.kind !== 'TsTypeAliasDeclaration' || structuralDeclaration.type.kind !== 'TsObjectType') throw Error('object type');
const alias: TsTypeAliasDeclaration = structuralDeclaration;
const objectType: TsObjectType = structuralDeclaration.type;
const member: TsObjectMember = objectType.members[0];
if (member.kind !== 'TsPropertySignature') throw Error('property signature');
const property: TsPropertySignature = member;
const other = objectType.members[1];
if (other.kind !== 'TsIndexSignature') throw Error('index signature');
const index: TsIndexSignature = other;
const tupleDeclaration = structuralTree.body[1];
if (tupleDeclaration.kind !== 'TsTypeAliasDeclaration' || tupleDeclaration.type.kind !== 'TsReadonlyType') throw Error('readonly');
const readonlyType: TsReadonlyType = tupleDeclaration.type;
if (readonlyType.type.kind !== 'TsTupleType') throw Error('tuple');
const tuple: TsTupleType = readonlyType.type;
const element: TsTupleElement = tuple.elements[0];
const callbackTree = parseTypeScriptSource('type F=(n:number)=>number; type C=abstract new(n:number)=>{n:number}; type O={(n:number):number; new(n:number):{n:number}; m?(n:number):number};', 'virtual.csc');
const fnDecl = callbackTree.body[0];
if (fnDecl.kind !== 'TsTypeAliasDeclaration' || fnDecl.type.kind !== 'TsFunctionType') throw Error('function type');
const fnType: TsFunctionType = fnDecl.type;
const signature: TsSignature = fnType;
const param: TsSignatureParameter = signature.params[0];
const ctorDecl = callbackTree.body[1];
if (ctorDecl.kind !== 'TsTypeAliasDeclaration' || ctorDecl.type.kind !== 'TsConstructorType') throw Error('constructor type');
const ctorType: TsConstructorType = ctorDecl.type;
const signaturesDecl = callbackTree.body[2];
if (signaturesDecl.kind !== 'TsTypeAliasDeclaration' || signaturesDecl.type.kind !== 'TsObjectType') throw Error('object signatures');
const [callMember, constructMember, methodMember] = signaturesDecl.type.members;
if (callMember.kind !== 'TsCallSignature' || constructMember.kind !== 'TsConstructSignature' || methodMember.kind !== 'TsMethodSignature') throw Error('signatures');
const callSignature: TsCallSignature = callMember;
const constructSignature: TsConstructSignature = constructMember;
const methodSignature: TsMethodSignature = methodMember;
const interfaceTree = parseTypeScriptSource('interface A extends B.C { m():this } class C implements A {}', 'virtual.csc');
const interfaceDecl = interfaceTree.body[0];
if (interfaceDecl.kind !== 'TsInterfaceDeclaration') throw Error('interface');
const contract: TsInterfaceDeclaration = interfaceDecl;
const parentType: TsTypeReference = contract.extends[0];
const interfaceMember = contract.body.members[0];
if (interfaceMember.kind !== 'TsMethodSignature' || interfaceMember.returnType?.kind !== 'TsThisType') throw Error('this type');
const receiverType: TsThisType = interfaceMember.returnType;
const implementingClass = interfaceTree.body[1];
if (implementingClass.kind !== 'ClassDeclaration' || !implementingClass.implements) throw Error('implements');
const implementedType: TsTypeReference = implementingClass.implements[0];
const genericTree = parseTypeScriptSource('type A<out T extends Box<number>>=T; const specialized=id<number>;', 'virtual.csc');
const genericAlias = genericTree.body[0];
if (genericAlias.kind !== 'TsTypeAliasDeclaration' || !genericAlias.typeParameters) throw Error('generic alias');
const genericParams: TsTypeParameterList = genericAlias.typeParameters;
const genericParam: TsTypeParameter = genericParams.params[0];
const genericModifier: TsTypeParameterModifier = genericParam.modifiers[0];
const genericVariable = genericTree.body[1];
if (genericVariable.kind !== 'VariableDeclaration' || genericVariable.declarations[0].init?.kind !== 'TsInstantiationExpression') throw Error('specialization');
const genericInstantiation: TsInstantiationExpression = genericVariable.declarations[0].init;
const genericArguments: TsTypeArgumentList = genericInstantiation.typeArguments;
const advancedTree = parseTypeScriptSource('type A<T>={-readonly [K in keyof T]-?:T[K]}; type B=T extends infer U?U:never; type C=typeof ns.value; type D=import("m",{with:{type:"json"}}).X; type E=\`x\${string}\`; type F={ [sym]:number };', 'virtual.csc');
const [advancedA, advancedB, advancedC, advancedD, advancedE, advancedF] = advancedTree.body;
if (advancedA.kind !== 'TsTypeAliasDeclaration' || advancedA.type.kind !== 'TsMappedType') throw Error('mapped');
const advancedMapped: TsMappedType = advancedA.type;
const advancedModifier: TsMappedModifier = advancedMapped.readonlyModifier;
if (advancedMapped.type?.kind !== 'TsIndexedAccessType' || advancedMapped.constraint.kind !== 'TsTypeOperator') throw Error('mapped members');
const advancedIndex: TsIndexedAccessType = advancedMapped.type;
const advancedOperator: TsTypeOperator = advancedMapped.constraint;
if (advancedB.kind !== 'TsTypeAliasDeclaration' || advancedB.type.kind !== 'TsConditionalType' || advancedB.type.extendsType.kind !== 'TsInferType') throw Error('conditional');
const advancedConditional: TsConditionalType = advancedB.type;
const advancedInfer: TsInferType = advancedB.type.extendsType;
if (advancedC.kind !== 'TsTypeAliasDeclaration' || advancedC.type.kind !== 'TsTypeQuery') throw Error('query');
const advancedQuery: TsTypeQuery = advancedC.type;
if (advancedD.kind !== 'TsTypeAliasDeclaration' || advancedD.type.kind !== 'TsImportType' || !advancedD.type.attributes) throw Error('import type');
const advancedImport: TsImportType = advancedD.type;
const advancedAttributes: TsImportTypeAttributes = advancedD.type.attributes;
if (advancedE.kind !== 'TsTypeAliasDeclaration' || advancedE.type.kind !== 'TsTemplateLiteralType') throw Error('template');
const advancedTemplate: TsTemplateLiteralType = advancedE.type;
if (advancedF.kind !== 'TsTypeAliasDeclaration' || advancedF.type.kind !== 'TsObjectType') throw Error('object');
const advancedMember = advancedF.type.members[0];
if (advancedMember.kind !== 'TsPropertySignature' || advancedMember.key.kind !== 'TsComputedTypeKey') throw Error('computed');
const advancedKey: TsComputedTypeKey = advancedMember.key;
const advancedPropertyKey: TsPropertyKey = advancedKey;
const assertionTree = parseTypeScriptSource('function p(v:unknown):v is number{return true;} const a=42 as const; const b=<number>v!; const c=v satisfies number;', 'virtual.csc');
const [predicateDecl, assertedDecl, angularDecl, satisfiesDecl] = assertionTree.body;
if (predicateDecl.kind !== 'FunctionDeclaration' || !predicateDecl.returnType || predicateDecl.returnType.type.kind !== 'TsTypePredicate') throw Error('predicate');
const assertionReturn: TsReturnTypeAnnotation = predicateDecl.returnType;
const assertionPredicate: TsTypePredicate = predicateDecl.returnType.type;
const assertionReturnType: TsReturnType = assertionPredicate;
if (assertedDecl.kind !== 'VariableDeclaration' || assertedDecl.declarations[0].init?.kind !== 'TsAsExpression' || assertedDecl.declarations[0].init.type.kind !== 'TsConstType') throw Error('as const');
const assertionAs: TsAsExpression = assertedDecl.declarations[0].init;
const assertionConst: TsConstType = assertedDecl.declarations[0].init.type;
if (angularDecl.kind !== 'VariableDeclaration' || angularDecl.declarations[0].init?.kind !== 'TsTypeAssertion' || angularDecl.declarations[0].init.expression.kind !== 'TsNonNullExpression') throw Error('angle');
const assertionAngle: TsTypeAssertion = angularDecl.declarations[0].init;
const assertionNonNull: TsNonNullExpression = angularDecl.declarations[0].init.expression;
if (satisfiesDecl.kind !== 'VariableDeclaration' || satisfiesDecl.declarations[0].init?.kind !== 'TsSatisfiesExpression') throw Error('satisfies');
const assertionSatisfies: TsSatisfiesExpression = satisfiesDecl.declarations[0].init;
const assertionUnion: TsAssertionExpression = assertionSatisfies;
const typeModuleTree = parseTypeScriptSource('import type {T} from "m"; export {type T}; export type * as X from "m";', 'virtual.csc');
const [typeImportDecl,typeExportDecl,typeStarDecl] = typeModuleTree.body;
if (typeImportDecl.kind !== 'ImportDeclaration' || typeExportDecl.kind !== 'ExportNamedDeclaration' || typeStarDecl.kind !== 'ExportAllDeclaration') throw Error('type modules');
const clauseFlag: true | undefined = typeImportDecl.typeOnly;
const inlineFlag: true | undefined = typeExportDecl.specifiers[0].typeOnly;
const starFlag: true | undefined = typeStarDecl.typeOnly;
const declarationTree = parseTypeScriptSource('declare const n:number; declare function f():number; declare class C{value:number; method():number;}', 'virtual.csc');
const [ambientVar,ambientFn,ambientClass] = declarationTree.body;
if (ambientVar.kind !== 'TsAmbientVariableDeclaration' || ambientFn.kind !== 'TsAmbientFunctionDeclaration' || ambientClass.kind !== 'TsAmbientClassDeclaration') throw Error('ambient');
const typedVar: TsAmbientVariableDeclaration = ambientVar;
const typedBinding: TsAmbientVariable = typedVar.declarations[0];
const typedFn: TsAmbientFunctionDeclaration = ambientFn;
const typedClass: TsAmbientClassDeclaration = ambientClass;
const typedAmbient: TsAmbientDeclaration = typedFn;
const [fieldSignature,classMethodSignature] = typedClass.body.body;
if (fieldSignature.kind !== 'TsClassPropertySignature' || classMethodSignature.kind !== 'TsClassMethodSignature') throw Error('signatures');
const typedFieldSignature: TsClassPropertySignature = fieldSignature;
const typedMethodSignature: TsClassMethodSignature = classMethodSignature;
const typedMember: TsClassMemberSyntax = typedFieldSignature;
const typedModifiers: TsClassModifier[] | undefined = typedMember.modifiers;
const overloadTree = parseTypeScriptSource('function f(x:number):number; function f(x:any){return x;} class C{constructor(x:number);constructor(public x:number){}}', 'virtual.csc');
const [functionSignature,,overloadClass] = overloadTree.body;
if (functionSignature.kind !== 'TsFunctionOverloadDeclaration' || overloadClass.kind !== 'ClassDeclaration') throw Error('overload');
const typedOverload: TsFunctionOverloadDeclaration = functionSignature;
const [constructorSignature, constructorImpl] = overloadClass.body.body;
if (constructorSignature.kind !== 'TsClassMethodOverload' || constructorImpl.kind !== 'MethodDefinition') throw Error('constructor overload');
const typedConstructorSignature: TsClassMethodOverload = constructorSignature;
const parameterProperty: TsParameterProperty | undefined = constructorImpl.value.params[0].parameterProperty;
const propertyModifiers: TsParameterPropertyModifier[] | undefined = parameterProperty?.modifiers;
const enumTree = parseTypeScriptSource('export enum Status{Start=21,Done=Start*2}', 'virtual.csc');
const enumDecl = enumTree.body[0];
if (enumDecl.kind !== 'TsEnumDeclaration') throw Error('enum');
const typedEnum: TsEnumDeclaration = enumDecl;
const typedEnumMember: TsEnumMember = typedEnum.members[1];



const ast: EcmaProgram = parseEcmaSource('const n=2 ** 3;', 'virtual.ts');
const emitOptions: EcmaEmitOptions = {outputFile:'output.mjs'};
const emission: EcmaSourceEmission = emitEcmaSource('const n=2 ** 3;', 'virtual.ts', emitOptions);
const emitted: EcmaEmitResult = emitEcmaProgram(ast, 'const n=2 ** 3;', 'virtual.ts', emitOptions);
const emittedCode: string = emission.code;
const emittedMapVersion: number = emitted.map.version;
const compatibleOptions: CompatibleCompilerOptions = {host};
const compatible: CompatibleCompiler = createCompatibleCompiler(compatibleOptions);
const binderSpace: BinderSpace = 'type';
const bound: CompatibleBinding = bindCompatibleSource('type X=number;const X=42;', 'virtual.csc');
const bound2: CompatibleBinding = bindCompatibleProgram(parseTypeScriptSource('type X=number;const X=42;', 'virtual.csc'), 'virtual.csc');
const bound3: CompatibleBinding = compatible.bindSource('type X=number;', 'virtual.csc');
const referenceOptions: ReferenceOptions = {strictLocal:true};
const resolvedModel: CompatibleResolution = compatible.resolveSource('const x=42;x;', 'virtual.csc', referenceOptions);
const resolvedDirect: CompatibleResolution = resolveCompatibleSource('const x=42;x;', 'virtual.csc');
const resolvedAst: CompatibleResolution = resolveCompatibleProgram(parseTypeScriptSource('const x=42;x;', 'virtual.csc'), 'virtual.csc');
const resolvedReference: BinderReference = resolvedModel.references[0];
const resolvedTarget: ReferenceTarget = resolvedReference.target;
const resolvedSegment: ReferenceSegment = resolvedTarget.segments[0];
const resolvedStatus: TargetStatus = resolvedTarget.status;
const resolvedAlias: AliasResolution | undefined = resolvedModel.aliasOf(0,0);
const semanticOptions: SemanticProjectOptions = {strictLocal:true};
const semanticPath:string = 'virtual.csc';
const semanticGraph: SemanticProject = compatible.resolveProject(semanticPath, new Map(), semanticOptions);
const semanticDirect: SemanticProject = resolveCompatibleProject(semanticPath, host, new Map(), semanticOptions);
const semanticModule: SemanticModule | undefined = semanticGraph.moduleOf(semanticPath);
const semanticReference: SemanticReference | undefined = semanticModule?.references[0];
const semanticResolution: SemanticResolution = semanticGraph.resolveExport(semanticPath,'X');
const semanticTarget: SemanticTarget | null = semanticResolution.target;
const library: CompatibleLibrary = 'es-core';
const typeOptions: CompatibleTypeOptions = {libraries:[library]};
const typeModel: CompatibleTypeProject = compatible.checkTypesProject(semanticPath, new Map(), typeOptions);
const typedModule: CompatibleTypedModule | undefined = typeModel.moduleOf(semanticPath);
const indexedType: CompatibleType | undefined = typeModel.types[0];
const compatibleProperty: CompatibleProperty | undefined = indexedType?.kind==='object'?indexedType.properties[0]:undefined;
const compatibleTupleElement: CompatibleTupleElement | undefined = indexedType?.kind==='tuple'?indexedType.elements[0]:undefined;
const i4gSignature: CompatibleSignatureType | undefined = indexedType?.kind==='function'||indexedType?.kind==='constructor'?indexedType:undefined;
const i4gParameter: CompatibleSignatureParameter | undefined = i4gSignature?.parameters[0];
const i4gDiagnostic: CompatibleCallDiagnostic | undefined = typeModel.diagnostics.find((d):d is CompatibleCallDiagnostic=>d.code==='COMPATIBLE_CALL_ARITY');
const i4hInstanceType: CompatibleClassInstanceType | undefined = indexedType?.kind==='class-instance'?indexedType:undefined;
const i4hConstructorType: CompatibleClassConstructorType | undefined = indexedType?.kind==='class-constructor'?indexedType:undefined;
const i4hMember: CompatibleClassMember | undefined = i4hInstanceType?.members[0];
const i4hDiagnostic: CompatibleClassDiagnostic | undefined = typeModel.diagnostics.find((d):d is CompatibleClassDiagnostic=>d.code==='COMPATIBLE_CLASS_READONLY');
const alternatives: readonly number[] | undefined = indexedType?.kind==='union'||indexedType?.kind==='intersection'?indexedType.members:undefined;

const typedNode: CompatibleNodeType | undefined = typedModule?.nodes[0];
const relation: CompatibleAssignability = typeModel.isAssignable(0,0);
const reanalyzed: CompatibleTypeProject = analyzeCompatibleTypes(typeModel.semanticProject);
const directTypes: CompatibleTypeProject = checkCompatibleTypesProject(semanticPath,host,new Map());
const boundScope: BinderScope = bound.scopes[bound.rootScopeId];
const boundSymbol: BinderSymbol | undefined = bound.ownSymbol(boundScope.id,'X',binderSpace);
const boundDiagnostics: readonly BinderDiagnostic[] = bound2.diagnostics;
const compatibleMod: EcmaCompiledModule = compatible.compileSource('export const answer=42;', 'virtual.mjs');
const transformedCompatible: EcmaTransformedModule = compatible.transformSource('export const answer=42;', 'virtual.mjs');
const compatibleLinked: EcmaLinkedProject = compatible.checkProject(compatibleMod.filePath, new Map([[compatibleMod.filePath,'export const answer=42;']]));
const compatibleGraph: EcmaCompiledProject = compatible.compileProject(compatibleMod.filePath, new Map([[compatibleMod.filePath,'export const answer=42;']]));
const compatibleLinkedMod: EcmaLinkedModule = compatibleLinked.modules.get(compatibleMod.filePath)!;
const compatibleBinding: EcmaExportResolution = compatibleGraph.resolveExport(compatibleMod.filePath, 'answer');
const compatibleRequests: readonly EcmaModuleRequest[] = compatibleLinkedMod.requests;
const compatibleBindings: readonly EcmaBindingCheck[] = compatibleMod.bindings;
// @ts-expect-error: no se ofrece el checker de tipos del perfil nativo.
const incompatibleNodeTypes = compatibleMod.nodeTypes;

const first = ast.body[0];
if (first.kind === 'VariableDeclaration') {
  const value: EcmaExpression | null = first.declarations[0].init;
  if (value?.kind === 'BinaryExpression') {
    const operator: EcmaBinaryOperator = value.operator;
    const origin: number = value.start;
  }
}
const modAst: EcmaProgram = parseEcmaSource('import d from "pkg"; export async function f(x=1,...a){return await x;}', 'virtual.mjs');
const imp = modAst.body[0];
if (imp.kind === 'ImportDeclaration') {
  const declaration: EcmaImportDeclaration = imp;
  const binding: EcmaImportBinding = declaration.specifiers[0];
  const source: string = declaration.source.value;
}
const exp = modAst.body[1];
if (exp.kind === 'ExportNamedDeclaration') {
  const declaration: EcmaExportDeclaration = exp;
  if (declaration.declaration?.kind === 'FunctionDeclaration') {
    const p: EcmaParameter = declaration.declaration.params[0];
    if (p.kind === 'AssignmentPattern' && p.left.kind === 'Identifier') {
      const binding: string = p.left.name;
      const defaultValue: EcmaExpression = p.right;
    }
  }
}
const controlAst: EcmaProgram = parseEcmaSource('const [a]=xs; for(const {x} of rows){} try{}catch({message}){}', 'control.mjs');
const patternDecl = controlAst.body[0];
if (patternDecl.kind === 'VariableDeclaration') {
  const binding: EcmaBindingTarget = patternDecl.declarations[0].id;
  if (binding.kind === 'ArrayPattern') {
    const array: EcmaArrayPattern = binding;
    const element = array.elements[0];
    if (element && element.kind !== 'RestElement') {
      const target: EcmaPatternElement = element;
    }
  }
}
const loop = controlAst.body[1];
if (loop.kind === 'ForOfStatement') {
  const iteration: EcmaForOf = loop;
  const awaited: boolean = iteration.await;
}
const attempt = controlAst.body[2];
if (attempt.kind === 'TryStatement') {
  const handler: EcmaCatchClause | null = attempt.handler;
}
const classTree = parseEcmaSource('class C{#x=1;} const c=new C();', 'virtual.mjs');
const classNode = classTree.body[0];
if (classNode.kind === 'ClassDeclaration') {
  const classDecl: EcmaClassDeclaration = classNode;
  const element: EcmaClassElement = classDecl.body.body[0];
  if (element.kind === 'PropertyDefinition' && element.key.kind === 'PrivateIdentifier') {
    const key: EcmaPrivateIdentifier = element.key;
    const name: string = key.name;
  }
}
const instance = classTree.body[1];
if (instance.kind === 'VariableDeclaration' && instance.declarations[0].init?.kind === 'NewExpression') {
  const newNode: EcmaNewExpression = instance.declarations[0].init;
  const hasArgs: boolean = newNode.hasArguments;
}
// @ts-expect-error: AST compatible es sintáctico, no un módulo compilado.
const invalidJs: string = ast.jsCode;
const contextual: ContextualScanner = createContextualScanner('/a/g', 'virtual.ts');
const mark: ScannerCheckpoint = contextual.checkpoint();
const goal: EcmaLexicalGoal = 'regexp';
const re: RegExpLexeme | undefined = contextual.peek(goal).regexp;
const segment: EcmaTemplateSegment | undefined = contextual.next().templateSegment;
contextual.restore(mark);
// @ts-expect-error: objetivo léxico no válido.
contextual.next('otro');
// @ts-expect-error: perfiles léxicos desconocidos se rechazan.
scanSource('x', 'virtual.ts', 'otro');
const mod: CompiledModule = createCompiler(options).compileSource('export const result=42;', 'virtual.csc');
const js: string = mod.jsCode;
const version: 3 = mod.sourceMap.version;
const transformed: TransformedModule = createCompiler(options).transformSource('export const result=42;', 'virtual.csc');
const config: ProjectConfig = loadProjectConfig('virtual.csc', { host });
const diagnostic: CompilerDiagnostic = toCompilerDiagnostic(Error('x'));
const projectJs: string = createProjectCompiler('virtual.csc', { host }).compileSource('export const x=1;', 'virtual.csc').jsCode;
// @ts-expect-error: perfiles desconocidos no forman parte del contrato.
createCompiler({ profile: 'otro' });
`);
  const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  successful(node([tsc, '--noEmit', '--strict', '--module', 'NodeNext', '--target', 'ES2022',
    '--pretty', 'false', typed], install), 'Tipos de API instalada');
  const example = join(install, 'scanner_ecmascript.csc');
  writeFileSync(example, readFileSync(join(root, 'examples', 'scanner-ecmascript', 'main.csc')));
  const cli = join(install, 'node_modules', manifest.name, manifest.bin.craftc);
  assert.deepEqual(successful(node([cli, 'run', example], install), 'Ejemplo CSC del scanner instalado').trim().split(/\r?\n/),
    ['CONST: const', 'IDENTIFIER: café', 'ASSIGN: =', 'NUMBER: 0x2A', 'SEMICOLON: ;',
      'IDENTIFIER: café', 'STRICT_EQ: ===', 'NUMBER: 4_2', 'SEMICOLON: ;', 'BIGINT: 9007199254740993n']);
  const contextualExample = join(install, 'scanner_contextual.csc');
  writeFileSync(contextualExample, readFileSync(join(root, 'examples', 'scanner-contextual', 'main.csc')));
  assert.deepEqual(successful(node([cli, 'run', contextualExample], install), 'Ejemplo CSC del scanner contextual instalado').trim().split(/\r?\n/),
    ['REGEXP: /a[b/]c/gi', 'SLASH: /', 'NUMBER: 2', 'TEMPLATE_HEAD: `Hola ${', 'IDENTIFIER: nombre',
      'TEMPLATE_MIDDLE: } / ${', 'IDENTIFIER: edad', 'TEMPLATE_TAIL: }!`', 'GT: >', 'GT: >', 'ASSIGN: =', 'IDENTIFIER: x']);
  const parserExample = join(install, 'parser_ecmascript.csc');
  writeFileSync(parserExample, readFileSync(join(root, 'examples', 'parser-ecmascript', 'main.csc')));
  assert.deepEqual(successful(node([cli, 'run', parserExample], install), 'Ejemplo CSC del parser ECMAScript instalado').trim().split(/\r?\n/),
    ['AST: Program', 'VariableDeclaration', 'VariableDeclaration', 'VariableDeclaration', 'IfStatement',
      'Potencia: ** / **', 'Texto: TemplateLiteral', 'Doble: ArrowFunctionExpression']);
  const moduleExample = join(install, 'parser_modulos_funciones.csc');
  writeFileSync(moduleExample, readFileSync(join(root, 'examples', 'parser-modulos-funciones', 'main.csc')));
  assert.deepEqual(successful(node([cli, 'run', moduleExample], install), 'Ejemplo CSC de módulos y funciones instalado').trim().split(/\r?\n/),
    ['AST: Program', 'ImportDeclaration', 'ExportAllDeclaration', 'ExportNamedDeclaration',
      'FunctionDeclaration', 'VariableDeclaration', 'VariableDeclaration', 'ExportDefaultDeclaration',
      'Import: datos / ImportSpecifier', 'Parametros: AssignmentPattern / AssignmentPattern / RestElement',
      'Await: AwaitExpression', 'Generador: si', 'Dinamico: ImportExpression', 'Flecha: ArrowFunctionExpression']);
  const controlExample = join(install, 'parser_patrones_control.csc');
  writeFileSync(controlExample, readFileSync(join(root, 'examples', 'parser-patrones-control', 'main.csc')));
  assert.deepEqual(successful(node([cli, 'run', controlExample], install), 'Ejemplo CSC de patrones y control instalado').trim().split(/\r?\n/),
    ['AST: Program', 'VariableDeclaration', 'VariableDeclaration', 'FunctionDeclaration', 'ForStatement',
      'ForOfStatement', 'ForInStatement', 'ForOfStatement', 'LabeledStatement', 'SwitchStatement', 'TryStatement',
      'Patrones: ArrayPattern / ObjectPattern', 'Parametros: ObjectPattern / ArrayPattern',
      'Iteracion: ObjectPattern', 'Etiqueta: repetir', 'Caso: SwitchCase', 'Captura: ObjectPattern']);
  const classExample = join(install, 'parser_clases.csc');
  writeFileSync(classExample, readFileSync(join(root, 'examples', 'parser-clases', 'main.csc')));
  assert.deepEqual(successful(node([cli, 'run', classExample], install), 'Ejemplo CSC de clases instalado').trim().split(/\r?\n/),
    ['AST: Program', 'ExportNamedDeclaration', 'VariableDeclaration', 'VariableDeclaration', 'ExportDefaultDeclaration',
      'Herencia: Base', 'Privado: PrivateIdentifier', 'Estatico: StaticBlock', 'Constructor: constructor',
      'Accesores: get / set', 'Instancia: NewExpression', 'Metodo objeto: ObjectMethod']);
  const auditExample = join(install, 'parser_auditoria.csc');
  writeFileSync(auditExample, readFileSync(join(root, 'examples', 'parser-auditoria', 'main.csc')));
  assert.deepEqual(successful(node([cli, 'run', auditExample], install), 'Ejemplo CSC de auditoría instalado').trim().split(/\r?\n/),
    ['AST: Program', 'Exportacion adelantada: ExportNamedDeclaration', 'Sombreado lexico: correcto',
      'Colision lexica: detectada', 'Exportacion inexistente: detectada', 'Exportacion duplicada: detectada']);
  const regexExample = join(install, 'parser_regexp.csc');
  writeFileSync(regexExample, readFileSync(join(root, 'examples', 'parser-regexp', 'main.csc')));
  assert.deepEqual(successful(node([cli, 'run', regexExample], install), 'Ejemplo CSC de regexp instalado').trim().split(/\r?\n/),
    ['AST: Program', 'Captura: regexp / u', 'Patron: (?<letra>\\p{L}+)\\k<letra>', 'Conjunto Unicode: v', 'Division: BinaryExpression',
      'Grupo sin cerrar: detectado', 'Cuantificador invalido: detectado', 'Referencia inexistente: detectada', 'Conjunto invalido: detectado']);
  const emitExample = join(install, 'emision_ecmascript.csc');
  writeFileSync(emitExample, readFileSync(join(root, 'examples', 'emision-ecmascript', 'main.csc')));
  assert.deepEqual(successful(node([cli, 'run', emitExample], install), 'Ejemplo CSC de emisión instalado').trim().split(/\r?\n/),
    ['AST: Program', 'JavaScript:', 'export const doble = (n) => n * 2;', 'console.log(String(doble(21)));',
      'Mapa: ejemplo.mjs', 'Resultado: 42']);
  const linkExample = join(install, 'enlace_ecmascript.csc');
  writeFileSync(linkExample, readFileSync(join(root, 'examples', 'enlace-ecmascript', 'main.csc')));
  assert.deepEqual(successful(node([cli, 'run', linkExample], install), 'Ejemplo CSC de enlace instalado').trim().split(/\r?\n/),
    ['Perfil: compatible', 'Enlace: resolved', 'Nombre: valor', 'Mapa: entrada.mjs',
      'Resultado: 42', 'Exportacion inexistente: MODULE_LINK_ERROR']);
  console.log('API ESM, declaraciones TypeScript y ejemplos CSC de scanners/parser/emisión/enlace instalados correctos.');
}

// Probar el subpath publicado con Vite real. Vite se carga desde las
// dependencias de desarrollo del verificador, no se instala como dependencia
// del compilador ni se agrega al prefijo aislado de smokeApi.
function smokeVite(install) {
  const project = join(install, 'vite-project');
  mkdirSync(project);
  writeFileSync(join(project, 'craftscript.json'), '{"profile":"native"}');
  writeFileSync(join(project, 'dep.csc'), 'export fn twice(n:number):number {return n*2;}');
  writeFileSync(join(project, 'main.csc'), 'import { twice } from "./dep"; export const result=twice(21);');
  const vite = pathToFileURL(join(root, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href;
  const script = join(install, 'vite-check.mjs');
  writeFileSync(script, `
import assert from 'node:assert/strict';
import { build } from ${JSON.stringify(vite)};
import { craftscriptVite } from 'craftscript/vite';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
const root = ${JSON.stringify(project)};
const outputs = await build({
  root, configFile: false, logLevel: 'silent', plugins: [craftscriptVite()],
  build: { write: false, minify: false, sourcemap: true, lib: { entry: join(root,'main.csc'), formats: ['es'], fileName:'bundle' } }
});
const output = Array.isArray(outputs) ? outputs[0] : outputs;
const chunk = output.output.find(file => file.type === 'chunk');
assert.ok(chunk.map.sources.some(source => source.endsWith('dep.csc')));
assert.equal((await import('data:text/javascript,' + encodeURIComponent(chunk.code))).result, 42);
writeFileSync(join(root, 'craftscript.json'), '{"profile":"compatible"}');
writeFileSync(join(root, 'dep.csc'), 'export {twice} from "./bridge.mjs";');
writeFileSync(join(root, 'bridge.mjs'), 'export function twice(n){return n*2;}');
writeFileSync(join(root, 'main.csc'), 'import {twice} from "./dep.csc"; export const result=twice(21);');
const config = {
  root, configFile: false, logLevel: 'silent', plugins: [craftscriptVite()],
  build: { write: false, minify: false, sourcemap: true, lib: { entry: join(root,'main.csc'), formats: ['es'], fileName:'bundle' } }
};
const compatibleOutputs = await build(config);
const compatibleOutput = Array.isArray(compatibleOutputs) ? compatibleOutputs[0] : compatibleOutputs;
const compatibleChunk = compatibleOutput.output.find(file => file.type === 'chunk');
assert.ok(compatibleChunk.map.sources.some(source => source.endsWith('bridge.mjs')));
assert.equal((await import('data:text/javascript,' + encodeURIComponent(compatibleChunk.code))).result, 42);
writeFileSync(join(root, 'bridge.mjs'), 'export const other=1;');
await assert.rejects(() => build(config), /MODULE_LINK_ERROR/);
writeFileSync(join(root, 'dep.csc'), 'export type Pair=readonly [number,number]; export const sum=([a,b]:Pair):number=>a+b;');
writeFileSync(join(root, 'types.csc'), 'export type Only={readonly n:number};');
const structuralSource = 'import "./types.csc"; import {sum} from "./dep.csc"; type Row=[number,number]; const pair:Row=[40,2]; export const result:{n:number}={n:sum(pair)};';
writeFileSync(join(root, 'main.csc'), structuralSource);
const structuralOutputs = await build(config);
const structuralOutput = Array.isArray(structuralOutputs) ? structuralOutputs[0] : structuralOutputs;
const structuralChunk = structuralOutput.output.find(file => file.type === 'chunk');
assert.ok(structuralChunk.map.sourcesContent.includes(structuralSource));
assert.deepEqual((await import('data:text/javascript,' + encodeURIComponent(structuralChunk.code))).result, {n:42});
writeFileSync(join(root, 'dep.csc'), 'export type F=(n:number)=>number; export function apply(n:number,cb:F):number{return cb(n);}');
const callbackSource = 'import {apply} from "./dep.csc"; type API={run(n:number,cb:(n:number)=>number):number}; const api:API={run:apply}; export const result=api.run(21,n=>n*2);';
writeFileSync(join(root, 'main.csc'), callbackSource);
const callbackOutputs = await build(config);
const callbackOutput = Array.isArray(callbackOutputs) ? callbackOutputs[0] : callbackOutputs;
const callbackChunk = callbackOutput.output.find(file => file.type === 'chunk');
assert.ok(callbackChunk.map.sourcesContent.includes(callbackSource));
assert.equal((await import('data:text/javascript,' + encodeURIComponent(callbackChunk.code))).result, 42);
writeFileSync(join(root, 'dep.csc'), 'export interface Only { n:number } export const value=21;');
const interfaceSource = 'import {value} from "./dep.csc"; interface A { n:number } interface B extends A {} class C implements B { n=value*2; } export const result=new C().n;';
writeFileSync(join(root, 'main.csc'), interfaceSource);
const interfaceOutputs = await build(config);
const interfaceOutput = Array.isArray(interfaceOutputs) ? interfaceOutputs[0] : interfaceOutputs;
const interfaceChunk = interfaceOutput.output.find(file => file.type === 'chunk');
assert.ok(interfaceChunk.map.sourcesContent.includes(interfaceSource));
assert.equal((await import('data:text/javascript,' + encodeURIComponent(interfaceChunk.code))).result, 42);
writeFileSync(join(root, 'dep.csc'), 'export function id<T>(v:T):T{return v;}');
const genericSource = 'import {id} from "./dep.csc"; type Box<T>=T; const f=<T>(v:T):T=>v; export const result:Box<number>=id<number>(f<number>(42));';
writeFileSync(join(root, 'main.csc'), genericSource);
const genericOutputs = await build(config);
const genericOutput = Array.isArray(genericOutputs) ? genericOutputs[0] : genericOutputs;
const genericChunk = genericOutput.output.find(file => file.type === 'chunk');
assert.ok(genericChunk.map.sourcesContent.includes(genericSource));
assert.equal((await import('data:text/javascript,' + encodeURIComponent(genericChunk.code))).result, 42);
writeFileSync(join(root, 'dep.csc'), 'export const value=21;');
const advancedSource = 'import {value} from "./dep.csc"; type A=import("./missing.csc").Only; type M<T>={ [K in keyof T]:T[K] }; type R<T>=T extends {n:infer U}?U:never; const data:M<{n:number}>={n:value}; export const result:R<typeof data>=data.n*2;';
writeFileSync(join(root, 'main.csc'), advancedSource);
const advancedOutputs = await build(config);
const advancedOutput = Array.isArray(advancedOutputs) ? advancedOutputs[0] : advancedOutputs;
const advancedChunk = advancedOutput.output.find(file => file.type === 'chunk');
assert.ok(advancedChunk.map.sourcesContent.includes(advancedSource));
assert.equal((await import('data:text/javascript,' + encodeURIComponent(advancedChunk.code))).result, 42);
writeFileSync(join(root, 'dep.csc'), 'export function ensure(v:unknown):asserts v is number{if(typeof v!=="number")throw Error("number");}');
const assertionSource = 'import {ensure} from "./dep.csc"; let v!:unknown; v=42; ensure(v); export const result=(<number>v! as number) satisfies number;';
writeFileSync(join(root, 'main.csc'), assertionSource);
const assertionOutputs = await build(config);
const assertionOutput = Array.isArray(assertionOutputs) ? assertionOutputs[0] : assertionOutputs;
const assertionChunk = assertionOutput.output.find(file => file.type === 'chunk');
assert.ok(assertionChunk.map.sourcesContent.includes(assertionSource));
assert.equal((await import('data:text/javascript,' + encodeURIComponent(assertionChunk.code))).result, 42);
writeFileSync(join(root, 'dep.csc'), 'export type T=number; export const value=21;');
const typeModuleSource = 'import type {Missing} from "./missing.csc"; import {type T,value} from "./dep.csc"; export type * as Only from "./other.csc"; export {type T}; export const result=value*2;';
writeFileSync(join(root, 'main.csc'), typeModuleSource);
const typeModuleOutputs = await build(config);
const typeModuleOutput = Array.isArray(typeModuleOutputs) ? typeModuleOutputs[0] : typeModuleOutputs;
const typeModuleChunk = typeModuleOutput.output.find(file => file.type === 'chunk');
assert.ok(typeModuleChunk.map.sourcesContent.includes(typeModuleSource));
assert.equal((await import('data:text/javascript,' + encodeURIComponent(typeModuleChunk.code))).result, 42);
const declarationsSource = 'import {Base} from "./dep.csc"; class C extends Base{override result():number{return this.n*2;}} export const result=new C().result();';
writeFileSync(join(root, 'main.csc'), declarationsSource);
writeFileSync(join(root, 'dep.csc'), 'export abstract class Base{protected readonly n=21; abstract result():number;} export declare const ignored:number;');
const declarationsOutputs = await build(config);
const declarationsOutput = Array.isArray(declarationsOutputs) ? declarationsOutputs[0] : declarationsOutputs;
const declarationsChunk = declarationsOutput.output.find(file => file.type === 'chunk');
assert.ok(declarationsChunk.map.sourcesContent.includes(declarationsSource));
assert.equal((await import('data:text/javascript,' + encodeURIComponent(declarationsChunk.code))).result, 42);
const overloadSource = 'import {Base,f} from "./dep.csc"; class C extends Base{constructor(x:number);constructor(public value:number){super();}} export const result=f(new C(21).value);';
writeFileSync(join(root, 'main.csc'), overloadSource);
writeFileSync(join(root, 'dep.csc'), 'export class Base{} export function f(x:number):number; export function f(x:any){return x*2;}');
const overloadOutputs = await build(config);
const overloadOutput = Array.isArray(overloadOutputs) ? overloadOutputs[0] : overloadOutputs;
const overloadChunk = overloadOutput.output.find(file => file.type === 'chunk');
assert.ok(overloadChunk.map.sourcesContent.includes(overloadSource));
assert.equal((await import('data:text/javascript,' + encodeURIComponent(overloadChunk.code))).result, 42);
const enumSource = 'import {Status} from "./dep.csc"; export const result=Status.Done; export const reverse=Status[42];';
writeFileSync(join(root, 'main.csc'), enumSource);
writeFileSync(join(root, 'dep.csc'), 'export enum Status{Start=21} export enum Status{Done=Start*2}');
const enumOutputs = await build(config);
const enumOutput = Array.isArray(enumOutputs) ? enumOutputs[0] : enumOutputs;
const enumChunk = enumOutput.output.find(file => file.type === 'chunk');
assert.ok(enumChunk.map.sourcesContent.includes(enumSource));
const enumInstance = await import('data:text/javascript,' + encodeURIComponent(enumChunk.code));
assert.equal(enumInstance.result, 42);
assert.equal(enumInstance.reverse, 'Done');






process.stdout.write('Vite OK');
`);
  assert.equal(successful(node([script], install), 'Vite y adaptador instalado'), 'Vite OK');
  console.log('Adaptador craftscript/vite instalado: builds ESM nativo y compatible, enlaces, diagnósticos y mapas correctos.');
}

function smokeCli(install, workspace, installedManifest) {
  const cli = join(install, 'node_modules', manifest.name, installedManifest.bin.craftc);
  // Verificar el launcher npm real además de la ejecución JS absoluta desde
  // un cwd ajeno al prefijo de instalación.
  assert.ok(existsSync(join(install, 'node_modules', '.bin', process.platform === 'win32' ? 'craftc.cmd' : 'craftc')));
  const launcher = successful(npm(['exec', '--offline', '--yes=false', '--', 'craftc', '--version'], { cwd: install }), 'launcher craftc');
  assert.equal(launcher.trim(), `CraftScript v${manifest.version}`);
  const run = (...args) => node([cli, ...args], workspace);
  assert.equal(successful(run('--version'), 'CLI instalado').trim(), `CraftScript v${manifest.version}`);
  writeFileSync(join(workspace, 'package.json'), '{"type":"module"}');
  writeFileSync(join(workspace, 'craftscript.json'), '{"profile":"native"}');
  const lib = join(workspace, 'model.csc');
  const main = join(workspace, 'main.csc');
  const bad = join(workspace, 'bad.csc');
  const badDefault = join(workspace, 'bad-default.csc');
  const badCallback = join(workspace, 'bad-callback.csc');
  const badNullish = join(workspace, 'bad-nullish.csc');
  const badAssign = join(workspace, 'bad-assign.csc');
  const badFlow = join(workspace, 'bad-flow.csc');
  const badConditional = join(workspace, 'bad-conditional.csc');
  writeFileSync(lib, `export type State = ("ok" | "other" | 1) & string;
export interface Payload<T>{ row?:[State,T]; transform?:(T?)=>T|null; }
export interface Id { id:number; }
export type View<T> = Id & Payload<T>;
export struct Model<T>{ id:number; row?:[State,T]; transform?:(T?)=>T|null; }
export fn make(value?:number):View<number> {
  if(value!=null){return Model<number>{id:1,row:["ok",value],transform:(n?)=>n};}
  return Model<number>{id:1,row:["ok",42],transform:(n?)=>n};
}
export fn aplicar<T,R>(n:T,cb:(T)=>R):R{return cb(n);}
export fn identidad<T>(n:T):T{return n;}
export fn valor(n:number=21):number{return n;}
export fn construir<T,U,R>(n:T,crear:(T)=>((U)=>R),producir:(T)=>U):R{
  return crear(n)(producir(n));
}\n`);
  writeFileSync(main, `import { make, View, aplicar, identidad, valor, construir } from "./model";
let model=make();
print(model?.row?.[1]);
let empty:View<number>|null=null;
print(empty?.row?.[1]);
print(make(7)?.row?.[1]);
print(model?.transform?.());
print(model?.transform?.(0));
print(empty?.transform?.(7));
print(aplicar(21,(n)=>n*2));
let callback:((number=)=>number)|null=valor;
print(callback?.());
let nums=[1,2];
let mapped=nums.map(identidad);
print(mapped[1]);
print(construir(123,(a)=>(b)=>b.length,(n)=>n.toString()));
let resolved = empty?.row?.[1]??42;
print(resolved);
print(model?.transform?.(0)??99);
let assigned:number|null=null;
assigned??=42;
let retained=assigned+1;
print(retained);
print(assigned??=99);
struct Box{n?:number;}
const box=Box{};
print(box.n??=7);
print(box.n??=9);
print(aplicar(10,null??((n)=>n+2)));
let alternate = nums.map(null??((n)=>n*3));
print(alternate[1]);
let ternary = nums.map(true?(n)=>n+4:(n)=>n-4);
print(ternary[1]);
print(empty!=null?1:0);
async fn main():Promise<void>{let tasks=nums.map(async(n)=>n+1);print(await tasks[1]);}
main();\n`);
  writeFileSync(bad, 'struct A { n:number; value?:string; } let a=A{};\n');
  writeFileSync(badDefault, 'fn valor(n:number=21):number{return n;} print(valor(null));\n');
  writeFileSync(badCallback, 'fn aplicar<T,R>(n:T,cb:(T)=>R):R{return cb(n);} aplicar(1,(s:string)=>s);\n');
  writeFileSync(badNullish, 'let x:number|null=null; let y:number=x??"bad";\n');
  writeFileSync(badAssign, 'const x:number|null=null; x??=1;\n');
  writeFileSync(badFlow, 'let x:string|null=null; match(1){0=>x??="a",_=>{print("skip");}} print(x.length);\n');
  writeFileSync(badConditional, 'let x=1?2:3;\n');
  successful(run('check', main), 'check instalado');
  assert.equal(successful(run('run', main), 'run instalado').trim(), '42\nnull\n7\nnull\n0\nnull\n42\n21\n2\n3\n42\n0\n43\n42\n7\n7\n12\n6\n6\n0\n3');
  const output = join(workspace, 'compiled');
  successful(run('build', main, '-o', output), 'build instalado');
  assert.ok(readFileSync(join(output, 'main.js'), 'utf8').startsWith(`// Generado automáticamente por CraftScript v${manifest.version}`));
  assert.equal(successful(node([join(output, 'main.js')], workspace), 'JS ESM generado').trim(), '42\nnull\n7\nnull\n0\nnull\n42\n21\n2\n3\n42\n0\n43\n42\n7\n7\n12\n6\n6\n0\n3');
  assert.equal(run('fmt', main, '--check').status, 1);
  successful(run('fmt', main), 'fmt instalado');
  successful(run('fmt', main, '--check'), 'fmt --check instalado');
  assert.equal(run('check', bad).status, 1, 'El CLI debe rechazar un campo obligatorio ausente');
  const rejectedDefault = run('check', badDefault);
  assert.equal(rejectedDefault.status, 1, 'El CLI debe rechazar null para un default no anulable');
  assert.match(rejectedDefault.stderr, /incompatible/);
  const rejectedCallback = run('check', badCallback);
  assert.equal(rejectedCallback.status, 1, 'El CLI debe rechazar un callback incompatible');
  assert.match(rejectedCallback.stderr, /incompatible/);
  const rejectedNullish = run('check', badNullish);
  assert.equal(rejectedNullish.status, 1, 'El CLI debe rechazar un fallback incompatible');
  assert.match(rejectedNullish.stderr, /asignar/);
  const rejectedAssign = run('check', badAssign);
  assert.equal(rejectedAssign.status, 1, 'El CLI debe rechazar ??= en una constante');
  assert.match(rejectedAssign.stderr, /constante/);
  const rejectedFlow = run('check', badFlow);
  assert.equal(rejectedFlow.status, 1, 'El CLI no debe propagar un refinamiento de una rama omitida');
  assert.match(rejectedFlow.stderr, /null/);
  const rejectedConditional = run('check', badConditional);
  assert.equal(rejectedConditional.status, 1, 'El CLI debe exigir condición boolean');
  assert.match(rejectedConditional.stderr, /boolean/);
  assert.deepEqual(JSON.parse(successful(run('check', main, '--diagnostics-json'), 'diagnósticos JSON')), []);
  const blockedDir = join(workspace, 'blocked');
  mkdirSync(blockedDir);
  const blocked = join(blockedDir, 'main.csc');
  const blockedConfig = join(blockedDir, 'craftscript.json');
  writeFileSync(blocked, 'print(42);');
  writeFileSync(blockedConfig, '{"profile":"compatible"}');
  const compatibleCheck = run('check', blocked, '--diagnostics-json');
  assert.deepEqual(JSON.parse(successful(compatibleCheck, 'check compatible instalado')), []);
  // El API nativo y el formateador siguen reservados aunque CLI y LSP
  // seleccionen el nuevo motor compatible.
  const apiPath = join(install, 'node_modules', manifest.name, 'build', 'index.js');
  const nativeProfile = node(['--input-type=module', '-e',
    `import {createProjectCompiler,toCompilerDiagnostic} from ${JSON.stringify(pathToFileURL(apiPath).href)};
     try { createProjectCompiler(${JSON.stringify(blocked)}); }
     catch (e) { process.stdout.write(JSON.stringify(toCompilerDiagnostic(e))); }`], workspace);
  const blockedDiagnostic = JSON.parse(successful(nativeProfile, 'diagnóstico del API nativo instalado'));
  assert.equal(blockedDiagnostic.code, 'PROFILE_NOT_IMPLEMENTED');
  assert.equal(blockedDiagnostic.filePath, blockedConfig);
  assert.equal(run('fmt', blocked).status, 1);
  assert.equal(readFileSync(blocked, 'utf8'), 'print(42);');
  assert.equal(successful(run('run', blocked, '--project', join(workspace, 'craftscript.json')), 'config explícito').trim(), '42');
  const compatDir = join(workspace, 'compatible-app');
  mkdirSync(compatDir);
  for (const name of ['craftscript.json', 'main.csc', 'numeros.csc']) {
    writeFileSync(join(compatDir, name), readFileSync(join(root, 'examples', 'cli-compatible', name)));
  }
  const compatEntry = join(compatDir, 'main.csc');
  const compatOut = join(workspace, 'compatible-out');
  assert.deepEqual(JSON.parse(successful(run('check', compatEntry, '--diagnostics-json'), 'check ESM compatible')), []);
  assert.equal(successful(run('run', compatEntry), 'run ESM compatible').trim(), 'Perfil compatible: 42');
  successful(run('build', compatEntry, '-o', compatOut), 'build ESM compatible');
  assert.equal(successful(node([join(compatOut, 'main.mjs')], workspace), 'artefacto ESM compatible').trim(), 'Perfil compatible: 42');
  assert.ok(existsSync(join(compatOut, 'numeros.mjs.map')));
  const compatBad = join(compatDir, 'bad.csc');
  writeFileSync(compatBad, 'import {ausente} from "./numeros.csc";');
  const compatFailure = run('check', compatBad, '--diagnostics-json');
  assert.equal(compatFailure.status, 1);
  assert.equal(JSON.parse(compatFailure.stdout)[0].code, 'MODULE_LINK_ERROR');
  const lspDir = join(workspace, 'compatible-lsp');
  mkdirSync(lspDir);
  for (const name of ['craftscript.json', 'main.csc', 'calculos.csc', 'factor.mjs']) {
    writeFileSync(join(lspDir, name), readFileSync(join(root, 'examples', 'lsp-compatible', name)));
  }
  const lspMain = join(lspDir, 'main.csc');
  const lspDependency = join(lspDir, 'factor.mjs');
  assert.equal(successful(run('run', lspMain), 'ejemplo LSP compatible instalado').trim(), 'LSP compatible: 42');
  const auditDir = join(workspace, 'compatible-audit');
  mkdirSync(auditDir);
  for (const name of ['craftscript.json', 'package.json', 'main.csc', 'estado.mjs', 'puente.js']) {
    writeFileSync(join(auditDir, name), readFileSync(join(root, 'examples', 'auditoria-ecmascript', name)));
  }
  assert.equal(successful(run('run', join(auditDir, 'main.csc')), 'identidad ESM del loader instalado').trim(),
    'Auditoría ECMAScript: 42');
  const typesDir = join(workspace, 'compatible-types');
  mkdirSync(typesDir);
  for (const name of ['craftscript.json', 'main.csc', 'calculos.csc']) {
    writeFileSync(join(typesDir, name), readFileSync(join(root, 'examples', 'tipos-typescript-basicos', name)));
  }
  const typesMain = join(typesDir, 'main.csc');
  const expectedTypes = 'Sintaxis TypeScript: 42';
  assert.equal(successful(run('run', typesMain), 'ejemplo TypeScript instalado').trim(), expectedTypes);
  const typesOut = join(workspace, 'types-output');
  successful(run('build', typesMain, '-o', typesOut), 'build TypeScript instalado');
  assert.equal(successful(node([join(typesOut, 'main.mjs')], workspace), 'JS de tipos instalado').trim(), expectedTypes);
  assert.deepEqual(JSON.parse(readFileSync(join(typesOut, 'main.mjs.map'), 'utf8')).sourcesContent, [readFileSync(typesMain, 'utf8')]);
  const structuralDir = join(workspace, 'compatible-structural');
  mkdirSync(structuralDir);
  for (const name of ['craftscript.json', 'main.csc', 'modelo.csc']) {
    writeFileSync(join(structuralDir, name), readFileSync(join(root, 'examples', 'tipos-estructurales-typescript', name)));
  }
  const structuralMain = join(structuralDir, 'main.csc');
  const expectedStructural = 'Tipos estructurales: 42';
  assert.equal(successful(run('run', structuralMain), 'ejemplo estructural instalado').trim(), expectedStructural);
  const structuralOut = join(workspace, 'structural-output');
  successful(run('build', structuralMain, '-o', structuralOut), 'build estructural instalado');
  assert.equal(successful(node([join(structuralOut, 'main.mjs')], workspace), 'JS estructural instalado').trim(), expectedStructural);
  assert.deepEqual(JSON.parse(readFileSync(join(structuralOut, 'main.mjs.map'), 'utf8')).sourcesContent, [readFileSync(structuralMain, 'utf8')]);
  assert.ok(!readFileSync(join(structuralOut, 'modelo.mjs'), 'utf8').includes('Esquema'));
  const callbackDir = join(workspace, 'compatible-callbacks');
  mkdirSync(callbackDir);
  for (const name of ['craftscript.json', 'main.csc', 'calculos.csc']) {
    writeFileSync(join(callbackDir, name), readFileSync(join(root, 'examples', 'callbacks-typescript', name)));
  }
  const callbackMain = join(callbackDir, 'main.csc');
  const expectedCallbacks = 'Callbacks TypeScript: 42';
  assert.equal(successful(run('run', callbackMain), 'ejemplo callbacks instalado').trim(), expectedCallbacks);
  const callbackOut = join(workspace, 'callback-output');
  successful(run('build', callbackMain, '-o', callbackOut), 'build callbacks instalado');
  assert.equal(successful(node([join(callbackOut, 'main.mjs')], workspace), 'JS de callbacks instalado').trim(), expectedCallbacks);
  assert.deepEqual(JSON.parse(readFileSync(join(callbackOut, 'main.mjs.map'), 'utf8')).sourcesContent, [readFileSync(callbackMain, 'utf8')]);
  assert.ok(!readFileSync(join(callbackOut, 'calculos.mjs'), 'utf8').includes('Transformador'));
  const interfaceDir = join(workspace, 'compatible-interfaces');
  mkdirSync(interfaceDir);
  for (const name of ['craftscript.json', 'main.csc', 'modelo.csc']) {
    writeFileSync(join(interfaceDir, name), readFileSync(join(root, 'examples', 'interfaces-typescript', name)));
  }
  const interfaceMain = join(interfaceDir, 'main.csc');
  const expectedInterfaces = 'Interfaces TypeScript: 42';
  assert.equal(successful(run('run', interfaceMain), 'ejemplo interfaces instalado').trim(), expectedInterfaces);
  const interfaceOut = join(workspace, 'interface-output');
  successful(run('build', interfaceMain, '-o', interfaceOut), 'build interfaces instalado');
  assert.equal(successful(node([join(interfaceOut, 'main.mjs')], workspace), 'JS de interfaces instalado').trim(), expectedInterfaces);
  assert.deepEqual(JSON.parse(readFileSync(join(interfaceOut, 'main.mjs.map'), 'utf8')).sourcesContent, [readFileSync(interfaceMain, 'utf8')]);
  assert.ok(!readFileSync(join(interfaceOut, 'modelo.mjs'), 'utf8').includes('Puntuacion'));
  const genericDir = join(workspace, 'compatible-generics');
  mkdirSync(genericDir);
  for (const name of ['craftscript.json', 'main.csc', 'modelo.csc']) {
    writeFileSync(join(genericDir, name), readFileSync(join(root, 'examples', 'genericos-typescript', name)));
  }
  const genericMain = join(genericDir, 'main.csc');
  const expectedGenerics = 'Genéricos TypeScript: 42';
  assert.equal(successful(run('run', genericMain), 'ejemplo genéricos instalado').trim(), expectedGenerics);
  const genericOut = join(workspace, 'generic-output');
  successful(run('build', genericMain, '-o', genericOut), 'build genéricos instalado');
  assert.equal(successful(node([join(genericOut, 'main.mjs')], workspace), 'JS de genéricos instalado').trim(), expectedGenerics);
  assert.deepEqual(JSON.parse(readFileSync(join(genericOut, 'main.mjs.map'), 'utf8')).sourcesContent, [readFileSync(genericMain, 'utf8')]);
  assert.ok(!readFileSync(join(genericOut, 'modelo.mjs'), 'utf8').includes('Transformador'));
  const advancedDir = join(workspace, 'compatible-advanced');
  mkdirSync(advancedDir);
  for (const name of ['craftscript.json', 'main.csc', 'modelo.csc']) {
    writeFileSync(join(advancedDir, name), readFileSync(join(root, 'examples', 'tipos-avanzados-typescript', name)));
  }
  const advancedMain = join(advancedDir, 'main.csc');
  const expectedAdvanced = 'Tipos avanzados TypeScript: 42';
  assert.equal(successful(run('run', advancedMain), 'ejemplo tipos avanzados instalado').trim(), expectedAdvanced);
  const advancedOut = join(workspace, 'advanced-output');
  successful(run('build', advancedMain, '-o', advancedOut), 'build tipos avanzados instalado');
  assert.equal(successful(node([join(advancedOut, 'main.mjs')], workspace), 'JS de tipos avanzados instalado').trim(), expectedAdvanced);
  assert.deepEqual(JSON.parse(readFileSync(join(advancedOut, 'main.mjs.map'), 'utf8')).sourcesContent, [readFileSync(advancedMain, 'utf8')]);
  assert.ok(!readFileSync(join(advancedOut, 'main.mjs'), 'utf8').includes('keyof'));
  const assertionDir = join(workspace, 'compatible-assertions');
  mkdirSync(assertionDir);
  for (const name of ['craftscript.json', 'main.csc', 'modelo.csc']) {
    writeFileSync(join(assertionDir, name), readFileSync(join(root, 'examples', 'aserciones-typescript', name)));
  }
  const assertionMain = join(assertionDir, 'main.csc');
  const expectedAssertion = 'Aserciones TypeScript: 42';
  assert.equal(successful(run('run', assertionMain), 'ejemplo aserciones instalado').trim(), expectedAssertion);
  const assertionOut = join(workspace, 'assertion-output');
  successful(run('build', assertionMain, '-o', assertionOut), 'build aserciones instalado');
  assert.equal(successful(node([join(assertionOut, 'main.mjs')], workspace), 'JS de aserciones instalado').trim(), expectedAssertion);
  assert.deepEqual(JSON.parse(readFileSync(join(assertionOut, 'main.mjs.map'), 'utf8')).sourcesContent, [readFileSync(assertionMain, 'utf8')]);
  assert.ok(!readFileSync(join(assertionOut, 'main.mjs'), 'utf8').includes('satisfies'));
  const typeModuleDir = join(workspace, 'compatible-type-modules');
  mkdirSync(typeModuleDir);
  for (const name of ['craftscript.json', 'main.csc', 'modelo.csc', 'tipos.csc']) {
    writeFileSync(join(typeModuleDir, name), readFileSync(join(root, 'examples', 'modulos-typescript', name)));
  }
  const typeModuleMain = join(typeModuleDir, 'main.csc');
  const expectedTypeModule = 'Módulos TypeScript: 42';
  assert.equal(successful(run('run', typeModuleMain), 'ejemplo módulos de tipo instalado').trim(), expectedTypeModule);
  const typeModuleOut = join(workspace, 'type-module-output');
  successful(run('build', typeModuleMain, '-o', typeModuleOut), 'build módulos de tipo instalado');
  assert.equal(successful(node([join(typeModuleOut, 'main.mjs')], workspace), 'JS de módulos de tipo instalado').trim(), expectedTypeModule);
  assert.deepEqual(JSON.parse(readFileSync(join(typeModuleOut, 'main.mjs.map'), 'utf8')).sourcesContent, [readFileSync(typeModuleMain, 'utf8')]);
  assert.ok(!readFileSync(join(typeModuleOut, 'main.mjs'), 'utf8').includes('tipos.csc'));
  const declarationsDir = join(workspace, 'compatible-declarations');
  mkdirSync(declarationsDir);
  for (const name of ['craftscript.json', 'main.csc', 'modelo.csc']) {
    writeFileSync(join(declarationsDir, name), readFileSync(join(root, 'examples', 'declaraciones-typescript', name)));
  }
  const declarationsMain = join(declarationsDir, 'main.csc');
  const expectedDeclarations = 'Declaraciones TypeScript: 42';
  assert.equal(successful(run('run', declarationsMain), 'ejemplo declaraciones instalado').trim(), expectedDeclarations);
  const declarationsOut = join(workspace, 'declarations-output');
  successful(run('build', declarationsMain, '-o', declarationsOut), 'build declaraciones instalado');
  assert.equal(successful(node([join(declarationsOut, 'main.mjs')], workspace), 'JS de declaraciones instalado').trim(), expectedDeclarations);
  assert.deepEqual(JSON.parse(readFileSync(join(declarationsOut, 'main.mjs.map'), 'utf8')).sourcesContent, [readFileSync(declarationsMain, 'utf8')]);
  assert.ok(!readFileSync(join(declarationsOut, 'modelo.mjs'), 'utf8').includes('ausente'));
  const overloadDir = join(workspace, 'compatible-overloads');
  mkdirSync(overloadDir);
  for (const name of ['craftscript.json', 'main.csc', 'modelo.csc']) {
    writeFileSync(join(overloadDir, name), readFileSync(join(root, 'examples', 'sobrecargas-typescript', name)));
  }
  const overloadMain = join(overloadDir, 'main.csc');
  const expectedOverload = 'Sobrecargas TypeScript: 42, okok';
  assert.equal(successful(run('run', overloadMain), 'ejemplo sobrecargas instalado').trim(), expectedOverload);
  const overloadOut = join(workspace, 'overload-output');
  successful(run('build', overloadMain, '-o', overloadOut), 'build sobrecargas instalado');
  assert.equal(successful(node([join(overloadOut, 'main.mjs')], workspace), 'JS de sobrecargas instalado').trim(), expectedOverload);
  assert.deepEqual(JSON.parse(readFileSync(join(overloadOut, 'main.mjs.map'), 'utf8')).sourcesContent, [readFileSync(overloadMain, 'utf8')]);
  assert.match(readFileSync(join(overloadOut, 'main.mjs'), 'utf8'), /this[.]valor = valor;/);
  const enumDir = join(workspace, 'compatible-enums');
  mkdirSync(enumDir);
  for (const name of ['craftscript.json', 'main.csc', 'modelo.csc']) {
    writeFileSync(join(enumDir, name), readFileSync(join(root, 'examples', 'enumeraciones-typescript', name)));
  }
  const enumMain = join(enumDir, 'main.csc');
  const expectedEnum = 'Enumeraciones TypeScript: 42, Procesado, ok';
  assert.equal(successful(run('run', enumMain), 'ejemplo enum instalado').trim(), expectedEnum);
  const enumOut = join(workspace, 'enum-output');
  successful(run('build', enumMain, '-o', enumOut), 'build enum instalado');
  assert.equal(successful(node([join(enumOut, 'main.mjs')], workspace), 'JS de enum instalado').trim(), expectedEnum);
  assert.deepEqual(JSON.parse(readFileSync(join(enumOut, 'main.mjs.map'), 'utf8')).sourcesContent, [readFileSync(enumMain, 'utf8')]);
  assert.ok(!readFileSync(join(enumOut, 'modelo.mjs'), 'utf8').includes('Externo'));
  const namespaceDir = join(workspace, 'compatible-namespaces');
  mkdirSync(namespaceDir);
  for (const name of ['craftscript.json', 'main.csc', 'modelo.csc']) {
    writeFileSync(join(namespaceDir, name), readFileSync(join(root, 'examples', 'namespaces-typescript', name)));
  }
  const namespaceMain = join(namespaceDir,'main.csc');
  const expectedNamespace = 'Namespaces TypeScript: 42, ok';
  assert.equal(successful(run('run', namespaceMain), 'ejemplo namespace instalado').trim(), expectedNamespace);
  const namespaceOut = join(workspace,'namespace-output');
  successful(run('build',namespaceMain,'-o',namespaceOut),'build namespace instalado');
  assert.equal(successful(node([join(namespaceOut,'main.mjs')],workspace),'JS namespace instalado').trim(),expectedNamespace);
  assert.deepEqual(JSON.parse(readFileSync(join(namespaceOut,'main.mjs.map'),'utf8')).sourcesContent,[readFileSync(namespaceMain,'utf8')]);
  assert.ok(!readFileSync(join(namespaceOut,'modelo.mjs'),'utf8').includes('servicio-externo'));
  const legacyDir = join(workspace,'compatible-legacy');
  mkdirSync(legacyDir);
  for(const name of ['craftscript.json','main.csc','modelo.csc']) {
    writeFileSync(join(legacyDir,name),readFileSync(join(root,'examples','modulos-legacy-typescript',name)));
  }
  const legacyMain=join(legacyDir,'main.csc'), expectedLegacy='Módulos legacy TypeScript: 42, 40';
  assert.equal(successful(run('run',legacyMain),'ejemplo alias instalado').trim(),expectedLegacy);
  const legacyOut=join(workspace,'legacy-output');
  successful(run('build',legacyMain,'-o',legacyOut),'build alias instalado');
  assert.equal(successful(node([join(legacyOut,'main.mjs')],workspace),'JS alias instalado').trim(),expectedLegacy);
  assert.deepEqual(JSON.parse(readFileSync(join(legacyOut,'main.mjs.map'),'utf8')).sourcesContent,[readFileSync(legacyMain,'utf8')]);
  assert.doesNotMatch(readFileSync(join(legacyOut,'modelo.mjs'),'utf8'),/require|servicio-legacy|servicio-externo/);
  const binderDir=join(workspace,'compatible-binder');
  mkdirSync(binderDir);
  for(const name of ['craftscript.json','main.csc']) {
    writeFileSync(join(binderDir,name),readFileSync(join(root,'examples','binder-compatible',name)));
  }
  const binderMain=join(binderDir,'main.csc');
  const bound=JSON.parse(successful(run('check',binderMain,'--symbols'),'binder CLI instalado'));
  assert.deepEqual(bound.diagnostics,[]);
  assert.deepEqual(bound.symbols.find(s=>s.name==='Datos').spaces,['value','type']);
  assert.ok(bound.scopes.some(s=>s.kind==='namespace-exports'));
  assert.equal(successful(run('run',binderMain),'ejemplo binder instalado').trim(),'Binder I.4.A: 42, ok');
  const refsDir=join(workspace,'compatible-references');
  mkdirSync(refsDir);
  for(const name of ['craftscript.json','main.csc']) {
    writeFileSync(join(refsDir,name),readFileSync(join(root,'examples','referencias-compatible',name)));
  }
  const refsMain=join(refsDir,'main.csc');
  const refs=JSON.parse(successful(run('check',refsMain,'--references'),'referencias CLI instalado'));
  assert.deepEqual(refs.diagnostics,[]);
  assert.deepEqual(refs.references.filter(r=>r.name==='Datos').map(r=>r.matchedSpace),['type','value','type']);
  const strictRefs=run('check',refsMain,'--references','--strict-local');
  assert.equal(strictRefs.status,1);
  assert.equal(JSON.parse(strictRefs.stdout).diagnostics[0].code,'BINDER_UNRESOLVED_REFERENCE');
  assert.equal(successful(run('run',refsMain),'ejemplo referencias instalado').trim(),'42');
  const qualifiedDir=join(workspace,'compatible-qualified');
  mkdirSync(qualifiedDir);
  for(const name of ['craftscript.json','main.csc']) {
    writeFileSync(join(qualifiedDir,name),readFileSync(join(root,'examples','miembros-compatible',name)));
  }
  const qualifiedMain=join(qualifiedDir,'main.csc');
  const qualified=JSON.parse(successful(run('check',qualifiedMain,'--references'),'miembros CLI instalado'));
  assert.deepEqual(qualified.diagnostics,[]);
  assert.equal(qualified.aliases.length,2);
  assert.ok(qualified.aliases.every(a=>a.target.status==='resolved'));
  assert.equal(qualified.aliases[0].target.symbolId,qualified.aliases[1].target.symbolId);
  for(const p of ['Publico.Tipo','Publico.doble']) {
    const member=qualified.references.find(r=>r.path.join('.')===p);
    assert.equal(member.target.status,'resolved');
    assert.equal(member.qualifiedTailDeferred,false);
  }
  assert.equal(successful(run('run',qualifiedMain),'ejemplo miembros instalado').trim(),'42');
  const semanticDir=join(workspace,'compatible-semantic');
  mkdirSync(semanticDir);
  for(const name of ['craftscript.json','main.csc','indice.csc','datos.csc','modelo.csc']) {
    writeFileSync(join(semanticDir,name),readFileSync(join(root,'examples','modulos-semanticos-compatible',name)));
  }
  const semanticMain=join(semanticDir,'main.csc');
  const semantic=JSON.parse(successful(run('check',semanticMain,'--semantic-project'),'grafo semántico CLI instalado'));
  assert.deepEqual(semantic.diagnostics,[]);
  assert.equal(semantic.modules.length,4);
  const semanticUnit=semantic.modules[0];
  const typeReference=semanticUnit.binding.references.find(r=>r.path.join('.')==='Registro');
  assert.equal(semanticUnit.references[typeReference.id].resolution.target.filePath,join(semanticDir,'modelo.csc'));
  const strictSemantic=run('check',semanticMain,'--semantic-project','--strict-local');
  assert.equal(strictSemantic.status,1);
  assert.equal(JSON.parse(strictSemantic.stdout).diagnostics[0].code,'BINDER_UNRESOLVED_REFERENCE');
  assert.equal(successful(run('run',semanticMain),'ejemplo semántico instalado').trim(),'42');
  const typedDir=join(workspace,'compatible-type-checker');
  mkdirSync(typedDir);
  for(const name of ['craftscript.json','main.csc','modelo.csc','negativo.csc'])
    writeFileSync(join(typedDir,name),readFileSync(join(root,'examples','tipos-semanticos-compatible',name)));
  const typedMain=join(typedDir,'main.csc'),typedNegative=join(typedDir,'negativo.csc');
  const typed=JSON.parse(successful(run('check',typedMain,'--types'),'checker opt-in instalado'));
  assert.deepEqual(typed.diagnostics,[]);
  assert.equal(typed.types[typed.modules[0].symbols.find(s=>s.name==='exacta').typeId].value,42);
  const typedBad=run('check',typedNegative,'--types');
  assert.equal(typedBad.status,1);
  assert.equal(JSON.parse(typedBad.stdout).diagnostics[0].code,'COMPATIBLE_TYPE_NOT_ASSIGNABLE');
  successful(run('check',typedNegative),'check histórico instalado sin checker');
  assert.equal(successful(run('run',typedMain),'ejemplo tipos instalado').trim(),'42');
  const structuralTypeDir=join(workspace,'compatible-structural-type-checker');
  mkdirSync(structuralTypeDir);
  for(const name of ['craftscript.json','main.csc','modelo.csc','negativo.csc'])
    writeFileSync(join(structuralTypeDir,name),readFileSync(join(root,'examples','tipos-estructurales-compatible',name)));
  const structuralTypeMain=join(structuralTypeDir,'main.csc'),structuralTypeNegative=join(structuralTypeDir,'negativo.csc');
  const structuralTypes=JSON.parse(successful(run('check',structuralTypeMain,'--types'),'checker estructural instalado'));
  assert.deepEqual(structuralTypes.diagnostics,[]);
  const structuralSymbols=structuralTypes.modules[0].symbols;
  assert.equal(structuralTypes.types[structuralSymbols.find(s=>s.name==='fila').typeId].kind,'intersection');
  const structuralTuple=structuralTypes.types[structuralSymbols.find(s=>s.name==='datos').typeId];
  assert.equal(structuralTuple.kind,'tuple');assert.equal(structuralTuple.readonly,true);
  const structuralBad=run('check',structuralTypeNegative,'--types');
  assert.equal(structuralBad.status,1);
  assert.deepEqual(JSON.parse(structuralBad.stdout).diagnostics.map(d=>d.code),['COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
  successful(run('check',structuralTypeNegative),'check histórico instalado sin checker estructural');
  assert.equal(successful(run('run',structuralTypeMain),'ejemplo tipos estructurales instalado').trim(),'42');
  const i4gDir=join(workspace,'compatible-signatures');
  mkdirSync(i4gDir);
  for(const name of ['craftscript.json','main.csc','modelo.csc','negativo.csc'])
    writeFileSync(join(i4gDir,name),readFileSync(join(root,'examples','firmas-compatibles',name)));
  const i4gMain=join(i4gDir,'main.csc'),i4gNegative=join(i4gDir,'negativo.csc');
  const i4gChecked=JSON.parse(successful(run('check',i4gMain,'--types'),'checker firmas instalado'));
  assert.deepEqual(i4gChecked.diagnostics,[]);
  const i4gAnswer=i4gChecked.modules[0].symbols.find(s=>s.name==='resultado');
  assert.equal(i4gChecked.types[i4gAnswer.typeId].name,'number');
  const i4gBad=run('check',i4gNegative,'--types');
  assert.equal(i4gBad.status,1);
  assert.deepEqual(JSON.parse(i4gBad.stdout).diagnostics.map(d=>d.code),
    ['COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CALL_ARITY','COMPATIBLE_ABSTRACT_CONSTRUCT']);
  successful(run('check',i4gNegative),'check histórico instalado sin checker de firmas');
  assert.equal(successful(run('run',i4gMain),'ejemplo firmas instalado').trim(),'42');
  const i4hDir=join(workspace,'compatible-classes');
  mkdirSync(i4hDir);
  for(const name of ['craftscript.json','main.csc','modelo.csc','negativo.csc'])
    writeFileSync(join(i4hDir,name),readFileSync(join(root,'examples','clases-compatibles',name)));
  const i4hMain=join(i4hDir,'main.csc'),i4hNegative=join(i4hDir,'negativo.csc');
  const i4hChecked=JSON.parse(successful(run('check',i4hMain,'--types'),'checker clases instalado'));
  assert.deepEqual(i4hChecked.diagnostics,[]);
  const i4hAnswer=i4hChecked.modules[0].symbols.find(s=>s.name==='resultado');
  assert.equal(i4hChecked.types[i4hAnswer.typeId].name,'number');
  const i4hBad=run('check',i4hNegative,'--types');
  assert.equal(i4hBad.status,1);
  assert.deepEqual(JSON.parse(i4hBad.stdout).diagnostics.map(d=>d.code),
    ['COMPATIBLE_CLASS_ABSTRACT_MEMBER','COMPATIBLE_ABSTRACT_CONSTRUCT','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CLASS_READONLY','COMPATIBLE_CLASS_MEMBER_ACCESS']);
  successful(run('check',i4hNegative),'check histórico instalado sin checker de clases');
  assert.equal(successful(run('run',i4hMain),'ejemplo clases instalado').trim(),'42');
  const i4iDir=join(workspace,'compatible-type-audit');
  mkdirSync(i4iDir);
  for(const name of ['craftscript.json','main.csc','modelo.csc','contrato.csc','negativo.csc'])
    writeFileSync(join(i4iDir,name),readFileSync(join(root,'examples','auditoria-tipos-compatible',name)));
  const i4iMain=join(i4iDir,'main.csc'),i4iNegative=join(i4iDir,'negativo.csc');
  const i4iChecked=JSON.parse(successful(run('check',i4iMain,'--types'),'auditoría tipos instalada'));
  assert.deepEqual(i4iChecked.diagnostics,[]);assert.equal(i4iChecked.modules.length,3);
  assert.equal(i4iChecked.types[i4iChecked.modules[0].symbols.find(s=>s.name==='resultado').typeId].name,'number');
  const i4iBad=run('check',i4iNegative,'--types');
  assert.equal(i4iBad.status,1);
  assert.deepEqual(JSON.parse(i4iBad.stdout).diagnostics.map(d=>d.code),
    ['COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CLASS_READONLY']);
  successful(run('check',i4iNegative),'check histórico instalado sin checker auditado');
  assert.equal(successful(run('run',i4iMain),'ejemplo auditoría tipos instalado').trim(),'42');

  const i5aDir=join(workspace,'compatible-flow');
  mkdirSync(i5aDir);
  for(const name of ['craftscript.json','main.csc','negativo.csc'])
    writeFileSync(join(i5aDir,name),readFileSync(join(root,'examples','flujo-compatible',name)));
  const i5aMain=join(i5aDir,'main.csc'),i5aNegative=join(i5aDir,'negativo.csc');
  const i5aChecked=JSON.parse(successful(run('check',i5aMain,'--types'),'CFG instalado'));
  assert.deepEqual(i5aChecked.diagnostics,[]);
  assert.equal(i5aChecked.types[i5aChecked.modules[0].symbols.find(s=>s.name==='numero').typeId].name,'number');
  assert.ok(i5aChecked.modules[0].flows.some(g=>g.edges.some(e=>e.kind==='return')));
  const i5aBad=run('check',i5aNegative,'--types');
  assert.equal(i5aBad.status,1);
  assert.deepEqual(JSON.parse(i5aBad.stdout).diagnostics.map(d=>d.code),
    ['COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
  successful(run('check',i5aNegative),'check histórico instalado sin análisis de flujo optativo');
  assert.equal(successful(run('run',i5aMain),'ejemplo CFG instalado').trim(),'42');

  const i5bDir=join(workspace,'compatible-flow-advanced');
  mkdirSync(i5bDir);
  for(const name of ['craftscript.json','main.csc','negativo.csc'])
    writeFileSync(join(i5bDir,name),readFileSync(join(root,'examples','flujo-avanzado-compatible',name)));
  const i5bMain=join(i5bDir,'main.csc'),i5bNegative=join(i5bDir,'negativo.csc');
  const i5bChecked=JSON.parse(successful(run('check',i5bMain,'--types'),'flujo avanzado instalado'));
  assert.deepEqual(i5bChecked.diagnostics,[]);
  for(const name of ['numero','listo'])
    assert.equal(i5bChecked.types[i5bChecked.modules[0].symbols.find(s=>s.name===name).typeId].name,'number');
  assert.ok(i5bChecked.modules[0].flows.some(g=>g.blocks.filter(b=>b.kind==='condition').length===2));
  const i5bBad=run('check',i5bNegative,'--types');
  assert.equal(i5bBad.status,1);
  assert.deepEqual(JSON.parse(i5bBad.stdout).diagnostics.map(d=>d.code),Array(3).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
  successful(run('check',i5bNegative),'check histórico instalado sin flujo avanzado optativo');
  assert.equal(successful(run('run',i5bMain),'ejemplo flujo avanzado instalado').trim(),'42\n42');

  const i5cDir=join(workspace,'compatible-flow-structured');
  mkdirSync(i5cDir);
  for(const name of ['craftscript.json','main.csc','negativo.csc'])
    writeFileSync(join(i5cDir,name),readFileSync(join(root,'examples','flujo-estructurado-compatible',name)));
  const i5cMain=join(i5cDir,'main.csc'),i5cNegative=join(i5cDir,'negativo.csc');
  const i5cChecked=JSON.parse(successful(run('check',i5cMain,'--types'),'flujo estructurado instalado'));
  assert.deepEqual(i5cChecked.diagnostics,[]);
  for(const name of ['numero','resultado'])
    assert.equal(i5cChecked.types[i5cChecked.modules[0].symbols.find(s=>s.name===name).typeId].name,'number');
  assert.ok(i5cChecked.modules[0].flows.some(g=>g.loops.some(l=>l.status==='converged'&&g.edges.some(e=>e.kind==='back'&&e.to===l.header))));
  assert.ok(i5cChecked.modules[0].flows.some(g=>g.blocks.some(b=>b.kind==='switch')));
  const i5cBad=run('check',i5cNegative,'--types');
  assert.equal(i5cBad.status,1);
  assert.deepEqual(JSON.parse(i5cBad.stdout).diagnostics.map(d=>d.code),Array(3).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
  successful(run('check',i5cNegative),'check histórico instalado sin flujo estructurado optativo');
  assert.equal(successful(run('run',i5cMain),'ejemplo flujo estructurado instalado').trim(),'42\n42');

  const i5dDir=join(workspace,'compatible-flow-exceptions');
  mkdirSync(i5dDir);
  for(const name of ['craftscript.json','main.csc','negativo.csc'])
    writeFileSync(join(i5dDir,name),readFileSync(join(root,'examples','flujo-excepciones-compatible',name)));
  const i5dMain=join(i5dDir,'main.csc'),i5dNegative=join(i5dDir,'negativo.csc');
  const i5dChecked=JSON.parse(successful(run('check',i5dMain,'--types'),'flujo de excepciones instalado'));
  assert.deepEqual(i5dChecked.diagnostics,[]);
  assert.equal(i5dChecked.types[i5dChecked.modules[0].symbols.find(s=>s.name==='error').typeId].name,'unknown');
  for(const name of ['numero','resultado'])
    assert.equal(i5dChecked.types[i5dChecked.modules[0].symbols.find(s=>s.name===name).typeId].name,'number');
  assert.ok(i5dChecked.modules[0].flows.some(g=>g.blocks.some(b=>b.kind==='catch')));
  assert.ok(i5dChecked.modules[0].flows.some(g=>g.blocks.some(b=>b.kind==='finally')&&g.edges.some(e=>e.kind==='continue')));
  const i5dBad=run('check',i5dNegative,'--types');
  assert.equal(i5dBad.status,1);
  assert.deepEqual(JSON.parse(i5dBad.stdout).diagnostics.map(d=>d.code),Array(3).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
  successful(run('check',i5dNegative),'check histórico instalado sin flujo de excepciones optativo');
  assert.equal(successful(run('run',i5dMain),'ejemplo excepciones instalado').trim(),'42\n42');

  const i5eDir=join(workspace,'compatible-flow-guards');
  mkdirSync(i5eDir);
  for(const name of ['craftscript.json','main.csc','negativo.csc'])
    writeFileSync(join(i5eDir,name),readFileSync(join(root,'examples','guardas-avanzadas-compatible',name)));
  const i5eMain=join(i5eDir,'main.csc'),i5eNegative=join(i5eDir,'negativo.csc');
  const i5eChecked=JSON.parse(successful(run('check',i5eMain,'--types'),'guardas avanzadas instaladas'));
  assert.deepEqual(i5eChecked.diagnostics,[]);
  for(const name of ['resultado','afirmado','campo','propiedad'])
    assert.ok(i5eChecked.modules[0].symbols.some(s=>s.name===name&&i5eChecked.types[s.typeId].name==='number'));
  for(const [name,kind] of [['esTexto','is'],['afirmarNumero','asserts-is']])
    assert.equal(i5eChecked.types[i5eChecked.modules[0].symbols.find(s=>s.name===name).typeId].predicate.kind,kind);
  const i5eBad=run('check',i5eNegative,'--types');
  assert.equal(i5eBad.status,1);
  assert.deepEqual(JSON.parse(i5eBad.stdout).diagnostics.map(d=>d.code),Array(4).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
  successful(run('check',i5eNegative),'check histórico instalado sin guardas avanzadas optativas');
  assert.equal(successful(run('run',i5eMain),'ejemplo guardas avanzadas instalado').trim(),'42\n42\n42\n42');

  const i5fDir=join(workspace,'compatible-generic-types');
  mkdirSync(i5fDir);
  for(const name of ['craftscript.json','modelo.csc','main.csc','negativo.csc'])
    writeFileSync(join(i5fDir,name),readFileSync(join(root,'examples','genericos-compatible',name)));
  const i5fMain=join(i5fDir,'main.csc'),i5fNegative=join(i5fDir,'negativo.csc');
  const i5fChecked=JSON.parse(successful(run('check',i5fMain,'--types'),'genéricos explícitos instalados'));
  assert.deepEqual(i5fChecked.diagnostics,[]);
  const genericModule=i5fChecked.modules.find(m=>m.filePath===i5fChecked.entryPath);
  for(const name of ['resultado','aplicacion'])
    assert.ok(genericModule.symbols.some(s=>s.name===name&&i5fChecked.types[s.typeId].name==='number'));
  assert.ok(genericModule.symbols.some(s=>s.name==='especializada'&&i5fChecked.types[s.typeId].kind==='function'));
  const i5fBad=run('check',i5fNegative,'--types');
  assert.equal(i5fBad.status,1);
  assert.deepEqual(JSON.parse(i5fBad.stdout).diagnostics.map(d=>d.code),[
    'COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_ARGUMENT_ARITY',
    'COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
  successful(run('check',i5fNegative),'check histórico instalado sin comprobación genérica optativa');
  assert.equal(successful(run('run',i5fMain),'ejemplo genéricos explícitos instalado').trim(),'42\n42\n42\n42\n42');

  const i5gDir=join(workspace,'compatible-generic-inference');
  mkdirSync(i5gDir);
  for(const name of ['craftscript.json','modelo.csc','main.csc','negativo.csc'])
    writeFileSync(join(i5gDir,name),readFileSync(join(root,'examples','inferencia-generica-compatible',name)));
  const i5gMain=join(i5gDir,'main.csc'),i5gNegative=join(i5gDir,'negativo.csc');
  const i5gChecked=JSON.parse(successful(run('check',i5gMain,'--types'),'inferencia genérica instalada'));
  assert.deepEqual(i5gChecked.diagnostics,[]);
  const i5gModule=i5gChecked.modules.find(m=>m.filePath===i5gChecked.entryPath);
  for(const name of ['literal','limitado'])
    assert.ok(i5gModule.symbols.some(s=>s.name===name&&i5gChecked.types[s.typeId].value===42));
  for(const name of ['ampliado','elemento'])
    assert.ok(i5gModule.symbols.some(s=>s.name===name&&i5gChecked.types[s.typeId].name==='number'));
  const i5gBad=run('check',i5gNegative,'--types');
  assert.equal(i5gBad.status,1);
  assert.deepEqual(JSON.parse(i5gBad.stdout).diagnostics.map(d=>d.code),[
    'COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_TYPE_NOT_ASSIGNABLE','COMPATIBLE_CALL_ARITY']);
  successful(run('check',i5gNegative),'check histórico instalado sin inferencia genérica optativa');
  assert.equal(successful(run('run',i5gMain),'ejemplo inferencia genérica instalado').trim(),'42\n42\n42\n42\n42');

  const i5hDir=join(workspace,'compatible-overload-selection');
  mkdirSync(i5hDir);
  for(const name of ['craftscript.json','modelo.csc','main.csc','negativo.csc'])
    writeFileSync(join(i5hDir,name),readFileSync(join(root,'examples','sobrecargas-compatible',name)));
  const i5hMain=join(i5hDir,'main.csc'),i5hNegative=join(i5hDir,'negativo.csc');
  const i5hChecked=JSON.parse(successful(run('check',i5hMain,'--types'),'selección de sobrecargas instalada'));
  assert.deepEqual(i5hChecked.diagnostics,[]);
  const i5hModule=i5hChecked.modules.find(m=>m.filePath===i5hChecked.entryPath);
  for(const name of ['numero','especifico','metodo'])
    assert.ok(i5hModule.symbols.some(s=>s.name===name&&i5hChecked.types[s.typeId].name==='number'));
  assert.ok(i5hModule.symbols.some(s=>s.name==='texto'&&i5hChecked.types[s.typeId].name==='string'));
  const i5hBad=run('check',i5hNegative,'--types');
  assert.equal(i5hBad.status,1);
  assert.deepEqual(JSON.parse(i5hBad.stdout).diagnostics.map(d=>d.code),[
    ...Array(4).fill('COMPATIBLE_NO_MATCHING_OVERLOAD'),'COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
  successful(run('check',i5hNegative),'check histórico instalado sin selección de sobrecargas optativa');
  assert.equal(successful(run('run',i5hMain),'ejemplo sobrecargas instalado').trim(),'42\n42\n42\n42\n42');

  const i5iDir=join(workspace,'compatible-contextual-types');
  mkdirSync(i5iDir);
  for(const name of ['craftscript.json','modelo.csc','main.csc','negativo.csc'])
    writeFileSync(join(i5iDir,name),readFileSync(join(root,'examples','contexto-compatible',name)));
  const i5iMain=join(i5iDir,'main.csc'),i5iNegative=join(i5iDir,'negativo.csc');
  const i5iChecked=JSON.parse(successful(run('check',i5iMain,'--types'),'inferencia contextual instalada'));
  assert.deepEqual(i5iChecked.diagnostics,[]);
  const i5iModule=i5iChecked.modules.find(m=>m.filePath===i5iChecked.entryPath);
  for(const name of ['desdeVariable','desdeLlamada','desdeConstructor','desdeObjeto','desdeContrato','desdeTupla','directo'])
    assert.ok(i5iModule.symbols.some(s=>s.name===name&&i5iChecked.types[s.typeId].name==='number'));
  const i5iBad=run('check',i5iNegative,'--types');
  assert.equal(i5iBad.status,1);
  assert.deepEqual(JSON.parse(i5iBad.stdout).diagnostics.map(d=>d.code),Array(4).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
  successful(run('check',i5iNegative),'check histórico instalado sin inferencia contextual optativa');
  assert.equal(successful(run('run',i5iMain),'ejemplo inferencia contextual instalado').trim(),'42\n42\n42\n42\n42\n42');

  const i5jDir=join(workspace,'compatible-type-operators');
  mkdirSync(i5jDir);
  for(const name of ['craftscript.json','modelo.csc','main.csc','negativo.csc'])
    writeFileSync(join(i5jDir,name),readFileSync(join(root,'examples','operadores-tipos-compatible',name)));
  const i5jMain=join(i5jDir,'main.csc'),i5jNegative=join(i5jDir,'negativo.csc');
  const i5jChecked=JSON.parse(successful(run('check',i5jMain,'--types'),'operadores de tipos instalados'));
  assert.deepEqual(i5jChecked.diagnostics,[]);
  const i5jModule=i5jChecked.modules.find(m=>m.filePath===i5jChecked.entryPath);
  for(const name of ['resultado','posicion','detalle','primero'])
    assert.ok(i5jModule.symbols.some(s=>s.name===name&&i5jChecked.types[s.typeId].name==='number'));
  assert.ok(i5jModule.symbols.some(s=>s.name==='ValorConfig'&&s.space==='type'&&i5jChecked.types[s.typeId].value===42));
  const i5jBad=run('check',i5jNegative,'--types');
  assert.equal(i5jBad.status,1);
  assert.deepEqual(JSON.parse(i5jBad.stdout).diagnostics.map(d=>d.code),[
    ...Array(3).fill('COMPATIBLE_INVALID_TYPE_INDEX'),...Array(2).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE')]);
  successful(run('check',i5jNegative),'check histórico instalado sin operadores de tipos optativos');
  assert.equal(successful(run('run',i5jMain),'ejemplo operadores de tipos instalado').trim(),'42\n42\n42\n42\n42');

  const i5kDir=join(workspace,'compatible-dependent-operators');
  mkdirSync(i5kDir);
  for(const name of ['craftscript.json','modelo.csc','main.csc','negativo.csc'])
    writeFileSync(join(i5kDir,name),readFileSync(join(root,'examples','operadores-genericos-compatible',name)));
  const i5kMain=join(i5kDir,'main.csc'),i5kNegative=join(i5kDir,'negativo.csc');
  const i5kChecked=JSON.parse(successful(run('check',i5kMain,'--types'),'operadores dependientes instalados'));
  assert.deepEqual(i5kChecked.diagnostics,[]);
  const i5kModule=i5kChecked.modules.find(m=>m.filePath===i5kChecked.entryPath);
  assert.ok(i5kModule.symbols.some(s=>s.name==='inferido'&&i5kChecked.types[s.typeId].name==='number'));
  for(const name of ['literal','explicito','directo','valor','restringido'])
    assert.ok(i5kModule.symbols.some(s=>s.name===name&&i5kChecked.types[s.typeId].value===42));
  assert.ok(i5kChecked.types.some(t=>t.kind==='keyof'));
  assert.ok(i5kChecked.types.some(t=>t.kind==='indexed-access'));
  const i5kBad=run('check',i5kNegative,'--types');
  assert.equal(i5kBad.status,1);
  assert.deepEqual(JSON.parse(i5kBad.stdout).diagnostics.map(d=>d.code),Array(5).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
  successful(run('check',i5kNegative),'check histórico instalado sin operadores dependientes optativos');
  assert.equal(successful(run('run',i5kMain),'ejemplo operadores dependientes instalado').trim(),'42\n42\n42\n42\n42\n42');

  const i5lDir=join(workspace,'compatible-mapped-types');
  mkdirSync(i5lDir);
  for(const name of ['craftscript.json','modelo.csc','main.csc','negativo.csc'])
    writeFileSync(join(i5lDir,name),readFileSync(join(root,'examples','tipos-mapeados-compatible',name)));
  const i5lMain=join(i5lDir,'main.csc'),i5lNegative=join(i5lDir,'negativo.csc');
  const i5lChecked=JSON.parse(successful(run('check',i5lMain,'--types'),'tipos mapeados instalados'));
  assert.deepEqual(i5lChecked.diagnostics,[]);
  assert.ok(i5lChecked.types.some(t=>t.kind==='mapped'));
  const i5lModule=i5lChecked.modules.find(m=>m.filePath===i5lChecked.entryPath);
  const i5lProps=name=>i5lChecked.types[i5lModule.symbols.find(s=>s.name===name&&s.space==='type').typeId].properties;
  assert.deepEqual(i5lProps('Vista').map(p=>[p.name,p.readonly,p.optional]),[['id',true,false]]);
  assert.ok(i5lProps('Opcional').every(p=>p.optional));
  assert.ok(i5lProps('Obligatorio').every(p=>!p.optional));
  assert.ok(i5lProps('Lectura').every(p=>p.readonly));
  const i5lBad=run('check',i5lNegative,'--types');
  assert.equal(i5lBad.status,1);
  assert.deepEqual(JSON.parse(i5lBad.stdout).diagnostics.map(d=>d.code),Array(4).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
  successful(run('check',i5lNegative),'check histórico instalado sin mapas optativos');
  assert.equal(successful(run('run',i5lMain),'ejemplo tipos mapeados instalado').trim(),'42\nCraft\n42');

  const i5mDir=join(workspace,'compatible-key-remapping');
  mkdirSync(i5mDir);
  for(const name of ['craftscript.json','modelo.csc','main.csc','negativo.csc'])
    writeFileSync(join(i5mDir,name),readFileSync(join(root,'examples','remapeo-claves-compatible',name)));
  const i5mMain=join(i5mDir,'main.csc'),i5mNegative=join(i5mDir,'negativo.csc');
  const i5mChecked=JSON.parse(successful(run('check',i5mMain,'--types'),'remapeo de claves instalado'));
  assert.deepEqual(i5mChecked.diagnostics,[]);
  assert.ok(i5mChecked.types.some(t=>t.kind==='mapped'&&t.nameTypeId!==undefined));
  assert.ok(i5mChecked.types.some(t=>t.kind==='template-literal'));
  assert.ok(i5mChecked.types.some(t=>t.kind==='key-conditional'));
  const i5mModule=i5mChecked.modules.find(m=>m.filePath===i5mChecked.entryPath);
  const i5mType=name=>i5mChecked.types[i5mModule.symbols.find(s=>s.name===name&&s.space==='type').typeId];
  assert.deepEqual(i5mType('Datos').properties.map(p=>[p.name,p.readonly,p.optional]),[['dato_etiqueta',false,true],['dato_id',true,false]]);
  const i5mUnion=i5mChecked.types[i5mType('Alternativas').properties[0].typeId];
  assert.equal(i5mUnion.kind,'union');
  assert.deepEqual(i5mUnion.members.map(id=>i5mChecked.types[id].value).sort(),['a','b']);
  const i5mBad=run('check',i5mNegative,'--types');
  assert.equal(i5mBad.status,1);
  assert.deepEqual(JSON.parse(i5mBad.stdout).diagnostics.map(d=>d.code),[...Array(3).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'),'COMPATIBLE_INVALID_TYPE_INDEX']);
  successful(run('check',i5mNegative),'check histórico instalado sin remapeo optativo');
  assert.equal(successful(run('run',i5mMain),'ejemplo remapeo instalado').trim(),'42\nCraft\nb');

  const i5nDir=join(workspace,'compatible-conditional-inference');
  mkdirSync(i5nDir);
  for(const name of ['craftscript.json','modelo.csc','main.csc','negativo.csc'])
    writeFileSync(join(i5nDir,name),readFileSync(join(root,'examples','condicionales-infer-compatible',name)));
  const i5nMain=join(i5nDir,'main.csc'),i5nNegative=join(i5nDir,'negativo.csc');
  const i5nChecked=JSON.parse(successful(run('check',i5nMain,'--types'),'condicionales e infer instalados'));
  assert.deepEqual(i5nChecked.diagnostics,[]);
  assert.ok(i5nChecked.types.some(t=>t.kind==='key-conditional'&&t.inferBindings?.length));
  assert.ok(i5nChecked.types.some(t=>t.kind==='string-intrinsic'));
  const i5nModule=i5nChecked.modules.find(m=>m.filePath===i5nChecked.entryPath);
  const i5nType=name=>i5nChecked.types[i5nModule.symbols.find(s=>s.name===name&&s.space==='type').typeId];
  assert.equal(i5nType('Numero').value,42);
  assert.equal(i5nType('Texto').value,'Craft');
  assert.equal(i5nType('Identificador').value,42);
  assert.deepEqual(i5nType('Vista').properties.map(p=>[p.name,p.readonly,p.optional]),[['getId',true,false],['getNombre',false,true]]);
  const i5nBad=run('check',i5nNegative,'--types');
  assert.equal(i5nBad.status,1);
  assert.deepEqual(JSON.parse(i5nBad.stdout).diagnostics.map(d=>d.code),Array(4).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
  successful(run('check',i5nNegative),'check histórico instalado sin infer optativo');
  assert.equal(successful(run('run',i5nMain),'ejemplo condicionales instalado').trim(),'42\nCraft\n42');

  const i5oDir=join(workspace,'compatible-recursive-classes');
  mkdirSync(i5oDir);
  for(const name of ['craftscript.json','modelo.csc','main.csc','negativo.csc'])
    writeFileSync(join(i5oDir,name),readFileSync(join(root,'examples','recursivos-clases-compatible',name)));
  const i5oMain=join(i5oDir,'main.csc'),i5oNegative=join(i5oDir,'negativo.csc');
  const i5oChecked=JSON.parse(successful(run('check',i5oMain,'--types'),'recursión y clases instaladas'));
  assert.deepEqual(i5oChecked.diagnostics,[]);
  assert.ok(i5oChecked.types.some(t=>t.kind==='recursive'));
  const i5oModule=i5oChecked.modules.find(m=>m.filePath===i5oChecked.entryPath);
  const i5oType=(name,space='value')=>i5oChecked.types[i5oModule.symbols.find(s=>s.name===name&&s.space===space).typeId];
  assert.equal(i5oType('Numero','type').value,42);
  assert.equal(i5oType('caja').kind,'class-instance');
  assert.equal(i5oChecked.types[i5oType('caja').typeArgumentIds[0]].name,'number');
  assert.equal(i5oType('resultado').name,'number');
  const i5oBad=run('check',i5oNegative,'--types');
  assert.equal(i5oBad.status,1);
  assert.deepEqual(JSON.parse(i5oBad.stdout).diagnostics.map(d=>d.code),Array(3).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
  successful(run('check',i5oNegative),'check histórico instalado sin recursión optativa');
  assert.equal(successful(run('run',i5oMain),'ejemplo recursión instalado').trim(),'42\nCraft\n42');

  const i5pDir=join(workspace,'compatible-targets');
  mkdirSync(i5pDir);
  for(const name of ['craftscript.json','modelo.csc','main.csc','negativo.csc','target-incompatible.csc'])
    writeFileSync(join(i5pDir,name),readFileSync(join(root,'examples','targets-compatible',name)));
  const i5pMain=join(i5pDir,'main.csc'),i5pNegative=join(i5pDir,'negativo.csc'),i5pBlocked=join(i5pDir,'target-incompatible.csc');
  const i5pChecked=JSON.parse(successful(run('check',i5pMain,'--types'),'expresiones primitivas instaladas'));
  assert.deepEqual(i5pChecked.diagnostics,[]);
  const i5pModule=i5pChecked.modules.find(m=>m.filePath===i5pChecked.entryPath);
  const i5pType=name=>i5pChecked.types[i5pModule.symbols.find(s=>s.name===name&&s.space==='value').typeId];
  assert.equal(i5pType('numero').name,'number');
  assert.equal(i5pType('literal').value,42);
  const i5pBad=run('check',i5pNegative,'--types');
  assert.equal(i5pBad.status,1);
  assert.deepEqual(JSON.parse(i5pBad.stdout).diagnostics.map(d=>d.code),Array(3).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'));
  const i5pTargetBad=run('check',i5pBlocked,'--diagnostics-json');
  assert.equal(i5pTargetBad.status,1);
  assert.equal(JSON.parse(i5pTargetBad.stdout)[0].code,'CODEGEN_ERROR');
  const i5pDist=join(i5pDir,'dist');
  successful(run('build',i5pMain,'-o',i5pDist),'target ES2020 instalado');
  const i5pJs=readFileSync(join(i5pDist,'modelo.mjs'),'utf8');
  assert.match(i5pJs,/valor \|\| \(valor = 42\)/);
  assert.doesNotMatch(i5pJs,/\|\|=|4_2/);
  assert.equal(successful(run('run',i5pMain),'ejemplo targets instalado').trim(),'42\n42\n42');

  const i5qDir=join(workspace,'compatible-i5-audit');
  mkdirSync(i5qDir);
  for(const name of ['craftscript.json','modelo.csc','contrato.csc','main.csc','negativo.csc'])
    writeFileSync(join(i5qDir,name),readFileSync(join(root,'examples','auditoria-i5-compatible',name)));
  const i5qMain=join(i5qDir,'main.csc'),i5qNegative=join(i5qDir,'negativo.csc');
  const i5qChecked=JSON.parse(successful(run('check',i5qMain,'--types'),'auditoría integrada I.5 instalada'));
  assert.deepEqual(i5qChecked.diagnostics,[]);
  assert.equal(i5qChecked.modules.length,3);
  assert.ok(i5qChecked.types.some(t=>t.kind==='recursive-ref'));
  assert.ok(i5qChecked.types.some(t=>t.kind==='mapped'));
  assert.ok(i5qChecked.types.some(t=>t.kind==='key-conditional'));
  const i5qModule=i5qChecked.modules.find(m=>m.filePath===i5qChecked.entryPath);
  const i5qType=(name,space='value')=>i5qChecked.types[i5qModule.symbols.find(s=>s.name===name&&s.space===space).typeId];
  assert.equal(i5qType('Literal','type').value,42);
  assert.equal(i5qType('caja').kind,'class-instance');
  for(const name of ['inferido','elegido','resultado','total'])assert.equal(i5qType(name).name,'number');
  const i5qBad=run('check',i5qNegative,'--types');
  assert.equal(i5qBad.status,1);
  assert.deepEqual(JSON.parse(i5qBad.stdout).diagnostics.map(d=>d.code),[
    ...Array(4).fill('COMPATIBLE_TYPE_NOT_ASSIGNABLE'),'COMPATIBLE_NO_MATCHING_OVERLOAD','COMPATIBLE_TYPE_NOT_ASSIGNABLE',
  ]);
  successful(run('check',i5qNegative),'checker optativo I.5 instalado no bloquea emisión');
  assert.equal(successful(run('run',i5qMain),'ejemplo integrado I.5 instalado').trim(),'42\n42\n42');

  // I.6.B: el checker consume .d.mts, pero el run conserva Node ESM.
  const i6bDir=join(workspace,'compatible-i6b'),i6bPackage=join(i6bDir,'node_modules','contracts');
  mkdirSync(i6bPackage,{recursive:true});
  writeFileSync(join(i6bDir,'craftscript.json'),'{"profile":"compatible"}');
  writeFileSync(join(i6bPackage,'package.json'),'{"type":"module","exports":{"types":"./index.d.mts","import":"./index.mjs"}}');
  writeFileSync(join(i6bPackage,'index.d.mts'),'export function twice(n:number):number;');
  writeFileSync(join(i6bPackage,'index.mjs'),'export const twice=n=>n*2;');
  const i6bMain=join(i6bDir,'main.csc'),i6bBad=join(i6bDir,'bad.csc');
  writeFileSync(i6bMain,'import {twice} from "contracts"; const n:number=twice(21); console.log(n);');
  writeFileSync(i6bBad,'import {twice} from "contracts"; const n:string=twice(21);');
  const i6bChecked=JSON.parse(successful(run('check',i6bMain,'--types','--external-declarations'),'declaraciones instaladas'));
  assert.equal(i6bChecked.modules.length,2);
  assert.deepEqual(i6bChecked.diagnostics,[]);
  const i6bNegative=run('check',i6bBad,'--types','--external-declarations');
  assert.equal(i6bNegative.status,1);
  assert.deepEqual(JSON.parse(i6bNegative.stdout).diagnostics.map(d=>d.code),['COMPATIBLE_TYPE_NOT_ASSIGNABLE']);
  successful(run('check',i6bBad,'--types'),'sin opt-in los tipos externos siguen diferidos');
  assert.equal(successful(run('run',i6bMain),'runtime externo I.6.B').trim(),'42');

  // I.6.C: bibliotecas integradas y declaraciones ambientales sin emisión.
  const globals=join(i6bDir,'globals.d.ts'), i6cMain=join(i6bDir,'globals.csc'),i6cBad=join(i6bDir,'globals-bad.csc');
  writeFileSync(globals,'declare const label:string;');
  writeFileSync(i6cMain,'const n:number=Math.floor(42.8); console.log(n);');
  writeFileSync(i6cBad,'const bad:number=label; parseInt(1);');
  const i6cChecked=JSON.parse(successful(run('check',i6cMain,'--types','--lib','es-core','--lib-declaration',globals),'bibliotecas instaladas'));
  assert.equal(i6cChecked.modules.length,3);
  assert.deepEqual(i6cChecked.diagnostics,[]);
  const i6cNegative=run('check',i6cBad,'--types','--lib','es-core','--lib-declaration',globals);
  assert.equal(i6cNegative.status,1);
  assert.equal(JSON.parse(i6cNegative.stdout).diagnostics.length,2);
  assert.equal(successful(run('run',i6cMain),'runtime I.6.C').trim(),'42');

  // I.6.D: producir un paquete ESM y consumir su contrato con el checker instalado.
  const i6dDir=join(workspace,'compatible-i6d'),i6dPackage=join(i6dDir,'node_modules','generated');
  mkdirSync(i6dPackage,{recursive:true});
  writeFileSync(join(i6dDir,'craftscript.json'),'{"profile":"compatible"}');
  const i6dSource=join(i6dDir,'main.csc'),i6dConsumer=join(i6dDir,'consumer.csc');
  writeFileSync(i6dSource,'export function double(n:number):number{return n*2;}');
  writeFileSync(join(i6dPackage,'package.json'),'{"type":"module","exports":{"types":"./main.d.mts","import":"./main.mjs"}}');
  successful(run('build',i6dSource,'--declaration','-o',i6dPackage),'emisión declarativa instalada');
  assert.match(readFileSync(join(i6dPackage,'main.d.mts'),'utf8'),/double\(n: number\): number;/);
  writeFileSync(i6dConsumer,'import {double} from "generated"; const n:number=double(21); console.log(n);');
  assert.deepEqual(JSON.parse(successful(run('check',i6dConsumer,'--types','--external-declarations'),'consumo declarativo instalado')).diagnostics,[]);
  assert.equal(successful(run('run',i6dConsumer),'runtime de paquete generado').trim(),'42');

  // I.6.E: contratos Node y DOM sin instalación de @types ni lectura de JS.
  const i6eDir=join(workspace,'compatible-i6e'),i6eMain=join(i6eDir,'main.csc'),i6eBad=join(i6eDir,'bad.csc');
  mkdirSync(i6eDir,{recursive:true});
  writeFileSync(join(i6eDir,'craftscript.json'),'{"profile":"compatible"}');
  writeFileSync(join(i6eDir,'package.json'),'{"type":"module","imports":{"#data":{"browser":"./browser.mjs","default":"./normal.mjs"}}}');
  writeFileSync(join(i6eDir,'browser.d.mts'),'export const answer:42;');
  writeFileSync(join(i6eDir,'normal.d.mts'),'export const answer:string;');
  writeFileSync(i6eMain,'import {join} from "node:path"; import {answer} from "#data"; const n:42=answer; const s:string=join("a","b"); console.log(s);');
  writeFileSync(i6eBad,'import {join} from "node:path"; const bad:number=join("a"); document.createElement(1);');
  const i6eChecked=JSON.parse(successful(run('check',i6eMain,'--types','--lib','node','--external-declarations','--condition','browser'),'bibliotecas y alias instalados'));
  assert.deepEqual(i6eChecked.diagnostics,[]);
  const i6eNegative=run('check',i6eBad,'--types','--lib','node','--lib','dom');
  assert.equal(i6eNegative.status,1);
  assert.equal(JSON.parse(i6eNegative.stdout).diagnostics.length,2);

  return { i5qMain, i5qNegative, i5pMain, i5pBlocked, binderMain, legacyMain, namespaceMain, main, bad, badDefault, badCallback, badNullish, badAssign, badFlow, badConditional, blocked, blockedDiagnostic, lspMain, lspDependency, typesMain, structuralMain, callbackMain, interfaceMain, genericMain, advancedMain, assertionMain, typeModuleMain, declarationsMain, overloadMain, enumMain };
}

function smokeVsix(extensionRoot, workspace, fixture) {
  const executable = process.env.CRAFTSCRIPT_LSP_NODE || process.execPath;
  const runtime = successful(node(['--version'], workspace, {}, executable), 'runtime del servidor').trim();
  const lsp = join(extensionRoot, 'build', 'lsp.js');
  const formatter = join(extensionRoot, 'build', 'formatter', 'formatter.js');
  const goodUri = pathToFileURL(fixture.main).href;
  const i5qUri=pathToFileURL(fixture.i5qMain).href;
  const i5qNegativeUri=pathToFileURL(fixture.i5qNegative).href;
  const i5pUri=pathToFileURL(fixture.i5pMain).href;
  const i5pBlockedUri=pathToFileURL(fixture.i5pBlocked).href;
  const blockedUri = pathToFileURL(fixture.blocked).href;
  const compatibleUri = pathToFileURL(fixture.lspMain).href;
  const dependencyUri = pathToFileURL(fixture.lspDependency).href;
  const typesUri = pathToFileURL(fixture.typesMain).href;
  const structuralUri = pathToFileURL(fixture.structuralMain).href;
  const callbackUri = pathToFileURL(fixture.callbackMain).href;
  const interfaceUri = pathToFileURL(fixture.interfaceMain).href;
  const genericUri = pathToFileURL(fixture.genericMain).href;
  const advancedUri = pathToFileURL(fixture.advancedMain).href;
  const assertionUri = pathToFileURL(fixture.assertionMain).href;
  const typeModuleUri = pathToFileURL(fixture.typeModuleMain).href;
  const declarationsUri = pathToFileURL(fixture.declarationsMain).href;
  const overloadUri = pathToFileURL(fixture.overloadMain).href;
  const binderUri = pathToFileURL(fixture.binderMain).href;
  const legacyUri = pathToFileURL(fixture.legacyMain).href;
  const namespaceUri = pathToFileURL(fixture.namespaceMain).href;
  const enumUri = pathToFileURL(fixture.enumMain).href;
  const badUri = pathToFileURL(fixture.bad).href;
  const badDefaultUri = pathToFileURL(fixture.badDefault).href;
  const badCallbackUri = pathToFileURL(fixture.badCallback).href;
  const badNullishUri = pathToFileURL(fixture.badNullish).href;
  const badAssignUri = pathToFileURL(fixture.badAssign).href;
  const badFlowUri = pathToFileURL(fixture.badFlow).href;
  const badConditionalUri = pathToFileURL(fixture.badConditional).href;
  const goodText = readFileSync(fixture.main, 'utf8');
  const lines = goodText.split('\n');
  const mapLine = lines.findIndex(line => line.includes('let mapped'));
  assert.ok(mapLine >= 0);
  const mapCharacter = lines[mapLine].indexOf('.map') + 1;
  const resolvedLine = lines.findIndex(line => line.includes('let resolved'));
  assert.ok(resolvedLine >= 0);
  const resolvedCharacter = lines[resolvedLine].indexOf('resolved');
  const retainedLine = lines.findIndex(line => line.includes('let retained'));
  assert.ok(retainedLine >= 0);
  const assignedCharacter = lines[retainedLine].indexOf('assigned');
  const alternateLine = lines.findIndex(line => line.includes('let alternate'));
  assert.ok(alternateLine >= 0);
  const alternateCharacter = lines[alternateLine].indexOf('alternate');
  const ternaryLine = lines.findIndex(line => line.includes('let ternary'));
  assert.ok(ternaryLine >= 0);
  const ternaryCharacter = lines[ternaryLine].indexOf('ternary');
  const open = (uri, text) => ({ jsonrpc: '2.0', method: 'textDocument/didOpen',
    params: { textDocument: { uri, languageId: 'craftscript', version: 1, text } } });
  // Un archivo deliberadamente roto en el workspace no se debe cargar.
  mkdirSync(join(workspace, 'build'));
  writeFileSync(join(workspace, 'build', 'lsp.js'), 'throw new Error("servidor del workspace");');
  const responses = decodeFrames(successful(node([lsp], workspace, {
    input: frames([
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      open(goodUri, goodText),
      open(i5qUri,readFileSync(fixture.i5qMain,'utf8')),
      open(i5qNegativeUri,readFileSync(fixture.i5qNegative,'utf8')),
      open(i5pUri,readFileSync(fixture.i5pMain,'utf8')),
      open(i5pBlockedUri,readFileSync(fixture.i5pBlocked,'utf8')),
      open(blockedUri, readFileSync(fixture.blocked, 'utf8')),
      open(compatibleUri, readFileSync(fixture.lspMain, 'utf8')),
      open(typesUri, readFileSync(fixture.typesMain, 'utf8')),
      open(structuralUri, readFileSync(fixture.structuralMain, 'utf8')),
      open(callbackUri, readFileSync(fixture.callbackMain, 'utf8')),
      open(interfaceUri, readFileSync(fixture.interfaceMain, 'utf8')),
      open(genericUri, readFileSync(fixture.genericMain, 'utf8')),
      open(advancedUri, readFileSync(fixture.advancedMain, 'utf8')),
      open(assertionUri, readFileSync(fixture.assertionMain, 'utf8')),
      open(typeModuleUri, readFileSync(fixture.typeModuleMain, 'utf8')),
      open(declarationsUri, readFileSync(fixture.declarationsMain, 'utf8')),
      open(overloadUri, readFileSync(fixture.overloadMain, 'utf8')),
      open(enumUri, readFileSync(fixture.enumMain, 'utf8')),
      open(namespaceUri,readFileSync(fixture.namespaceMain,'utf8')),
      open(legacyUri,readFileSync(fixture.legacyMain,'utf8')),
      open(binderUri,readFileSync(fixture.binderMain,'utf8')),
      open(dependencyUri, 'export const other=1;'),
      { jsonrpc: '2.0', method: 'textDocument/didChange', params: {
        textDocument: { uri: dependencyUri }, contentChanges: [{ text: 'export const factor=2;' }],
      } },
      { jsonrpc: '2.0', method: 'textDocument/didClose', params: { textDocument: { uri: dependencyUri } } },
      { jsonrpc: '2.0', id: 11, method: 'textDocument/prepareRename', params: {
        textDocument: { uri: blockedUri }, position: { line: 0, character: 0 },
      } },
      { jsonrpc: '2.0', id: 9, method: 'textDocument/completion', params: {
        textDocument: { uri: blockedUri }, position: { line: 0, character: 0 },
      } },
      { jsonrpc: '2.0', id: 10, method: 'textDocument/formatting', params: {
        textDocument: { uri: blockedUri }, text: 'let x=1;',
      } },
      open(badUri, readFileSync(fixture.bad, 'utf8')),
      open(badDefaultUri, readFileSync(fixture.badDefault, 'utf8')),
      open(badCallbackUri, readFileSync(fixture.badCallback, 'utf8')),
      open(badNullishUri, readFileSync(fixture.badNullish, 'utf8')),
      open(badAssignUri, readFileSync(fixture.badAssign, 'utf8')),
      open(badFlowUri, readFileSync(fixture.badFlow, 'utf8')),
      open(badConditionalUri, readFileSync(fixture.badConditional, 'utf8')),
      { jsonrpc: '2.0', id: 8, method: 'textDocument/hover', params: {
        textDocument: { uri: goodUri }, position: { line: ternaryLine, character: ternaryCharacter },
      } },
      { jsonrpc: '2.0', id: 7, method: 'textDocument/hover', params: {
        textDocument: { uri: goodUri }, position: { line: alternateLine, character: alternateCharacter },
      } },
      { jsonrpc: '2.0', id: 6, method: 'textDocument/hover', params: {
        textDocument: { uri: goodUri }, position: { line: retainedLine, character: assignedCharacter },
      } },
      { jsonrpc: '2.0', id: 5, method: 'textDocument/hover', params: {
        textDocument: { uri: goodUri }, position: { line: resolvedLine, character: resolvedCharacter },
      } },
      { jsonrpc: '2.0', id: 4, method: 'textDocument/hover', params: {
        textDocument: { uri: goodUri }, position: { line: mapLine, character: mapCharacter },
      } },
      open(pathToFileURL(join(workspace, 'editing.csc')).href,
        'struct A { n?:number; } let a:A|null=null;\nprint(a?.);'),
      { jsonrpc: '2.0', id: 2, method: 'textDocument/completion', params: {
        textDocument: { uri: pathToFileURL(join(workspace, 'editing.csc')).href },
        position: { line: 1, character: 9 },
      } },
      open(pathToFileURL(join(workspace, 'editing-chain.csc')).href,
        'struct A { n?:number; fn read(v?:number):number|null{return v;} } fn find(v?:number):A|null{return null;}\nprint(find()?.);'),
      { jsonrpc: '2.0', id: 3, method: 'textDocument/completion', params: {
        textDocument: { uri: pathToFileURL(join(workspace, 'editing-chain.csc')).href },
        position: { line: 1, character: 'print(find()?.'.length },
      } },
    ]),
  }, executable), 'LSP extraído del VSIX'));
  assert.ok(responses.find(r => r.id === 1)?.result?.capabilities?.renameProvider);
  const diagnostics = uri => responses.find(r => r.method === 'textDocument/publishDiagnostics' && r.params.uri === uri)?.params.diagnostics;
  assert.deepEqual(diagnostics(goodUri), []);
  assert.deepEqual(diagnostics(i5qUri),[]);
  assert.deepEqual(diagnostics(i5qNegativeUri),[],'el VSIX conserva checker optativo');
  assert.deepEqual(diagnostics(i5pUri),[]);
  assert.equal(diagnostics(i5pBlockedUri)?.[0]?.code,'CODEGEN_ERROR');
  assert.deepEqual(diagnostics(blockedUri), []);
  assert.deepEqual(diagnostics(typesUri), []);
  assert.deepEqual(diagnostics(structuralUri), []);
  assert.deepEqual(diagnostics(callbackUri), []);
  assert.deepEqual(diagnostics(interfaceUri), []);
  assert.deepEqual(diagnostics(genericUri), []);
  assert.deepEqual(diagnostics(advancedUri), []);
  assert.deepEqual(diagnostics(assertionUri), []);
  assert.deepEqual(diagnostics(typeModuleUri), []);
  assert.deepEqual(diagnostics(declarationsUri), []);
  assert.deepEqual(diagnostics(overloadUri), []);
  assert.deepEqual(diagnostics(enumUri), []);
  assert.deepEqual(diagnostics(namespaceUri), []);
  assert.deepEqual(diagnostics(legacyUri), []);
  assert.deepEqual(diagnostics(binderUri), []);
  assert.deepEqual(responses.find(r => r.id === 11)?.error?.data, fixture.blockedDiagnostic);
  const compatibleHistory = responses.filter(r =>
    r.method === 'textDocument/publishDiagnostics' && r.params.uri === compatibleUri).map(r => r.params.diagnostics);
  assert.equal(compatibleHistory.length, 4);
  assert.deepEqual(compatibleHistory[0], []);
  assert.equal(compatibleHistory[1][0].code, 'MODULE_LINK_ERROR');
  assert.equal(compatibleHistory[1][0].data.filePath, join(dirname(fixture.lspMain), 'calculos.csc'));
  assert.equal(compatibleHistory[1][0].relatedInformation[0].location.uri,
    pathToFileURL(join(dirname(fixture.lspMain), 'calculos.csc')).href);
  assert.deepEqual(compatibleHistory.slice(2), [[], []]);
  assert.equal(diagnostics(dependencyUri), undefined);
  assert.deepEqual(responses.find(r => r.id === 9)?.result, []);
  assert.deepEqual(responses.find(r => r.id === 10)?.result, []);
  assert.equal(responses.find(r => r.id === 2)?.result?.find(item => item.label === 'n')?.detail, 'number | null (opcional)');
  assert.equal(responses.find(r => r.id === 3)?.result?.find(item => item.label === 'read')?.detail, '(number?) => number | null');
  assert.match(diagnostics(badUri)?.[0]?.message ?? '', /campo obligatorio 'n'/);
  assert.match(diagnostics(badDefaultUri)?.[0]?.message ?? '', /incompatible/);
  assert.match(diagnostics(badCallbackUri)?.[0]?.message ?? '', /incompatible/);
  assert.match(diagnostics(badNullishUri)?.[0]?.message ?? '', /asignar/);
  assert.match(diagnostics(badAssignUri)?.[0]?.message ?? '', /constante/);
  assert.match(diagnostics(badFlowUri)?.[0]?.message ?? '', /null/);
  assert.match(diagnostics(badConditionalUri)?.[0]?.message ?? '', /boolean/);
  assert.match(responses.find(r => r.id === 8)?.result?.contents?.value ?? '', /ternary: number\[\]/);
  assert.match(responses.find(r => r.id === 7)?.result?.contents?.value ?? '', /alternate: number\[\]/);
  assert.match(responses.find(r => r.id === 6)?.result?.contents?.value ?? '', /assigned: number/);
  assert.match(responses.find(r => r.id === 5)?.result?.contents?.value ?? '', /resolved: number/);
  assert.match(responses.find(r => r.id === 4)?.result?.contents?.value ?? '',
    /\(method\) map: \(\(number\) => number\) => number\[\]/);
  const formatted = successful(node(['--input-type=module', '-e',
    `import {formatCraftScript} from ${JSON.stringify(pathToFileURL(formatter).href)}; process.stdout.write(formatCraftScript('let x=null??1;x??=2;let y=true?x:0;'));`], workspace, {}, executable),
    'formateador extraído del VSIX');
  assert.equal(formatted, 'let x = null ?? 1; x ??= 2; let y = true ? x : 0;\n');
  const api = join(extensionRoot, 'build', 'index.js');
  const blockedFormat = node(['--input-type=module', '-e',
    `import {createProjectCompiler,toCompilerDiagnostic} from ${JSON.stringify(pathToFileURL(api).href)};
     try { createProjectCompiler(${JSON.stringify(fixture.blocked)}).formatSource('let x=1;', ${JSON.stringify(fixture.blocked)}); }
     catch (e) { process.stdout.write(toCompilerDiagnostic(e).code); }`], workspace, {}, executable);
  assert.equal(successful(blockedFormat, 'formateador con config del VSIX'), 'PROFILE_NOT_IMPLEMENTED');
  console.log(`Servidor y formateador del VSIX comprobados con Node ${runtime}.`);
}

export async function verifyArtifactPair(paths, { compareBuild = false } = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'craftscript-package-'));
  try {
    const install = join(temp, 'prefijo aislado');
    const workspace = join(temp, 'proyecto externo');
    mkdirSync(install); mkdirSync(workspace);
    writeFileSync(join(install, 'package.json'), '{"name":"craftscript-check","version":"0.0.0","private":true}');
    successful(npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
      '--no-package-lock', '--omit=dev', resolve(paths.cli)], { cwd: install }), 'instalación offline del tarball');
    const cliRoot = join(install, 'node_modules', manifest.name);
    const cliFiles = filesIn(cliRoot);
    const installedManifest = JSON.parse(cliFiles.get('package.json').toString('utf8'));
    assert.equal(installedManifest.version, manifest.version);
    assert.equal(installedManifest.name, manifest.name);
    assert.equal(installedManifest.bin.craftc, manifest.bin.craftc);
    assert.equal(Object.keys(installedManifest.dependencies ?? {}).length, 0);
    assert.equal(Object.keys(installedManifest.optionalDependencies ?? {}).length, 0);
    assert.equal(Object.keys(installedManifest.peerDependencies ?? {}).length, 0);
    assert.deepEqual(installedManifest.exports, manifest.exports);
    assert.equal(installedManifest.types, './build/index.d.ts');
    const compiled = [...cliFiles.keys()].filter(name => /^build\/.+\.(?:js|d\.ts)$/.test(name));
    for (const name of compiled.filter(name => name.endsWith('.js'))) {
      assert.ok(compiled.includes(name.replace(/\.js$/, '.d.ts')), `Faltan declaraciones de ${name}`);
    }
    for (const name of ['build/index.js', 'build/index.d.ts', 'build/vite.js', 'build/vite.d.ts', 'build/cli.js', 'build/lsp.js', 'build/compiler.js', 'build/checker/checker.js', 'build/formatter/formatter.js']) {
      assert.ok(compiled.includes(name), `Falta ${name} en CLI`);
    }
    exactNames(cliFiles.keys(), ['package.json', 'README.md', 'LICENSE', 'CHANGELOG.md', 'ARQUITECTURA.md', ...compiled], 'Contenido inesperado del tarball');
    if (compareBuild) {
      const current = filesIn(join(root, 'build'), { localBuild: true });
      exactNames(compiled, [...current.keys()].map(name => `build/${name}`), 'Archivos compilados incompletos');
      for (const [name, bytes] of current) assert.ok(cliFiles.get(`build/${name}`)?.equals(bytes), `CLI distinto de build/${name}`);
      for (const name of ['README.md', 'LICENSE', 'CHANGELOG.md', 'ARQUITECTURA.md']) {
        assert.ok(cliFiles.get(name)?.equals(readFileSync(join(root, name))), `Documento CLI distinto: ${name}`);
      }
    }

    const zip = await readVsix(paths.vsix);
    const extensionFiles = [
      'extension.vsixmanifest', '[Content_Types].xml',
      'extension/package.json', 'extension/extension.js', 'extension/language-configuration.json',
      'extension/syntaxes/craftscript.tmLanguage.json', 'extension/readme.md', 'extension/LICENSE.txt',
      'extension/changelog.md',
      'extension/build/package.json', ...compiled.map(name => `extension/${name}`),
    ];
    exactNames(zip.keys(), extensionFiles, 'Contenido inesperado del VSIX');
    const ext = JSON.parse(zip.get('extension/package.json').toString('utf8'));
    assert.equal(ext.name, extensionManifest.name);
    assert.equal(ext.publisher, extensionManifest.publisher);
    assert.equal(ext.version, manifest.version);
    assert.equal(ext.capabilities.untrustedWorkspaces.supported, false);
    assert.equal(ext.engines.vscode, extensionManifest.engines.vscode);
    assert.equal(Object.keys(ext.dependencies ?? {}).length, 0);
    const xmlIdentity = /<Identity\b[^>]*\bVersion="([^"]+)"/.exec(zip.get('extension.vsixmanifest').toString('utf8'));
    assert.equal(xmlIdentity?.[1], manifest.version);
    assert.deepEqual(JSON.parse(zip.get('extension/build/package.json').toString('utf8')), { type: 'module' });
    for (const name of compiled) {
      assert.ok(zip.get(`extension/${name}`)?.equals(cliFiles.get(name)), `Diferencia entre CLI y VSIX: ${name}`);
    }
    // Los dos paquetes contienen la misma licencia y el tarball incluye
    // el changelog que corresponde al manifiesto.
    assert.ok(zip.get('extension/LICENSE.txt')?.equals(cliFiles.get('LICENSE')), 'Licencia distinta');
    assert.ok(zip.get('extension/changelog.md')?.equals(cliFiles.get('CHANGELOG.md')), 'Changelog distinto');
    if (compareBuild) {
      for (const name of ['package.json', 'extension.js', 'language-configuration.json', 'syntaxes/craftscript.tmLanguage.json']) {
        assert.ok(zip.get(`extension/${name}`)?.equals(readFileSync(join(root, 'vscode-craftscript', name))),
          `Recurso VSIX distinto del repositorio: ${name}`);
      }
    }
    assert.match(cliFiles.get('CHANGELOG.md').toString('utf8'), new RegExp(`^## \\[?${manifest.version.replaceAll('.', '\\.')}`, 'm'));
    const extRoot = join(temp, 'vsix', 'extension');
    for (const [name, bytes] of zip) {
      if (!name.startsWith('extension/')) continue;
      const path = join(temp, 'vsix', ...name.split('/'));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    }
    smokeApi(install);
    smokeVite(install);
    const fixture = smokeCli(install, workspace, installedManifest);
    smokeVsix(extRoot, workspace, fixture);
    console.log(`Paquetes ${manifest.version}: instalación aislada, CLI, ESM, LSP y formateador correctos.`);
  } finally { rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--dir' && args[1]),
      'Uso: npm run release:verify -- [--dir directorio]');
    const paths = releasePaths(args.length ? resolve(args[1]) : undefined);
    verifyChecksums(paths);
    await verifyArtifactPair(paths);
  } catch (error) {
    console.error(`Verificación de release: ${error.message}`);
    process.exitCode = 1;
  }
}
