import { realpathSync } from 'node:fs';
import { isAbsolute, resolve, basename } from 'node:path';
import type { Plugin } from 'vite';
import { createProjectCompiler } from './compiler.js';
import { PROJECT_CONFIG_NAME, loadProjectConfig } from './compiler/config.js';
import { createCompatibleCompiler } from './compiler/compatible.js';
import { createCompatibleProjectHost } from './compiler/compatible-host.js';
import { nodeCompilerHost, type CompilerHost } from './compiler/host.js';
import { CraftError } from './utils/errors.js';
import { toCompilerDiagnostic } from './compiler/diagnostics.js';

export interface CraftScriptViteOptions {
  /** Config JSON explícito, relativo a root de Vite (o absoluto). */
  configFile?: string;
}

// Resolver los enlaces de rutas existentes sin inventar permisos ni ocultar
// errores de acceso. Vite conserva su tratamiento de rutas aún inexistentes.
function physicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return path;
    throw error;
  }
}

/**
 * Adaptador experimental para Vite 7. El checker/emitter son los propios;
 * Vite solo resuelve los enlaces y sirve/empaqueta el JS ya generado.
 */
export function craftscriptVite(options: CraftScriptViteOptions = {}): Plugin {
  let configFile: string | undefined;
  // Incluye .mjs examinados incluso en un enlace fallido y configs
  // explícitos de nombre no convencional. No convierte JS ajeno en CSC.
  const observed = new Set<string>();
  return {
    name: 'craftscript',
    enforce: 'pre',
    config: {
      order: 'post',
      handler(config, env) {
        if (env.command !== 'serve') return;
        // En macOS /var (y otras raíces) pueden ser enlaces simbólicos.
        // Vite resuelve los IDs a su ubicación física; si root y fs.allow
        // siguen siendo léxicos, el servidor puede servir CSC sin compilar.
        // Alinear la raíz antes de que Vite configure permisos y watcher.
        const root = resolve(config.root || process.cwd());
        const physicalRoot = physicalPath(root);
        if (physicalRoot === root) return;
        config.root = physicalRoot;
        const fs = config.server?.fs;
        if (fs?.allow) {
          // Mantener exclusivamente las rutas autorizadas expresamente,
          // interpretadas respecto a la raíz original (incluido "..").
          // No desactivar fs.strict ni modificar fs.deny.
          fs.allow = fs.allow.map(path => physicalPath(resolve(root, path)));
        }
      },
    },
    configResolved(config) {
      observed.clear();
      configFile = options.configFile === undefined ? undefined : physicalPath(resolve(config.root, options.configFile));
    },
    configureServer(server) {
      // Vite reconoce .js/.ts como módulos en una URL directa, pero no
      // conoce .csc. Marcar solo las URL CSC sin query como imports.
      // Así <script type="module" src="/main.csc"> recibe JavaScript,
      // mientras ?raw/?url y otros recursos conservan su propio tratamiento.
      server.middlewares.use((request, _response, next) => {
        if ((request.method === 'GET' || request.method === 'HEAD') &&
            request.url?.endsWith('.csc') && !/[?#]/.test(request.url)) {
          request.url += '?import';
        }
        next();
      });
    },
    async transform(source, id) {
      // Dejar ?raw, ?url, CSS, JS/TS y módulos virtuales a Vite.
      if (!id.endsWith('.csc') || !isAbsolute(id) || id.includes('\0') || /[?#]/.test(id)) return null;
      try {
        // Registrar accesos antes de completar el grafo: es posible que
        // una dependencia con error no llegue a transformarse en Vite.
        const watch = (path: string, exists: boolean) => {
          const absolute = resolve(path);
          const physical = physicalPath(absolute);
          const module = /\.(?:csc|mjs)$/.test(absolute);
          if (module || exists || absolute === configFile) {
            observed.add(absolute);
            observed.add(physical);
            // No vigilar todos los configs ausentes de los ancestros
            // hasta /. Vite ya observa la raíz del proyecto.
            if (exists || module || absolute === configFile) this.addWatchFile(physical);
          }
        };
        const host: CompilerHost = {
          fileExists: path => {
            const exists = nodeCompilerHost.fileExists(path);
            watch(path, exists);
            return exists;
          },
          readFile: path => {
            watch(path, true);
            return nodeCompilerHost.readFile(path);
          },
        };
        const config = loadProjectConfig(id, { configFile, host });
        const result = config.profile === 'compatible'
          ? createCompatibleCompiler({ host: createCompatibleProjectHost(id, { configFile, host }) })
              .transformSource(source, id)
          : createProjectCompiler(id, { configFile, host }).transformSource(source, id);
        // En IDs de Vite estos caracteres tienen significado de URL/query.
        // Fallar claramente en vez de resolver otra fuente por accidente.
        for (const path of [result.filePath, ...result.dependencies]) {
          if (/[?#%]/.test(path)) {
            throw new Error(`La ruta CSC/ESM contiene caracteres reservados por Vite: '${path}'`);
          }
        }
        // El enlace estático propio ha validado rutas locales concretas.
        // Vite conserva su resolver (aliases y plugins); no certificar
        // un grafo distinto si un alias redirige esas mismas peticiones.
        if ('project' in result) {
          const physicalModules = new Map<string, string>();
          for (const path of result.project.modules.keys()) {
            const physical = physicalPath(path);
            const previous = physicalModules.get(physical);
            if (previous !== undefined && previous !== path) {
              const error = new CraftError('ModuleLinker',
                `Dos rutas del grafo compatible identifican el mismo archivo físico: '${previous}' y '${path}'`, 1, 1);
              error.filePath = path;
              throw error;
            }
            physicalModules.set(physical, path);
          }
          for (const mod of result.project.modules.values()) {
            for (const req of mod.requests) {
              if (req.target === null) continue;
              const resolved = await this.resolve(req.specifier, mod.filePath, { skipSelf: true });
              if (!resolved || resolved.external || !isAbsolute(resolved.id) || /[?#%]/.test(resolved.id) ||
                  physicalPath(resolve(resolved.id)) !== physicalPath(req.target)) {
                const error = new CraftError('ModuleLinker',
                  `Vite resuelve '${req.specifier}' a un destino distinto del grafo compatible (esperado: '${req.target}', obtenido: '${resolved?.id ?? 'sin resolver'}')`,
                  req.line, req.column);
                error.filePath = mod.filePath;
                throw error;
              }
            }
          }
        }
        for (const dependency of result.dependencies) watch(dependency, true);
        if (configFile) watch(configFile, true);
        return { code: result.code, map: result.map };
      } catch (error) {
        const diagnostic = toCompilerDiagnostic(error, id);
        const file = diagnostic.filePath ?? id;
        this.error({
          code: diagnostic.code,
          message: `[${diagnostic.code}] ${file}: ${diagnostic.message}`,
          id: file,
          ...(diagnostic.line !== undefined && diagnostic.column !== undefined ? {
            loc: { file, line: diagnostic.line, column: diagnostic.column - 1 },
          } : {}),
        });
      }
    },
    hotUpdate({ file }) {
      // Vite 7 invoca este hook por entorno también en altas y bajas.
      // El enlace y el checker pueden depender de fuentes transitivas,
      // aunque aún no estén en el grafo de módulos de Vite.
      const path = resolve(file);
      if (path.endsWith('.csc') || basename(path) === PROJECT_CONFIG_NAME ||
          path === configFile || observed.has(path) || observed.has(physicalPath(path))) {
        this.environment.moduleGraph.invalidateAll();
        if (this.environment.name === 'client') this.environment.hot.send({ type: 'full-reload', path: '*' });
        return [];
      }
    },
  };
}
