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
  /** Condiciones adicionales del consumidor, en orden del manifiesto. */
  readonly conditions?: readonly string[];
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

/** Arrays: runtime selecciona el primer destino válido sin probar
 * existencias; types prueba alternativas declarativas locales y null bloquea. */
function select(value:unknown,mode:CompatibleModuleMode,accepted:ReadonlySet<string>,
  validate:(literal:string)=>boolean,available:(literal:string)=>boolean,depth=0):Selection {
  if(depth>32)return {kind:'deferred'};
  if(typeof value==='string')return validate(value)?{kind:'literal',value}:{kind:'invalid'};
  if(value===null)return {kind:'blocked'};
  if(Array.isArray(value)){
    if(!value.length)return {kind:'blocked'};
    let last:Selection={kind:'unmatched'};
    for(const entry of value){
      const result=select(entry,mode,accepted,validate,available,depth+1);
      if(result.kind==='deferred'||mode==='types'&&result.kind==='blocked')return result;
      if(result.kind==='literal'&&(mode==='runtime'||available(result.value)))return result;
      if(result.kind!=='unmatched')last=result;
    }
    return last.kind==='unmatched'?{kind:'blocked'}:last;
  }
  if(!record(value))return {kind:'invalid'};
  const keys=Object.keys(value);
  if(keys.some(key=>key.startsWith('.')||key.startsWith('#')||/^(?:0|[1-9]\d*)$/.test(key)))return {kind:'invalid'};
  for(const key of keys){
    if(key==='module-sync'||key==='node-addons'||(mode==='types'&&key.startsWith('types@')))return {kind:'deferred'};
    if(!accepted.has(key))continue;
    const result=select(value[key],mode,accepted,validate,available,depth+1);
    if(result.kind!=='unmatched')return result;
  }
  return {kind:'unmatched'};
}
function selectMap(map:Record<string,unknown>,subpath:string,choose:(value:unknown,capture?:string)=>Selection):Selection {
  if(Object.hasOwn(map,subpath))return choose(map[subpath]);
  const keys=Object.keys(map);
  const patterns=keys.filter(key=>key.split('*').length===2).map(key=>{
    const [prefix,suffix]=key.split('*');return {key,prefix,suffix};
  }).filter(({prefix,suffix})=>subpath.startsWith(prefix)&&subpath.endsWith(suffix)&&subpath.length>prefix.length+suffix.length)
    .sort((a,b)=>b.prefix.length-a.prefix.length||b.key.length-a.key.length);
  const best=patterns[0];
  if(best)return choose(map[best.key],subpath.slice(best.prefix.length,subpath.length-best.suffix.length));
  return keys.some(key=>key.split('*').length>2||key.endsWith('/'))?{kind:'deferred'}:{kind:'blocked'};
}
function selectExports(exports:unknown,subpath:string,choose:(value:unknown,capture?:string)=>Selection):Selection {
  if(record(exports)&&Object.keys(exports).some(key=>key.startsWith('.'))){
    if(Object.keys(exports).some(key=>key!=='.'&&!key.startsWith('./')))return {kind:'invalid'};
    return selectMap(exports,subpath,choose);
  }
  return subpath==='.'?choose(exports):{kind:'blocked'};
}
function validInternalTarget(literal:string):boolean {
  return literal.startsWith('./')&&literal.slice(2).split('/').every(safeSegment);
}
function validImportName(specifier:string):boolean {
  return specifier.startsWith('#')&&specifier.length>1&&specifier.slice(1).split('/').every(safeSegment);
}
/** Inspección opt-in de contratos explícitos instalados: no carga módulos,
 * no ejecuta package.json, no realiza red ni invoca el resolver de Node/TS.
 * Las rutas de runtime y tipos se consultan por separado. Sin inferencia,
 * ejecución de JS o backend CJS. */
export function resolveCompatibleModule(importerFile: string, specifier: string,
  options: CompatibleModuleResolutionOptions): CompatibleModuleResolution {
  const primary=resolveContract(importerFile,specifier,options);
  const request=primary.request;
  if(options.mode!=='types'||request.kind!=='package'||request.packageName.startsWith('@types/')||
    !['package-not-found','package-without-manifest','implicit-entry','implicit-declaration-not-found','unsupported-extension','legacy-subpath'].includes(primary.reason)) return primary;
  // No saltar exports bloqueados, manifiestos inválidos ni entradas
  // explícitas rotas. @types solo es un contrato alternativo de tipos.
  const name=request.packageName.startsWith('@')?request.packageName.slice(1).replace('/','__'):request.packageName;
  const fallback=resolveContract(importerFile,'@types/'+name+(request.subpath==='.'?'':request.subpath.slice(1)),options);
  const consulted=Object.freeze([...primary.consulted,...fallback.consulted]);
  if(fallback.status!=='resolved') return Object.freeze({...primary,consulted});
  return Object.freeze({...primary,status:'resolved',target:fallback.target,manifest:fallback.manifest,
    reason:'types-package-fallback',consulted});
}

