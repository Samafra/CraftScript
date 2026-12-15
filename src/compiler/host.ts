import { existsSync, readFileSync } from 'node:fs';

/**
 * Acceso síncrono a fuentes. El compilador entrega rutas absolutas
 * normalizadas según la plataforma. Un host no tiene que usar el disco.
 * Si la lectura falla, readFile debe lanzar el error correspondiente.
 */
export interface CompilerHost {
  fileExists(filePath: string): boolean;
  readFile(filePath: string): string;
}

/** Host por defecto para CLI, LSP y consumidores de Node.js. */
export const nodeCompilerHost: CompilerHost = {
  fileExists: (filePath) => existsSync(filePath),
  readFile: (filePath) => readFileSync(filePath, 'utf-8'),
};
