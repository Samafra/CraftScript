import { namespaceHasValue } from '../parser/typescript-namespaces.js';
import { resolve } from 'node:path';
import { classifyCompatibleModule } from './compatible-module-resolution.js';
import type { EcmaModuleName, EcmaProgram, EcmaRange, EcmaStringLiteral } from '../parser/ecmascript-ast.js';
import { bindingNames } from '../parser/ecmascript-early-errors.js';
import { parseCompatibleSource } from '../parser/ecmascript-parser.js';
import { CraftError } from '../utils/errors.js';
import type { CompatibleCompilerHost } from './compatible-host.js';

/** Resolución estática de un nombre exportado, no de su valor en ejecución.
 * null identifica el namespace y namespaceExport el punto de creación
 * de ese binding sintético (política Node 22/24). 'deferred' indica que
 * un módulo delegado podría cambiar el resultado. */
export type EcmaExportResolution =
  | { readonly kind: 'resolved'; readonly filePath: string; readonly bindingName: string }
  | { readonly kind: 'resolved'; readonly filePath: string; readonly bindingName: null;
      readonly namespaceExport: { readonly filePath: string; readonly name: string } }
  | { readonly kind: 'missing' | 'ambiguous' | 'deferred' };

export interface EcmaModuleRequest {
  readonly kind: 'import' | 'reexport';
  readonly specifier: string;
  /** null: resolución delegada (paquetes, JS externo, URL, atributos, etc.). */
  readonly target: string | null;
  readonly line: number;
  readonly column: number;
}

export interface EcmaBindingCheck {
  readonly request: EcmaModuleRequest;
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly resolution: EcmaExportResolution;
}

export interface EcmaLinkedModule {
  readonly filePath: string;
  readonly ast: EcmaProgram;
  readonly requests: readonly EcmaModuleRequest[];
  readonly bindings: readonly EcmaBindingCheck[];
  /** Nombres conocidos. Un star delegado puede añadir otros. */
  readonly exports: ReadonlyMap<string, EcmaExportResolution>;
}

export interface EcmaLinkedProject {
  readonly entryPath: string;
  readonly modules: ReadonlyMap<string, EcmaLinkedModule>;
  /** Consulta incluso nombres no enumerables por un star externo. */
  resolveExport(filePath: string, name: string): EcmaExportResolution;
}

type Request = EcmaModuleRequest;
type ImportBinding = { request: Request; name: string | null };
type ExportEntry = { kind: 'local'; bindingName: string }
  | { kind: 'indirect'; request: Request; name: string | null };
interface Check {
  request: Request;
  name: string;
  at: EcmaRange;
}

interface Record {
  filePath: string;
  source: string;
  ast: EcmaProgram;
  requests: Request[];
  imports: Map<string, ImportBinding>;
  explicit: Map<string, ExportEntry>;
  stars: Request[];
  checks: Check[];
}

const moduleName = (node: EcmaModuleName): string => node.kind === 'Identifier' ? node.name : node.value;

function fail(filePath: string, at: EcmaRange, message: string): never {
  const error = new CraftError('ModuleLinker', message, at.line, at.column);
  error.filePath = filePath;
  throw error;
}

/** Política inicial y deliberadamente pequeña: solo módulos relativos
 * explícitos .csc/.mjs sin atributos ni semántica de URL. No inferimos
 * extensiones ni tratamos .js (posible CJS) como ECMAScript propio.
 * El specifier original se conserva en el AST y la emisión. */
export function localEcmaTarget(filePath: string, specifier: string, hasAttributes: boolean): string | null {
  const request = classifyCompatibleModule(filePath, specifier, hasAttributes);
  return request.kind === 'local' ? request.path : null;
}

