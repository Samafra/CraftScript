import type { EcmaIdentifier } from '../parser/ecmascript-ast.js';
import type { BinderSpace, BinderSymbol, CompatibleBinding } from './model.js';
import type { AliasResolution, BinderReference, ReferenceDiagnostic, ReferenceOptions, ReferenceRole,
  ReferenceSegment, ReferenceSpace, ReferenceTarget, TargetStatus } from './reference-model.js';

export type ReferenceSeed = Omit<BinderReference,'target'>;
export interface ReferenceWork {
  readonly reference: ReferenceSeed;
  readonly nodes: readonly EcmaIdentifier[];
  readonly targetRole: ReferenceRole;
}
interface AliasEntry {
  symbol: BinderSymbol;
  declarationIndex: number;
  work?: ReferenceWork;
}
type Resolver = Generator<AliasEntry,ReferenceTarget,ReferenceTarget>;
const spaces: readonly BinderSpace[]=['value','type','namespace'];
const empty: readonly number[]=Object.freeze([]);
const key=(symbolId:number,index:number)=>symbolId+':'+index;
export const aliasKey=key;

/** Segunda pasada sobre las referencias léxicas. Solo las tablas
 * compartidas de namespaces y enums describen miembros estáticos;
 * nunca ascendemos por los padres al buscar una propiedad. */
