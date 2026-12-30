import { resolve } from 'node:path';
import { checkCompatibleTypesProject } from '../checker/compatible-type-checker.js';
import type { CompatibleTypeOptions, CompatibleTypeProject } from '../checker/compatible-type-model.js';
import { bindCompatibleSource } from '../binder/compatible-binder.js';
import { resolveCompatibleProject } from '../binder/compatible-project.js';
import type { SemanticProject, SemanticProjectOptions } from '../binder/semantic-model.js';
import { resolveCompatibleSource } from '../binder/compatible-resolver.js';
import type { CompatibleResolution, ReferenceOptions } from '../binder/reference-model.js';
import type { CompatibleBinding } from '../binder/model.js';
import { emitCompatibleDeclarations, type CompatibleDeclarationOptions, type CompatibleDeclarationEmission } from '../codegen/compatible-declarations.js';
import { emitEcmaProgram, type EcmaEmitResult } from '../codegen/ecmascript-emitter.js';
import { validateEcmaTarget, type EcmaTarget } from '../codegen/ecmascript-target.js';
import { parseCompatibleSource } from '../parser/ecmascript-parser.js';
import type { EcmaProgram } from '../parser/ecmascript-ast.js';
import { linkEcmaProject, type EcmaLinkedModule, type EcmaLinkedProject } from './ecmascript-linker.js';
import { nodeCompilerHost } from './host.js';
import type { CompatibleCompilerHost } from './compatible-host.js';

export interface CompatibleCompilerOptions {
  host?: CompatibleCompilerHost;
  target?: EcmaTarget;
}

export interface EcmaCompiledModule extends EcmaLinkedModule, Omit<EcmaEmitResult, 'filePath'> {}
/** Transformación en memoria del módulo solicitado: conserva specifiers
 * de fuente y devuelve el grafo comprobado para el integrador. */
export interface EcmaTransformedModule extends EcmaEmitResult {
  readonly dependencies: string[];
  readonly project: EcmaLinkedProject;
}
export interface EcmaCompiledProject extends EcmaLinkedProject {
  readonly modules: ReadonlyMap<string, EcmaCompiledModule>;
}

/** Contrato compatible propio: nunca se disfrazan AST/bindings ECMAScript
 * de tipos nativos. CLI, Vite y LSP tienen adaptadores explícitos; este motor
 * no aplica un checker TypeScript y no cambia la API histórica nativa. */
export interface CompatibleCompiler {
  readonly profile: 'compatible';
  parseSource(source: string, filePath: string): EcmaProgram;
  /** I.4.A: análisis de declaraciones de una fuente, sin leer el host. */
  bindSource(source: string, filePath: string): CompatibleBinding;
  /** I.4.B: referencias locales; no activa el checker ni consulta el host. */
  resolveSource(source: string, filePath: string, options?: ReferenceOptions): CompatibleResolution;
  /** I.4.D: enlace semántico opt-in, incluidas dependencias de tipo. */
  resolveProject(entryFile: string, overrides?: ReadonlyMap<string, string>, options?: SemanticProjectOptions): SemanticProject;
  /** I.4.E: checker parcial opt-in, independiente del pipeline de ejecución. */
  checkTypesProject(entryFile: string, overrides?: ReadonlyMap<string, string>, options?: CompatibleTypeOptions): CompatibleTypeProject;
  checkProject(entryFile: string, overrides?: ReadonlyMap<string, string>): EcmaLinkedProject;
  compileProject(entryFile: string, overrides?: ReadonlyMap<string, string>): EcmaCompiledProject;
  compileSource(source: string, filePath: string): EcmaCompiledModule;
  emitDeclarations(source:string,filePath:string,options?:CompatibleDeclarationOptions):CompatibleDeclarationEmission;
  transformSource(source: string, filePath: string, overrides?: ReadonlyMap<string, string>): EcmaTransformedModule;
}

/** Selección explícita de la primera canalización ECMAScript compatible:
 * parser + errores tempranos + enlace ESM local + emisión estructural.
 * El host nunca recibe peticiones de resolución de módulos delegados.
 * No ejecuta la entrada ni escribe archivos. */
export function createCompatibleCompiler(options: CompatibleCompilerOptions = {}): CompatibleCompiler {
  const host = options.host ?? nodeCompilerHost;
  const target = options.target;
  validateEcmaTarget(target);
  // Solo un target explícito exige verificar la disponibilidad de las
  // transformaciones durante check; el contrato histórico no emite.
  function validateTarget(project: EcmaLinkedProject, sources: ReadonlyMap<string,string>, except?: string): void {
    if (target === undefined) return;
    for (const [path, mod] of project.modules) if (path !== except) emitEcmaProgram(mod.ast, sources.get(path)!, path, { target });
  }
  function compileProject(entryFile: string, overrides?: ReadonlyMap<string, string>): EcmaCompiledProject {
    // Solo se emite tras comprobar el grafo entero.
    const { project, sources } = linkEcmaProject(entryFile, host, overrides);
    const modules = new Map<string, EcmaCompiledModule>();
    for (const [path, mod] of project.modules) {
      modules.set(path, { ...mod, ...emitEcmaProgram(mod.ast, sources.get(path)!, path, { target }) });
    }
    return { ...project, modules };
  }
  const compiler: CompatibleCompiler = {
    profile: 'compatible',
    parseSource: parseCompatibleSource,
    emitDeclarations: emitCompatibleDeclarations,
    bindSource: bindCompatibleSource,
    resolveSource: resolveCompatibleSource,
    resolveProject: (entryFile, overrides, options) => resolveCompatibleProject(entryFile, host, overrides, options),
    checkTypesProject: (entryFile, overrides, options) => checkCompatibleTypesProject(entryFile, host, overrides, options),
    checkProject(entryFile, overrides) {
      const { project, sources } = linkEcmaProject(entryFile, host, overrides);
      validateTarget(project, sources);
      return project;
    },
    compileProject,
    transformSource(source, filePath, overrides) {
      const entry = resolve(filePath);
      const sources = new Map(overrides);
      sources.set(entry, source);
      // Con target explícito se comprueba la transformación de las
      // dependencias en memoria; Vite conserva su resolver y cache.
      const linked = linkEcmaProject(entry, host, sources);
      const { project } = linked;
      validateTarget(project, linked.sources, entry);
      const mod = project.modules.get(entry)!;
      return {
        ...emitEcmaProgram(mod.ast, source, entry, { target }),
        dependencies: [...project.modules.keys()].filter(path => path !== entry),
        project,
      };
    },
    compileSource(source, filePath) {
      const path = resolve(filePath);
      return compileProject(path, new Map([[path, source]])).modules.get(path)!;
    },
  };
  return Object.freeze(compiler);
}
