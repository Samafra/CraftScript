import type { CompatibleLibrary } from './compiler/compatible-libraries.js';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { constants as osConstants, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCompatibleCompiler, type EcmaCompiledModule, type EcmaCompiledProject } from './compiler/compatible.js';
import type { EcmaTarget } from './codegen/ecmascript-target.js';
import type { ProjectConfig } from './compiler/config.js';
import { localEcmaTarget, type EcmaLinkedProject } from './compiler/ecmascript-linker.js';
import { createCompatibleProjectHost } from './compiler/compatible-host.js';
import { emitCompatibleDeclarations } from './codegen/compatible-declarations.js';
import { emitEcmaProgram } from './codegen/ecmascript-emitter.js';
import type { EcmaImportExpression, EcmaStringLiteral } from './parser/ecmascript-ast.js';
import { CompilerProfileError, CraftError } from './utils/errors.js';
import { validateBuildTargets, writeCompiledModule, type WritableModule, type OutputModule } from './cli-output.js';

interface CommandOptions {
  command: 'check' | 'run' | 'build' | 'fmt';
  filePath: string;
  config: ProjectConfig;
  configFile?: string;
  outOption?: string;
  diagnosticsJson: boolean;
  showAst: boolean;
  showSymbols: boolean;
  showReferences: boolean;
  showSemanticProject: boolean;
  showTypes: boolean;
  strictLocal: boolean;
  externalDeclarations: boolean;
  conditions:string[];
  libraries: CompatibleLibrary[];
  globalDeclarations: string[];
  includeMap: boolean;
  declarations: boolean;
}

function rootOf(paths: string[]): string {
  let root = dirname(paths[0]);
  for (const path of paths) {
    for (;;) {
      const rel = relative(root, path);
      if (rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) break;
      const parent = dirname(root);
      if (parent === root) throw new Error('No existe una raíz de salida común para el grafo');
      root = parent;
    }
  }
  return root;
}

/** Una comparación conservadora también protege el Mac con volumen
 * insensible a mayúsculas y nombres Unicode con normalización distinta. */
const portableKey = (path: string) => path.normalize('NFC').toLowerCase();

function canonicalFuture(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // Un enlace roto existente no se trata como una ruta nueva.
    try {
      lstatSync(path);
      throw new Error('Ruta de salida existente pero no resoluble: ' + path);
    } catch (statError) {
      if ((statError as NodeJS.ErrnoException).code !== 'ENOENT') throw statError;
    }
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(canonicalFuture(parent), basename(path));
  }
}

interface Planned {
  mod: EcmaCompiledModule;
  target: string;
}

function outputPaths(sources:string[],outDir:string,singleFile?:string):Map<string,string> {
  const root=rootOf(sources);
  return new Map(sources.map(path=>{
    const rel=relative(root,path);
    const js=rel.endsWith('.csc')?rel.slice(0,-4)+'.mjs':rel.endsWith('.mjs')?rel:rel+'.mjs';
    return [path,singleFile??join(outDir,js)];
  }));
}
function validatePaths(sources:string[],targets:string[]):void {
  const originals=new Set<string>();
  for(const source of sources) {
    const key=portableKey(realpathSync(source));
    if(originals.has(key))throw new Error('Dos módulos del grafo apuntan a la misma ruta física o colisionan por mayúsculas: '+source);
    originals.add(key);
  }
  const outputs=new Set<string>();
  for(const target of targets) {
    const key=portableKey(canonicalFuture(target));
    try {
      if(statSync(target).nlink>1)throw new Error('No se sobrescribirá un archivo con varios enlaces físicos: '+target);
    } catch(error) {
      if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
    }
    if(originals.has(key))throw new Error('La salida sobrescribiría una fuente del grafo: '+target);
    if(outputs.has(key))throw new Error('Colisión de rutas de salida: '+target);
    outputs.add(key);
  }
  for(const target of targets){
    let parent=dirname(target);
    while(dirname(parent)!==parent){
      if(outputs.has(portableKey(canonicalFuture(parent))))throw new Error('Colisión entre archivo y directorio de salida: '+parent);
      parent=dirname(parent);
    }
  }
}
function plan(project:EcmaCompiledProject,outDir:string,singleFile?:string,includeMap=true,
  layout=outputPaths([...project.modules.keys()],outDir,singleFile)):Planned[] {
  const result=[...project.modules].map(([path,mod])=>({mod,target:layout.get(path)!}));
  validatePaths([...layout.keys()],result.flatMap(o=>includeMap?[o.target,o.target+'.map']:[o.target]));
  return result;
}

