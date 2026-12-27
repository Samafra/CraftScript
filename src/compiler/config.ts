import { dirname, join, resolve } from 'node:path';
import { CompilerProfileError, ProjectConfigError } from '../utils/errors.js';
import { isEcmaTarget, type EcmaTarget } from '../codegen/ecmascript-target.js';
import { nodeCompilerHost, type CompilerHost } from './host.js';

export const PROJECT_CONFIG_NAME = 'craftscript.json';
export type CompilerProfile = 'native' | 'compatible';

export interface ProjectConfig {
  readonly profile: CompilerProfile;
  /** Solo compatible; ausente conserva la emisión moderna histórica. */
  readonly target?: EcmaTarget;
  /** Ausente si no existe un archivo de configuración. */
  readonly filePath?: string;
}

export interface ProjectConfigOptions {
  /** Archivo explícito (relativo al cwd), sin búsqueda de ancestros. */
  configFile?: string;
  host?: CompilerHost;
}

/** Validación común de opciones programáticas y configuración en JSON. */
export function readProfile(value: unknown, filePath?: string): CompilerProfile {
  if (value === 'native' || value === 'compatible') return value;
  const label = value === null ? 'null' : typeof value === 'object' ? 'object' : String(value);
  throw new CompilerProfileError('INVALID_PROFILE',
    `Perfil de compilador no válido: '${label}'`, filePath);
}

export function requireImplementedProfile(profile: CompilerProfile, filePath?: string): void {
  if (profile === 'compatible') {
    throw new CompilerProfileError('PROFILE_NOT_IMPLEMENTED',
      "El perfil 'compatible' todavía no está implementado", filePath);
  }
}

// Un fallo del almacenamiento no se interpreta como ausencia de configuración.
function configExists(host: CompilerHost, filePath: string): boolean {
  try {
    return host.fileExists(filePath);
  } catch (error) {
    throw new ProjectConfigError('CONFIG_READ_ERROR', 'No se pudo consultar la configuración', filePath, error);
  }
}

/** Busca el config más cercano al archivo de entrada; no combina archivos. */
export function loadProjectConfig(entryFile: string, options: ProjectConfigOptions = {}): ProjectConfig {
  const host = options.host ?? nodeCompilerHost;
  let filePath: string | undefined;
  if (options.configFile !== undefined) {
    filePath = resolve(options.configFile);
    if (!configExists(host, filePath)) {
      throw new ProjectConfigError('CONFIG_NOT_FOUND', 'No se encontró el archivo de configuración', filePath);
    }
  } else {
    let dir = dirname(resolve(entryFile));
    while (true) {
      const candidate = join(dir, PROJECT_CONFIG_NAME);
      if (configExists(host, candidate)) {
        filePath = candidate;
        break;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  if (!filePath) return Object.freeze({ profile: 'native' });
  let text: string;
  try {
    text = host.readFile(filePath);
  } catch (error) {
    throw new ProjectConfigError('CONFIG_READ_ERROR', 'No se pudo leer la configuración', filePath, error);
  }

  let raw: unknown;
  try {
    // Admitir BOM UTF-8 de editores, sin admitir JSONC ni ejecutar JS.
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new ProjectConfigError('INVALID_CONFIG', 'Configuración JSON inválida', filePath, error);
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ProjectConfigError('INVALID_CONFIG', 'La configuración debe ser un objeto JSON', filePath);
  }
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== 'profile' && key !== 'target') {
      throw new ProjectConfigError('INVALID_CONFIG', `Opción de configuración desconocida: '${key}'`, filePath);
    }
  }
  const profile = Object.hasOwn(record, 'profile') ? readProfile(record.profile, filePath) : 'native';
  if (Object.hasOwn(record, 'target')) {
    if (profile !== 'compatible' || !isEcmaTarget(record.target)) {
      throw new ProjectConfigError('INVALID_CONFIG', 'target requiere profile compatible y es2020, es2021 o es2022', filePath);
    }
    return Object.freeze({ profile, target: record.target, filePath });
  }
  return Object.freeze({ profile, filePath });
}
