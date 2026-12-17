import { resolve } from 'node:path';
import { emitEcmaProgram, type EcmaEmitResult } from '../codegen/ecmascript-emitter.js';
import { parseEcmaSource } from '../parser/ecmascript-parser.js';
import type { EcmaProgram } from '../parser/ecmascript-ast.js';
import { linkEcmaProject, type EcmaLinkedModule, type EcmaLinkedProject } from './ecmascript-linker.js';
import { nodeCompilerHost, type CompilerHost } from './host.js';

export interface CompatibleCompilerOptions {
  host?: CompilerHost;
}

export interface EcmaCompiledModule extends EcmaLinkedModule, Omit<EcmaEmitResult, 'filePath'> {}
export interface EcmaCompiledProject extends EcmaLinkedProject {
  readonly modules: ReadonlyMap<string, EcmaCompiledModule>;
}

/** Contrato compatible propio: nunca se disfrazan AST/bindings ECMAScript
 * de tipos nativos. La CLI tiene un adaptador propio desde I.2.K; Vite/LSP
 * y el API nativo no seleccionan este motor ni aplican un checker TypeScript. */
export interface CompatibleCompiler {
  readonly profile: 'compatible';
  parseSource(source: string, filePath: string): EcmaProgram;
  checkProject(entryFile: string, overrides?: ReadonlyMap<string, string>): EcmaLinkedProject;
  compileProject(entryFile: string, overrides?: ReadonlyMap<string, string>): EcmaCompiledProject;
  compileSource(source: string, filePath: string): EcmaCompiledModule;
}

/** Selección explícita de la primera canalización ECMAScript compatible:
 * parser + errores tempranos + enlace ESM local + emisión estructural.
 * El host nunca recibe peticiones de resolución de módulos delegados.
 * No ejecuta la entrada ni escribe archivos. */
export function createCompatibleCompiler(options: CompatibleCompilerOptions = {}): CompatibleCompiler {
  const host = options.host ?? nodeCompilerHost;
  function compileProject(entryFile: string, overrides?: ReadonlyMap<string, string>): EcmaCompiledProject {
    // Solo se emite tras comprobar el grafo entero.
    const { project, sources } = linkEcmaProject(entryFile, host, overrides);
    const modules = new Map<string, EcmaCompiledModule>();
    for (const [path, mod] of project.modules) {
      modules.set(path, { ...mod, ...emitEcmaProgram(mod.ast, sources.get(path)!, path) });
    }
    return { ...project, modules };
  }
  const compiler: CompatibleCompiler = {
    profile: 'compatible',
    parseSource: parseEcmaSource,
    checkProject: (entryFile, overrides) => linkEcmaProject(entryFile, host, overrides).project,
    compileProject,
    compileSource(source, filePath) {
      const path = resolve(filePath);
      return compileProject(path, new Map([[path, source]])).modules.get(path)!;
    },
  };
  return Object.freeze(compiler);
}
