import { resolve } from 'node:path';
import { loadProjectConfig, type ProjectConfigOptions } from './config.js';
import { nodeCompilerHost, type CompilerHost } from './host.js';
import type { EcmaTarget } from '../codegen/ecmascript-target.js';
import { CompilerProfileError, ProjectConfigError } from '../utils/errors.js';

/** El hook se llama también para fuentes suministradas como overrides. */
export interface CompatibleCompilerHost extends CompilerHost {
  checkModule?(path: string): void;
}

/** CLI, Vite y LSP comparten una política: el config explícito gobierna
 * todo el grafo; en detección automática no se interpreta un .csc de
 * otro perfil como ECMAScript. .mjs declara directamente su lenguaje.
 * El host de nivel bajo puede además observar accesos para el watcher. */
export function createCompatibleProjectHost(entryFile: string, options: Omit<ProjectConfigOptions, 'host'> & { host?: CompatibleCompilerHost; target?: EcmaTarget } = {}): CompatibleCompilerHost {
  const entry = resolve(entryFile);
  const host: CompatibleCompilerHost = options.host ?? nodeCompilerHost;
  return {
    fileExists: path => host.fileExists(path),
    readFile: path => host.readFile(path),
    ...(host.isFile ? { isFile: (path: string) => host.isFile!(path) } : {}),
    ...(host.canonicalPath ? { canonicalPath: (path: string) => host.canonicalPath!(path) } : {}),
    checkModule(path) {
      host.checkModule?.(path);
      if (options.configFile === undefined && (path === entry || path.endsWith('.csc'))) {
        // Un alias no debe ocultar un config incompatible en el destino.
        // Un config explícito sigue siendo autoritativo para todo el grafo.
        const physical = host.canonicalPath?.(path) ?? path;
        for (const candidate of new Set([path, physical])) {
          const dependency = loadProjectConfig(candidate, { host });
          if (dependency.profile !== 'compatible') {
            throw new CompilerProfileError('PROFILE_MISMATCH',
              `El módulo '${candidate}' pertenece al perfil '${dependency.profile}', no a 'compatible' (selecciona un config explícito para todo el grafo)`,
              dependency.filePath ?? candidate);
          }
          if (Object.hasOwn(options, 'target') && dependency.target !== options.target) {
            throw new ProjectConfigError('INVALID_CONFIG',
              'El módulo '+candidate+' tiene un target distinto del proyecto; selecciona un config explícito para todo el grafo',
              dependency.filePath ?? candidate);
          }
        }
      }
    },
  };
}
