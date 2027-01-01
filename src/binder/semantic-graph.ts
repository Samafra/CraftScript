import { resolve } from 'node:path';
import type { EcmaNode, EcmaProgram, EcmaRange, EcmaModuleName, EcmaStringLiteral } from '../parser/ecmascript-ast.js';
import type { TsImportType } from '../parser/typescript-ast.js';
import { parseCompatibleSource, parseCompatibleDeclarationSource } from '../parser/ecmascript-parser.js';
import { resolveCompatibleProgram } from './compatible-resolver.js';
import { localEcmaTarget } from '../compiler/ecmascript-linker.js';
import { compatibleLibrarySource, expandCompatibleLibraries, compatibleNodeModule } from '../compiler/compatible-libraries.js';
import { isCompatibleDeclarationFile, resolveCompatibleModule, type CompatibleModuleResolution } from '../compiler/compatible-module-resolution.js';
import type { CompatibleCompilerHost } from '../compiler/compatible-host.js';
import { CraftError } from '../utils/errors.js';
import type { BinderSpace, BinderSymbol } from './model.js';
import type { CompatibleResolution } from './reference-model.js';
import type { SemanticDiagnostic, SemanticProjectOptions, SemanticRequest } from './semantic-model.js';

export const spaces: readonly BinderSpace[]=Object.freeze(['value','type','namespace']);
export const range=(n:EcmaRange):Readonly<EcmaRange>=>Object.freeze({
  start:n.start,end:n.end,line:n.line,column:n.column,endLine:n.endLine,endColumn:n.endColumn,
});
const name=(n:EcmaModuleName):string=>n.kind==='Identifier'?n.name:n.value;
export type Request=Omit<SemanticRequest,'id'>&{id:number};
export interface ImportEntry {
  symbolId:number;declarationIndex:number;request:Request;name:string|null;typeOnly:boolean;at:Readonly<EcmaRange>;
}
export type ExportEntry =
  {kind:'symbol';symbolId:number;indices:readonly number[];typeOnly:boolean;at:Readonly<EcmaRange>;clause?:true} |
  {kind:'remote';request:Request;name:string|null;typeOnly:boolean;at:Readonly<EcmaRange>} |
  {kind:'missing';typeOnly:boolean;at:Readonly<EcmaRange>};
export interface TypeEntry {node:TsImportType;request:Request}
export interface Record {
  filePath:string;declarationFile:boolean;globalDeclarationFile:boolean;ast:EcmaProgram;binding:CompatibleResolution;requests:Request[];
  imports:ImportEntry[];importsBySymbol:Map<number,ImportEntry[]>;
  explicit:Map<string,ExportEntry[]>;stars:Request[];typeImports:TypeEntry[];
  members:Map<number,number[]>;privateNames:Map<number,Set<string>>;
}