function collect(filePath: string, source: string): Record {
  const ast = parseCompatibleSource(source, filePath);
  const rec: Record = {
    filePath, source, ast, requests: [], imports: new Map(), explicit: new Map(), stars: [], checks: [],
  };
  function request(node: EcmaStringLiteral, kind: Request['kind'], hasAttributes: boolean): Request {
    const req: Request = {
      kind, specifier: node.value, target: localEcmaTarget(filePath, node.value, hasAttributes),
      line: node.line, column: node.column,
    };
    rec.requests.push(req);
    return req;
  }
  function direct(name: string, bindingName = name): void {
    rec.explicit.set(name, { kind: 'local', bindingName });
  }
  function indirect(name: string, req: Request, importedName: string | null, at: EcmaRange): void {
    rec.explicit.set(name, { kind: 'indirect', request: req, name: importedName });
    if (importedName !== null) rec.checks.push({ request: req, name: importedName, at });
  }
  for (const statement of ast.body) {
    switch (statement.kind) {
      case 'TsImportEqualsDeclaration':
        // El alias interno es una asignación local, no una petición ESM.
        if(statement.exported && !statement.ambient && !statement.typeOnly) direct(statement.id.name);
        break;
      case 'TsExportAssignment': break;
      case 'TsNamespaceDeclaration':
        if (statement.exported && namespaceHasValue(statement)) direct(statement.id.name);
        break;
      case 'TsAmbientModuleDeclaration': break;
      case 'TsEnumDeclaration':
        if (statement.exported && !statement.ambient) direct(statement.id.name);
        break;
      case 'TsFunctionOverloadDeclaration':
      case 'TsAmbientVariableDeclaration':
      case 'TsAmbientFunctionDeclaration':
      case 'TsAmbientClassDeclaration':
      case 'TsInterfaceDeclaration':
      case 'TsTypeAliasDeclaration': break; // Las declaraciones de tipo no crean bindings ESM.
      case 'ImportDeclaration': {
        if (statement.typeOnly) break;
        const req = request(statement.source, 'import', statement.attributes.length > 0);
        for (const specifier of statement.specifiers) {
          if (specifier.typeOnly) continue;
          const name = specifier.kind === 'ImportNamespaceSpecifier' ? null
            : specifier.kind === 'ImportDefaultSpecifier' ? 'default' : moduleName(specifier.imported);
          rec.imports.set(specifier.local.name, { request: req, name });
          if (name !== null) rec.checks.push({
            request: req, name, at: specifier.kind === 'ImportSpecifier' ? specifier.imported : specifier.local,
          });
        }
        break;
      }
      case 'ExportNamedDeclaration': {
        if (statement.typeOnly) break;
        const decl = statement.declaration;
        if (decl?.kind === 'VariableDeclaration') {
          for (const d of decl.declarations) {
            for (const id of bindingNames(d.id, (at, msg) => fail(filePath, at, msg))) direct(id.name);
          }
        } else if (decl) direct(decl.id.name);
        else if (statement.source) {
          const req = request(statement.source, 'reexport', statement.attributes.length > 0);
          for (const spec of statement.specifiers) if (!spec.typeOnly) indirect(moduleName(spec.exported), req, moduleName(spec.local), spec.local);
        } else for (const spec of statement.specifiers) if (!spec.typeOnly) direct(moduleName(spec.exported), moduleName(spec.local));
        break;
      }
      case 'ExportDefaultDeclaration': {
        const decl = statement.declaration;
        // La expresión default se evalúa en su propio binding, no es
        // un alias vivo de un identificador que pudiera aparecer en ella.
        const id = decl.kind === 'FunctionDeclaration' || decl.kind === 'ClassDeclaration' ? decl.id : null;
        direct('default', id?.name ?? '*default*');
        break;
      }
      case 'ExportAllDeclaration': {
        if (statement.typeOnly) break;
        const req = request(statement.source, 'reexport', statement.attributes.length > 0);
        if (statement.exported) indirect(moduleName(statement.exported), req, null, statement.exported);
        else rec.stars.push(req);
        break;
      }
    }
  }
  return rec;
}

const missing = (): EcmaExportResolution => ({ kind: 'missing' });
const deferred = (): EcmaExportResolution => ({ kind: 'deferred' });