function relativeSpecifier(from: string, to: string): string {
  const rel = relative(dirname(from), to);
  if (isAbsolute(rel)) return pathToFileURL(to).href;
  const encoded = rel.split(sep).map(encodeURIComponent).join('/');
  return encoded.startsWith('../') ? encoded : './' + encoded;
}

function fail(mod: EcmaCompiledModule, source: EcmaStringLiteral, message: string): never {
  const error = new CraftError('Codegen', message, source.line, source.column);
  error.filePath = mod.filePath;
  throw error;
}

/** La marca identifica artefactos propios sin desplazar los mapas: una
 * línea generada no mapeada precede al código emitido por el AST. */
function writable(mod: EcmaCompiledModule, code = mod.code, map = mod.map): WritableModule {
  return {
    filePath: mod.filePath,
    jsCode: '// Generado automáticamente por CraftScript (perfil compatible)\n' + code,
    sourceMap: { ...map, mappings: ';' + map.mappings },
  };
}

function planBuild(project: EcmaCompiledProject, outDir: string, singleFile: string | undefined,
  includeMap: boolean, ecmaTarget?: EcmaTarget,layout?:Map<string,string>): OutputModule[] {
  const outputs = plan(project, outDir, singleFile, includeMap,layout);
  const targets = new Map(outputs.map(o => [o.mod.filePath, canonicalFuture(o.target)]));
  return outputs.map(({ mod, target }) => {
    // Solo se modifica el specifier literal, dentro del escritor de
    // mapas. El AST original no se modifica ni se sustituye texto.
    const physicalTarget = canonicalFuture(target);
    const requestByPosition = new Map(mod.requests.map(r => [r.line + ':' + r.column, r]));
    const emitted = emitEcmaProgram(mod.ast, mod.map.sourcesContent[0], mod.filePath, {
      outputFile: target,
      target: ecmaTarget,
      rewriteModuleSpecifier(source, kind, hasOptions) {
        const linked = kind === 'static'
          ? requestByPosition.get(source.line + ':' + source.column)?.target
          : localEcmaTarget(mod.filePath, source.value, hasOptions);
        const destination = linked ? targets.get(linked) : undefined;
        if (destination) return relativeSpecifier(physicalTarget, destination);
        // Un import .csc dinámico no puede convertirse en un módulo que
        // no está en el grafo. Nunca emitir un enlace conocido como roto.
        if (/^\.\.?\//.test(source.value) && /\.csc(?:[?#]|$)/.test(source.value)) {
          fail(mod, source, 'El enlace .csc no pertenece al grafo estático compilado: ' + source.value);
        }
        // Los activos/JS externos relativos conservan su ubicación física
        // original (no se copian). Los paquetes y URL no se alteran.
        if (/^\.\.?\//.test(source.value)) {
          try {
            const url = new URL(source.value, pathToFileURL(realpathSync(mod.filePath)));
            return relativeSpecifier(physicalTarget, fileURLToPath(url)) + url.search + url.hash;
          } catch {
            fail(mod, source, 'No se pudo reubicar el specifier relativo delegado: ' + source.value);
          }
        }
        return undefined;
      },
    });
    return { target, mod: writable(mod, emitted.code, emitted.map) };
  });
}

/** run usa specifiers originales y un loader que conoce la identidad de
 * cada módulo generado. Las peticiones externas las resuelve Node desde
 * el archivo ORIGINAL, incluidos imports dinámicos; no hay createRequire,
 * sustitución por CJS, ni resolución ejecutando el código. */
