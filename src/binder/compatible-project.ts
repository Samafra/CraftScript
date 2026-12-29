import { resolve } from 'node:path';
import type { EcmaNode, EcmaRange } from '../parser/ecmascript-ast.js';
import type { CompatibleCompilerHost } from '../compiler/compatible-host.js';
import { nodeCompilerHost } from '../compiler/host.js';
import { diagnostic, loadSemanticGraph, own, range, spaces, type Record } from './semantic-graph.js';
import { createSemanticExports, state, symbolTarget } from './semantic-exports.js';
import type { BinderSpace } from './model.js';
import type { BinderReference, ReferenceRole, ReferenceSpace, TargetStatus } from './reference-model.js';
import type { SemanticDiagnostic, SemanticImport, SemanticImportType, SemanticModule, SemanticProject,
  SemanticProjectOptions, SemanticReference, SemanticResolution, SemanticTarget, SemanticUse } from './semantic-model.js';

const empty:readonly number[]=Object.freeze([]);
const staticValue=(role:ReferenceRole)=>role==='type-query'||role==='computed-type-key'||role==='heritage-value';
function select(target:SemanticTarget,space:ReferenceSpace,role:ReferenceRole,records:ReadonlyMap<string,Record>):
  {space:BinderSpace;indices:readonly number[]}|undefined {
  for(const s of space==='any'?spaces:[space]) {
    if(!target.spaces.includes(s)) continue;
    // Un export type conserva la posibilidad de consultar typeof de su
    // valor, pero nunca habilita una lectura/escritura runtime.
    if(s==='value'&&space!=='any'&&!staticValue(role)&&!target.valueAvailable) continue;
    if(target.kind==='module-namespace') return {space:s,indices:empty};
    const symbol=records.get(target.filePath)!.binding.symbols[target.symbolId];
    const indices=s==='value'&&space!=='any'&&!staticValue(role)?target.valueDeclarationIndices:
      target.declarationIndices.filter(i=>symbol.declarations[i].spaces.includes(s));
    if(indices.length) return {space:s,indices:Object.freeze([...indices])};
  }
}
function localStatus(status:TargetStatus) {
  return status==='alias-cycle'?'cycle':status==='missing-member'?'missing':status;
}

/** I.4.D. El grafo semántico lee también dependencias exclusivamente de
 * tipo. No llama al linker/emisor de ejecución ni efectúa inferencia. */