/** ResolveExport de ESM: un nombre explícito tiene prioridad sobre los
 * stars; los stars no propagan default. Los ciclos se distinguen de
 * conflictos, y dos caminos al mismo binding no son ambiguos.
 *
 * Para los módulos delegados se usa un resultado conservador: no se
 * inventa su namespace ni se certifica un nombre como ausente. */
function resolveName(records: ReadonlyMap<string, Record>, path: string, name: string): EcmaExportResolution {
  const seen = new Map<string, Set<string>>();
  function follow(req: Request, imported: string): EcmaExportResolution {
    if (req.target === null) return deferred();
    return visit(req.target, imported);
  }
  function sameBinding(a: Extract<EcmaExportResolution, {kind:'resolved'}>,
    b: Extract<EcmaExportResolution, {kind:'resolved'}>): boolean {
    if (a.filePath !== b.filePath || a.bindingName !== b.bindingName) return false;
    if (a.bindingName === null && b.bindingName === null) {
      return a.namespaceExport.filePath === b.namespaceExport.filePath &&
        a.namespaceExport.name === b.namespaceExport.name;
    }
    return true;
  }
  function visit(filePath: string, exportName: string): EcmaExportResolution {
    let names = seen.get(filePath);
    if (!names) seen.set(filePath, names = new Set());
    if (names.has(exportName)) return missing();
    names.add(exportName);

    const rec = records.get(filePath)!;
    const entry = rec.explicit.get(exportName);
    if (entry?.kind === 'indirect') {
      if (entry.name !== null) return follow(entry.request, entry.name);
      if (entry.request.target === null) return deferred();
      // Node 22/24 distingue dos declaraciones export * as independientes
      // aun cuando apuntan al mismo namespace. Conservar su origen evita
      // aceptar código que falle al enlazar en esas versiones de V8.
      return { kind: 'resolved', filePath: entry.request.target, bindingName: null,
        namespaceExport: { filePath, name: exportName } };
    }
    if (entry?.kind === 'local') {
      const imp = rec.imports.get(entry.bindingName);
      // Un import nombrado reexportado es el binding original; un
      // namespace import reexportado es un binding local del módulo.
      if (imp && imp.name !== null) return follow(imp.request, imp.name);
      return { kind: 'resolved', filePath, bindingName: entry.bindingName };
    }
    if (exportName === 'default') return missing();
    let known: Extract<EcmaExportResolution, {kind: 'resolved'}> | undefined;
    let pending = false;
    for (const star of rec.stars) {
      const candidate = follow(star, exportName);
      if (candidate.kind === 'ambiguous') return candidate;
      if (candidate.kind === 'deferred') pending = true;
      if (candidate.kind !== 'resolved') continue;
      if (known && !sameBinding(known, candidate)) {
        return { kind: 'ambiguous' };
      }
      known = candidate;
    }
    return pending ? deferred() : known ?? missing();
  }
  return visit(path, name);
}

/** GetExportedNames: enumera los candidatos conocidos sin exigir que
 * todos sean importables (un star ambiguo puede existir sin consumer). */
function exportedNames(records: ReadonlyMap<string, Record>, root: string): Set<string> {
  const names = new Set<string>();
  const seen = new Set<string>();
  const queue = [root];
  for (let i = 0; i < queue.length; i++) {
    const path = queue[i];
    if (seen.has(path)) continue;
    seen.add(path);
    const rec = records.get(path)!;
    for (const name of rec.explicit.keys()) if (path === root || name !== 'default') names.add(name);
    for (const req of rec.stars) if (req.target !== null) queue.push(req.target);
  }
  return names;
}

/** Carga todo el grafo antes de enlazar, sin emitir ni evaluar un módulo.
 * Las referencias circulares son normales en ESM. La caché es por llamada
 * y los overrides absolutos preceden incluso a fileExists. */
