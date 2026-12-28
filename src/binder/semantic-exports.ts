import type { BinderSpace, BinderSymbol } from './model.js';
import type { ReferenceSpace } from './reference-model.js';
import type { SemanticNamespaceTarget, SemanticResolution, SemanticStatus, SemanticSymbolTarget, SemanticTarget } from './semantic-model.js';
import { declarationResolutionError, own, spaces, type ExportEntry, type Record, type Request } from './semantic-graph.js';

type Query = {kind:'export';filePath:string;name:string;typeOnly:boolean} |
  {kind:'symbol';filePath:string;symbolId:number;indices?:readonly number[];typeOnly:boolean};
type Edge={query:Query;star:boolean};
const key=(q:Query)=>JSON.stringify(q.kind==='export'?['e',q.filePath,q.name,q.typeOnly]:
  ['s',q.filePath,q.symbolId,q.indices??null,q.typeOnly]);
const sorted=(values:Iterable<number>):readonly number[]=>Object.freeze([...new Set(values)].sort((a,b)=>a-b));
export const state=(status:SemanticStatus,target:SemanticTarget|null=null):SemanticResolution=>Object.freeze({status,target});
const resolved=(target:SemanticTarget)=>state('resolved',target);

export function symbolTarget(rec:Record,symbol:BinderSymbol,indices:readonly number[]=symbol.declarations.map((_,i)=>i),
  typeOnly=false,valueIndices?:readonly number[]):SemanticSymbolTarget {
  const declarationIndices=sorted(indices);
  const actual=Object.freeze(spaces.filter(s=>indices.some(i=>symbol.declarations[i].spaces.includes(s))));
  const valueDeclarationIndices=sorted(typeOnly?[]:valueIndices??indices.filter(i=>symbol.declarations[i].spaces.includes('value')));
  return Object.freeze({kind:'symbol',filePath:rec.filePath,symbolId:symbol.id,declarationIndices,spaces:actual,
    typeOnly,valueAvailable:valueDeclarationIndices.length>0,valueDeclarationIndices});
}
export function namespaceTarget(filePath:string,typeOnly:boolean,origin:SemanticNamespaceTarget['origin']=null):SemanticNamespaceTarget {
  return Object.freeze({kind:'module-namespace',filePath,origin:origin?Object.freeze({...origin}):null,
    spaces:Object.freeze(['value','namespace'] as const),typeOnly,valueAvailable:!typeOnly});
}
function targetKey(t:SemanticTarget):string {
  return JSON.stringify(t.kind==='symbol'?['s',t.filePath,t.symbolId]:['n',t.filePath,t.origin]);
}
function merge(records:ReadonlyMap<string,Record>,a:SemanticTarget,b:SemanticTarget):SemanticTarget {
  if(a.kind==='symbol'&&b.kind==='symbol') {
    const rec=records.get(a.filePath)!;
    return symbolTarget(rec,rec.binding.symbols[a.symbolId],[...a.declarationIndices,...b.declarationIndices],
      a.typeOnly&&b.typeOnly,[...a.valueDeclarationIndices,...b.valueDeclarationIndices]);
  }
  if(a.kind==='module-namespace'&&b.kind==='module-namespace') return namespaceTarget(a.filePath,a.typeOnly&&b.typeOnly,a.origin);
  return a;
}
export function restrictTarget(target:SemanticTarget,typeOnly:boolean):SemanticTarget {
  if(!typeOnly||target.typeOnly) return target;
  if(target.kind==='module-namespace') return namespaceTarget(target.filePath,true,target.origin);
  return Object.freeze({...target,typeOnly:true,valueAvailable:false,valueDeclarationIndices:Object.freeze([])});
}

/** ResolveExport semántico por nombre. Los estados de búsqueda incluyen
 * la restricción type-only y la contribución seleccionada, no solo el
 * nombre. Recorrer todos los destinos evita memorizar un resultado parcial
 * de una rama circular y confundir convergencia con ambigüedad. */
