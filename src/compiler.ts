import { dirname, resolve, sep } from 'node:path';
import { CraftError } from './utils/errors.js';
import type { ModuleImportTarget } from './codegen/emitter.js';
import { formatCraftScript } from './formatter/formatter.js';
import {
  loadProjectConfig, readProfile, requireImplementedProfile,
  type CompilerProfile, type ProjectConfigOptions,
} from './compiler/config.js';
import { nodeCompilerHost, type CompilerHost } from './compiler/host.js';
import { compileNativeModule, parseNativeSource } from './compiler/native.js';
import type { CompiledModule, CompiledProject, ParsedSource, TransformedModule } from './compiler/model.js';

// Conserva los imports existentes del CLI, LSP y pruebas.
export type { CompiledModule, CompiledProject, ParsedSource, TransformedModule } from './compiler/model.js';
export type { CompilerHost } from './compiler/host.js';

export type { CompilerProfile } from './compiler/config.js';
export { CompilerProfileError } from './utils/errors.js';

export interface CompilerOptions {
  /** El perfil compatible está reservado; todavía no está implementado. */
  profile?: CompilerProfile;
  host?: CompilerHost;
}

export interface Compiler {
  readonly profile: CompilerProfile;
  /** Analiza solo la sintaxis de una fuente; no verifica los tipos. */
  parseSource(source: string, filePath: string): ParsedSource;
  /** Formatea solo la sintaxis, utilizando el perfil de la instancia. */
  formatSource(source: string, filePath: string): string;
  /** Compila el grafo, priorizando las fuentes en memoria de rutas absolutas. */
  compileProject(entryFile: string, fileOverrides?: ReadonlyMap<string, string>): CompiledProject;
  /** Compila una fuente en memoria y comprueba sus dependencias mediante el host. */
  compileSource(source: string, filePath: string): CompiledModule;
  /**
   * Transforma el módulo a ESM con enlaces a las fuentes CSC.
   * El checker nativo aún requiere verificar todo el grafo.
   */
  transformSource(source: string, filePath: string, fileOverrides?: ReadonlyMap<string, string>): TransformedModule;
}

/**
 * Punto de entrada común. No se aplica el motor nativo como sustituto
 * silencioso de un perfil todavía inexistente.
 */
export function createCompiler(options: CompilerOptions = {}): Compiler {
  const profile = readProfile(options.profile === undefined ? 'native' : options.profile);
  requireImplementedProfile(profile);
  return createNativeCompiler(options.host ?? nodeCompilerHost);
}

/**
 * API consciente de la configuración. Selecciona un perfil para todo el
 * grafo. En descubrimiento automático también protege otras configuraciones
 * encontradas en dependencias; con configFile la elección es explícita.
 */
export function createProjectCompiler(entryFile: string, options: ProjectConfigOptions = {}): Compiler {
  const host = options.host ?? nodeCompilerHost;
  const config = loadProjectConfig(entryFile, { ...options, host });
  requireImplementedProfile(config.profile, config.filePath);
  return createNativeCompiler(host, options.configFile === undefined ? (path) => {
    const dependency = loadProjectConfig(path, { host });
    requireImplementedProfile(dependency.profile, dependency.filePath);
  } : undefined);
}

function createNativeCompiler(host: CompilerHost, checkModule?: (path: string) => void): Compiler {
  const compiler: Compiler = {
    profile: 'native',
    parseSource(source, filePath) {
      const absPath = resolve(filePath);
      checkModule?.(absPath);
      return parseNativeSource(source, absPath);
    },
    formatSource(source, filePath) {
      checkModule?.(resolve(filePath));
      try {
        return formatCraftScript(source);
      } catch (error) {
        if (error instanceof Error && error.cause instanceof CraftError && !error.cause.filePath) {
          error.cause.filePath = resolve(filePath);
        }
        throw error;
      }
    },
    compileProject: (entryFile, overrides) => compileNativeProject(entryFile, host, overrides, checkModule),
    compileSource(source, filePath) {
      const entryPath = resolve(filePath);
      const project = compileNativeProject(entryPath, host, new Map([[entryPath, source]]), checkModule);
      return project.modules.get(entryPath)!;
    },
    transformSource(source, filePath, fileOverrides) {
      const entryPath = resolve(filePath);
      const overrides = new Map(fileOverrides);
      overrides.set(entryPath, source);
      const project = compileNativeProject(entryPath, host, overrides, checkModule, 'source');
      const mod = project.modules.get(entryPath)!;
      return {
        filePath: entryPath,
        code: mod.jsCode,
        map: mod.sourceMap,
        dependencies: [...project.modules.keys()].filter(path => path !== entryPath),
      };
    },
  };
  return Object.freeze(compiler);
}

