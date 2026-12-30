import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RawSourceMap } from './codegen/sourcemap.js';

/** Contrato de escritura común; no mezcla los AST de los perfiles. */
export interface WritableModule {
  filePath: string;
  jsCode: string;
  sourceMap: RawSourceMap;
}

export interface OutputModule<T extends WritableModule = WritableModule> {
  mod: T;
  target: string;
}

export function writeCompiledModule(targetJsPath: string, mod: WritableModule, includeMap: boolean,
  sourceMode: 'relative' | 'canonical' | 'absolute' = 'relative'): void {
  mkdirSync(dirname(targetJsPath), { recursive: true });

  if (!includeMap) {
    writeFileSync(targetJsPath, mod.jsCode, 'utf-8');
    return;
  }

  const jsFileName = basename(targetJsPath);
  const mapFileName = `${jsFileName}.map`;
  // Node canonicaliza la ruta del JS; el temporal de macOS puede estar
  // bajo /var -> /private/var. El perfil compatible conserva el origen
  // real aunque la profundidad léxica de salida sea diferente.
  const source = sourceMode === 'relative' ? mod.filePath : realpathSync(mod.filePath);
  const targetDir = sourceMode === 'canonical' ? realpathSync(dirname(targetJsPath)) : dirname(targetJsPath);
  const relativeSource = relative(targetDir, source);
  const relSource = sourceMode === 'absolute' || isAbsolute(relativeSource)
    ? pathToFileURL(source).href
    : relativeSource.split(sep).map(segment => encodeURIComponent(segment)).join('/');

  const mapPayload = {
    ...mod.sourceMap,
    file: jsFileName,
    sources: [relSource],
  };

  const jsWithComment = `${mod.jsCode}\n//# sourceMappingURL=${encodeURIComponent(mapFileName)}\n`;
  writeFileSync(targetJsPath, jsWithComment, 'utf-8');
  writeFileSync(`${targetJsPath}.map`, JSON.stringify(mapPayload), 'utf-8');
}

function fileExists(path: string): boolean {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`La ruta de salida no es un archivo regular: '${path}'`);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// Comprobar todas las rutas antes de escribir para no destruir JavaScript
// ajeno ni seguir enlaces simbólicos al sobrescribir archivos de salida.
export function validateBuildTargets(outputs: readonly {target:string}[], includeMap: boolean): void {
  for (const { target } of outputs) {
    const existing = fileExists(target);
    if (existing && !readFileSync(target, 'utf8').startsWith('// Generado automáticamente por CraftScript ')) {
      throw new Error(`No se sobrescribirá un archivo no generado por CraftScript: '${target}'`);
    }
    const mapPath = target + '.map';
    if (includeMap && fileExists(mapPath)) {
      let map: { version?: number; file?: string; sources?: unknown[] };
      try {
        map = JSON.parse(readFileSync(mapPath, 'utf8'));
      } catch {
        throw new Error(`No se sobrescribirá un Source Map no reconocido: '${mapPath}'`);
      }
      if (!existing || map?.version !== 3 || map.file !== basename(target) ||
          !Array.isArray(map.sources) || map.sources.length !== 1) {
        throw new Error(`No se sobrescribirá un Source Map no reconocido: '${mapPath}'`);
      }
    }
  }
}

