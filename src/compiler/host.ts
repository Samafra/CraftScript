import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * Acceso síncrono a fuentes. El compilador entrega rutas absolutas
 * normalizadas según la plataforma. Un host no tiene que usar el disco.
 * Si la lectura falla, readFile debe lanzar el error correspondiente.
 */
export interface CompilerHost {
  fileExists(filePath: string): boolean;
  readFile(filePath: string): string;
  /** Opcional: distingue un archivo de un directorio para el resolvedor. */
  isFile?(filePath: string): boolean;
  /** Identidad física opcional. Para un buffer nuevo, resolver el ancestro
   * existente sin exigir que el archivo se haya guardado. Un host virtual
   * puede omitirla y conservar la identidad léxica de sus rutas. */
  canonicalPath?(filePath: string): string;
}

/** Canonicalizar fuentes y buffers nuevos, sin ocultar permisos denegados.
 * No modifica las rutas de diagnóstico ni las claves originales del grafo. */
export function canonicalSourcePath(filePath: string): string {
  const path = resolve(filePath);
  try {
    return realpathSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    const parent = dirname(path);
    if (parent === path) return path;
    return join(canonicalSourcePath(parent), basename(path));
  }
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
  isFile(filePath) {
    try { return statSync(filePath).isFile(); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      throw error;
    }
  },
  readFile: (filePath) => readFileSync(filePath, 'utf-8'),
  canonicalPath: canonicalSourcePath,
};
