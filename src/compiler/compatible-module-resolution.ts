import { isBuiltin } from 'node:module';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { nodeCompilerHost, type CompilerHost } from './host.js';

/** La clasificación no consulta el host ni interpreta un specifier como URL. */
export type CompatibleModuleSpecifier =
  | { readonly kind: 'local'; readonly path: string }
  | { readonly kind: 'package'; readonly packageName: string; readonly subpath: string }
  | { readonly kind: 'delegated'; readonly reason: 'attributes' | 'builtin' | 'package-import' | 'relative' | 'absolute' | 'url' | 'unsupported' };

export function classifyCompatibleModule(importer: string, specifier: string,
  hasAttributes = false): CompatibleModuleSpecifier {
  if (hasAttributes) return Object.freeze({ kind: 'delegated', reason: 'attributes' });
  if (/^\.\.?\//.test(specifier)) {
    if (/\.(?:csc|mjs)$/.test(specifier) && !/[%?#\\\x00-\x1f\x7f]/.test(specifier))
      return Object.freeze({ kind: 'local', path: resolve(dirname(importer), specifier) });
    return Object.freeze({ kind: 'delegated', reason: 'relative' });
  }
  if (isBuiltin(specifier) || specifier.startsWith('node:')) return Object.freeze({ kind: 'delegated', reason: 'builtin' });
  if (specifier.startsWith('#')) return Object.freeze({ kind: 'delegated', reason: 'package-import' });
  if (isAbsolute(specifier) || /^[a-z]:[\\/]/i.test(specifier)) return Object.freeze({ kind: 'delegated', reason: 'absolute' });
  if (/^[a-z][a-z0-9+.-]*:/i.test(specifier)) return Object.freeze({ kind: 'delegated', reason: 'url' });
  // Subconjunto portable de nombres npm, sin escapes ni segmentos de navegación.
  const parts = specifier.split('/');
  const packageLength = specifier.startsWith('@') ? 2 : 1;
  if (parts.length >= packageLength &&
    parts.slice(0, packageLength).every((part, i) => (i === 0 && packageLength === 2 ? /^@[a-z0-9_][a-z0-9_.-]*$/ : /^[a-z0-9_][a-z0-9_.-]*$/).test(part)) &&
    parts.slice(packageLength).every(safeSegment))
    return Object.freeze({ kind: 'package', packageName: parts.slice(0, packageLength).join('/'),
      subpath: parts.length === packageLength ? '.' : './' + parts.slice(packageLength).join('/') });
  return Object.freeze({ kind: 'delegated', reason: 'unsupported' });
}

/** Extensiones de declaración explícitas y correspondencia JS → declaración.
 * No se prueban índices, extensiones implícitas ni fuentes de implementación. */
export function isCompatibleDeclarationFile(path: string): boolean {
  return /\.d\.(?:ts|mts|cts)$/.test(path);
}
function declarationForJs(path: string): string | undefined {
  if (path.endsWith('.mjs')) return path.slice(0,-4)+'.d.mts';
  if (path.endsWith('.cjs')) return path.slice(0,-4)+'.d.cts';
  if (path.endsWith('.js')) return path.slice(0,-3)+'.d.ts';
}

function safeSegment(segment: string): boolean {
  return /^[a-zA-Z0-9_.-]+$/.test(segment) && segment !== '.' && segment !== '..' && segment.toLowerCase() !== 'node_modules';
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export type CompatibleModuleMode = 'runtime' | 'types';
export interface CompatibleModuleResolutionOptions {
  readonly mode: CompatibleModuleMode;
  readonly host?: CompilerHost;
  readonly hasAttributes?: boolean;
}
export interface CompatibleModuleResolution {
  readonly specifier: string;
  readonly importer: string;
  readonly mode: CompatibleModuleMode;
  readonly request: CompatibleModuleSpecifier;
  readonly status: 'resolved' | 'missing' | 'blocked' | 'deferred' | 'invalid-manifest';
  /** Ruta léxica, no identidad física ni garantía de enlazado. */
  readonly target: string | null;
  readonly manifest: string | null;
  readonly reason: string;
  /** Consultas de existencia en orden, sin caché entre llamadas. */
  readonly consulted: readonly string[];
}
type Selection = { kind: 'literal'; value: string } | { kind: 'blocked' | 'deferred' | 'invalid' | 'unmatched' };

/** Exports exactos y objetos condicionales ordenados. Una alternativa no
 * implementada se difiere, nunca se sustituye por una alternativa posterior. */
function select(value: unknown, mode: CompatibleModuleMode, depth = 0): Selection {
  if (depth > 32) return { kind: 'deferred' };
  if (typeof value === 'string') return { kind: 'literal', value };
  if (value === null) return { kind: 'blocked' };
  if (Array.isArray(value)) return { kind: 'deferred' };
  if (!record(value)) return { kind: 'invalid' };
  const keys = Object.keys(value);
  if (keys.some(key => key.startsWith('.') || /^(?:0|[1-9]\d*)$/.test(key))) return { kind: 'invalid' };
  const accepted = new Set(['import', 'node', 'default', ...(mode === 'types' ? ['types'] : [])]);
  for (const key of keys) {
    // Estas condiciones dependen de la versión y configuración del runtime.
    if (key === 'module-sync' || key === 'node-addons' || (mode === 'types' && key.startsWith('types@'))) return { kind: 'deferred' };
    if (!accepted.has(key)) continue;
    const result = select(value[key], mode, depth + 1);
    if (result.kind !== 'unmatched') return result;
  }
  return { kind: 'unmatched' };
}

function selectExports(exports: unknown, subpath: string, mode: CompatibleModuleMode): Selection {
  if (record(exports)) {
    const keys = Object.keys(exports);
    if (keys.some(key => key.startsWith('.'))) {
      if (keys.some(key => key !== '.' && !key.startsWith('./'))) return { kind: 'invalid' };
      if (Object.hasOwn(exports, subpath)) return select(exports[subpath], mode);
      // Los patrones y mapas de directorios pertenecen a I.6 posterior.
      return keys.some(key => key.includes('*') || key.endsWith('/')) ? { kind: 'deferred' } : { kind: 'blocked' };
    }
  }
  return subpath === '.' ? select(exports, mode) : { kind: 'blocked' };
}

/** Inspección opt-in de contratos explícitos instalados: no carga módulos,
 * no ejecuta package.json, no realiza red ni invoca el resolver de Node/TS.
 * Las rutas de runtime y tipos se consultan por separado. Sin inferencia,
 * sustitución de extensiones, @types, patterns, arrays o backend CJS. */
export function resolveCompatibleModule(importerFile: string, specifier: string,
  options: CompatibleModuleResolutionOptions): CompatibleModuleResolution {
  const importer = resolve(importerFile), { mode } = options;
  if (mode !== 'runtime' && mode !== 'types') throw new TypeError('Modo de resolución no válido');
  const host = options.host ?? nodeCompilerHost;
  const request = classifyCompatibleModule(importer, specifier, options.hasAttributes);
  const consulted: string[] = [];
  const manifests = new Map<string, unknown>();
  let manifest: string | null = null;
  function exists(path: string): boolean { consulted.push(path); return host.fileExists(path); }
  function finish(status: CompatibleModuleResolution['status'], reason: string, target: string | null = null): CompatibleModuleResolution {
    return Object.freeze({ specifier, importer, mode, request, status, target, manifest, reason,
      consulted: Object.freeze([...consulted]) });
  }
  function sourceExists(path: string): boolean {
    return exists(path) && (host.isFile?.(path) ?? true);
  }
  if (mode === 'types' && !options.hasAttributes && /^\.\.?\//.test(specifier) &&
      !/[%?#\\\x00-\x1f\x7f]/.test(specifier)) {
    const path = resolve(dirname(importer), specifier);
    if (isCompatibleDeclarationFile(path))
      return sourceExists(path) ? finish('resolved', 'explicit-declaration', path) : finish('missing', 'declaration-not-found');
    const candidate = declarationForJs(path);
    if (candidate) {
      if (sourceExists(candidate)) return finish('resolved', 'declaration-substitution', candidate);
      if (request.kind !== 'local' || isCompatibleDeclarationFile(importer)) return finish('deferred', 'implicit-declaration-not-found');
    }
  }
  if (request.kind === 'delegated') return finish('deferred', request.reason);
  if (request.kind === 'local') return sourceExists(request.path) ? finish('resolved', 'explicit-local', request.path) : finish('missing', 'local-not-found');
  function read(path: string): unknown {
    // Solo los errores de sintaxis JSON se clasifican; los errores del host
    // se propagan para no confundir permisos/lectura con paquete ausente.
    if (manifests.has(path)) return manifests.get(path);
    const source = host.readFile(path);
    let parsed: unknown;
    try { parsed = JSON.parse(source.replace(/^\uFEFF/, '')); } catch { /* JSON inválido */ }
    manifests.set(path, parsed);
    return parsed;
  }
  // La autorreferencia del paquete tiene prioridad sobre node_modules.
  // Se inspecciona el scope más próximo, sin cruzar su frontera.
  let dir = dirname(importer);
  for (;;) {
    if (basename(dir) === 'node_modules') break;
    const scope = join(dir, 'package.json');
    if (exists(scope)) {
      const data = read(scope);
      if (!record(data)) { manifest = scope; return finish('invalid-manifest', 'invalid-package-scope'); }
      if (data.name === request.packageName && Object.hasOwn(data, 'exports') && data.exports !== null) manifest = scope;
      break;
    }
    const parent = dirname(dir); if (parent === dir) break; dir = parent;
  }
  if (!manifest) {
    dir = dirname(importer);
    for (;;) {
      if (basename(dir) !== 'node_modules') {
        const packageDir = join(dir, 'node_modules', request.packageName);
        const candidate = join(packageDir, 'package.json');
        if (exists(candidate)) { manifest = candidate; break; }
        if (exists(packageDir)) return finish('deferred', 'package-without-manifest');
      }
      const parent = dirname(dir); if (parent === dir) break; dir = parent;
    }
  }
  if (!manifest) return finish('missing', 'package-not-found');
  const data = read(manifest);
  if (!record(data)) return finish('invalid-manifest', 'invalid-package-json');
  const exported = Object.hasOwn(data, 'exports') && data.exports !== null;
  let selected: Selection;
  if (exported) selected = selectExports(data.exports, request.subpath, mode);
  else if (request.subpath !== '.') return finish('deferred', 'legacy-subpath');
  else if (mode === 'types' && Object.hasOwn(data, 'typesVersions')) return finish('deferred', 'types-versions');
  else {
    const field = mode === 'runtime' ? 'main' : Object.hasOwn(data, 'types') ? 'types' : Object.hasOwn(data, 'typings') ? 'typings' : 'main';
    if (!Object.hasOwn(data, field)) return finish('deferred', 'implicit-entry');
    selected = typeof data[field] === 'string' ? { kind: 'literal', value: data[field] } : { kind: 'invalid' };
  }
  if (selected.kind === 'blocked') return finish('blocked', 'not-exported');
  if (selected.kind === 'invalid') return finish('invalid-manifest', 'invalid-entry');
  if (selected.kind !== 'literal') return finish('deferred', 'unsupported-export');
  const literal = selected.value;
  const relative = literal.startsWith('./') ? literal.slice(2) : literal;
  if ((exported && !literal.startsWith('./')) || !relative.split('/').every(safeSegment))
    return finish('invalid-manifest', 'unsafe-entry');
  const target = join(dirname(manifest), relative);
  if (mode === 'types' && !isCompatibleDeclarationFile(target)) {
    const candidate = declarationForJs(target);
    if (candidate) return sourceExists(candidate) ? finish('resolved', 'declaration-substitution', candidate) :
      finish('deferred', 'implicit-declaration-not-found');
    return finish('deferred', 'unsupported-extension');
  }
  if (mode === 'runtime' && !/\.(?:mjs|js|cjs)$/.test(relative)) return finish('deferred', 'unsupported-extension');
  return sourceExists(target) ? finish('resolved', 'explicit-package-entry', target) : finish('missing', 'entry-not-found');
}