export function own(rec:Record,scope:number,n:string):BinderSymbol|undefined {
  for(const space of spaces) {
    const symbol=rec.binding.ownSymbol(scope,n,space);
    if(symbol) return symbol;
  }
}
type RequestTarget = Pick<SemanticRequest,'target'|'moduleResolution'>;
function collect(path:string,source:string,options:SemanticProjectOptions,
  resolveRequest:(path:string,specifier:string,attributes:boolean)=>RequestTarget,globalDeclarationFile=false,builtinDeclarationFile=false):Record {
  const declarationFile=globalDeclarationFile||builtinDeclarationFile||!!options.externalDeclarations&&isCompatibleDeclarationFile(path);
  const ast=declarationFile?parseCompatibleDeclarationSource(source,path,globalDeclarationFile):parseCompatibleSource(source,path);
  const binding=resolveCompatibleProgram(ast,path,options);
  const rec:Record={filePath:path,declarationFile,globalDeclarationFile,ast,binding,requests:[],imports:[],importsBySymbol:new Map(),
    explicit:new Map(),stars:[],typeImports:[],members:new Map(),privateNames:new Map()};
  function request(node:EcmaStringLiteral,kind:Request['kind'],typeOnly:boolean,attributes:boolean):Request {
    const item:Request={id:-1,kind,specifier:node.value,...resolveRequest(path,node.value,attributes),
      typeOnly,range:range(node)};
    rec.requests.push(item);return item;
  }
  function exported(n:string,entry:ExportEntry):void {
    const existing=rec.explicit.get(n)??[];existing.push(entry);rec.explicit.set(n,existing);
  }
  // Solo contribuciones exportadas de la unidad. Las declaraciones de
  // namespaces, ambient modules y cuerpos privados no son exports ESM.
  for(const symbol of binding.symbols) {
    if(symbol.scopeId!==binding.rootScopeId) continue;
    const groups=new Map<string,number[]>();
    for(const [index,d] of symbol.declarations.entries()) {
      if(d.exportedAs===null) continue;
      const list=groups.get(d.exportedAs)??[];list.push(index);groups.set(d.exportedAs,list);
    }
    for(const [n,indices] of groups) exported(n,{kind:'symbol',symbolId:symbol.id,indices,
      typeOnly:false,at:symbol.declarations[indices[0]].range});
  }
  for(const node of ast.body) {
    switch(node.kind) {
      case 'ImportDeclaration': {
        const req=request(node.source,'import',!!node.typeOnly,node.attributes.length>0);
        for(const spec of node.specifiers) {
          const symbolId=binding.symbolOfDeclaration(spec.local);
          if(symbolId===undefined) throw new Error('Import sin símbolo del binder');
          const declarationIndex=binding.symbols[symbolId].declarations.findIndex(d=>d.range.start===spec.local.start&&d.alias?.kind==='esm');
          if(declarationIndex<0) throw new Error('Import sin contribución del binder');
          const item:ImportEntry={symbolId,declarationIndex,request:req,
            name:spec.kind==='ImportNamespaceSpecifier'?null:spec.kind==='ImportDefaultSpecifier'?'default':name(spec.imported),
            typeOnly:!!(node.typeOnly||spec.typeOnly),at:range(spec.kind==='ImportSpecifier'?spec.imported:spec.local)};
          rec.imports.push(item);
          const group=rec.importsBySymbol.get(symbolId)??[];group.push(item);rec.importsBySymbol.set(symbolId,group);
        }
        break;
      }
      case 'ExportNamedDeclaration': {
        if(node.declaration) break; // ya recogida por contribución
        const req=node.source?request(node.source,'reexport',!!node.typeOnly,node.attributes.length>0):undefined;
        for(const spec of node.specifiers) {
          const typeOnly=!!(node.typeOnly||spec.typeOnly),at=range(spec.local);
          if(req) exported(name(spec.exported),{kind:'remote',request:req,name:name(spec.local),typeOnly,at});
          else {
            const symbol=own(rec,binding.rootScopeId,name(spec.local));
            exported(name(spec.exported),symbol?{kind:'symbol',symbolId:symbol.id,
              indices:symbol.declarations.map((_,i)=>i),typeOnly,at,clause:true}:{kind:'missing',typeOnly,at});
          }
        }
        break;
      }
      case 'ExportAllDeclaration': {
        const req=request(node.source,'reexport',!!node.typeOnly,node.attributes.length>0);
        if(node.exported) exported(name(node.exported),{kind:'remote',request:req,name:null,typeOnly:!!node.typeOnly,at:range(node.exported)});
        else rec.stars.push(req);
        break;
      }
    }
  }
  // import("…") exclusivamente de tipo pertenece al grafo semántico,
  // no al grafo ESM de ejecución. No seguir ImportExpression ni require.
  const pending:unknown[]=[ast];
  while(pending.length) {
    const value=pending.pop();
    if(Array.isArray(value)) {for(let i=value.length-1;i>=0;i--) pending.push(value[i]);continue;}
    if(!value||typeof value!=='object'||!('kind' in value)) continue;
    const node=value as EcmaNode;
    if(node.kind==='TsImportType') {
      const type=node as TsImportType;
      const req=request(type.source,'import-type',true,!!type.attributes);
      rec.typeImports.push({node:type,request:req});
    }
    const children=Object.values(node);
    for(let i=children.length-1;i>=0;i--) pending.push(children[i]);
  }
  rec.requests.sort((a,b)=>a.range.start-b.range.start);
  rec.requests.forEach((req,id)=>{req.id=id;Object.freeze(req);});
  rec.typeImports.sort((a,b)=>a.node.start-b.node.start);
  for(const scope of binding.scopes) {
    if(scope.ownerSymbolId===undefined) continue;
    const owner=scope.ownerSymbolId;
    if(scope.kind==='namespace-exports'||scope.kind==='enum-members') {
      const tables=rec.members.get(owner)??[];tables.push(scope.id);rec.members.set(owner,tables);
    } else if(scope.kind==='namespace-body') {
      const names=rec.privateNames.get(owner)??new Set<string>();
      for(const b of scope.bindings) names.add(b.name);
      rec.privateNames.set(owner,names);
    }
  }
  return rec;
}
export function declarationResolutionError(resolution:CompatibleModuleResolution|undefined):boolean {
  return !!resolution&&(resolution.status==='blocked'||resolution.status==='invalid-manifest'||
    (resolution.status==='missing'&&resolution.reason!=='package-not-found'&&resolution.reason!=='local-not-found'));
}
export function diagnostic(filePath:string,at:Readonly<EcmaRange>,code:SemanticDiagnostic['code'],message:string):SemanticDiagnostic {
  return Object.freeze({code,phase:'ModuleLinker',severity:'error',filePath,line:at.line,column:at.column,range:at,message});
}
function fail(path:string,at:Readonly<EcmaRange>|undefined,message:string):never {
  const error=new CraftError('ModuleLinker',message,at?.line??1,at?.column??1);error.filePath=path;throw error;
}
/** Carga iterativa sin evaluación, usando la misma política de identidad
 * física del linker de ejecución. Los módulos ausentes se acumulan en
 * sus peticiones; los errores reales de lectura/perfil no se ocultan. */