export function linkEcmaProject(entryFile: string, host: CompatibleCompilerHost,
  overrides?: ReadonlyMap<string, string>): { project: EcmaLinkedProject; sources: ReadonlyMap<string, string> } {
  const entryPath = resolve(entryFile);
  if (!overrides?.has(entryPath) && !host.fileExists(entryPath)) {
    throw new Error(`No se encontró el archivo: '${entryFile}'`);
  }
  const records = new Map<string, Record>();
  // La identidad es por proyecto, no por instancia del compilador.
  // Los hosts virtuales no tienen por qué representar un sistema físico.
  const identities = new Map<string, string>();
  const canonicalPaths = new Map<string, string>();
  const canonical = (path: string): string => {
    const cached = canonicalPaths.get(path);
    if (cached !== undefined) return cached;
    const physical = host.canonicalPath?.(path) ?? path;
    canonicalPaths.set(path, physical);
    return physical;
  };
  const queue = [entryPath];
  const scheduled = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const path = queue[i];
    const physical = canonical(path);
    const previous = identities.get(physical);
    if (previous !== undefined && previous !== path) {
      // No certificar bindings diferentes para un mismo módulo ESM físico.
      // CLI, Vite y LSP aplican la misma política, incluso en check.
      const error = new CraftError('ModuleLinker',
        `Dos rutas del grafo compatible identifican el mismo archivo físico: '${previous}' y '${path}'`, 1, 1);
      error.filePath = path;
      throw error;
    }
    identities.set(physical, path);
    // El perfil se comprueba aun si el texto procede de un buffer.
    host.checkModule?.(path);
    const rec = collect(path, overrides?.get(path) ?? host.readFile(path));
    records.set(path, rec);
    // Las dependencias se comprueban en el lugar de la petición, no
    // con un error inventado del parser de la entrada.
    for (const req of rec.requests) {
      if (req.target === null) continue;
      if (!scheduled.has(req.target) && !overrides?.has(req.target) && !host.fileExists(req.target)) {
        const error = new CraftError('ModuleLinker', 'No se encontró el módulo: ' + req.specifier, req.line, req.column);
        error.filePath = path;
        throw error;
      }
      // Los runtimes ESM normalmente canonicalizan el importador antes
      // de resolver sus relativos. Un enlace de archivo a otra carpeta
      // puede hacer que el grafo léxico y el físico tengan otro destino.
      if (physical !== path) {
        const fromPhysical = localEcmaTarget(physical, req.specifier, false)!;
        if (canonical(fromPhysical) !== canonical(req.target)) {
          const error = new CraftError('ModuleLinker',
            `El enlace '${req.specifier}' desde '${path}' tiene un destino distinto desde su origen físico '${physical}'`,
            req.line, req.column);
          error.filePath = path;
          throw error;
        }
      }
      if (!scheduled.has(req.target)) {
        scheduled.add(req.target);
        queue.push(req.target);
      }
    }
  }

  const bindings = new Map<string, EcmaBindingCheck[]>();
  for (const rec of records.values()) {
    const checks: EcmaBindingCheck[] = [];
    bindings.set(rec.filePath, checks);
    for (const check of rec.checks) {
      const result = check.request.target === null ? deferred() : resolveName(records, check.request.target, check.name);
      if (result.kind === 'missing' || result.kind === 'ambiguous') {
        fail(rec.filePath, check.at, `Exportación ${result.kind === 'missing' ? 'inexistente' : 'ambigua'}: '${check.name}' en '${check.request.specifier}'`);
      }
      checks.push({ request: check.request, name: check.name, line: check.at.line, column: check.at.column, resolution: result });
    }
  }
  const modules = new Map<string, EcmaLinkedModule>();
  const sources = new Map<string, string>();
  for (const rec of records.values()) {
    const exports = new Map<string, EcmaExportResolution>();
    for (const name of exportedNames(records, rec.filePath)) exports.set(name, resolveName(records, rec.filePath, name));
    modules.set(rec.filePath, { filePath: rec.filePath, ast: rec.ast, requests: rec.requests, bindings: bindings.get(rec.filePath)!, exports });
    sources.set(rec.filePath, rec.source);
  }
  const project: EcmaLinkedProject = {
    entryPath, modules,
    resolveExport(filePath, name) {
      const path = resolve(filePath);
      if (!records.has(path)) throw new Error('El archivo no pertenece al grafo: ' + path);
      return resolveName(records, path, name);
    },
  };
  return { project, sources };
}
