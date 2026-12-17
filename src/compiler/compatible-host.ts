import { resolve } from 'node:path';
import { loadProjectConfig, type ProjectConfigOptions } from './config.js';
import { nodeCompilerHost, type CompilerHost } from './host.js';
import { CompilerProfileError } from '../utils/errors.js';

/** El hook se llama también para fuentes suministradas como overrides. */
export interface CompatibleCompilerHost extends CompilerHost {
  checkModule?(path: string): void;
}

/** CLI, Vite y LSP comparten una política: el config explícito gobierna
 * todo el grafo; en detección automática no se interpreta un .csc de
 * otro perfil como ECMAScript. .mjs declara directamente su lenguaje.
 * El host de nivel bajo puede además observar accesos para el watcher. */
export function createCompatibleProjectHost(entryFile: string, options: Omit<ProjectConfigOptions, 'host'> & { host?: CompatibleCompilerHost } = {}): CompatibleCompilerHost {
  const entry = resolve(entryFile);
  const host: CompatibleCompilerHost = options.host ?? nodeCompilerHost;
  return {
    fileExists: path => host.fileExists(path),
    readFile: path => host.readFile(path),
    checkModule(path) {
      host.checkModule?.(path);
      if (options.configFile === undefined && (path === entry || path.endsWith('.csc'))) {
        const dependency = loadProjectConfig(path, { host });
        if (dependency.profile !== 'compatible') {
          throw new CompilerProfileError('PROFILE_MISMATCH',
            `El módulo '${path}' pertenece al perfil '${dependency.profile}', no a 'compatible' (selecciona un config explícito para todo el grafo)`,
            dependency.filePath ?? path);
        }
      }

    },
  };
}
