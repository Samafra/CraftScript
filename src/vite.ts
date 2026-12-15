import { isAbsolute, resolve, basename } from 'node:path';
import type { Plugin } from 'vite';
import { createProjectCompiler } from './compiler.js';
import { PROJECT_CONFIG_NAME } from './compiler/config.js';
import { toCompilerDiagnostic } from './compiler/diagnostics.js';

export interface CraftScriptViteOptions {
  /** Config JSON explícito, relativo a root de Vite (o absoluto). */
  configFile?: string;
}

/**
 * Adaptador experimental para Vite 7. El checker/emitter son los propios;
 * Vite solo resuelve los enlaces y sirve/empaqueta el JS ya generado.
 */
export function craftscriptVite(options: CraftScriptViteOptions = {}): Plugin {
  let configFile: string | undefined;
  return {
    name: 'craftscript',
    enforce: 'pre',
    configResolved(config) {
      configFile = options.configFile === undefined ? undefined : resolve(config.root, options.configFile);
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
    transform(source, id) {
      // Dejar ?raw, ?url, CSS, JS/TS y módulos virtuales a Vite.
      if (!id.endsWith('.csc') || !isAbsolute(id) || id.includes('\0') || /[?#]/.test(id)) return null;
      try {
        const compiler = createProjectCompiler(id, { configFile });
        const result = compiler.transformSource(source, id);
        // En IDs de Vite estos caracteres tienen significado de URL/query.
        // Fallar claramente en vez de resolver otra fuente por accidente.
        for (const path of [result.filePath, ...result.dependencies]) {
          if (/[?#%]/.test(path)) {
            throw new Error(`La ruta CSC contiene caracteres reservados por Vite: '${path}'`);
          }
        }
        for (const dependency of result.dependencies) this.addWatchFile(dependency);
        if (configFile) this.addWatchFile(configFile);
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
    handleHotUpdate({ file, server }) {
      // El código nativo puede depender de tipos inferidos en otros CSC.
      // Por ahora invalidar conservadoramente y recargar toda la página.
      // No prometer HMR/Fast Refresh ni reutilización de tipos incremental.
      if (file.endsWith('.csc') || basename(file) === PROJECT_CONFIG_NAME ||
          (configFile && resolve(file) === configFile)) {
        server.moduleGraph.invalidateAll();
        server.ws.send({ type: 'full-reload', path: '*' });
        return [];
      }
    },
  };
}
