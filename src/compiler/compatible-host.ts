import { resolve } from 'node:path';
import { loadProjectConfig, type ProjectConfigOptions } from './config.js';
import { nodeCompilerHost, type CompilerHost } from './host.js';
import { CompilerProfileError } from '../utils/errors.js';

/** CLI y Vite comparten una política: el config explícito gobierna
 * todo el grafo; en detección automática no se interpreta un .csc de
 * otro perfil como ECMAScript. .mjs declara directamente su lenguaje.
 * El host de nivel bajo puede además observar accesos para el watcher. */
export function createCompatibleProjectHost(entryFile: string, options: ProjectConfigOptions = {}): CompilerHost {
  const entry = resolve(entryFile);
  const host = options.host ?? nodeCompilerHost;
  return {
    fileExists: path => host.fileExists(path),
    readFile(path) {
      if (options.configFile === undefined && (path === entry || path.endsWith('.csc'))) {
        const dependency = loadProjectConfig(path, { host });
        if (dependency.profile !== 'compatible') {
          throw new CompilerProfileError('PROFILE_MISMATCH',
            `El módulo '${path}' pertenece al perfil '${dependency.profile}', no a 'compatible' (selecciona un config explícito para todo el grafo)`,
            dependency.filePath ?? path);
        }
      }
      return host.readFile(path);
    },
  };
}