export function resolveCompatibleProject(entryFile:string,host:CompatibleCompilerHost=nodeCompilerHost,
  overrides?:ReadonlyMap<string,string>,options:SemanticProjectOptions={}):SemanticProject {
  const {entryPath,records,missing,diagnostics:graphDiagnostics}=loadSemanticGraph(entryFile,host,overrides,options);
  const links=createSemanticExports(records,missing);
  const diagnostics:(SemanticProject['diagnostics'][number])[]=[...graphDiagnostics];
  const modules:SemanticModule[]=[];
  function report(rec:Record,at:Readonly<EcmaRange>,code:SemanticDiagnostic['code'],message:string) {
    diagnostics.push(diagnostic(rec.filePath,at,code,message));
  }
  function checkNamed(rec:Record,at:Readonly<EcmaRange>,name:string,value:SemanticResolution,requiresValue:boolean):SemanticResolution {
    const target=value.target;
    if(value.status==='resolved'&&target&&requiresValue&&!target.valueAvailable) {
      report(rec,at,'SEMANTIC_VALUE_REQUIRED','El nombre debe importarse o exportarse solo como tipo: '+name);
      return state('wrong-space',target);
    }
    const code=value.status==='missing'||value.status==='unresolved'||value.status==='private-member'?'SEMANTIC_EXPORT_MISSING':
      value.status==='ambiguous'?'SEMANTIC_EXPORT_AMBIGUOUS':value.status==='cycle'?'SEMANTIC_EXPORT_CYCLE':
      value.status==='wrong-space'?'SEMANTIC_VALUE_REQUIRED':undefined;
    if(code) report(rec,at,code,code==='SEMANTIC_EXPORT_MISSING'?'Exportación o nombre local inexistente: '+name:
      code==='SEMANTIC_EXPORT_AMBIGUOUS'?'Exportación ambigua: '+name:
      code==='SEMANTIC_EXPORT_CYCLE'?'Ciclo de alias/reexportaciones sin destino: '+name:
      'Destino incompatible con la exportación/importación: '+name);
    return value;
  }
  function use(role:ReferenceRole,space:ReferenceSpace,resolution:SemanticResolution,failureIndex:number|null,
    matchedSpace:BinderSpace|null=null,indices:readonly number[]=empty):SemanticUse {
    return Object.freeze({role,space,resolution,matchedSpace,declarationIndices:Object.freeze([...indices]),failureIndex});
  }
  interface PathResult {use:SemanticUse;moduleMember:boolean}
  /** Resolver cada prefijo por separado: un nombre ambiguo no se
   * desambigua accidentalmente buscando un miembro de sus candidatos. */
  function path(initial:SemanticResolution,names:readonly string[],start:number,role:ReferenceRole,
    terminal:ReferenceSpace,intermediate:ReferenceSpace,initialModuleMember=false):PathResult {
    let current=initial,moduleMember=initialModuleMember;
    for(let i=start;i<names.length;i++) {
      if(current.status!=='resolved'||!current.target) return {use:use(role,terminal,current,i),moduleMember};
      const final=i===names.length-1,space=final?terminal:intermediate;
      const selected=select(current.target,space,role,records);
      if(!selected) return {use:use(role,terminal,state('wrong-space',current.target),i),moduleMember};
      if(final) return {use:use(role,terminal,current,null,selected.space,selected.indices),moduleMember};
      moduleMember=current.target.kind==='module-namespace';
      current=links.resolveMember(current.target,names[i+1],space);
    }
    return {use:use(role,terminal,current,null),moduleMember};
  }
  function reportUse(rec:Record,names:readonly string[],ranges:readonly Readonly<EcmaRange>[],result:PathResult,
    start:number,force=false):void {
    const u=result.use,index=u.failureIndex;
    if(index===null) return;
    const at=ranges[index]??ranges[0],status=u.resolution.status;
    if(!at) return;
    // Las peticiones nominales rotas se diagnostican en su import o
    // reexport, no de nuevo por cada uso. Un miembro posterior sí es
    // una búsqueda independiente. import("…") no tiene otro import.
    if(status==='wrong-space') {
      report(rec,at,'SEMANTIC_REFERENCE_WRONG_SPACE','Destino no disponible en el espacio '+u.space+': '+names.slice(0,index+1).join('.'));
    } else if((index>start||force)&&(options.strictLocal||result.moduleMember||force)) {
      if(status==='missing') report(rec,at,'SEMANTIC_MEMBER_MISSING','Miembro no exportado por el destino: '+names[index]);
      else if(status==='private-member') report(rec,at,'SEMANTIC_MEMBER_PRIVATE','Miembro privado no exportado: '+names[index]);
      else if(status==='ambiguous') report(rec,at,'SEMANTIC_EXPORT_AMBIGUOUS','Exportación ambigua: '+names[index]);
      else if(status==='cycle') report(rec,at,'SEMANTIC_EXPORT_CYCLE','Ciclo de alias/reexportaciones sin destino: '+names[index]);
    }
  }
  const globals=[...records.values()].filter(r=>r.globalDeclarationFile);
  function reference(rec:Record,ref:BinderReference):SemanticReference {
    const local=ref.target,role=local.role,space=local.space;
    let linked:SemanticUse,globalRoot:SemanticUse|undefined;
    if(local.status==='resolved'&&local.symbolId!==null) {
      const target=symbolTarget(rec,rec.binding.symbols[local.symbolId],undefined,local.typeOnly);
      linked=use(role,space,state('resolved',target),null,local.matchedSpace,local.declarationIndices);
    } else if(local.status==='deferred-external'&&local.failureIndex!==null) {
      const start=local.failureIndex,segment=local.segments[start],symbolId=segment?.symbolId;
      if(symbolId===null||symbolId===undefined) linked=use(role,space,state('deferred-external'),start);
      else {
        const initial=links.resolveSymbol(rec,symbolId,local.typeOnly);
        const intermediate=ref.role==='namespace-qualifier'||ref.role==='alias-target'?'namespace':ref.space;
        const result=path(initial,ref.path,start,role,space,intermediate);
        linked=result.use;
        // La definición original del alias ya tiene su diagnóstico si
        // su propio enlace falló. Aquí solo se diagnostican usos nuevos.
        if(initial.status==='resolved') reportUse(rec,ref.path,ref.pathRanges,result,start);
      }
    } else if(local.status==='unresolved'&&role!=='predicate'&&globals.length) {
      // Un nombre global solo participa si no hay binding léxico.
      // No fusionar contribuciones de distintos archivos: conflicto
      // en el mismo espacio se conserva como ambigüedad.
      const rootSpace=ref.path.length===1?space:
        ref.role==='namespace-qualifier'||ref.role==='alias-target'?'namespace':ref.space;
      const candidates=globals.flatMap(g=>{
        const symbol=own(g,g.binding.rootScopeId,ref.path[0]);
        if(!symbol)return [];
        const target=symbolTarget(g,symbol);
        const selected=select(target,rootSpace,role,records);
        return selected?[{target,selected}]:[];
      });
      if(candidates.length===1) {
        const {target,selected}=candidates[0];
        globalRoot=use(role,rootSpace,state('resolved',target),null,selected.space,selected.indices);
        const result=path(globalRoot.resolution,ref.path,0,role,space,rootSpace);
        linked=result.use;reportUse(rec,ref.path,ref.pathRanges,result,0);
      } else if(candidates.length>1) {
        globalRoot=use(role,rootSpace,state('ambiguous'),0);
        linked=use(role,space,state('ambiguous'),0);
        report(rec,ref.range,'SEMANTIC_GLOBAL_AMBIGUOUS','Nombre global ambiguo: '+ref.path[0]);
      } else linked=use(role,space,state(localStatus(local.status)),local.failureIndex);
    } else linked=use(role,space,state(localStatus(local.status)),local.failureIndex);
    return Object.freeze({referenceId:ref.id,...linked,...(globalRoot?{globalRoot}:{})});
  }

  for(const rec of records.values()) {
    const imports:SemanticImport[]=rec.imports.map(i=>{
      const initial=links.resolveRemote(i.request,i.name,i.typeOnly,{kind:'import',filePath:rec.filePath,symbolId:i.symbolId});
      const resolution=checkNamed(rec,i.at,i.name??'*',initial,!i.typeOnly&&!rec.declarationFile);
      return Object.freeze({symbolId:i.symbolId,declarationIndex:i.declarationIndex,requestId:i.request.id,
        importedName:i.name,typeOnly:i.typeOnly,resolution});
    });
    for(const [name,entries] of rec.explicit) for(const entry of entries) {
      // Una declaración export interface/type es una exportación de
      // tipo válida sin palabra type adicional; solo las cláusulas
      // nominales se verifican bajo verbatimModuleSyntax.
      if(entry.kind==='symbol'&&!entry.clause) continue;
      if(entry.kind==='remote'&&entry.name===null) continue;
      checkNamed(rec,entry.at,name,links.resolveEntry(rec,name,entry),!entry.typeOnly&&!rec.declarationFile);
    }
    const exports=links.exportedNames(rec.filePath).map(name=>Object.freeze({name,resolution:links.resolveExport(rec.filePath,name)}));
    const references=rec.binding.references.map(ref=>reference(rec,ref));
    // strictLocal se resuelve primero por unidad; una raíz global
    // encontrada no debe conservar un diagnóstico de nombre ausente.
    diagnostics.push(...rec.binding.diagnostics.filter(d=>d.code!=='BINDER_UNRESOLVED_REFERENCE'||!references[d.referenceId]?.globalRoot));
    const byImportType=new WeakMap<EcmaNode,SemanticImportType>();
    const importTypes=rec.typeImports.map(({node,request})=>{
      const names=node.qualifier.map(n=>n.name),role:ReferenceRole=node.isTypeOf?'type-query':'type';
      const terminal:ReferenceSpace=node.isTypeOf?'value':'type';
      // El import type es una consulta estática, no impone type-only
      // a todos los exports de su módulo: typeof puede ver su valor.
      const namespace=links.resolveRemote(request,null,false);
      let result:PathResult;
      if(!names.length) {
        if(namespace.status==='resolved'&&namespace.target) {
          const selected=select(namespace.target,terminal,role,records);
          result={use:selected?use(role,terminal,namespace,null,selected.space,selected.indices):
            use(role,terminal,state('wrong-space',namespace.target),0),moduleMember:true};
        } else result={use:use(role,terminal,namespace,0),moduleMember:true};
        reportUse(rec,[request.specifier],[request.range],result,0,true);
      } else {
        const initial=namespace.status==='resolved'&&namespace.target?links.resolveMember(namespace.target,names[0],'namespace'):namespace;
        result=path(initial,names,0,role,terminal,node.isTypeOf?'value':'namespace',true);
        reportUse(rec,names,node.qualifier.map(range),result,0,true);
      }
      const item:SemanticImportType=Object.freeze({requestId:request.id,path:Object.freeze(names),range:range(node),
        isTypeOf:node.isTypeOf,...result.use});byImportType.set(node,item);return item;
    });
    const module:SemanticModule=Object.freeze({filePath:rec.filePath,...(rec.declarationFile?{declarationFile:true as const}:{}),...(rec.globalDeclarationFile?{globalDeclarationFile:true as const}:{}),ast:rec.ast,binding:rec.binding,
      requests:Object.freeze(rec.requests),imports:Object.freeze(imports),exports:Object.freeze(exports),
      references:Object.freeze(references),importTypes:Object.freeze(importTypes),
      referenceOf(node:EcmaNode) {const ref=rec.binding.referenceOf(node);return ref?references[ref.id]:undefined;},
      importTypeOf:(node:EcmaNode)=>byImportType.get(node),
    });
    modules.push(module);
  }
  // Mantener orden determinista por módulo y rango. Evitar diagnóstico
  // exactamente duplicado de dos caminos de inspección.
  const order=new Map(modules.map((m,i)=>[m.filePath,i]));
  diagnostics.sort((a,b)=>(order.get(a.filePath!)??0)-(order.get(b.filePath!)??0)||a.range.start-b.range.start||a.range.end-b.range.end);
  const seen=new Set<string>();
  const unique=diagnostics.filter(d=>{
    const key=JSON.stringify([d.filePath,d.code,d.range.start,d.range.end,d.message]);
    if(seen.has(key)) return false;seen.add(key);return true;
  });
  const byPath=new Map(modules.map(m=>[m.filePath,m]));
  return Object.freeze({entryPath,modules:Object.freeze(modules),diagnostics:Object.freeze(unique),
    moduleOf:(filePath:string)=>byPath.get(resolve(filePath)),
    resolveExport(filePath:string,name:string) {
      const path=resolve(filePath);
      if(!byPath.has(path)) throw new Error('El archivo no pertenece al grafo: '+path);
      return links.resolveExport(path,name);
    },
  });
}