export function resolveQualifiedReferences(binding: CompatibleBinding, works: readonly ReferenceWork[],
  aliasRoots: ReadonlyMap<string,EcmaIdentifier>, options: ReferenceOptions) {
  const members=new Map<number,number[]>();
  const privateNames=new Map<number,Set<string>>();
  for(const scope of binding.scopes) {
    const owner=scope.ownerSymbolId;
    if(owner===undefined) continue;
    if(scope.kind==='namespace-exports'||scope.kind==='enum-members') {
      const tables=members.get(owner)??[];tables.push(scope.id);members.set(owner,tables);
    } else if(scope.kind==='namespace-body') {
      const names=privateNames.get(owner)??new Set<string>();
      for(const binding of scope.bindings) names.add(binding.name);
      privateNames.set(owner,names);
    }
  }
  const workByRoot=new Map(works.map(w=>[w.nodes[0],w]));
  const entries: AliasEntry[]=[];
  const bySymbol=new Map<number,AliasEntry[]>();
  for(const symbol of binding.symbols) for(const [index,d] of symbol.declarations.entries()) {
    if(!d.alias) continue;
    const root=aliasRoots.get(key(symbol.id,index));
    const entry:AliasEntry={symbol,declarationIndex:index,work:root?workByRoot.get(root):undefined};
    entries.push(entry);
    const group=bySymbol.get(symbol.id)??[];group.push(entry);bySymbol.set(symbol.id,group);
  }
  const memo=new Map<AliasEntry,ReferenceTarget>();
  const cycleEntries=new Set<AliasEntry>();

  function result(role:ReferenceRole,space:ReferenceSpace,status:TargetStatus,segments:ReferenceSegment[],
    failureIndex:number|null,typeOnly=false,symbolId:number|null=null,matchedSpace:BinderSpace|null=null,
    indices:readonly number[]=empty,failureViaAlias=false):ReferenceTarget {
    return Object.freeze({status,role,space,symbolId,matchedSpace,declarationIndices:Object.freeze([...indices]),
      typeOnly,segments:Object.freeze(segments),failureIndex,failureViaAlias});
  }
  function segment(node:EcmaIdentifier,status:TargetStatus,symbol:BinderSymbol|undefined,
    target:BinderSymbol|undefined):ReferenceSegment {
    const {start,end,line,column,endLine,endColumn}=node;
    return Object.freeze({name:node.name,range:Object.freeze({start,end,line,column,endLine,endColumn}),
      symbolId:symbol?.id??null,targetSymbolId:target?.id??null,status});
  }
  function terminalSpace(ref:ReferenceSeed):ReferenceSpace {
    return ref.role==='namespace-qualifier'?'type':ref.role==='alias-target'||ref.role==='export-assignment'?'any':ref.space;
  }
  function staticOnly(role:ReferenceRole):boolean {
    return role==='type-query'||role==='computed-type-key'||role==='heritage-value';
  }
  function select(symbol:BinderSymbol,space:ReferenceSpace,role:ReferenceRole) {
    for(const matched of space==='any'?spaces:[space]) {
      const indices=symbol.declarations.flatMap((d,i)=>d.spaces.includes(matched)&&
        (role!=='predicate'||d.kind==='parameter'||d.kind==='signature-parameter')?[i]:[]);
      if(indices.length) return {matched,indices};
    }
  }
  function lookupMember(owner:BinderSymbol,name:string,space:ReferenceSpace):
    {symbol?:BinderSymbol;status:TargetStatus} {
    // Una contribución namespace solo de tipo no convierte por arte de
    // magia un const homónimo en un namespace de ejecución.
    const tableContribution=owner.declarations.some(d=>(d.kind==='enum'||d.kind==='namespace')&&
      (space==='any'||d.spaces.includes(space)));
    if(!tableContribution) return {status:'deferred-member'};
    const matches=new Map<number,BinderSymbol>();
    for(const table of members.get(owner.id)??[]) {
      for(const sp of spaces) {
        const s=binding.ownSymbol(table,name,sp);
        if(s) {matches.set(s.id,s);break;}
      }
    }
    if(matches.size===1) return {status:'resolved',symbol:matches.values().next().value!};
    if(matches.size>1) return {status:'deferred-ambiguous'};
    // Una clase/función fusionada también puede tener estáticos aún no
    // modelados. No afirmar que sus propiedades ordinarias no existen.
    if((space==='value'||space==='any')&&owner.declarations.some(d=>d.spaces.includes('value')&&
      d.kind!=='namespace'&&d.kind!=='enum')) return {status:'deferred-member'};
    return {status:privateNames.get(owner.id)?.has(name)?'private-member':'missing-member'};
  }

  function* alias(entry:AliasEntry):Resolver {
    const d=entry.symbol.declarations[entry.declarationIndex].alias!;
    if(d.kind!=='entity') return result('alias-target','any','deferred-external',[],null,d.typeOnly);
    if(!entry.work) return result('alias-target','any','unresolved',[],null,d.typeOnly);
    const resolved=yield* path(entry.work);
    return d.typeOnly&&!resolved.typeOnly?Object.freeze({...resolved,typeOnly:true}):resolved;
  }

  function* path(work:ReferenceWork):Resolver {
    const {reference:ref,nodes,targetRole:role}=work;
    const finalSpace=terminalSpace(ref);
    const segments:ReferenceSegment[]=[];
    let typeOnly=false;
    const fail=(status:TargetStatus,index:number,direct?:BinderSymbol,viaAlias=false)=> {
      segments.push(segment(nodes[index],status,direct,undefined));
      return result(role,finalSpace,status,segments,index,typeOnly,null,null,empty,viaAlias);
    };
    let direct=ref.symbolId===null?undefined:binding.symbols[ref.symbolId];
    if(ref.status!=='resolved'&&ref.status!=='deferred-alias') {
      return fail(ref.status,0,direct);
    }
    for(let i=0;i<nodes.length;i++) {
      if(!direct) return fail('unresolved',i);
      const last=i===nodes.length-1;
      const requested=last?finalSpace:
        ref.role==='namespace-qualifier'||ref.role==='alias-target'?'namespace':ref.space;
      let concrete=direct;
      const aliases=bySymbol.get(direct.id);
      if(aliases?.length) {
        // El binder conserva contribuciones potencialmente incompatibles;
        // elegir arbitrariamente una de varias daría un enlace falso.
        if(aliases.length!==1||direct.declarations.length!==1) return fail('deferred-ambiguous',i,direct);
        const declaration=direct.declarations[aliases[0].declarationIndex].alias!;
        typeOnly ||= declaration.typeOnly;
        if(typeOnly&&requested==='value'&&!staticOnly(role)) return fail('wrong-space',i,direct);
        const target:ReferenceTarget=yield aliases[0];
        typeOnly ||= target.typeOnly;
        if(typeOnly&&requested==='value'&&!staticOnly(role)) return fail('wrong-space',i,direct);
        if(target.status!=='resolved'||target.symbolId===null) return fail(target.status,i,direct,true);
        concrete=binding.symbols[target.symbolId];
      }
      const selected=select(concrete,requested,role);
      if(!selected) return fail('wrong-space',i,direct);
      segments.push(segment(nodes[i],'resolved',direct,concrete));
      if(last) return result(role,finalSpace,'resolved',segments,null,typeOnly,concrete.id,selected.matched,selected.indices);
      const next=lookupMember(concrete,nodes[i+1].name,requested);
      if(next.status!=='resolved') return fail(next.status,i+1);
      direct=next.symbol;
    }
    return result(role,finalSpace,'unresolved',segments,null,typeOnly);
  }

  /** DFS iterativo con memoización. Los generadores suspenden una ruta
   * mientras se liga un alias: no hay recursión JS proporcional a la
   * longitud de la cadena. Solo se marcan participantes del ciclo. */
  function run(generator:Resolver,entry?:AliasEntry):ReferenceTarget {
    const frames:{generator:Resolver;entry?:AliasEntry}[]=[{generator,entry}];
    const active=new Map<AliasEntry,number>();
    if(entry) active.set(entry,0);
    let input:ReferenceTarget|undefined;
    while(frames.length) {
      const frame=frames[frames.length-1];
      const next=frame.generator.next(input!);
      input=undefined;
      if(next.done) {
        if(frame.entry) {memo.set(frame.entry,next.value);active.delete(frame.entry);}
        frames.pop();input=next.value;continue;
      }
      const dependency=next.value;
      const cached=memo.get(dependency);
      if(cached) {input=cached;continue;}
      const start=active.get(dependency);
      if(start!==undefined) {
        for(let i=start;i<frames.length;i++) if(frames[i].entry) cycleEntries.add(frames[i].entry!);
        input=result('alias-target','any','alias-cycle',[],null);continue;
      }
      active.set(dependency,frames.length);frames.push({generator:alias(dependency),entry:dependency});
    }
    return input!;
  }
  for(const entry of entries) if(!memo.has(entry)) run(alias(entry),entry);
  const aliases:readonly AliasResolution[]=Object.freeze(entries.map(entry=>Object.freeze({
    symbolId:entry.symbol.id,declarationIndex:entry.declarationIndex,target:memo.get(entry)!,
  })));
  const aliasesByKey=new Map(aliases.map(a=>[key(a.symbolId,a.declarationIndex),a]));
  const cycleWorks=new Set([...cycleEntries].map(e=>e.work));
  const diagnostics:ReferenceDiagnostic[]=[];
  const targets=works.map(work=>{
    const ref=work.reference,target=run(path(work));
    let code:ReferenceDiagnostic['code']|undefined;
    const failed=target.failureIndex!==null?target.segments[target.failureIndex]:undefined;
    if(cycleWorks.has(work)) code='BINDER_ALIAS_CYCLE';
    else if((ref.status==='resolved'||ref.status==='deferred-alias')&&!target.failureViaAlias) {
      // La ausencia de una propiedad puede depender de ampliaciones o
      // prototipos. Solo se convierte en error en mundo cerrado; el uso
      // runtime de un alias inequívocamente type-only sí es un error.
      if(target.status==='wrong-space'&&(options.strictLocal||(target.typeOnly&&target.space==='value'&&!staticOnly(target.role)))) code='BINDER_TARGET_WRONG_SPACE';
      else if(options.strictLocal&&target.status==='missing-member'&&failed?.symbolId===null) code='BINDER_MISSING_MEMBER';
      else if(options.strictLocal&&target.status==='private-member'&&failed?.symbolId===null) code='BINDER_PRIVATE_MEMBER';
    }
    if(code) {
      const range=failed?.range??ref.range;
      diagnostics.push(Object.freeze({code,phase:'Binder',severity:'error',filePath:binding.filePath,
        line:range.line,column:range.column,range,referenceId:ref.id,
        message:code==='BINDER_ALIAS_CYCLE'?'Ciclo de alias internos: '+ref.path.join('.'):
          code==='BINDER_TARGET_WRONG_SPACE'?'Destino no disponible en el espacio '+target.space+': '+ref.path.join('.'):
          code==='BINDER_PRIVATE_MEMBER'?'Miembro privado no exportado: '+failed?.name:
          'Miembro no declarado en la tabla exportada: '+failed?.name}));
    }
    return target;
  });
  return {targets,aliases,diagnostics,aliasOf:(symbolId:number,index:number)=>aliasesByKey.get(key(symbolId,index))};
}