/** API histórica: conserva firma; ahora descubre la configuración del proyecto. */
export function compileProject(
  entryFile: string,
  fileOverrides?: ReadonlyMap<string, string>
): CompiledProject {
  return createProjectCompiler(entryFile).compileProject(entryFile, fileOverrides);
}

function getCommonRoot(paths: string[]): string {
  if (paths.length === 0) return process.cwd();
  const splitPaths = paths.map((p) => dirname(p).split(sep));
  const minLen = Math.min(...splitPaths.map((parts) => parts.length));
  const commonParts: string[] = [];

  for (let i = 0; i < minLen; i++) {
    const segment = splitPaths[0][i];
    if (splitPaths.every((parts) => parts[i] === segment)) {
      commonParts.push(segment);
    } else {
      break;
    }
  }

  return commonParts.join(sep) || sep;
}

// La caché y los ciclos pertenecen a una única compilación del grafo.
function compileNativeProject(
  entryFile: string,
  host: CompilerHost,
  fileOverrides?: ReadonlyMap<string, string>,
  checkModule?: (path: string) => void,
  moduleImports: ModuleImportTarget = 'javascript'
): CompiledProject {
  const entryPath = resolve(entryFile);
  if (!fileOverrides?.has(entryPath) && !host.fileExists(entryPath)) {
    throw new Error(`No se encontró el archivo: '${entryFile}'`);
  }

  const modules = new Map<string, CompiledModule>();
  const visiting = new Set<string>();

  function compileFile(absPath: string): CompiledModule {
    const cached = modules.get(absPath);
    if (cached) return cached;

    if (visiting.has(absPath)) {
      throw new Error(`Dependencia circular detectada en '${absPath}'`);
    }

    visiting.add(absPath);

    try {
      checkModule?.(absPath);
      const source = fileOverrides?.get(absPath) ?? host.readFile(absPath);
      const compiled = compileNativeModule(source, absPath, (importSource, line, column) => {
        if (!importSource.startsWith('./') && !importSource.startsWith('../')) {
          throw new CraftError(
            'TypeChecker',
            `El módulo externo '${importSource}' debe declararse antes con: declare module "${importSource}" { ... }`,
            line,
            column
          );
        }

        const withExt = importSource.endsWith('.csc') ? importSource : `${importSource}.csc`;
        const depAbsPath = resolve(dirname(absPath), withExt);

        if (!fileOverrides?.has(depAbsPath) && !host.fileExists(depAbsPath)) {
          throw new CraftError(
            'TypeChecker',
            `No se encontró el módulo importado: '${importSource}'`,
            line,
            column
          );
        }

        if (visiting.has(depAbsPath)) {
          throw new CraftError(
            'TypeChecker',
            `Dependencia circular detectada al importar '${importSource}'`,
            line,
            column
          );
        }

        const depModule = compileFile(depAbsPath);
        return depModule.exports;
      }, moduleImports);
      modules.set(absPath, compiled);
      return compiled;
    } catch (error) {
      if (error instanceof CraftError && !error.filePath) {
        error.filePath = absPath;
      }
      throw error;
    } finally {
      visiting.delete(absPath);
    }
  }

  compileFile(entryPath);

  const commonRoot = getCommonRoot(Array.from(modules.keys()));
  return { entryPath, commonRoot, modules };
}