function resolveContract(importerFile: string, specifier: string,
  options: CompatibleModuleResolutionOptions): CompatibleModuleResolution {
  const importer = resolve(importerFile), { mode } = options;
  if (mode !== 'runtime' && mode !== 'types') throw new TypeError('Modo de resolución no válido');
  const host = options.host ?? nodeCompilerHost;
  const request = classifyCompatibleModule(importer, specifier, options.hasAttributes);
  const accepted=new Set(['import','node','default',...(mode==='types'?['types']:[]),...(options.conditions??[]).filter(c=>c!=='require'&&c!=='types')]);
  const choice=(value:unknown,capture:string|undefined,validate:(literal:string)=>boolean):Selection=>{
    const substitute=(literal:string)=>capture===undefined?literal:literal.replaceAll('*',capture);
    const result=select(value,mode,accepted,literal=>validate(substitute(literal)),literal=>{
      // En modo types el array puede probar el siguiente contrato si
      // falta la declaración local. En runtime nunca hay fallback por IO.
      const mapped=substitute(literal);
      if(!mapped.startsWith('./')||!manifest)return true;
      const target=join(dirname(manifest),mapped.slice(2));
      const candidate=isCompatibleDeclarationFile(target)?target:declarationForJs(target);
      return candidate!==undefined&&sourceExists(candidate);
    });
    return result.kind==='literal'?{kind:'literal',value:substitute(result.value)}:result;
  };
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
  function implicitDeclaration(path:string):string|undefined {
    if (isCompatibleDeclarationFile(path)) return sourceExists(path)?path:undefined;
    const substitute=declarationForJs(path);
    if(substitute) return sourceExists(substitute)?substitute:undefined;
    // Solo nombres sin extensión; no reinterpretar .json, .css, etc.
    if(!basename(path).includes('.')) {
      for(const candidate of [path+'.d.ts',join(path,'index.d.ts')]) if(sourceExists(candidate)) return candidate;
    }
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
    } else if(!basename(path).includes('.')&&!specifier.endsWith('/')) {
      const implicit=implicitDeclaration(path);
      if(implicit) return finish('resolved','implicit-declaration',implicit);
    }
  }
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

  if(request.kind==='delegated'&&request.reason==='package-import'){
    if(!validImportName(specifier))return finish('invalid-manifest','invalid-package-import');
    let dir=dirname(importer);
    for(;;){
      if(basename(dir)==='node_modules')break;
      const scope=join(dir,'package.json');
      if(exists(scope)){manifest=scope;break;}
      const parent=dirname(dir);if(parent===dir)break;dir=parent;
    }
    if(!manifest)return finish('blocked','package-import-no-scope');
    const data=read(manifest);
    if(!record(data))return finish('invalid-manifest','invalid-package-scope');
    if(!Object.hasOwn(data,'imports'))return finish('blocked','package-import-not-defined');
    if(!record(data.imports)||Object.keys(data.imports).some(key=>!key.startsWith('#')||key==='#'||key.startsWith('#/')))
      return finish('invalid-manifest','invalid-package-imports');
    const selected=selectMap(data.imports,specifier,(value,capture)=>choice(value,capture,literal=>
      validInternalTarget(literal)||classifyCompatibleModule(manifest!,literal).kind==='package'||
      classifyCompatibleModule(manifest!,literal).kind==='delegated'&&isBuiltin(literal)));
    if(selected.kind==='blocked'||selected.kind==='unmatched')return finish('blocked','package-import-not-defined');
    if(selected.kind==='invalid')return finish('invalid-manifest','unsafe-package-import');
    if(selected.kind!=='literal')return finish('deferred','unsupported-package-import');
    const literal=selected.value;
    if(!literal.startsWith('./')){
      // Un destino de paquete bare se resuelve desde el scope que lo declara,
      // no desde el directorio de la fuente. Mantener el contrato original.
      const nested=resolveCompatibleModule(manifest,literal,options);
      consulted.push(...nested.consulted);
      return finish(nested.status,nested.status==='resolved'?'package-import-package':nested.reason,nested.target);
    }
    const target=join(dirname(manifest),literal.slice(2));
    return selectedTarget(target,'package-import-entry');
  }
  if (request.kind === 'delegated') return finish('deferred', request.reason);
  if (request.kind === 'local') return sourceExists(request.path) ? finish('resolved', 'explicit-local', request.path) : finish('missing', 'local-not-found');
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
        if(mode==='types') {
          const index=join(packageDir,'index.d.ts');
          const candidate=request.subpath==='.'?(sourceExists(index)?index:undefined):implicitDeclaration(join(packageDir,request.subpath.slice(2)));
          if(candidate) return finish('resolved','implicit-declaration',candidate);
        }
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
  if (exported) selected = selectExports(data.exports,request.subpath,(value,capture)=>choice(value,capture,validInternalTarget));
  else {
    if(mode==='types'&&Object.hasOwn(data,'typesVersions')){
      const versions=data.typesVersions;
      if(!record(versions))return finish('invalid-manifest','invalid-types-versions');
      if(Object.keys(versions).length!==1||!Object.hasOwn(versions,'*'))return finish('deferred','types-versions');
      const map=versions['*'];
      if(!record(map))return finish('invalid-manifest','invalid-types-versions');
      const mainField=Object.hasOwn(data,'types')?'types':Object.hasOwn(data,'typings')?'typings':Object.hasOwn(data,'main')?'main':undefined;
      const main=mainField===undefined?'index':data[mainField];
      if(typeof main!=='string')return finish('invalid-manifest','invalid-entry');
      const key=(request.subpath==='.'?main:request.subpath.slice(2)).replace(/^\.\//,'');
      if(!key.split('/').every(safeSegment))return finish('invalid-manifest','unsafe-types-versions');
      let mapped=false;
      const selection=selectMap(map,key,(value,capture)=>{
        mapped=true;
        if(!Array.isArray(value)||!value.every(v=>typeof v==='string'))return {kind:'invalid'};
        for(const candidate of value){
          const relative=(capture===undefined?candidate:candidate.replaceAll('*',capture)).replace(/^\.\//,'');
          if(!relative.split('/').every(safeSegment))return {kind:'invalid'};
          const target=implicitDeclaration(join(dirname(manifest!),relative));
          if(target)return {kind:'literal',value:target};
        }
        return {kind:'unmatched'};
      });
      if(selection.kind==='literal')return finish('resolved','types-versions-wildcard',selection.value);
      if(selection.kind==='invalid')return finish('invalid-manifest','unsafe-types-versions');
      if(mapped||selection.kind==='deferred')return finish('deferred','types-versions');
      // Sin patrón aplicable se mantiene la resolución legacy normal.
    }
    if(request.subpath!=='.') {
      if(mode==='types') {
        const candidate=implicitDeclaration(join(dirname(manifest),request.subpath.slice(2)));
        if(candidate)return finish('resolved','implicit-declaration',candidate);
      }
      return finish('deferred','legacy-subpath');
    }
    const field=mode==='runtime'?'main':Object.hasOwn(data,'types')?'types':Object.hasOwn(data,'typings')?'typings':'main';
    if(!Object.hasOwn(data,field)){
      if(mode==='types'){
        const candidate=join(dirname(manifest),'index.d.ts');
        if(sourceExists(candidate))return finish('resolved','implicit-declaration',candidate);
      }
      return finish('deferred','implicit-entry');
    }
    selected=typeof data[field]==='string'?{kind:'literal',value:data[field]}:{kind:'invalid'};
  }
  if (selected.kind === 'blocked') return finish('blocked', 'not-exported');
  if (selected.kind === 'invalid') return finish('invalid-manifest', 'invalid-entry');
  if (selected.kind !== 'literal') return finish('deferred', 'unsupported-export');
  const literal = selected.value;
  const relative = literal.startsWith('./') ? literal.slice(2) : literal;
  if ((exported && !literal.startsWith('./')) || !relative.split('/').every(safeSegment))
    return finish('invalid-manifest', 'unsafe-entry');
  const target=join(dirname(manifest),relative);
  return selectedTarget(target,'explicit-package-entry',!exported);

  function selectedTarget(target:string,reason:string,allowImplicit=false):CompatibleModuleResolution {
    if(mode==='types'&&!isCompatibleDeclarationFile(target)){
      const candidate=declarationForJs(target);
      if(candidate)return sourceExists(candidate)?finish('resolved','declaration-substitution',candidate):
        finish('deferred','implicit-declaration-not-found');
      if(allowImplicit){
        const implicit=implicitDeclaration(target);
        if(implicit)return finish('resolved','implicit-declaration',implicit);
      }
      return finish('deferred','unsupported-extension');
    }
    if(mode==='runtime'&&!/\.(?:mjs|js|cjs)$/.test(target))return finish('deferred','unsupported-extension');
    return sourceExists(target)?finish('resolved',reason,target):finish('missing','entry-not-found');
  }
}