export function createSemanticExports(records:ReadonlyMap<string,Record>,missing:ReadonlySet<string>) {
  const cache=new Map<string,SemanticResolution>();
  function requestStatus(request:Request):SemanticStatus|undefined {
    if(request.target===null) return declarationResolutionError(request.moduleResolution)?'missing-module':'deferred-external';
    if(missing.has(request.target)||!records.has(request.target)) return 'missing-module';
  }
  type Start={query?:Query;result?:SemanticResolution};
  function remote(request:Request,name:string|null,typeOnly:boolean,origin:SemanticNamespaceTarget['origin']):Start {
    const absent=requestStatus(request);
    if(absent) return {result:state(absent)};
    const filePath=request.target!;
    return name===null?{result:resolved(namespaceTarget(filePath,typeOnly,origin))}:
      {query:{kind:'export',filePath,name,typeOnly}};
  }
  function entry(rec:Record,exportName:string,e:ExportEntry,restricted=false):Start {
    const typeOnly=restricted||e.typeOnly;
    if(e.kind==='missing') return {result:state('missing')};
    if(e.kind==='symbol') return {query:{kind:'symbol',filePath:rec.filePath,symbolId:e.symbolId,indices:e.indices,typeOnly}};
    return remote(e.request,e.name,typeOnly,{kind:'export',filePath:rec.filePath,name:exportName});
  }
  function symbolAlias(rec:Record,symbol:BinderSymbol,indices:readonly number[],typeOnly:boolean):Start|undefined {
    const aliases=indices.filter(i=>symbol.declarations[i].alias);
    if(!aliases.length) return;
    if(aliases.length!==1||indices.length!==1||symbol.declarations.length!==1) return {result:state('deferred-ambiguous')};
    const index=aliases[0],d=symbol.declarations[index].alias!;
    const restricted=typeOnly||d.typeOnly;
    if(d.kind==='esm') {
      const imports=rec.importsBySymbol.get(symbol.id)?.filter(x=>x.declarationIndex===index);
      if(!imports||imports.length!==1) return {result:state('deferred-external')};
      return remote(imports[0].request,imports[0].name,restricted,{kind:'import',filePath:rec.filePath,symbolId:symbol.id});
    }
    if(d.kind==='require') return {result:state('deferred-external')};
    const alias=rec.binding.aliasOf(symbol.id,index)?.target;
    if(!alias) return {result:state('unresolved')};
    if(alias.status==='resolved'&&alias.symbolId!==null) {
      return {query:{kind:'symbol',filePath:rec.filePath,symbolId:alias.symbolId,typeOnly:restricted||alias.typeOnly}};
    }
    // Un alias interno de entidad ya ligado puede cruzar una importación
    // nominal simple. La sintaxis legacy cualificada que depende de un
    // módulo externo a su unidad conserva su frontera I.3.M.
    if(alias.status==='deferred-external') {
      const failed=alias.failureIndex;
      const direct=failed===null?undefined:alias.segments[failed]?.symbolId;
      if(direct!==undefined&&direct!==null) {
        if(failed===d.target.length-1)
          return {query:{kind:'symbol',filePath:rec.filePath,symbolId:direct,typeOnly:restricted||alias.typeOnly}};
        // NS.Member sobre un import * as NS es exactamente una arista
        // nominal ESM, también si forma parte de un ciclo interarchivo.
        const importers=rec.importsBySymbol.get(direct);
        if(failed===d.target.length-2&&rec.binding.symbols[direct].declarations.length===1&&
          importers?.length===1&&importers[0].name===null) {
          const imp=importers[0];
          return remote(imp.request,d.target[failed+1],restricted||alias.typeOnly||imp.typeOnly,null);
        }
      }
      return {result:state('deferred-legacy-alias')};
    }
    const status:SemanticStatus=alias.status==='alias-cycle'?'cycle':
      alias.status==='missing-member'?'missing':alias.status;
    return {result:state(status)};
  }
  /** Solo un componente fuertemente conexo con una arista nominal
   * representa un ciclo de bindings; export * cíclico por sí solo no
   * convierte un nombre ausente en error circular. Kosaraju iterativo
   * también distingue diamantes y ciclos mixtos con aristas cruzadas. */
  function nominalCycle(graph:ReadonlyMap<string,{to:string;star:boolean}[]>,root:string):boolean {
    const seen=new Set([root]),finished:string[]=[];
    const reverse=new Map<string,string[]>();
    for(const [from,edges] of graph) for(const edge of edges) {
      const incoming=reverse.get(edge.to)??[];incoming.push(from);reverse.set(edge.to,incoming);
    }
    const stack=[{id:root,index:0}];
    while(stack.length) {
      const top=stack[stack.length-1],edges=graph.get(top.id)??[];
      if(top.index===edges.length) {finished.push(top.id);stack.pop();continue;}
      const next=edges[top.index++].to;
      if(!seen.has(next)) {seen.add(next);stack.push({id:next,index:0});}
    }
    const component=new Map<string,number>();
    let id=0;
    for(let i=finished.length-1;i>=0;i--) {
      const start=finished[i];if(component.has(start)) continue;
      const queue=[start];component.set(start,id);
      for(let j=0;j<queue.length;j++) for(const previous of reverse.get(queue[j])??[]) {
        if(!component.has(previous)) {component.set(previous,id);queue.push(previous);}
      }
      id++;
    }
    for(const [from,edges] of graph) for(const edge of edges) {
      if(!edge.star&&component.get(from)===component.get(edge.to)) return true;
    }
    return false;
  }
  function search(root:Query):SemanticResolution {
    const rootKey=key(root),cached=cache.get(rootKey);if(cached) return cached;
    const queue=[root],scheduled=new Set([rootKey]),graph=new Map<string,{to:string;star:boolean}[]>();
    const candidates=new Map<string,SemanticTarget>(),statuses=new Set<SemanticStatus>();
    function leaf(value:SemanticResolution):void {
      if(value.status!=='resolved'||!value.target) {statuses.add(value.status);return;}
      const id=targetKey(value.target),previous=candidates.get(id);
      candidates.set(id,previous?merge(records,previous,value.target):value.target);
    }
    for(let i=0;i<queue.length;i++) {
      const q=queue[i],id=key(q),rec=records.get(q.filePath),edges:{to:string;star:boolean}[]=[];
      graph.set(id,edges);
      function add(s:Start,star=false):void {
        if(s.result) {leaf(s.result);return;}
        const query=s.query!,next=key(query);edges.push({to:next,star});
        if(!scheduled.has(next)) {scheduled.add(next);queue.push(query);}
      }
      if(!rec) {statuses.add('missing-module');continue;}
      if(q.kind==='symbol') {
        const symbol=rec.binding.symbols[q.symbolId];
        if(!symbol) {statuses.add('unresolved');continue;}
        const indices=q.indices??symbol.declarations.map((_,i)=>i);
        const alias=symbolAlias(rec,symbol,indices,q.typeOnly);
        if(alias) add(alias);else leaf(resolved(symbolTarget(rec,symbol,indices,q.typeOnly)));
      } else {
        const explicit=rec.explicit.get(q.name);
        if(explicit?.length) for(const e of explicit) add(entry(rec,q.name,e,q.typeOnly));
        else if(q.name!=='default') for(const req of rec.stars) add(remote(req,q.name,q.typeOnly||req.typeOnly,null),true);
      }
    }
    let output:SemanticResolution;
    if(candidates.size>1||statuses.has('ambiguous')) output=state('ambiguous');
    else if(statuses.has('missing-module')) output=state('missing-module');
    else if(statuses.has('deferred-external')) output=state('deferred-external');
    else if(statuses.has('deferred-legacy-alias')) output=state('deferred-legacy-alias');
    else if(statuses.has('deferred-ambiguous')) output=state('deferred-ambiguous');
    else if(statuses.has('deferred-member')) output=state('deferred-member');
    else if(candidates.size===1) output=resolved(candidates.values().next().value!);
    else if(statuses.has('cycle')||nominalCycle(graph,rootKey)) output=state('cycle');
    else if(statuses.has('wrong-space')) output=state('wrong-space');
    else if(statuses.has('private-member')) output=state('private-member');
    else if(statuses.has('unresolved')) output=state('unresolved');
    else output=state('missing');
    cache.set(rootKey,output);return output;
  }
  function finish(start:Start):SemanticResolution {return start.result??search(start.query!);}
  function resolveExport(filePath:string,name:string,typeOnly=false):SemanticResolution {
    return search({kind:'export',filePath,name,typeOnly});
  }
  function resolveSymbol(rec:Record,id:number,typeOnly=false,indices?:readonly number[]):SemanticResolution {
    return search({kind:'symbol',filePath:rec.filePath,symbolId:id,indices,typeOnly});
  }
  function resolveEntry(rec:Record,n:string,e:ExportEntry):SemanticResolution {return finish(entry(rec,n,e));}
  function resolveRemote(req:Request,name:string|null,typeOnly:boolean,origin:SemanticNamespaceTarget['origin']=null):SemanticResolution {
    return finish(remote(req,name,typeOnly,origin));
  }
  function exportedNames(root:string):readonly string[] {
    const result=new Set<string>(),queue=[root],seen=new Set(queue);
    for(let i=0;i<queue.length;i++) {
      const path=queue[i],rec=records.get(path);if(!rec) continue;
      for(const name of rec.explicit.keys()) if(path===root||name!=='default') result.add(name);
      for(const req of rec.stars) if(req.target!==null&&records.has(req.target)&&!seen.has(req.target)) {
        seen.add(req.target);queue.push(req.target);
      }
    }
    return Object.freeze([...result].sort());
  }
  function resolveMember(target:SemanticTarget,name:string,space:ReferenceSpace):SemanticResolution {
    if(target.kind==='module-namespace') return resolveExport(target.filePath,name,target.typeOnly);
    const rec=records.get(target.filePath)!,symbol=rec.binding.symbols[target.symbolId];
    const contributions=target.declarationIndices.map(i=>symbol.declarations[i]);
    if(!contributions.some(d=>(d.kind==='namespace'||d.kind==='enum')&&(space==='any'||d.spaces.includes(space))))
      return state('deferred-member');
    const matches=new Map<number,BinderSymbol>();
    for(const table of rec.members.get(symbol.id)??[]) {
      const kind=rec.binding.scopes[table].kind==='enum-members'?'enum':'namespace';
      if(!contributions.some(d=>d.kind===kind&&(space==='any'||d.spaces.includes(space)))) continue;
      const member=own(rec,table,name);if(member) matches.set(member.id,member);
    }
    if(matches.size>1) return state('deferred-ambiguous');
    if(matches.size===1) return resolveSymbol(rec,matches.values().next().value!.id,target.typeOnly);
    if((space==='value'||space==='any')&&contributions.some(d=>d.spaces.includes('value')&&d.kind!=='namespace'&&d.kind!=='enum'))
      return state('deferred-member');
    return state(rec.privateNames.get(symbol.id)?.has(name)?'private-member':'missing');
  }
  return {resolveExport,resolveEntry,resolveSymbol,resolveRemote,exportedNames,resolveMember};
}
