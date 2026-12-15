import { dirname, resolve, sep } from 'node:path';
import { CraftError } from './utils/errors.js';
import { nodeCompilerHost, type CompilerHost } from './compiler/host.js';
import { compileNativeModule, parseNativeSource } from './compiler/native.js';
import type { CompiledModule, CompiledProject, ParsedSource } from './compiler/model.js';

// Conserva los imports existentes del CLI, LSP y pruebas.
export type { CompiledModule, CompiledProject, ParsedSource } from './compiler/model.js';
export type { CompilerHost } from './compiler/host.js';

export type CompilerProfile = 'native' | 'compatible';

export interface CompilerOptions {
  /** El perfil compatible está reservado; todavía no está implementado. */
  profile?: CompilerProfile;
  host?: CompilerHost;
}

/** Fallos de configuración distintos de los errores del código fuente. */
export class CompilerProfileError extends Error {
  constructor(public readonly code: 'PROFILE_NOT_IMPLEMENTED' | 'INVALID_PROFILE', message: string) {
    super(message);
    this.name = 'CompilerProfileError';
  }
}

export interface Compiler {
  readonly profile: CompilerProfile;
  /** Analiza solo la sintaxis de una fuente; no verifica los tipos. */
  parseSource(source: string, filePath: string): ParsedSource;
  /** Compila el grafo, priorizando las fuentes en memoria de rutas absolutas. */
  compileProject(entryFile: string, fileOverrides?: ReadonlyMap<string, string>): CompiledProject;
  /** Compila una fuente en memoria y comprueba sus dependencias mediante el host. */
  compileSource(source: string, filePath: string): CompiledModule;
}

/**
 * Punto de entrada común. No se aplica el motor nativo como sustituto
 * silencioso de un perfil todavía inexistente.
 */
export function createCompiler(options: CompilerOptions = {}): Compiler {
  const profile = options.profile === undefined ? 'native' : options.profile;
  if (profile === 'compatible') {
    throw new CompilerProfileError('PROFILE_NOT_IMPLEMENTED',
      "El perfil 'compatible' todavía no está implementado");
  }
  if (profile !== 'native') {
    throw new CompilerProfileError('INVALID_PROFILE',
      `Perfil de compilador no válido: '${String(profile)}'`);
  }

  const host = options.host ?? nodeCompilerHost;
  const compiler: Compiler = {
    profile,
    parseSource: (source, filePath) => parseNativeSource(source, resolve(filePath)),
    compileProject: (entryFile, overrides) => compileNativeProject(entryFile, host, overrides),
    compileSource(source, filePath) {
      const entryPath = resolve(filePath);
      const project = compileNativeProject(entryPath, host, new Map([[entryPath, source]]));
      return project.modules.get(entryPath)!;
    },
  };
  return Object.freeze(compiler);
}

/** API histórica: CLI y LSP mantienen el mismo perfil y contrato. */
export function compileProject(
  entryFile: string,
  fileOverrides?: ReadonlyMap<string, string>
): CompiledProject {
  return createCompiler().compileProject(entryFile, fileOverrides);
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
  fileOverrides?: ReadonlyMap<string, string>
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
      });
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