export function loadSemanticGraph(entryFile:string,host:CompatibleCompilerHost,
  overrides:ReadonlyMap<string,string>|undefined,options:SemanticProjectOptions) {
  const entryPath=resolve(entryFile);
  if(!overrides?.has(entryPath)&&!host.fileExists(entryPath)) throw new Error("No se encontró el archivo: '"+entryFile+"'");
  const globalPaths=new Set((options.globalDeclarations??[]).map(path=>resolve(path)));
  const builtinSources=new Map<string,string>();
  const selectedLibraries=expandCompatibleLibraries(options.libraries??[]);
  for(const name of selectedLibraries) {
    const {filePath,source}=compatibleLibrarySource(name);
    if(globalPaths.has(filePath)&&!builtinSources.has(filePath)) throw new Error('Colisión de biblioteca global: '+filePath);
    globalPaths.add(filePath);builtinSources.set(filePath,source);
  }
  for(const path of globalPaths) {
    if(path===entryPath||!isCompatibleDeclarationFile(path)) throw new Error('Biblioteca global .d.* inválida: '+path);
    if(builtinSources.has(path)) {
      if(overrides?.has(path)) throw new Error('No se puede sustituir una biblioteca incorporada: '+path);
    } else if(!overrides?.has(path)&&!host.fileExists(path)) throw new Error('No se encontró la biblioteca global: '+path);
  }
  const records=new Map<string,Record>(),missing=new Set<string>(),diagnostics:SemanticDiagnostic[]=[];
  const physicalPaths=new Map<string,string>(),identities=new Map<string,string>();
  function canonical(path:string):string {
    const found=physicalPaths.get(path);if(found!==undefined) return found;
    const physical=builtinSources.has(path)?path:host.canonicalPath?.(path)??path;physicalPaths.set(path,physical);return physical;
  }
  const lookupHost:CompatibleCompilerHost={
    fileExists:path=>!!overrides?.has(path)||host.fileExists(path),
    readFile:path=>overrides?.get(path)??host.readFile(path),
    ...(host.isFile?{isFile:(path:string)=>!!overrides?.has(path)||host.isFile!(path)}:{}),
  };
  const lookupCache=new Map<string,RequestTarget>();
  function resolveRequest(path:string,specifier:string,attributes:boolean):RequestTarget {
    if(!attributes&&selectedLibraries.includes('node')) {
      const builtin=compatibleNodeModule(specifier);
      if(builtin){
        if(globalPaths.has(builtin.filePath)||overrides?.has(builtin.filePath))throw new Error('Colisión de módulo incorporado: '+builtin.filePath);
        builtinSources.set(builtin.filePath,builtin.source);
        return {target:builtin.filePath};
      }
    }
    const local=localEcmaTarget(path,specifier,attributes);
    if(!options.externalDeclarations) return {target:local};
    const declaration=isCompatibleDeclarationFile(path);
    if(declaration&&local?.endsWith('.csc')) return {target:null};
    // Fuentes .csc/.mjs existentes siguen teniendo prioridad; desde
    // .d.* no se abre una implementación como si fuese una declaración.
    if(!declaration&&local!==null&&(local.endsWith('.csc')||lookupHost.fileExists(local))) return {target:local};
    const key=JSON.stringify([path,specifier,attributes]);
    const cached=lookupCache.get(key);if(cached) return cached;
    const moduleResolution=resolveCompatibleModule(path,specifier,{mode:'types',host:lookupHost,hasAttributes:attributes,conditions:options.conditions});
    const target=moduleResolution.status==='resolved'&&moduleResolution.target&&isCompatibleDeclarationFile(moduleResolution.target)
      ?moduleResolution.target:declaration?null:local;
    const result={target,moduleResolution};lookupCache.set(key,result);return result;
  }
  const queue=[entryPath,...globalPaths],scheduled=new Set(queue);
  for(let i=0;i<queue.length;i++) {
    const path=queue[i],physical=canonical(path),previous=identities.get(physical);
    if(previous!==undefined&&previous!==path) fail(path,undefined,"Dos rutas del grafo compatible identifican el mismo archivo físico: '"+previous+"' y '"+path+"'");
    identities.set(physical,path);if(!builtinSources.has(path))host.checkModule?.(path);
    const rec=collect(path,builtinSources.get(path)??overrides?.get(path)??host.readFile(path),options,resolveRequest,globalPaths.has(path),builtinSources.has(path));records.set(path,rec);
    for(const req of rec.requests) {
      const target=req.target;
      if(target===null) {
        if(declarationResolutionError(req.moduleResolution)) diagnostics.push(diagnostic(path,req.range,'SEMANTIC_DECLARATION_RESOLUTION',
          'No se pudo resolver el contrato de declaraciones '+req.specifier+': '+req.moduleResolution!.reason));
        continue;
      }
      if(globalPaths.has(target)) fail(path,req.range,'Una biblioteca global no puede importarse como módulo: '+req.specifier);
      if(!scheduled.has(target)&&!missing.has(target)&&!overrides?.has(target)&&!builtinSources.has(target)&&!host.fileExists(target)) missing.add(target);
      if(missing.has(target)) {
        diagnostics.push(diagnostic(path,req.range,'SEMANTIC_MODULE_NOT_FOUND','No se encontró el módulo local: '+req.specifier));continue;
      }
      if(physical!==path) {
        const fromPhysical=resolveRequest(physical,req.specifier,false).target;
        if(fromPhysical===null||canonical(fromPhysical)!==canonical(target)) fail(path,req.range,"El enlace '"+req.specifier+"' tiene un destino distinto desde su origen físico '"+physical+"'");
      }
      if(!scheduled.has(target)) {scheduled.add(target);queue.push(target);}
    }
  }
  return {entryPath,records,missing,diagnostics};
}
