import { lstatSync, readFileSync } from 'node:fs';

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
  fileExists(filePath) {
    try {
      // No ocultar permisos denegados ni un enlace de configuración roto.
      lstatSync(filePath);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      throw error;
    }
  },
  readFile: (filePath) => readFileSync(filePath, 'utf-8'),
};