function runCompatible(project: EcmaCompiledProject): number {
  const temp = mkdtempSync(join(tmpdir(), 'craftscript-'));
  try {
    const outputs = plan(project, join(temp, 'modules'));
    for (const { mod, target } of outputs) writeCompiledModule(target, writable(mod), true, 'absolute');
    const targetUrls = new Map(outputs.map(o => [o.mod.filePath, pathToFileURL(realpathSync(o.target)).href]));
    const entries = outputs.map(({ mod, target }) => ({
      generated: pathToFileURL(target).href,
      canonical: targetUrls.get(mod.filePath)!,
      original: pathToFileURL(realpathSync(mod.filePath)).href,
      links: mod.requests.flatMap(r => r.target === null ? [] : [[r.specifier, targetUrls.get(r.target)!]]),
    }));
    const hook = join(temp, 'resolve.mjs');
    const bootstrap = join(temp, 'register.mjs');
    writeFileSync(hook, `let parents, compiled;
export function initialize(entries) {
  parents = new Map(); compiled = new Map();
  for (const entry of entries) {
    entry.links = new Map(entry.links);
    parents.set(entry.generated, entry);
    parents.set(entry.canonical, entry);
    compiled.set(entry.original, entry.canonical);
  }
}
export async function resolve(specifier, context, nextResolve) {
  const parent = parents.get(context.parentURL);
  const hasAttributes = Object.keys(context.importAttributes ?? {}).length > 0;
  const link = !hasAttributes && parent?.links.get(specifier);
  if (link) return nextResolve(link, context);
  // Un módulo delegado conserva su propio resolvedor, pero si su
  // resolución apunta a una fuente ya compilada, reutilizar la misma
  // instancia. También cubre ciclos desde JS/npm externos hacia el grafo.
  const result = await nextResolve(specifier, parent ? { ...context, parentURL: parent.original } : context);
  const emitted = !hasAttributes && compiled.get(result.url);
  return emitted ? nextResolve(emitted, context) : result;
}
`, 'utf8');
    writeFileSync(bootstrap, `import { register } from 'node:module';
register(new URL('./resolve.mjs', import.meta.url), { data: ${JSON.stringify(entries)} });
`, 'utf8');
    const result = spawnSync(process.execPath, ['--enable-source-maps', '--import',
      pathToFileURL(bootstrap).href, outputs.find(o => o.mod.filePath === project.entryPath)!.target], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.signal) {
      console.error('La ejecución terminó por señal ' + result.signal);
      return 128 + (osConstants.signals[result.signal] ?? 0);
    }
    return result.status ?? 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

// Los imports dinámicos no son peticiones del grafo estático.
function countDynamicImports(project: EcmaLinkedProject, onlyDelegated = false): number {
  let dynamic = 0;
  for (const mod of project.modules.values()) {
    const pending: unknown[] = [mod.ast];
    while (pending.length) {
      const node = pending.pop();
      if (node !== null && typeof node === 'object') {
        if ('kind' in node && node.kind === 'ImportExpression') {
          const { source, options } = node as EcmaImportExpression;
          const literal = source.kind === 'Literal' && source.literalKind === 'string';
          const target = literal ? localEcmaTarget(mod.filePath, source.value as string, options !== null) : null;
          if (!onlyDelegated || (!literal || !String(source.value).startsWith('node:')) &&
              (target === null || !project.modules.has(target))) dynamic++;
        }
        for (const value of Object.values(node)) if (value !== null && typeof value === 'object') pending.push(value);
      }
    }
  }
  return dynamic;
}

function reportAst(project: EcmaLinkedProject, showAst: boolean): void {
  if (showAst) {
    console.log('=== AST (archivo de entrada) ===');
    console.log(JSON.stringify(project.modules.get(project.entryPath)!.ast, null, 2));
    console.log('');
  }
}

export function runCompatibleCommand(options: CommandOptions): number {
  if (options.command === 'fmt') {
    throw new CompilerProfileError('PROFILE_NOT_IMPLEMENTED',
      "El formateador del perfil 'compatible' todavía no está implementado", options.config.filePath);
  }
  if (!/\.(?:csc|mjs)$/.test(options.filePath)) throw new Error('El perfil compatible requiere una entrada .csc o .mjs.');
  const compiler = createCompatibleCompiler({ target: options.config.target, host: createCompatibleProjectHost(options.filePath, { configFile: options.configFile, target: options.config.target }) });
  if (options.command === 'check') {
    if(options.showTypes) {
      const {entryPath,types,modules,diagnostics}=compiler.checkTypesProject(options.filePath,undefined,{strictLocal:options.strictLocal,externalDeclarations:options.externalDeclarations,conditions:options.conditions,libraries:options.libraries,globalDeclarations:options.globalDeclarations});
      console.log(JSON.stringify({entryPath,types,modules,diagnostics},null,2));
      return diagnostics.length?1:0;
    }
    if(options.showSemanticProject) {
      const graph=compiler.resolveProject(options.filePath,undefined,{strictLocal:options.strictLocal,externalDeclarations:options.externalDeclarations,conditions:options.conditions,libraries:options.libraries,globalDeclarations:options.globalDeclarations});
      console.log(JSON.stringify(graph,null,2));
      return graph.diagnostics.length?1:0;
    }
    if(options.showReferences) {
      const file=resolve(options.filePath);
      const result=compiler.resolveSource(readFileSync(file,'utf8'),file,{strictLocal:options.strictLocal});
      console.log(JSON.stringify(result,null,2));
      return result.diagnostics.length ? 1 : 0;
    }
    if(options.showSymbols) {
      // El binder I.4.A es unitario: no consulta ni exige dependencias.
      // El check normal mantiene su contrato histórico de enlace ESM.
      const file=resolve(options.filePath);
      const result=compiler.bindSource(readFileSync(file,'utf8'),file);
      console.log(JSON.stringify(result,null,2));
      return result.diagnostics.length ? 1 : 0;
    }
    const project = compiler.checkProject(options.filePath);
    reportAst(project, options.showAst);
    const deferred = [...project.modules.values()].reduce((count, mod) =>
      count + mod.requests.filter(r => r.target === null).length, 0);
    if (deferred) console.error(`Perfil compatible: ${deferred} petición(es) estática(s) delegada(s), no verificadas.`);
    const dynamic = countDynamicImports(project);
    if (dynamic) console.error(`Perfil compatible: ${dynamic} importación(es) dinámica(s), no verificadas.`);
    if (options.diagnosticsJson) console.log('[]');
    else console.log(`✓ '${options.filePath}' validado (compatible: ${project.modules.size} módulo(s), 0 errores de sintaxis/enlace local; sin checker de tipos ni imports dinámicos).`);
    return 0;
  }
  const project = compiler.compileProject(options.filePath);
  reportAst(project, options.showAst);
  if (options.command === 'run') return runCompatible(project);

  if (options.outOption?.endsWith('.js')) {
    throw new Error('El perfil compatible genera ESM .mjs; usa -o <archivo.mjs> o una carpeta.');
  }
  const explicit = options.outOption?.endsWith('.mjs') ? resolve(options.outOption) : undefined;
  const semantic=options.declarations?compiler.resolveProject(options.filePath):undefined;
  if(semantic?.diagnostics.length){const d=semantic.diagnostics[0];const error=new CraftError('Codegen','Declaraciones: '+d.message,d.line??1,d.column??1);error.filePath=d.filePath;throw error;}
  const sources=[...new Set([...project.modules.keys(),...(semantic?.modules.map(m=>m.filePath)??[])])];
  if (explicit && sources.length !== 1) {
    throw new Error('La salida .mjs solo se admite para un módulo. Usa -o <carpeta> para proyectos multiarchivo.');
  }
  const outDir = explicit ? dirname(explicit) : resolve(options.outOption ?? 'dist');
  const layout=outputPaths(sources,outDir,explicit);
  const outputs=planBuild(project,outDir,explicit,options.includeMap,options.config.target,layout);
  const declarations=semantic?semantic.modules.map(mod=>{
    const target=layout.get(mod.filePath)!.slice(0,-4)+'.d.mts';
    const physicalTarget=canonicalFuture(target);
    const requests=new Map(mod.requests.map(r=>[r.range.start,r]));
    const emitted=emitCompatibleDeclarations(readFileSync(mod.filePath,'utf8'),mod.filePath,{
      rewriteModuleSpecifier(source){
        const req=requests.get(source.start);
        const destination=req?.target?layout.get(req.target):undefined;
        if(destination)return relativeSpecifier(physicalTarget,canonicalFuture(destination));
        if(/^\.\.?\//.test(source.value)){
          if(/\.csc(?:[?#]|$)/.test(source.value))throw new Error('Declaraciones: enlace .csc sin destino: '+source.value);
          // Referencias relativas externas permanecen en la ubicación original.
          const url=new URL(source.value,pathToFileURL(realpathSync(mod.filePath)));
          return relativeSpecifier(physicalTarget,fileURLToPath(url))+url.search+url.hash;
        }
      },
    });
    return {target,code:'// Generado automáticamente por CraftScript (declaraciones compatibles)\n'+emitted.code};
  }):[];
  validatePaths(sources,[...outputs.flatMap(o=>options.includeMap?[o.target,o.target+'.map']:[o.target]),...declarations.map(o=>o.target)]);
  validateBuildTargets(outputs,options.includeMap);
  validateBuildTargets(declarations,false);
  const modules = [...project.modules.values()];
  if (modules.some(mod => mod.filePath.endsWith('.mjs')) &&
      (modules.some(mod => mod.requests.some(req => req.target === null && !req.specifier.startsWith('node:'))) ||
        countDynamicImports(project, true) > 0)) {
    // build no empaqueta JS ajeno ni puede redirigir las importaciones
    // dentro de esos módulos. A diferencia de run, no instala un loader.
    console.error('Perfil compatible: build no empaqueta imports delegados/dinámicos; si un módulo externo vuelve a importar un MJS original copiado, puede crear una segunda instancia. Usa run o Vite para conservar esa identidad.');
  }
  for (const item of outputs) writeCompiledModule(item.target, item.mod, options.includeMap, 'canonical');
  for(const item of declarations){mkdirSync(dirname(item.target),{recursive:true});writeFileSync(item.target,item.code,'utf8');}
  if(declarations.length)console.log(`✓ ${declarations.length} declaración(es) .d.mts generada(s)`);
  console.log(explicit
    ? `✓ Compilado con éxito (compatible): ${options.filePath} -> ${explicit}`
    : `✓ Compilado con éxito (compatible): ${outputs.length} módulo(s) generados en '${outDir}'`);
  return 0;
}
