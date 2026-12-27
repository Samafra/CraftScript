import type { TsKeyword } from '../parser/typescript-ast.js';
import type { CompatibleType, CompatibleTypeId, CompatibleTypeFact, CompatibleDeferredReason, CompatibleAssignability,
  CompatibleProperty, CompatibleTupleElement, CompatiblePredicate, CompatibleSignatureType, CompatibleSignatureParameter, CompatibleClassMember, CompatibleClassInstanceType, CompatibleClassConstructorType, CompatibleTypeParameter, CompatibleGenericType, CompatibleOverloadType, CompatibleMappedType, CompatibleInferBinding, CompatibleStringIntrinsic } from './compatible-type-model.js';

const keywords: readonly TsKeyword[] = ['any','unknown','never','void','undefined','null','boolean','number','string','bigint','symbol','object'];
const primitive=new Set<TsKeyword>(['number','string','boolean','bigint','symbol','null','undefined','void']);
const all=(results:readonly CompatibleAssignability[]):CompatibleAssignability=>
  results.includes('no')?'no':results.includes('deferred')?'deferred':'yes';
const some=(results:readonly CompatibleAssignability[]):CompatibleAssignability=>
  results.includes('yes')?'yes':results.includes('deferred')?'deferred':'no';
type Shape = readonly CompatibleProperty[];
// Los tipos de las librerías y prototipos aún no forman parte del grafo.
// Los nombres estándar no justifican un rechazo por ausencia en una
// forma cerrada o en la proyección de miembros de una clase.
const objectPrototypeNames=new Set(['constructor','toString','toLocaleString','valueOf','hasOwnProperty','isPrototypeOf','propertyIsEnumerable']);
const functionPrototypeNames=new Set(['apply','call','bind','name','length','arguments','caller','prototype']);
export function isUnmodeledPrototypeMember(name:string,functionSide=false):boolean {
  return objectPrototypeNames.has(name)||functionSide&&functionPrototypeNames.has(name);
}

/** Interner privado de un análisis: la identidad no depende del orden de
 * propiedades ni alternativas, ni de las etiquetas sintácticas de tupla. */
export function createCompatibleTypeTable() {
  const types: CompatibleType[]=[];
  const ids=new Map<string,CompatibleTypeId>();
  function intern(key:string, make:(id:number)=>CompatibleType):number {
    const known=ids.get(key);if(known!==undefined)return known;
    const id=types.length;types.push(Object.freeze(make(id)));ids.set(key,id);return id;
  }
  const recursiveBodies=new Map<string,number>();
  const recursiveKey=(declarationId:string,args:readonly number[])=>JSON.stringify([declarationId,args]);
  function recursiveReference(declarationId:string,name:string,typeArgumentIds:readonly number[]):number {
    if(firstDeferred(typeArgumentIds)!==undefined)return deferred('generic');
    const args=Object.freeze([...typeArgumentIds]),key=recursiveKey(declarationId,args);
    return intern('recursive-ref:'+key,id=>({id,kind:'recursive-ref',declarationId,name,typeArgumentIds:args}));
  }
  function recursive(declarationId:string,name:string,typeArgumentIds:readonly number[],bodyTypeId:number):number {
    if(types[bodyTypeId].kind==='deferred')return bodyTypeId;
    if(firstDeferred(typeArgumentIds)!==undefined)return deferred('generic');
    const args=Object.freeze([...typeArgumentIds]),key=recursiveKey(declarationId,args),prior=recursiveBodies.get(key);
    if(prior!==undefined&&prior!==bodyTypeId)return deferred('generic');
    recursiveBodies.set(key,bodyTypeId);
    return intern('recursive:'+key,id=>({id,kind:'recursive',declarationId,name,typeArgumentIds:args,bodyTypeId}));
  }
  /** Una apertura, no expansión ilimitada. Una referencia sin cuerpo
   * conocido conserva su identidad y nunca se presume compatible. */
  function unfold(id:number):number {
    const t=types[id];
    return t.kind==='recursive'?t.bodyTypeId:t.kind==='recursive-ref'?recursiveBodies.get(recursiveKey(t.declarationId,t.typeArgumentIds))??id:id;
  }
  function keyword(name:TsKeyword):number {
    return intern('keyword:'+name,id=>({id,kind:'keyword',name}));
  }
  for(const name of keywords) keyword(name);
  function literal(literalKind:'number'|'string'|'boolean'|'bigint',value:number|string|boolean):number {
    if(literalKind==='number'&&!Number.isFinite(value))return deferred('unsupported-syntax');
    const normalized=literalKind==='number'&&Object.is(value,-0)?0:value;
    return intern('literal:'+literalKind+':'+JSON.stringify(normalized),id=>({id,kind:'literal',literalKind,value:normalized}));
  }
  function deferred(reason:CompatibleDeferredReason):number {
    return intern('deferred:'+reason,id=>({id,kind:'deferred',reason}));
  }
  const fact=(typeId:number,widening=false,flowSensitive=false):CompatibleTypeFact=>Object.freeze({typeId,widening,flowSensitive});
  function widen(f:CompatibleTypeFact):CompatibleTypeFact {
    const t=types[f.typeId];
    return t.kind==='literal'&&f.widening?fact(keyword(t.literalKind),false,f.flowSensitive):f;
  }
  function firstDeferred(members:readonly number[]):number|undefined {
    return members.find(id=>types[id].kind==='deferred');
  }
  const isKw=(id:number,name:TsKeyword)=>{const t=types[id];return t.kind==='keyword'&&t.name===name;};
  function alternatives(kind:'union'|'intersection',input:readonly number[]):number[] {
    const set=new Set<number>();
    for(const id of input) {
      const t=types[id];
      if(t.kind===kind)for(const m of t.members)set.add(m);else set.add(id);
    }
    return [...set].sort((a,b)=>a-b);
  }
  function combine(kind:'union'|'intersection',members:readonly number[]):number {
    if(members.length===1)return members[0];
    const frozen=Object.freeze([...members]);
    return intern(kind+':'+members.join(','),id=>({id,kind,members:frozen}));
  }
  function union(input:readonly number[]):number {
    const unknown=firstDeferred(input);if(unknown!==undefined)return unknown;
    let members=alternatives('union',input);
    if(members.includes(keyword('any')))return keyword('any');
    if(members.includes(keyword('unknown')))return keyword('unknown');
    const booleans=members.filter(id=>{const t=types[id];return t.kind==='literal'&&t.literalKind==='boolean';});
    if(booleans.length===2)members=[...members,keyword('boolean')].sort((a,b)=>a-b);
    const set=new Set(members);
    members=[...set].filter(id=>{
      const t=types[id];
      return !isKw(id,'never')&&!(t.kind==='literal'&&set.has(keyword(t.literalKind)));
    });
    return members.length?combine('union',members):keyword('never');
  }
  function primitiveKind(id:number):TsKeyword|undefined {
    const t=types[id];
    return t.kind==='literal'?t.literalKind:t.kind==='keyword'&&primitive.has(t.name)?t.name:undefined;
  }
  function intersection(input:readonly number[]):number {
    const unknown=firstDeferred(input);if(unknown!==undefined)return unknown;
    let members=alternatives('intersection',input).filter(id=>!isKw(id,'unknown'));
    if(members.includes(keyword('never')))return keyword('never');
    if(members.includes(keyword('any')))return keyword('any');
    // Distribución acotada: (1 | 2) & 2 => 2. No expandir productos
    // combinatorios arbitrarios; el nodo de intersección sigue siendo válido.
    const choices=members.map(id=>{const t=types[id];return t.kind==='union'?t.members:[id];});
    let size=1;
    for(const c of choices){size*=c.length;if(size>64)break;}
    if(size>1&&size<=64&&members.length<=64) {
      let products:number[][]=[[]];
      for(const choice of choices)products=products.flatMap(row=>choice.map(id=>[...row,id]));
      return union(products.map(row=>intersection(row)));
    }
    // La intersección de primitivos incompatibles es never, no un
    // objeto nominal. Las marcas estructurales de primitivos se conservan.
    let p:number|undefined;
    for(const id of members) {
      const kind=primitiveKind(id);if(!kind)continue;
      if(p===undefined){p=id;continue;}
      const prior=primitiveKind(p)!;
      if((prior==='void'&&kind==='undefined')||(prior==='undefined'&&kind==='void')){p=keyword('undefined');continue;}
      if(prior!==kind)return keyword('never');
      if(types[p].kind==='literal'&&types[id].kind==='literal'&&p!==id)return keyword('never');
      if(types[id].kind==='literal')p=id;
    }
    if(p!==undefined) {
      if(members.includes(keyword('object')))return keyword('never');
      const selected=p;members=members.filter(id=>!primitiveKind(id)||id===selected);
      if(!members.includes(selected))members.push(selected);
    }
    if(members.some(id=>['array','tuple'].includes(types[id].kind)))members=members.filter(id=>!isKw(id,'object'));
    members.sort((a,b)=>a-b);
    return members.length?combine('intersection',members):keyword('unknown');
  }
  function array(elementTypeId:number,readonly=false):number {
    if(types[elementTypeId].kind==='deferred')return elementTypeId;
    return intern('array:'+elementTypeId+':'+readonly,id=>({id,kind:'array',elementTypeId,readonly}));
  }
  function tuple(elements:readonly CompatibleTupleElement[],readonly=false):number {
    const unknown=firstDeferred(elements.map(e=>e.typeId));if(unknown!==undefined)return unknown;
    const frozen=Object.freeze(elements.map(e=>Object.freeze({typeId:e.typeId,optional:e.optional})));
    return intern('tuple:'+JSON.stringify(frozen)+':'+readonly,id=>({id,kind:'tuple',elements:frozen,readonly}));
  }
  function signature(kind:CompatibleSignatureType['kind'],parameters:readonly CompatibleSignatureParameter[],
    returnTypeId:number,method=false,abstract=false,predicate?:CompatiblePredicate):number {
    const unknown=firstDeferred([...parameters.map(p=>p.typeId),returnTypeId,...(predicate?.typeId===undefined?[]:[predicate.typeId])]);if(unknown!==undefined)return unknown;
    if(parameters.some((p,i)=>p.rest&&(i!==parameters.length-1||types[p.typeId].kind!=='array'&&!(types[p.typeId].kind==='type-parameter'&&(types[p.typeId] as CompatibleTypeParameter).inferred))))
      return deferred('unsupported-syntax');
    const frozen=Object.freeze(parameters.map(p=>Object.freeze({typeId:p.typeId,optional:p.optional,rest:p.rest})));
    const contract=predicate?Object.freeze({...predicate}):undefined;
    return intern(kind+':'+JSON.stringify(frozen)+':'+returnTypeId+':'+method+':'+abstract+(contract?':'+JSON.stringify(contract):''),
      id=>({id,kind,parameters:frozen,returnTypeId,method,abstract,...(contract?{predicate:contract}:{})}));
  }
  function typeParameter(data:Omit<CompatibleTypeParameter,'id'|'kind'>):number {
    const unknown=firstDeferred([data.constraintTypeId,data.defaultTypeId].filter((v):v is number=>v!==undefined));
    if(unknown!==undefined)return unknown;
    return intern('type-parameter:'+data.declarationId,id=>({id,kind:'type-parameter',...data}));
  }
  function generic(category:CompatibleGenericType['category'],parameterTypeIds:readonly number[],bodyTypeId:number):number {
    const unknown=firstDeferred([...parameterTypeIds,bodyTypeId]);if(unknown!==undefined)return unknown;
    if(parameterTypeIds.some(id=>types[id].kind!=='type-parameter'))return deferred('generic');
    const frozen=Object.freeze([...parameterTypeIds]);
    return intern('generic:'+category+':'+frozen.join(',')+':'+bodyTypeId,id=>({id,kind:'generic',category,parameterTypeIds:frozen,bodyTypeId}));
  }
  const symbolic=(t:CompatibleType)=>t.kind==='keyof'||t.kind==='indexed-access'||t.kind==='mapped'||t.kind==='template-literal'||t.kind==='key-conditional'||t.kind==='string-intrinsic';
  /** Solo operadores que aún dependen de identidades léxicas necesitan
   * representación simbólica. No convertir una biblioteca ausente ni
   * una forma concreta indecidible en un operador resuelto. */
  function dependsOnParameter(root:number,ignored:ReadonlySet<number>=new Set()):boolean {
    const seen=new Set<number>(),pending=[root];let budget=4096;
    while(pending.length){
      if(--budget<0)return false;
      const id=pending.pop()!;if(seen.has(id)||ignored.has(id))continue;seen.add(id);
      const t=types[id];
      if(t.kind==='recursive'||t.kind==='recursive-ref'){pending.push(...t.typeArgumentIds);if(t.kind==='recursive')pending.push(t.bodyTypeId);continue;}
      if(t.kind==='class-instance'||t.kind==='class-constructor'){pending.push(...(t.typeArgumentIds??[]));continue;}
      if(t.kind==='template-literal'){pending.push(...t.substitutions);continue;}
      if(t.kind==='string-intrinsic'){pending.push(t.operandTypeId);continue;}
      if(t.kind==='type-parameter'||symbolic(t))return true;
      switch(t.kind){
        case 'union':case 'intersection':for(const m of t.members)pending.push(m);break;
        case 'array':pending.push(t.elementTypeId);break;
        case 'tuple':for(const e of t.elements)pending.push(e.typeId);break;
        case 'object':
          for(const p of t.properties)pending.push(p.typeId);
          if(t.callSignatureId!==undefined)pending.push(t.callSignatureId);
          if(t.constructSignatureId!==undefined)pending.push(t.constructSignatureId);
          break;
        case 'function':case 'constructor':
          for(const p of t.parameters)pending.push(p.typeId);pending.push(t.returnTypeId);
          if(t.predicate?.typeId!==undefined)pending.push(t.predicate.typeId);
          break;
      }
    }
    return false;
  }
  /** Sustitución estructural de un DAG, sin mutar plantillas. El límite
   * no convierte expansiones excesivas en incompatibilidades. */
  function substitute(root:number,bindings:ReadonlyMap<number,number>,budget={remaining:4096},startDepth=0):number {
    const cache=new Map<number,number>();
    function walk(id:number,depth:number):number {
      const bound=bindings.get(id);if(bound!==undefined)return bound;
      const cached=cache.get(id);if(cached!==undefined)return cached;
      if(depth>128||--budget.remaining<0)return deferred('generic');
      const t=types[id],sub=(child:number)=>walk(child,depth+1);
      let result=id;
      switch(t.kind){
        case 'generic':result=deferred('generic');break; // no capturar parámetros de otra plantilla
        case 'overload':result=overload(t.signatureKind,t.signatureTypeIds.map(sub),t.literalPriority);break;
        case 'recursive-ref':result=recursiveReference(t.declarationId,t.name,t.typeArgumentIds.map(sub));break;
        case 'recursive':result=recursive(t.declarationId,t.name,t.typeArgumentIds.map(sub),sub(t.bodyTypeId));break;
        case 'class-instance':case 'class-constructor': {
          if(t.typeArgumentIds===undefined)break;
          const args=t.typeArgumentIds.map(sub);
          if(firstDeferred(args)!==undefined){result=deferred('generic');break;}
          const baseTypeId=t.baseTypeId===undefined?undefined:sub(t.baseTypeId);
          if(baseTypeId!==undefined&&types[baseTypeId].kind!==t.kind){result=deferred('generic');break;}
          const {id:_id,kind:_kind,...original}=t;
          const data={...original,typeArgumentIds:args,members:t.members.map(m=>({...m,typeId:sub(m.typeId)})),
            ...(baseTypeId===undefined?{}:{baseTypeId})};
          if(t.kind==='class-instance')result=classInstance(data);
          else {
            const instanceTypeId=sub(t.instanceTypeId);
            if(types[instanceTypeId].kind!=='class-instance'){result=deferred('generic');break;}
            result=classConstructor({...data,instanceTypeId,constructSignatureId:sub(t.constructSignatureId),
              constructorVisibility:t.constructorVisibility});
          }
          break;
        }
        case 'keyof':result=keyof(sub(t.operandTypeId));break;
        case 'indexed-access':result=indexedAccess(sub(t.objectTypeId),sub(t.indexTypeId)).typeId;break;
        case 'string-intrinsic':result=stringIntrinsic(t.operation,sub(t.operandTypeId));break;
        case 'template-literal':result=templateLiteral(t.quasis,t.substitutions.map(sub),budget);break;
        case 'key-conditional': {
          const check=sub(t.checkTypeId),c=types[check],parameter=t.parameterTypeId;
          const evaluate=(member:number,local:Map<number,number>,pending:boolean)=>{
            for(const binding of t.inferBindings??[])local.delete(binding.parameterTypeId);
            const each=(id:number)=>substitute(id,local,budget,depth+1);
            const inferred=t.inferBindings?.map(b=>({...b,...(b.constraintTypeId===undefined?{}:{constraintTypeId:each(b.constraintTypeId)})}));
            return keyConditional(member,each(t.extendsTypeId),each(t.trueTypeId),each(t.falseTypeId),
              pending,pending?parameter:undefined,inferred,budget,depth+1);
          };
          if(parameter!==undefined){
            // Conservar la ligadura original al reenviar F<X,X>.
            if(dependsOnParameter(check)){
              const local=new Map(bindings);local.delete(parameter);
              result=evaluate(check,local,true);
            }else{
              const parts=(c.kind==='union'?c.members:isKw(check,'never')?[]:[check]).flatMap(id=>isKw(id,'boolean')?[literal('boolean',true),literal('boolean',false)]:[id]);
              if(parts.length>256){result=deferred('generic');break;}
              result=union(parts.map(member=>{
                const local=new Map(bindings);local.set(parameter,member);
                return evaluate(member,local,false);
              }));
            }
          }else result=evaluate(check,new Map(bindings),false);
          break;
        }
        case 'mapped':result=mapped({...t,constraintTypeId:sub(t.constraintTypeId),
          sourceTypeId:t.sourceTypeId===undefined?undefined:sub(t.sourceTypeId)},bindings,budget,depth+1,t.sourceTypeId);break;
        case 'union':result=union(t.members.map(sub));break;
        case 'intersection':result=intersection(t.members.map(sub));break;
        case 'array':result=array(sub(t.elementTypeId),t.readonly);break;
        case 'tuple':result=tuple(t.elements.map(e=>({...e,typeId:sub(e.typeId)})),t.readonly);break;
        case 'object':result=object(t.properties.map(p=>({...p,typeId:sub(p.typeId)})),
          t.callSignatureId===undefined?undefined:sub(t.callSignatureId),t.constructSignatureId===undefined?undefined:sub(t.constructSignatureId));break;
        case 'function':case 'constructor':result=signature(t.kind,t.parameters.map(p=>({...p,typeId:sub(p.typeId)})),
          sub(t.returnTypeId),t.method,t.abstract,t.predicate?{...t.predicate,...(t.predicate.typeId===undefined?{}:{typeId:sub(t.predicate.typeId)})}:undefined);break;
      }
      cache.set(id,result);return result;
    }
    return walk(root,startDepth);
  }
  /** Expansión cartesiana acotada de plantillas de nombre. Los
   * patrones abiertos (string, number, etc.) no son conjuntos finitos. */
  function templateLiteral(quasis:readonly string[],substitutions:readonly number[],budget={remaining:4096}):number {
    if(quasis.length!==substitutions.length+1||substitutions.length>64)return deferred('unsupported-syntax');
    const parts:string[][]=[];let pending=false,open=false;
    for(const id of substitutions){
      const t=types[id],members=t.kind==='union'?t.members:isKw(id,'never')?[]:[id];
      if(members.length>256)return deferred('unsupported-syntax');
      const values:string[]=[];
      for(const member of members){
        const m=types[member];
        if(m.kind==='literal')values.push(String(m.value));
        else if(isKw(member,'null')||isKw(member,'undefined'))values.push((m as {name:string}).name);
        else if(isKw(member,'boolean'))values.push('true','false');
        else if(isKw(member,'string')&&substitutions.length===1&&members.length===1)open=true;
        else if(dependsOnParameter(member))pending=true;
        else return deferred('unsupported-syntax');
      }
      parts.push(values);
    }
    if(open&&!quasis[0]&&!quasis[1])return keyword('string');
    if(pending||open){
      const qs=Object.freeze([...quasis]),subs=Object.freeze([...substitutions]);
      return intern('template-literal:'+JSON.stringify([qs,subs]),id=>({id,kind:'template-literal',quasis:qs,substitutions:subs}));
    }
    let rows=[quasis[0]];
    for(let i=0;i<parts.length;i++){
      const count=rows.length*parts[i].length;
      if(count>256||(budget.remaining-=count)<0)return deferred('generic');
      rows=rows.flatMap(prefix=>parts[i].map(value=>prefix+value+quasis[i+1]));
      if(rows.some(row=>row.length>4096))return deferred('unsupported-syntax');
    }
    if(rows.some(row=>row.length>4096))return deferred('unsupported-syntax');
    return union(rows.map(row=>literal('string',row)));
  }
  /** Transformaciones de strings finitos; los patrones y string
   * abierto no se convierten en conjuntos enumerados. */
  function stringIntrinsic(operation:CompatibleStringIntrinsic,operandTypeId:number):number {
    const t=types[operandTypeId];
    if(dependsOnParameter(operandTypeId))return intern('string-intrinsic:'+operation+':'+operandTypeId,id=>({id,kind:'string-intrinsic',operation,operandTypeId}));
    if(isKw(operandTypeId,'never'))return operandTypeId;
    const ids=t.kind==='union'?t.members:[operandTypeId];
    if(ids.length>256)return deferred('unsupported-syntax');
    return union(ids.map(id=>{
      const value=types[id];
      if(value.kind!=='literal'||value.literalKind!=='string')return deferred('unsupported-syntax');
      const text=String(value.value);
      const out=operation==='Uppercase'?text.toUpperCase():operation==='Lowercase'?text.toLowerCase():
        operation==='Capitalize'?text.charAt(0).toUpperCase()+text.slice(1):text.charAt(0).toLowerCase()+text.slice(1);
      return out.length<=4096?literal('string',out):deferred('unsupported-syntax');
    }));
  }
  /** Inferencia de un patrón cerrado. No inventar candidatos en
   * posiciones ambiguas, patrones repetidos o uniones no distribuidas. */
  function inferPattern(actual:number,pattern:number,bindings:readonly CompatibleInferBinding[],budget:{remaining:number}):
    {relation:CompatibleAssignability;captures:Map<number,number>} {
    const captures=new Map<number,number>(),parameters=new Map(bindings.map(b=>[b.parameterTypeId,b]));
    const localIds=new Set(parameters.keys());
    const bind=(id:number,value:number):CompatibleAssignability=>{
      const prior=captures.get(id),bound=parameters.get(id)?.constraintTypeId;
      if(prior!==undefined&&prior!==value)return 'deferred';
      if(bound!==undefined){
        if(dependsOnParameter(bound))return 'deferred';
        const relation=assignable(value,bound);if(relation!=='yes')return relation;
      }
      captures.set(id,value);return 'yes';
    };
    function hasLocal(id:number,depth=0):boolean {
      if(depth>64||--budget.remaining<0)return true;
      if(localIds.has(id))return true;
      const t=types[id],sub=(child:number)=>hasLocal(child,depth+1);
      switch(t.kind){
        case 'array':return sub(t.elementTypeId);
        case 'tuple':return t.elements.some(e=>sub(e.typeId));
        case 'object':return t.properties.some(p=>sub(p.typeId))||t.callSignatureId!==undefined&&sub(t.callSignatureId)||t.constructSignatureId!==undefined&&sub(t.constructSignatureId);
        case 'function':case 'constructor':return t.parameters.some(p=>sub(p.typeId))||sub(t.returnTypeId);
        case 'union':case 'intersection':return t.members.some(sub);
        case 'template-literal':return t.substitutions.some(sub);
        case 'string-intrinsic':return sub(t.operandTypeId);
        default:return false;
      }
    }
    function match(a:number,p:number,depth=0):CompatibleAssignability {
      if(depth>64||--budget.remaining<0)return 'deferred';
      if(localIds.has(p))return bind(p,a);
      if(!hasLocal(p))return assignable(a,p);
      const from=types[a],to=types[p],next=(a:number,p:number)=>match(a,p,depth+1);
      if(from.kind==='deferred'||from.kind==='union'||from.kind==='intersection'||isKw(a,'any')||isKw(a,'never'))return 'deferred';
      if(to.kind==='array'){
        if(from.kind!=='array'&&from.kind!=='tuple')return from.kind==='keyword'&&['number','string','boolean','bigint','null','undefined','unknown'].includes(from.name)?'no':'deferred';
        if(from.readonly&&!to.readonly)return 'no';
        const element=from.kind==='array'?from.elementTypeId:union(from.elements.map(e=>e.optional?union([e.typeId,keyword('undefined')]):e.typeId));
        return next(element,to.elementTypeId);
      }
      if(to.kind==='tuple'){
        if(from.kind!=='tuple')return from.kind==='array'?'no':'deferred';
        if(from.readonly&&!to.readonly)return 'no';
        if(to.elements.some(e=>e.optional)||from.elements.some(e=>e.optional))return 'deferred';
        if(from.elements.length!==to.elements.length)return 'no';
        return all(to.elements.map((e,i)=>next(from.elements[i].typeId,e.typeId)));
      }
      if(to.kind==='object'){
        if(from.kind!=='object'||to.callSignatureId!==undefined||to.constructSignatureId!==undefined||to.properties.some(p=>p.optional))return 'deferred';
        const found=new Map(from.properties.map(p=>[p.name,p]));
        return all(to.properties.map(p=>{
          const f=found.get(p.name);
          if(!f)return isUnmodeledPrototypeMember(p.name)?'deferred':'no';
          return f.optional?'no':next(f.typeId,p.typeId);
        }));
      }
      if(to.kind==='function'||to.kind==='constructor'){
        const f=signatureOf(a,to.kind);
        if(f===null||f?.predicate||to.predicate||f?.abstract&&!to.abstract)return 'deferred';
        if(!f)return isKw(a,'object')?'deferred':'no';
        const first=to.parameters[0];
        let parametersRelation:CompatibleAssignability='yes';
        if(to.parameters.length===1&&first.rest&&localIds.has(first.typeId)){
          if(f.parameters.some(p=>p.rest))return 'deferred';
          parametersRelation=bind(first.typeId,tuple(f.parameters.map(p=>({typeId:p.typeId,optional:p.optional}))));
        }else if(to.parameters.length===1&&first.rest&&types[first.typeId].kind==='array'&&['any','never'].some(k=>isKw((types[first.typeId] as {elementTypeId:number}).elementTypeId,k as TsKeyword))){
          // ReturnType / InstanceType: cualquier lista de argumentos.
        }else{
          if(f.parameters.length!==to.parameters.length||f.parameters.some((p,i)=>p.optional||p.rest||to.parameters[i].optional||to.parameters[i].rest))return 'deferred';
          parametersRelation=all(to.parameters.map((p,i)=>localIds.has(p.typeId)?bind(p.typeId,f.parameters[i].typeId):
            hasLocal(p.typeId)?'deferred':assignable(p.typeId,f.parameters[i].typeId)));
        }
        return all([parametersRelation,next(f.returnTypeId,to.returnTypeId)]);
      }
      if(to.kind==='template-literal'&&to.substitutions.length===1&&localIds.has(to.substitutions[0])){
        const [prefix,suffix]=to.quasis;
        // Un string abierto no es un literal ajustado a un patrón
        // de captura, aunque no haya prefijo ni sufijo.
        if(isKw(a,'string'))return 'no';
        if(from.kind!=='literal'||from.literalKind!=='string')return 'deferred';
        const text=String(from.value);
        if(!text.startsWith(prefix)||!text.endsWith(suffix)||text.length<prefix.length+suffix.length)return 'no';
        const segment=text.slice(prefix.length,text.length-suffix.length),id=to.substitutions[0],bound=parameters.get(id)?.constraintTypeId;
        if(bound!==undefined&&isKw(bound,'number')){
          if(!segment.length||!Number.isFinite(Number(segment)))return 'no';
          // TS infiere number si la grafía numérica no es canónica.
          return bind(id,String(Number(segment))===segment?literal('number',Number(segment)):keyword('number'));
        }
        if(bound!==undefined&&isKw(bound,'boolean'))return segment==='true'||segment==='false'?bind(id,literal('boolean',segment==='true')):'no';
        if(bound!==undefined&&isKw(bound,'bigint')){
          try{const b=BigInt(segment);if(!segment.trim())return 'no';return String(b)===segment?bind(id,literal('bigint',String(b))):'deferred';}catch{return 'no';}
        }
        if(bound!==undefined&&!isKw(bound,'unknown')&&assignable(bound,keyword('string'))!=='yes')return 'deferred';
        return bind(id,literal('string',segment));
      }
      return 'deferred';
    }
    const relation=match(actual,pattern);
    return {relation:relation==='yes'&&captures.size!==bindings.length?'deferred':relation,captures};
  }
  /** Condicional estructural con inferencias léxicas acotadas.
   * Una comparación no demostrada no selecciona ninguna rama. */
  function keyConditional(checkTypeId:number,extendsTypeId:number,trueTypeId:number,falseTypeId:number,distributive:boolean,
    parameterTypeId=distributive?checkTypeId:undefined,inferBindings:readonly CompatibleInferBinding[]=[],budget={remaining:4096},depth=0):number {
    if(depth>128||--budget.remaining<0||inferBindings.length>64)return deferred('generic');
    if(firstDeferred([checkTypeId,extendsTypeId,...inferBindings.flatMap(b=>b.constraintTypeId===undefined?[]:[b.constraintTypeId])])!==undefined)return deferred('unsupported-syntax');
    if(distributive&&isKw(checkTypeId,'never'))return keyword('never');
    const locals=new Set(inferBindings.map(b=>b.parameterTypeId));
    if(locals.size!==inferBindings.length)return deferred('unsupported-syntax');
    if(dependsOnParameter(checkTypeId)||dependsOnParameter(extendsTypeId,locals)||inferBindings.some(b=>b.constraintTypeId!==undefined&&dependsOnParameter(b.constraintTypeId))){
      const data={checkTypeId,extendsTypeId,trueTypeId,falseTypeId,distributive,...(parameterTypeId===undefined?{}:{parameterTypeId}),
        ...(inferBindings.length?{inferBindings:Object.freeze(inferBindings.map(b=>Object.freeze({...b})))}:{})};
      return intern('key-conditional:'+JSON.stringify(data),id=>({id,kind:'key-conditional',...data}));
    }
    // any requiere reglas especiales de doble rama; no usar la
    // asignabilidad permisiva de any para fijar una condición.
    if(isKw(checkTypeId,'any'))return deferred('unsupported-syntax');
    const match=inferBindings.length?inferPattern(checkTypeId,extendsTypeId,inferBindings,budget):
      {relation:assignable(checkTypeId,extendsTypeId),captures:new Map<number,number>()};
    return match.relation==='yes'?(match.captures.size?substitute(trueTypeId,match.captures,budget,depth+1):trueTypeId):
      match.relation==='no'?falseTypeId:deferred('unsupported-syntax');
  }
  /** Resuelve únicamente dominios de literales finitos. La variable K
   * se sustituye por separado por cada clave, también en mapas anidados.
   * Las formas homomórficas especiales quedan pendientes, nunca se
   * aproximan perdiendo propiedades o modificadores. */
  function mapped(data:Omit<CompatibleMappedType,'id'|'kind'>,
    bindings:ReadonlyMap<number,number>=new Map(),budget={remaining:4096},depth=0,
    originalSourceId=data.sourceTypeId):number {
    if(depth>128||--budget.remaining<0)return deferred('generic');
    const {constraintTypeId,sourceTypeId,readonlyModifier,optionalModifier}=data;
    let {parameterTypeId,valueTypeId,nameTypeId}=data;
    const constraint=types[constraintTypeId],source=sourceTypeId===undefined?undefined:types[sourceTypeId];
    const param=types[parameterTypeId];
    if(param.kind!=='type-parameter'||constraint.kind==='deferred'||source?.kind==='deferred'||types[valueTypeId].kind==='deferred'||nameTypeId!==undefined&&types[nameTypeId].kind==='deferred')
      return deferred('unsupported-syntax');
    const keys=constraint.kind==='union'?constraint.members:isKw(constraintTypeId,'never')?[]:[constraintTypeId];
    const finite=keys.every(id=>{const t=types[id];return t.kind==='literal'&&(t.literalKind==='string'||t.literalKind==='number');});
    const closed=source===undefined||source.kind==='object';
    function residual():number {
      // Al reenviar un alias genérico, volver a ligar K a su nueva cota.
      // No capturar el K de otro mapa, ni reutilizar una cota obsoleta.
      if(bindings.size){
        if(param.kind!=='type-parameter')return deferred('generic');
        if(param.constraintTypeId!==constraintTypeId)
          parameterTypeId=typeParameter({declarationId:param.declarationId+':mapped:'+constraintTypeId,
            name:param.name,constraintTypeId});
        const local=new Map(bindings);local.set(param.id,parameterTypeId);
        valueTypeId=substitute(valueTypeId,local,budget,depth+1);
        if(types[valueTypeId].kind==='deferred')return valueTypeId;
        if(nameTypeId!==undefined){nameTypeId=substitute(nameTypeId,local,budget,depth+1);if(types[nameTypeId].kind==='deferred')return nameTypeId;}
      }
      const node={parameterTypeId,constraintTypeId,valueTypeId,readonlyModifier,optionalModifier,
        ...(sourceTypeId===undefined?{}:{sourceTypeId}),...(nameTypeId===undefined?{}:{nameTypeId})};
      return intern('mapped:'+JSON.stringify(node),id=>({id,kind:'mapped',...node}));
    }
    if(!finite||!closed){
      if(!finite&&!dependsOnParameter(constraintTypeId)||!closed&&!dependsOnParameter(sourceTypeId!))
        return deferred('unsupported-syntax');
      return residual();
    }
    if(keys.length>256||source?.kind==='object'&&source.properties.length>256)return deferred('unsupported-syntax');
    const properties=new Map<string,CompatibleProperty>(),origins=new Map<string,boolean>();
    const sourceProperties=new Map(source?.kind==='object'?source.properties.map(p=>[p.name,p]):[]);
    const original=types[valueTypeId];
    const direct=original.kind==='indexed-access'&&original.objectTypeId===originalSourceId&&original.indexTypeId===parameterTypeId;
    for(const key of keys){
      if(--budget.remaining<0)return deferred('generic');
      const k=types[key];if(k.kind!=='literal')return deferred('unsupported-syntax');
      const prior=sourceProperties.get(String(k.value));
      if(source&&!prior)return deferred('unsupported-syntax');
      const local=new Map(bindings);local.set(parameterTypeId,key);
      const renamed=nameTypeId===undefined?key:substitute(nameTypeId,local,budget,depth+1);
      const n=types[renamed],outputs=n.kind==='union'?n.members:isKw(renamed,'never')?[]:[renamed];
      if(dependsOnParameter(renamed))return residual();
      if(outputs.length>256||outputs.some(id=>{const t=types[id];return t.kind!=='literal'||!['string','number'].includes(t.literalKind);}))
        return deferred('unsupported-syntax');
      if(!outputs.length)continue;
      let typeId=direct&&prior?prior.typeId:substitute(valueTypeId,local,budget,depth+1);
      // Con strictNullChecks y sin exactOptionalPropertyTypes, -? quita
      // undefined de propiedades opcionales del origen, no de obligatorias.
      if(optionalModifier==='remove'&&prior?.optional){
        if(dependsOnParameter(typeId))return residual();
        const value=types[typeId];
        if(value.kind==='union')typeId=union(value.members.filter(id=>!isKw(id,'undefined')));
        else if(isKw(typeId,'undefined'))typeId=keyword('never');
      }
      for(const output of outputs){
        if(--budget.remaining<0)return deferred('generic');
        const target=types[output];if(target.kind!=='literal')return deferred('unsupported-syntax');
        const name=String(target.value),next:CompatibleProperty={name,...(target.literalKind==='number'?{numericKey:true as const}:{}),typeId,
          readonly:readonlyModifier==='add'||readonlyModifier==='preserve'&&!!prior?.readonly,
          optional:optionalModifier==='add'||optionalModifier==='preserve'&&!!prior?.optional};
        const old=properties.get(name);
        if(old){
          // TS combina valores de colisiones; los conflictos de
          // modificadores/identidad dependen del origen y su orden.
          if(nameTypeId===undefined||old.numericKey!==next.numericKey||old.readonly!==next.readonly||old.optional!==next.optional||
            optionalModifier==='remove'&&origins.get(name)!==!!prior?.optional)return deferred('unsupported-syntax');
          properties.set(name,{...old,typeId:union([old.typeId,next.typeId])});
        }else{properties.set(name,next);origins.set(name,!!prior?.optional);}
        if(properties.size>256)return deferred('unsupported-syntax');
      }
    }
    return object([...properties.values()]);
  }
  /** keyof simbólico en la cota de K (Pick<T,K extends keyof T>). */
  function mappedSource(constraintId:number):number|undefined {
    let id=constraintId;
    for(let i=0;i<64;i++){
      const t=types[id];
      if(t.kind==='keyof')return t.operandTypeId;
      if(t.kind!=='type-parameter'||t.constraintTypeId===undefined)return;
      id=t.constraintTypeId;
    }
  }
  /** Las restricciones se sustituyen de izquierda a derecha. Un resultado
   * indecidible queda diferido; no se presume que satisface el contrato. */
  function instantiate(template:CompatibleGenericType,args:readonly number[]) {
    const params=template.parameterTypeIds.map(id=>types[id] as CompatibleTypeParameter);
    const min=params.reduce((n,p,i)=>p.defaultTypeId===undefined?i+1:n,0),max=params.length;
    if(args.length<min||args.length>max)return {typeId:deferred('generic'),arity:{min,max}};
    const bindings=new Map<number,number>();
    for(let i=0;i<params.length;i++){
      const p=params[i],arg=args[i]??substitute(p.defaultTypeId!,bindings);
      if(types[arg].kind==='deferred'||types[arg].kind==='generic')return {typeId:deferred('generic')};
      if(p.constraintTypeId!==undefined){
        const target=substitute(p.constraintTypeId,bindings),relation=assignable(arg,target);
        if(relation==='no')return {typeId:deferred('generic'),mismatch:{index:i,source:arg,target}};
        if(relation!=='yes')return {typeId:deferred('generic')};
      }
      bindings.set(p.id,arg);
    }
    return {typeId:substitute(template.bodyTypeId,bindings)};
  }
  /** Inferencia inicial covariante: evidencia de argumentos, no del
   * contexto de retorno. Las coincidencias no modeladas no eligen un
   * candidato arbitrario ni convierten un presupuesto en un error. */
  function inferCall(template:CompatibleGenericType,args:readonly (CompatibleTypeFact&{tupleTypeId?:number;narrowTypeId?:number})[]):
    {fact:CompatibleTypeFact;contextSafe:boolean}|undefined {
    const body=types[template.bodyTypeId],sig=body.kind==='class-constructor'?signatureOf(body.id,'constructor'):body.kind==='function'?body:undefined;
    if(template.category!=='signature'||!sig||sig.predicate)return;
    type Candidate=CompatibleTypeFact&{narrowTypeId?:number};
    const params=new Set(template.parameterTypeIds),candidates=new Map<number,Candidate[]>();
    const memo=new Map<number,boolean>();let budget=4096,exhausted=false,keyofPattern=false;
    function contains(id:number,depth=0):boolean {
      if(params.has(id))return true;
      const cached=memo.get(id);if(cached!==undefined)return cached;
      if(depth>128||--budget<0){exhausted=true;return true;}
      const t=types[id],sub=(child:number)=>contains(child,depth+1);
      let result=false;
      switch(t.kind){
        case 'class-instance':case 'class-constructor':result=t.typeArgumentIds?.some(sub)??false;break;
        case 'recursive':case 'recursive-ref':result=t.typeArgumentIds.some(sub);break;
        case 'generic':case 'overload':case 'type-parameter':case 'keyof':case 'indexed-access':case 'mapped':case 'template-literal':case 'key-conditional':case 'string-intrinsic':result=true;break;
        case 'union':case 'intersection':result=t.members.some(sub);break;
        case 'array':result=sub(t.elementTypeId);break;
        case 'tuple':result=t.elements.some(e=>sub(e.typeId));break;
        case 'object':result=t.properties.some(p=>sub(p.typeId))||
          t.callSignatureId!==undefined&&sub(t.callSignatureId)||t.constructSignatureId!==undefined&&sub(t.constructSignatureId);break;
        case 'function':case 'constructor':result=t.parameters.some(p=>sub(p.typeId))||sub(t.returnTypeId);break;
      }
      memo.set(id,result);return result;
    }
    function collect(pattern:number,actual:Candidate,depth=0):boolean {
      if(depth>128||--budget<0)return false;
      if(!contains(pattern))return !exhausted;
      const p=types[pattern],a=types[actual.typeId],narrow=actual.narrowTypeId===undefined?undefined:types[actual.narrowTypeId];
      if(actual.flowSensitive||symbolic(a)||['deferred','generic','type-parameter'].includes(a.kind))return false;
      if(params.has(pattern)){
        const list=candidates.get(pattern)??[];list.push(actual);candidates.set(pattern,list);return true;
      }
      if(p.kind==='keyof'){
        // La clave no permite reconstruir T. Si todos los parámetros
        // reciben evidencia independiente, validar esta posición tras
        // la especialización; nunca inferir hacia atrás desde keyof.
        keyofPattern=true;return true;
      }
      if(p.kind==='class-instance'&&a.kind==='class-instance'&&p.classId===a.classId&&p.typeArgumentIds&&a.typeArgumentIds&&p.typeArgumentIds.length===a.typeArgumentIds.length)
        return p.typeArgumentIds.every((id,i)=>collect(id,fact(a.typeArgumentIds![i]),depth+1));
      if(p.kind==='function'&&a.kind==='function'&&!p.predicate&&!a.predicate&&
        p.parameters.length===a.parameters.length&&p.parameters.every((q,i)=>!q.optional&&!q.rest&&!a.parameters[i].optional&&!a.parameters[i].rest&&
          !contains(q.typeId)&&assignable(q.typeId,a.parameters[i].typeId)==='yes'))
        return collect(p.returnTypeId,fact(a.returnTypeId),depth+1);
      if(p.kind==='array'){
        if(a.kind==='array'){
          if(narrow?.kind==='tuple'&&narrow.elements.length&&!narrow.elements.some(e=>e.optional))
            return narrow.elements.every(e=>collect(p.elementTypeId,{...fact(a.elementTypeId),narrowTypeId:e.typeId},depth+1));
          return collect(p.elementTypeId,{...fact(a.elementTypeId),...(narrow?.kind==='array'?{narrowTypeId:narrow.elementTypeId}:{})},depth+1);
        }
        if(a.kind==='tuple'&&a.elements.length&&!a.elements.some(e=>e.optional))
          return a.elements.every((e,i)=>collect(p.elementTypeId,{...fact(e.typeId),...(narrow?.kind==='tuple'&&narrow.elements[i]?{narrowTypeId:narrow.elements[i].typeId}:{})},depth+1));
        return false;
      }
      if(p.kind==='tuple'&&a.kind==='tuple'){
        if(a.elements.some(e=>e.optional)||a.elements.length>p.elements.length)return false;
        return p.elements.every((e,i)=>a.elements[i]?collect(e.typeId,{...fact(a.elements[i].typeId),...(narrow?.kind==='tuple'&&narrow.elements[i]?{narrowTypeId:narrow.elements[i].typeId}:{})},depth+1):e.optional||!contains(e.typeId));
      }
      if(p.kind==='object'&&a.kind==='object'&&p.callSignatureId===undefined&&p.constructSignatureId===undefined){
        return p.properties.every(prop=>{
          if(!contains(prop.typeId))return true;
          const value=a.properties.find(v=>v.name===prop.name);
          const nested=narrow?.kind==='object'?narrow.properties.find(v=>v.name===prop.name):undefined;
          return value&&!value.optional?collect(prop.typeId,{...fact(value.typeId),...(nested&&!nested.optional?{narrowTypeId:nested.typeId}:{})},depth+1):false;
        });
      }
      // Uniones de patrones, callbacks, contravarianza e intersecciones
      // requieren inferencia contextual y distribución posteriores.
      return false;
    }
    // El exceso de argumentos sin rest no depende de la sustitución.
    // La ausencia de argumentos puede depender de void/default: no
    // rellenar parámetros sin evidencia simplemente con unknown.
    if(args.length>256||args.length<arity(sig).min)return;
    for(let i=0;i<args.length;i++){
      const p=sig.parameters[Math.min(i,sig.parameters.length-1)];if(!p)break;
      const pt=types[p.typeId],pattern=p.rest&&pt.kind==='array'?pt.elementTypeId:p.typeId;
      const a=args[i],actual=types[pattern].kind==='tuple'&&a.tupleTypeId!==undefined?{...fact(a.tupleTypeId),...(a.narrowTypeId===undefined?{}:{narrowTypeId:a.narrowTypeId})}:a;
      if(!collect(pattern,actual))return;
    }
    if(keyofPattern&&template.parameterTypeIds.some(id=>!candidates.get(id)?.length))return;
    const bindings=new Map<number,number>(),inferred:number[]=[];
    const primitiveConstraint=(id:number):boolean=>{
      const t=types[id];
      return t.kind==='union'?t.members.every(m=>primitiveKind(m)!==undefined):primitiveKind(id)!==undefined;
    };
    let wideningReturn=false,contextSafe=true;
    for(const id of template.parameterTypeIds){
      const p=types[id] as CompatibleTypeParameter,list=candidates.get(id);
      const constraint=p.constraintTypeId===undefined?undefined:substitute(p.constraintTypeId,bindings);
      // Sin evidencia, aplicar default o cota solo para el hecho
      // independiente. El chequeo contextual puede inferir otro tipo.
      if(!list?.length){
        const selected=p.defaultTypeId===undefined?(constraint??keyword('unknown')):substitute(p.defaultTypeId,bindings);
        if(symbolic(types[selected])||['deferred','generic','type-parameter'].includes(types[selected].kind))return;
        bindings.set(id,selected);inferred.push(selected);contextSafe=false;continue;
      }
      const constrained=constraint!==undefined&&primitiveConstraint(constraint);
      const ids=[...new Set(list.map(f=>constrained?(f.narrowTypeId??f.typeId):f.typeId))],fresh=list.some(f=>f.widening);
      let selected=ids[0];
      if(ids.length>1){
        const kinds=ids.map(primitiveKind),first=kinds[0];
        // Las alternativas heterogéneas o formas de objeto distintas
        // requieren selección de candidatos y contextualización completa.
        if(!first||!kinds.every(k=>k===first))return;
        selected=fresh&&!constrained?keyword(first):union(ids);
      }else if(fresh&&!constrained&&sig.returnTypeId!==id)selected=widen(fact(selected,true)).typeId;
      if(constraint!==undefined){
        const relation=assignable(selected,constraint);
        if(relation==='deferred')return;
        // La restricción es el fallback del candidato incompatible.
        // La comprobación de argumentos de la firma especializada
        // emite el diagnóstico en el argumento real, no en un tipo ficticio.
        if(relation==='no')selected=constraint;
      }
      bindings.set(id,selected);inferred.push(selected);
      if(sig.returnTypeId===id&&types[selected].kind==='literal')wideningReturn=fresh&&!constrained&&list.every(f=>f.widening);
      if(sig.returnTypeId===id){
        const candidate=types[selected];
        // Una llamada identidad con un primitivo tiene una evidencia
        // suficiente aun si el llamador proporciona un tipo contextual.
        contextSafe=contextSafe&&list.length===1&&sig.parameters.some(q=>q.typeId===id&&!q.rest)&&
          (candidate.kind==='literal'||candidate.kind==='keyword'&&primitiveKind(selected)!==undefined);
      }else if(contains(sig.returnTypeId))contextSafe=false;
    }
    if(exhausted)return;
    const result=instantiate(template,inferred);
    if(!['function','class-constructor'].includes(types[result.typeId].kind))return;
    return {fact:fact(result.typeId,wideningReturn),contextSafe};
  }
  function overload(signatureKind:CompatibleSignatureType['kind'],signatureTypeIds:readonly number[],literalPriority:readonly boolean[]=signatureTypeIds.map(()=>false)):number {
    if(!signatureTypeIds.length||signatureTypeIds.length>64||literalPriority.length!==signatureTypeIds.length)return deferred('multiple-declarations');
    const invalid=signatureTypeIds.find(id=>types[id].kind!==signatureKind);
    if(invalid!==undefined)return types[invalid].kind==='deferred'?invalid:deferred('generic');
    if(signatureTypeIds.length===1)return signatureTypeIds[0];
    const frozen=Object.freeze([...signatureTypeIds]),priority=Object.freeze([...literalPriority]);
    return intern('overload:'+signatureKind+':'+frozen.join(',')+':'+priority.map(Number).join(''),id=>({id,kind:'overload',signatureKind,signatureTypeIds:frozen,literalPriority:priority}));
  }
  function overloadOf(id:number,kind:CompatibleSignatureType['kind']):CompatibleOverloadType|undefined {
    const t=types[id],slot=t.kind==='object'?(kind==='function'?t.callSignatureId:t.constructSignatureId):
      t.kind==='class-constructor'&&kind==='constructor'?t.constructSignatureId:id;
    const family=slot===undefined?undefined:types[slot];
    return family?.kind==='overload'&&family.signatureKind===kind?family:undefined;
  }
  /** Orden de declaración, con firmas de literal prioritarias. No se
   * anticipa una firma posterior si una anterior pudiera ser aplicable. */
  function selectOverload(family:CompatibleOverloadType,args:readonly CompatibleTypeFact[]):
    {status:'selected';signature:CompatibleSignatureType}|{status:'none'|'deferred'} {
    if(args.length>256)return {status:'deferred'};
    const candidates=family.signatureTypeIds.map(id=>types[id] as CompatibleSignatureType);
    // Las firmas de literal directo (incluido null, no undefined) se
    // adelantan. Las uniones de literales conservan el orden ordinario.
    const ordered=[...candidates.filter((_,i)=>family.literalPriority[i]),...candidates.filter((_,i)=>!family.literalPriority[i])];
    const primitiveArgs=args.every(f=>{const t=types[f.typeId];return t.kind==='literal'||t.kind==='keyword'&&primitive.has(t.name);});
    const matches:CompatibleSignatureType[]=[];let uncertain=false;
    for(const sig of ordered){
      const {min,max}=arity(sig);
      if(args.length<min||max!==null&&args.length>max)continue;
      if(sig.predicate||sig.abstract){uncertain=true;continue;}
      let result:CompatibleAssignability='yes';
      for(let i=0;i<args.length;i++){
        const a=args[i],p=sig.parameters[Math.min(i,sig.parameters.length-1)];
        if(!p){result='no';break;}
        const t=types[p.typeId],actual=types[a.typeId];
        const target=p.rest&&t.kind==='array'?t.elementTypeId:p.typeId;
        const relation=a.flowSensitive||symbolic(actual)||actual.kind==='deferred'||actual.kind==='generic'||actual.kind==='overload'||actual.kind==='function'||actual.kind==='constructor'||
          actual.kind==='keyword'&&['any','never'].includes(actual.name)?'deferred':
          assignable(a.typeId,p.optional?union([target,keyword('undefined')]):target);
        if(relation==='no'){result='no';break;}
        if(relation==='deferred')result='deferred';
      }
      if(result==='deferred'){uncertain=true;continue;}
      if(result==='yes'){
        if(uncertain)return {status:'deferred'};
        if(primitiveArgs)return {status:'selected',signature:sig};
        matches.push(sig);
      }
    }
    // Para formas estructurales no simular el pase de subtipado, la
    // contextualización o la elección entre firmas solapadas.
    if(uncertain)return {status:'deferred'};
    if(matches.length===1||matches.length>1&&matches.every(s=>s.returnTypeId===matches[0].returnTypeId))return {status:'selected',signature:matches[0]};
    return {status:matches.length?'deferred':'none'};
  }
  /** undefined: no hay firma; null: intersección/sobrecarga no resuelta. */
  function signatureOf(id:number,kind:CompatibleSignatureType['kind']):CompatibleSignatureType|undefined|null {
    const t=types[id];
    if(t.kind===kind)return t as CompatibleSignatureType;
    if(t.kind==='class-constructor'&&kind==='constructor') {
      if(t.constructorVisibility!=='public')return undefined;
      const sig=types[t.constructSignatureId];return sig.kind==='constructor'?sig:null;
    }
    if(t.kind==='object') {
      const slot=kind==='function'?t.callSignatureId:t.constructSignatureId;
      return slot===undefined?undefined:types[slot].kind===kind?types[slot] as CompatibleSignatureType:null;
    }
    if(symbolic(t)||t.kind==='intersection'||t.kind==='union'||t.kind==='deferred'||t.kind==='generic'||t.kind==='type-parameter'||t.kind==='overload')return null;
  }
  function arity(s:CompatibleSignatureType):{min:number;max:number|null} {
    let min=0;
    for(let i=0;i<s.parameters.length;i++) {
      const p=s.parameters[i],t=types[p.typeId];
      const allowsVoid=isKw(p.typeId,'void')||t.kind==='union'&&t.members.some(id=>isKw(id,'void'));
      if(!p.optional&&!p.rest&&!allowsVoid)min=i+1;
    }
    return {min,max:s.parameters.some(p=>p.rest)?null:s.parameters.length};
  }
  function object(properties:Shape,callSignatureId?:number,constructSignatureId?:number):number {
    const unknown=firstDeferred([...properties.map(p=>p.typeId),...[callSignatureId,constructSignatureId].filter((v):v is number=>v!==undefined)]);if(unknown!==undefined)return unknown;
    const valid=(id:number|undefined,kind:CompatibleSignatureType['kind'])=>id===undefined||types[id].kind===kind||types[id].kind==='overload'&&(types[id] as CompatibleOverloadType).signatureKind===kind;
    if(!valid(callSignatureId,'function')||!valid(constructSignatureId,'constructor'))return deferred('generic');
    const sorted=[...properties].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    if(sorted.some((p,i)=>i>0&&p.name===sorted[i-1].name))return deferred('unsupported-syntax');
    const frozen=Object.freeze(sorted.map(p=>Object.freeze({name:p.name,...(p.numericKey?{numericKey:p.numericKey}:{}),typeId:p.typeId,optional:p.optional,readonly:p.readonly})));
    return intern('object:'+JSON.stringify([frozen,callSignatureId,constructSignatureId]),id=>({id,kind:'object',properties:frozen,...(callSignatureId===undefined?{}:{callSignatureId}),...(constructSignatureId===undefined?{}:{constructSignatureId})}));
  }
  /** Cada cara se interna por declaración, no solamente por su forma.
   * Las relaciones siguen siendo estructurales para miembros públicos. */
  function classInstance(data:Omit<CompatibleClassInstanceType,'id'|'kind'>):number {
    const members=Object.freeze(data.members.map(m=>Object.freeze({...m})));
    const args=data.typeArgumentIds===undefined?undefined:Object.freeze([...data.typeArgumentIds]);
    return intern('class-instance:'+data.classId+':'+JSON.stringify(args),id=>({id,kind:'class-instance',...data,members,...(args===undefined?{}:{typeArgumentIds:args})}));
  }
  function classConstructor(data:Omit<CompatibleClassConstructorType,'id'|'kind'>):number {
    const members=Object.freeze(data.members.map(m=>Object.freeze({...m})));
    const args=data.typeArgumentIds===undefined?undefined:Object.freeze([...data.typeArgumentIds]);
    return intern('class-constructor:'+data.classId+':'+JSON.stringify(args),id=>({id,kind:'class-constructor',...data,members,...(args===undefined?{}:{typeArgumentIds:args})}));
  }
  function classSide(id:number):CompatibleClassInstanceType|CompatibleClassConstructorType|undefined {
    const t=types[id];return t.kind==='class-instance'||t.kind==='class-constructor'?t:undefined;
  }
  function derivesFrom(id:number,classId:string):boolean {
    let current=classSide(id);
    while(current) {
      if(current.classId===classId)return true;
      current=current.baseTypeId===undefined?undefined:classSide(current.baseTypeId);
    }
    return false;
  }
  /** Proyección de intersecciones de registros compatibles. No se
   * inventa una relación para miembros solapados de tipos distintos. */
  function objectShape(id:number):Shape|undefined {
    const t=types[unfold(id)];
    if(t.kind==='object')return t.properties;
    if(t.kind==='class-instance'||t.kind==='class-constructor') {
      const fields:CompatibleProperty[]=t.members.filter(m=>m.visibility==='public');
      if(t.kind==='class-constructor'&&!fields.some(p=>p.name==='prototype'))
        fields.push({name:'prototype',typeId:t.instanceTypeId,optional:false,readonly:false});
      return fields;
    }
    if(t.kind!=='intersection')return;
    const map=new Map<string,CompatibleProperty>();
    for(const id of t.members) {
      const member=types[id];if(member.kind!=='object')return;
      for(const p of member.properties) {
        const previous=map.get(p.name);
        if(previous&&previous.typeId!==p.typeId)return;
        map.set(p.name,previous?{...p,optional:p.optional&&previous.optional,readonly:p.readonly&&previous.readonly}:p);
      }
    }
    return [...map.values()];
  }

  /** keyof de formas cerradas. Las claves de una unión son las comunes,
   * por identidad de tipo, no por el nombre runtime de la propiedad.
   * Las librerías de arrays/primitivos y los símbolos únicos se reservan. */
  function keyof(id:number):number {
    let budget=4096;
    const allKeys=()=>union([keyword('string'),keyword('number'),keyword('symbol')]);
    const memo=new Map<number,number[]|undefined>();
    function keys(id:number,depth:number):number[]|undefined {
      if(depth>128||--budget<0)return;
      if(memo.has(id))return memo.get(id);
      const t=types[unfold(id)];let result:number[]|undefined;
      if(t.kind==='keyword'){
        if(t.name==='any'||t.name==='never')result=[keyword('string'),keyword('number'),keyword('symbol')];
        else if(['unknown','object','null','undefined','void'].includes(t.name))result=[];
      }else if(t.kind==='object'||t.kind==='class-instance'||t.kind==='class-constructor'){
        const shape=objectShape(id)!;
        if(shape.length<=256&&(budget-=shape.length)>=0)
          result=shape.map(p=>p.numericKey?literal('number',Number(p.name)):literal('string',p.name));
      }else if(t.kind==='function'||t.kind==='constructor'||t.kind==='overload')result=[];
      else if(t.kind==='union'||t.kind==='intersection'){
        // Una intersección incompatible puede reducir a never en TS:
        // no concluir su conjunto de claves a partir de una forma parcial.
        if(t.members.length>256||t.kind==='intersection'&&!objectShape(id))return;
        const parts=t.members.map(m=>keys(m,depth+1));
        if(parts.every((part):part is number[]=>part!==undefined)){
          if(t.kind==='intersection')result=[...new Set(parts.flat())];
          else{
            const sets=parts.slice(1).map(p=>new Set(p));
            result=parts[0]?.filter(k=>sets.every(set=>set.has(k)))??[];
          }
        }
      }
      if(result&&result.length>256)result=undefined;
      memo.set(id,result);return result;
    }
    const t=types[id];
    if(t.kind==='deferred')return id;
    if(isKw(id,'any')||isKw(id,'never'))return allKeys();
    const result=keys(id,0);
    if(result!==undefined)return union(result);
    return dependsOnParameter(id)?intern('keyof:'+id,typeId=>({id:typeId,kind:'keyof',operandTypeId:id})):
      deferred('unsupported-syntax');
  }
  /** Acceso T[K] estático, separado de la lectura de valor y del CFG.
   * Un rechazo confirmado no equivale a una forma aún no modelada. */
  function indexedAccess(objectId:number,indexId:number):{typeId:number;invalid?:true} {
    type Result={typeId:number;invalid?:true};
    const unknown=():Result=>({typeId:deferred('unsupported-syntax')});
    const invalid=():Result=>({...unknown(),invalid:true});
    const result=(typeId:number):Result=>({typeId});
    const withUndefined=(typeId:number,optional:boolean)=>optional?union([typeId,keyword('undefined')]):typeId;
    let budget=4096;
    const memo=new Map<string,Result>();
    function join(parts:Result[]):Result {
      // Si un componente no está modelado, no afirmar que toda la
      // distribución se ha comprobado. Un rechazo claro sí prevalece
      // cuando todos los componentes son conocidos o inválidos.
      if(parts.some(p=>types[p.typeId].kind==='deferred'&&!p.invalid))return unknown();
      if(parts.some(p=>p.invalid))return invalid();
      return result(union(parts.map(p=>p.typeId)));
    }
    function access(oid:number,kid:number,depth:number):Result {
      if(depth>128||--budget<0)return unknown();
      const key=oid+':'+kid,hit=memo.get(key);if(hit)return hit;
      const out=compute(oid,kid,depth);memo.set(key,out);return out;
    }
    function compute(oid:number,kid:number,depth:number):Result {
      oid=unfold(oid);kid=unfold(kid);
      const o=types[oid],k=types[kid];
      if(symbolic(o)||symbolic(k)||o.kind==='deferred'||k.kind==='deferred'||o.kind==='generic'||k.kind==='generic'||
        o.kind==='type-parameter'||k.kind==='type-parameter'||k.kind==='intersection')return unknown();
      if(k.kind==='union')return k.members.length>256?unknown():join(k.members.map(m=>access(oid,m,depth+1)));
      if(o.kind==='union')return o.members.length>256?unknown():join(o.members.map(m=>access(m,kid,depth+1)));
      const literalKey=k.kind==='literal'&&(k.literalKind==='string'||k.literalKind==='number');
      const broad=k.kind==='keyword'&&['string','number','symbol','any','never'].includes(k.name);
      if(!literalKey&&!broad)return invalid();
      const name=literalKey?String(k.value):undefined;
      if(isKw(oid,'any'))return result(keyword('any'));
      if(isKw(oid,'never'))return result(keyword('never'));
      if(o.kind==='array'||o.kind==='tuple'){
        const elements=()=>o.kind==='array'?o.elementTypeId:union(o.elements.map(e=>withUndefined(e.typeId,e.optional)));
        if(o.kind==='tuple'&&(o.elements.length>256||(budget-=o.elements.length)<0))return unknown();
        if(isKw(kid,'number')||isKw(kid,'any')||isKw(kid,'never'))return result(elements());
        if(name==='length'){
          if(o.kind==='array')return result(keyword('number'));
          const min=o.elements.filter(e=>!e.optional).length,max=o.elements.length;
          return result(union(Array.from({length:max-min+1},(_,i)=>literal('number',min+i))));
        }
        // TS usa nombres numéricos canónicos, no cualquier string
        // convertible a número (por ejemplo "01" no es el índice 1).
        if(name!==undefined&&String(Number(name))===name){
          if(o.kind==='array')return result(o.elementTypeId);
          const index=Number(name),element=Number.isSafeInteger(index)&&index>=0?o.elements[index]:undefined;
          return element?result(withUndefined(element.typeId,element.optional)):invalid();
        }
        return unknown(); // miembros y firmas de biblioteca pendientes
      }
      const shape=objectShape(oid);
      if(shape){
        if(shape.length>256||(budget-=shape.length)<0)return unknown();
        if(isKw(kid,'never'))return result(keyword('never'));
        if(name===undefined)return invalid(); // sin firma de índice
        // Los tipos indexados admiten private/protected de TS;
        // los nombres privados ECMAScript no son claves de tipo.
        const side=classSide(oid);
        const p=side?.members.find(m=>m.name===name&&m.visibility!=='ecmascript-private')??shape.find(m=>m.name===name);
        if(p)return result(withUndefined(p.typeId,p.optional));
        if(isUnmodeledPrototypeMember(name,o.kind==='class-constructor'||o.kind==='intersection'||o.kind==='object'&&(o.callSignatureId!==undefined||o.constructSignatureId!==undefined)))
          return unknown();
        return invalid();
      }
      if(o.kind==='intersection')return unknown();
      if(isKw(kid,'never')&&(o.kind==='function'||o.kind==='constructor'||o.kind==='overload'))return result(keyword('never'));
      if(o.kind==='keyword'&&['unknown','object','null','undefined','void'].includes(o.name)){
        if(isKw(kid,'never'))return result(keyword('never'));
        if(o.name==='object'&&name!==undefined&&isUnmodeledPrototypeMember(name))return unknown();
        return invalid();
      }
      return unknown();
    }
    const concrete=access(objectId,indexId,0);
    if(concrete.invalid||types[concrete.typeId].kind!=='deferred'||
      !dependsOnParameter(objectId)&&!dependsOnParameter(indexId))return concrete;
    // T[K] debe tener un contrato que garantice el acceso: K extends
    // keyof T, una clave conocida de una forma concreta o una propiedad
    // disponible en la cota. La cota prueba validez, no el resultado.
    const keys=keyof(objectId);
    let valid=assignable(indexId,keys)==='yes';
    if(!valid){
      const upperMemo=new Map<number,number>();let upperBudget=256;
      function upper(id:number,depth=0):number {
        if(depth>64||--upperBudget<0)return id;
        const prior=upperMemo.get(id);if(prior!==undefined)return prior;
        const t=types[id];let bound=id;
        if(t.kind==='type-parameter'&&t.constraintTypeId!==undefined)bound=upper(t.constraintTypeId,depth+1);
        else if(t.kind==='indexed-access'){
          const o=upper(t.objectTypeId,depth+1),k=upper(t.indexTypeId,depth+1);
          // La proyección de una cota solo permite probar que una
          // lectura encadenada está disponible; no fijar su tipo final.
          if(o!==t.objectTypeId||k!==t.indexTypeId){
            const r=access(o,k,depth+1);
            if(!r.invalid&&types[r.typeId].kind!=='deferred')bound=upper(r.typeId,depth+1);
          }
        }
        upperMemo.set(id,bound);return bound;
      }
      const objectBound=upper(objectId),indexBound=upper(indexId);
      if(objectBound!==objectId||indexBound!==indexId){
        const bound=access(objectBound,indexBound,0);
        valid=!bound.invalid&&types[bound.typeId].kind!=='deferred';
      }
    }
    return valid?result(intern('indexed-access:'+objectId+':'+indexId,id=>
      ({id,kind:'indexed-access',objectTypeId:objectId,indexTypeId:indexId}))):concrete;
  }

  /** Relación ternaria y acotada. Los tipos son DAG; el límite no se
   * interpreta como incompatibilidad ni añade tipos a una tabla cerrada. */
  function assignable(source:number,target:number):CompatibleAssignability {
    if(!Number.isSafeInteger(source)||!Number.isSafeInteger(target)||source<0||target<0||source>=types.length||target>=types.length)
      throw new RangeError('Identidad de tipo fuera de este análisis');
    const cache=new Map<string,CompatibleAssignability>(),active=new Set<string>();let budget=20000,usedCycle=false;
    const min=(elements:readonly CompatibleTupleElement[])=>elements.filter(e=>!e.optional).length;
    function compare(sid:number,tid:number,depth:number):CompatibleAssignability {
      sid=unfold(sid);tid=unfold(tid);
      if(types[sid].kind==='recursive-ref'||types[tid].kind==='recursive-ref')return 'deferred';
      const key=sid+':'+tid,hit=cache.get(key);if(hit!==undefined)return hit;
      if(active.has(key)){usedCycle=true;return 'yes';} // solo se vuelve por una referencia guardada
      if(depth>128||--budget<0)return 'deferred';
      active.add(key);const result=relation(sid,tid,depth);active.delete(key);if(!usedCycle)cache.set(key,result);return result;
    }
    function relation(sid:number,tid:number,depth:number):CompatibleAssignability {
      const s=types[sid],t=types[tid],next=(a:number,b:number)=>compare(a,b,depth+1);
      const optional=(a:number,b:number,sourceOptional:boolean,targetOptional:boolean):CompatibleAssignability=>{
        // exactOptionalPropertyTypes no se activa en el modelo base.
        const toOptional=(id:number):CompatibleAssignability=>{
          const t=types[id];
          return t.kind==='union'?all(t.members.map(m=>some([next(m,b),next(m,keyword('undefined'))]))):
            some([next(id,b),next(id,keyword('undefined'))]);
        };
        const value=targetOptional?toOptional(a):next(a,b);
        return sourceOptional?all([value,targetOptional?'yes':next(keyword('undefined'),b)]):value;
      };
      if(s.kind==='deferred'||t.kind==='deferred')return 'deferred';
      if(sid===tid)return 'yes';
      if(s.kind==='generic'||t.kind==='generic'||s.kind==='overload'||t.kind==='overload')return 'deferred';
      if(isKw(sid,'never'))return 'yes';
      if(isKw(tid,'any')||isKw(tid,'unknown'))return 'yes';
      if(t.kind==='template-literal'&&t.substitutions.length===1&&isKw(t.substitutions[0],'string')){
        if(s.kind==='literal'&&s.literalKind==='string'){
          const text=String(s.value),[prefix,suffix]=t.quasis;
          return text.startsWith(prefix)&&text.endsWith(suffix)&&text.length>=prefix.length+suffix.length?'yes':'no';
        }
        if(isKw(sid,'string'))return 'no';
      }
      if(s.kind==='template-literal'&&s.substitutions.length===1&&isKw(s.substitutions[0],'string')&&isKw(tid,'string'))return 'yes';
      if(symbolic(s)||symbolic(t)){
        if(t.kind==='union'&&t.members.includes(sid))return 'yes';
        // keyof T siempre queda dentro de PropertyKey, aunque no se
        // conoce cuál de los tres dominios aporta el T concreto.
        if(s.kind==='keyof'&&['string','number','symbol'].every(k=>next(keyword(k as TsKeyword),tid)==='yes'))return 'yes';
        if(s.kind==='type-parameter'&&s.constraintTypeId!==undefined)return next(s.constraintTypeId,tid)==='yes'?'yes':'deferred';
        if(s.kind==='union')return all(s.members.map(m=>next(m,tid)));
        return 'deferred';
      }
      if(isKw(tid,'never'))return s.kind==='type-parameter'?s.constraintTypeId!==undefined&&next(s.constraintTypeId,tid)==='yes'?'yes':'deferred':s.kind==='intersection'?'deferred':'no';
      if(isKw(sid,'any'))return 'yes';
      if(t.kind==='type-parameter')return 'deferred';
      if(s.kind==='type-parameter')return s.constraintTypeId!==undefined&&next(s.constraintTypeId,tid)==='yes'?'yes':'deferred';
      if(s.kind==='union')return all(s.members.map(m=>next(m,tid)));
      if(t.kind==='union') {
        const match=some(t.members.map(m=>next(sid,m)));
        // TS puede descomponer un discriminante de un registro/tupla
        // para cubrir varias alternativas. Sin distribución contextual,
        // no concluir 'no' si un miembro estructural podría intervenir.
        if(match==='no'&&['object','array','tuple','intersection','class-instance','class-constructor'].includes(s.kind)&&
          t.members.filter(m=>['object','array','tuple','intersection','class-instance','class-constructor'].includes(types[m].kind)).length>1)
          return 'deferred';
        return match;
      }
      // Una firma acepta los argumentos del destino (contravarianza) y
      // devuelve un subtipo. Para métodos TS admite bivarianza; las firmas new son estrictas.
      const signatures=(from:CompatibleSignatureType|undefined|null,to:CompatibleSignatureType):CompatibleAssignability=>{
        if(from===null)return 'deferred';
        if(!from)return 'no';
        if(from.abstract&&!to.abstract)return 'no';
        // Comparación entre predicados no idénticos: aún no se certifica
        // sustitución de contratos ni varianza del tipo estrechado.
        if(to.predicate)return 'deferred';
        const a=arity(from),b=arity(to);
        // TS admite ignorar argumentos y algunos contratos opcionales;
        // los cruces de aridad opcional/rest se reservan al siguiente modelo.
        if(a.min>(b.max??Infinity))return 'no';
        if(a.max===null||b.max===null) {
          if(from.parameters.length!==to.parameters.length||a.max!==b.max)return 'deferred';
        }
        const pairs:CompatibleAssignability[]=[];
        for(let i=0;i<Math.min(from.parameters.length,to.parameters.length);i++) {
          const f=from.parameters[i],t=to.parameters[i];
          if(f.rest!==t.rest)return 'deferred';
          const ft=types[f.typeId],tt=types[t.typeId];
          const fi=f.rest&&ft.kind==='array'?ft.elementTypeId:f.typeId,ti=t.rest&&tt.kind==='array'?tt.elementTypeId:t.typeId;
          const strict=optional(ti,fi,t.optional,f.optional);
          pairs.push(to.method?some([strict,optional(fi,ti,f.optional,t.optional)]):strict);
        }
        return all([...pairs,isKw(to.returnTypeId,'void')&&to.kind==='function'?'yes':next(from.returnTypeId,to.returnTypeId)]);
      };
      const sourceClass=classSide(sid),targetClass=classSide(tid);
      // Los miembros no públicos de una clase no forman parte de la
      // proyección pública. Exigir su procedencia al comparar con una clase.
      const nominal=():CompatibleAssignability=>{
        if(!targetClass)return 'yes';
        const requirements=targetClass.members.filter(m=>m.visibility!=='public');
        if(!requirements.length)return 'yes';
        if(!sourceClass) {
          if(s.kind==='intersection')return 'deferred';
          const shape=objectShape(sid);
          return all(requirements.map(want=>!want.optional?'no':!shape?'deferred':shape.some(m=>m.name===want.name)?'no':'yes'));
        }
        return all(requirements.map(want=>{
          const from=sourceClass.members.find(m=>m.name===want.name&&
            (want.visibility!=='ecmascript-private'||m.declaringClass===want.declaringClass&&m.visibility===want.visibility));
          if(!from)return want.optional?'yes':'no';
          if(sourceClass.kind!==targetClass.kind||from.optional&&!want.optional)return 'no';
          if(want.visibility==='protected') {
            if(from.visibility==='private'||from.visibility==='ecmascript-private'||!derivesFrom(sid,want.declaringClass))return 'no';
          } else if(from.visibility!==want.visibility||from.declaringClass!==want.declaringClass)return 'no';
          return optional(from.typeId,want.typeId,from.optional,want.optional);
        }));
      };
      // La proyección pública no convierte un miembro privado/protegido
      // en una propiedad pública opcional ausente.
      const hiddenConflict=(name:string)=>!!sourceClass?.members.some(m=>
        m.name===name&&m.visibility!=='public'&&m.visibility!=='ecmascript-private');
      const hasDeclaredSignature=(id:number):boolean=>{
        const type=types[id];
        const direct=(m:number)=>!!signatureOf(m,'function')||!!signatureOf(m,'constructor')||!!overloadOf(m,'function')||!!overloadOf(m,'constructor')||types[m].kind==='class-constructor';
        return type.kind==='intersection'?type.members.some(direct):direct(id);
      };
      const propertyRelation=(from:CompatibleProperty|undefined,want:CompatibleProperty):CompatibleAssignability=>{
        if(!from) {
          if(hiddenConflict(want.name))return 'no';
          if(isUnmodeledPrototypeMember(want.name,hasDeclaredSignature(sid)))return 'deferred';
          return want.optional?'yes':'no';
        }
        return from.optional&&!want.optional?'no':optional(from.typeId,want.typeId,from.optional,want.optional);
      };
      // TS comprueba tipos débiles: un destino con al menos una propiedad,
      // todas opcionales y sin firmas, requiere alguna coincidencia cuando
      // el origen tiene propiedades o firmas. Contar también miembros
      // nominales y firmas sin propiedades visibles.
      const weakMismatch=(sourceShape:Shape,targetShape:Shape):boolean=>{
        const wants=targetClass?.kind==='class-instance'?targetClass.members:targetShape;
        if(!wants.length||!wants.every(p=>p.optional))return false;
        const hasMembers=sourceShape.length||sourceClass?.members.length||hasDeclaredSignature(sid);
        if(!hasMembers)return false;
        const names=new Set([...sourceShape,...(sourceClass?.members??[])].map(p=>p.name));
        return !wants.some(p=>names.has(p.name));
      };
      if(t.kind==='intersection') {
        // Una intersección de registros compatibles tiene una sola forma
        // débil/fuerte: no exigir que el origen comparta una propiedad con
        // cada componente opcional de forma independiente.
        const actual=objectShape(sid),expected=objectShape(tid);
        if(actual&&expected) {
          const slots:CompatibleAssignability[]=[];
          for(const id of t.members) {
            const component=types[id];
            if(component.kind!=='object')return 'deferred';
            for(const [kind,slot] of [['function',component.callSignatureId],['constructor',component.constructSignatureId]] as const) {
              if(slot!==undefined)slots.push(types[slot].kind==='overload'?'deferred':signatures(signatureOf(sid,kind),types[slot] as CompatibleSignatureType));
            }
          }
          if(!slots.length&&weakMismatch(actual,expected))return 'no';
          const byName=new Map(actual.map(p=>[p.name,p]));
          return all([...slots,...expected.map(p=>propertyRelation(byName.get(p.name),p))]);
        }
        const result=all(t.members.map(m=>next(sid,m)));
        // Las formas solapadas o mixtas no se reducen inventando una
        // comprobación débil por componente.
        if(result==='no'&&t.members.some(id=>{
          const shape=objectShape(id);return !!shape?.length&&shape.every(p=>p.optional)&&!hasDeclaredSignature(id);
        }))return 'deferred';
        return result;
      }
      if(t.kind==='class-constructor') {
        if(s.kind!=='class-constructor'&&s.kind!=='object'&&s.kind!=='constructor')
          return s.kind==='intersection'||isKw(sid,'object')?'deferred':'no';
        if(t.constructorVisibility!=='public')return 'deferred';
        const to=types[t.constructSignatureId];
        const from=signatureOf(sid,'constructor');
        // Una declaración de constructor, a diferencia de una firma new,
        // usa la excepción bivariante de TypeScript.
        const construct=to.kind==='constructor'?signatures(from,{...to,method:true}):'deferred';
        const shape=objectShape(sid),expected=t.members.filter(p=>p.visibility==='public');
        // La propiedad prototype implícita no es un requisito de una
        // firma constructora estructural; ya se compara su instancia.
        if(!shape)return all([construct,nominal(),expected.length?'deferred':'yes']);
        const map=new Map(shape.map(p=>[p.name,p]));
        return all([construct,nominal(),...expected.map(p=>propertyRelation(map.get(p.name),p))]);
      }
      if(t.kind==='function'||t.kind==='constructor') {
        if(s.kind==='intersection')return some([...s.members.map(m=>next(m,tid)),'deferred']);
        if(isKw(sid,'object'))return 'deferred';
        return signatures(signatureOf(sid,t.kind),t);
      }
      const sourceShape=objectShape(sid),targetShape=objectShape(tid);
      if(t.kind==='object'&&(t.callSignatureId!==undefined||t.constructSignatureId!==undefined)) {
        const slots:CompatibleAssignability[]=[];
        for(const [kind,id] of [['function',t.callSignatureId],['constructor',t.constructSignatureId]] as const) {
          if(id!==undefined)slots.push(types[id].kind==='overload'?'deferred':signatures(signatureOf(sid,kind),types[id] as CompatibleSignatureType));
        }
        if(!sourceShape)return all([...slots,t.properties.length?'deferred':'yes']);
        const map=new Map(sourceShape.map(p=>[p.name,p]));
        return all([...slots,...t.properties.map(p=>propertyRelation(map.get(p.name),p))]);
      }

      if(sourceShape&&targetShape) {
        const byName=new Map(sourceShape.map(p=>[p.name,p]));
        if(weakMismatch(sourceShape,targetShape))return 'no';
        return all([nominal(),...targetShape.map(p=>propertyRelation(byName.get(p.name),p))]);
      }
      if(s.kind==='intersection') {
        // Una intersección es subtipo de cada componente; si esto no
        // basta, puede ser una marca, distribución o conflicto de campos.
        const components=some(s.members.map(m=>next(m,tid)));
        if(components==='yes')return 'yes';
        if(!sourceShape||!targetShape)return 'deferred';
      }
      if(isKw(tid,'object'))return ['object','array','tuple','function','constructor','class-instance','class-constructor'].includes(s.kind)?'yes':'no';
      if(isKw(sid,'undefined')&&isKw(tid,'void'))return 'yes';
      if(s.kind==='literal'&&t.kind==='keyword'&&s.literalKind===t.name)return 'yes';
      if(t.kind==='class-instance') {
        if(isKw(sid,'null')||isKw(sid,'undefined')||isKw(sid,'void')||isKw(sid,'unknown'))return 'no';
        const required=nominal();
        if(required==='no')return 'no';
        if(!t.members.length)return 'yes';
        return 'deferred';
      }
      if(t.kind==='object') {
        if(isKw(sid,'null')||isKw(sid,'undefined')||isKw(sid,'void')||isKw(sid,'unknown'))return 'no';
        if(!t.properties.length)return 'yes';
        // Miembros de prototipos/arrays/librerías no se presuponen.
        return 'deferred';
      }
      if(t.kind==='array'||t.kind==='tuple') {
        if(s.kind!=='array'&&s.kind!=='tuple')return s.kind==='object'||s.kind==='class-instance'||s.kind==='class-constructor'||isKw(sid,'object')?'deferred':'no';
        if(s.readonly&&!t.readonly)return 'no';
        if(t.kind==='array')return s.kind==='array'?next(s.elementTypeId,t.elementTypeId):
          all(s.elements.map(e=>optional(e.typeId,t.elementTypeId,e.optional,false)));
        if(s.kind==='array')return 'no';
        if(min(s.elements)<min(t.elements)||s.elements.length>t.elements.length)return 'no';
        return all(s.elements.map((e,i)=>optional(e.typeId,t.elements[i].typeId,e.optional,t.elements[i].optional)));
      }
      return 'no';
    }
    return compare(source,target,0);
  }

  function display(id:number):string {
    let budget=250;
    function render(id:number,depth:number):string {
      if(depth>8||--budget<0)return '…';
      const t=types[id],sub=(child:number)=>render(child,depth+1);
      switch(t.kind) {
        case 'keyword':return t.name;
        case 'deferred':return 'diferido';
        case 'type-parameter':return t.name;
        case 'keyof':return 'keyof '+sub(t.operandTypeId);
        case 'indexed-access':return sub(t.objectTypeId)+'['+sub(t.indexTypeId)+']';
        case 'template-literal':return '`'+t.quasis[0]+t.substitutions.map((s,i)=>'${'+sub(s)+'}'+t.quasis[i+1]).join('')+'`';
        case 'string-intrinsic':return t.operation+'<'+sub(t.operandTypeId)+'>';
        case 'key-conditional':return sub(t.checkTypeId)+' extends '+sub(t.extendsTypeId)+' ? '+sub(t.trueTypeId)+' : '+sub(t.falseTypeId);
        case 'mapped':return '{ '+(t.readonlyModifier==='add'?'readonly ':t.readonlyModifier==='remove'?'-readonly ':'')+
          '['+sub(t.parameterTypeId)+' in '+sub(t.constraintTypeId)+(t.nameTypeId===undefined?'':' as '+sub(t.nameTypeId))+']'+(t.optionalModifier==='add'?'?':t.optionalModifier==='remove'?'-?':'')+': '+sub(t.valueTypeId)+' }';
        case 'overload':return t.signatureTypeIds.slice(0,20).map(sub).join(' | ')+(t.signatureTypeIds.length>20?' | …':'');
        case 'generic':return '<'+t.parameterTypeIds.slice(0,20).map(sub).join(', ')+'> '+sub(t.bodyTypeId);
        case 'literal':return t.literalKind==='bigint'?t.value+'n':JSON.stringify(t.value);
        case 'union':case 'intersection':return '('+t.members.slice(0,20).map(sub).join(t.kind==='union'?' | ':' & ')+(t.members.length>20?' | …':'')+')';
        case 'array':return (t.readonly?'readonly ':'')+sub(t.elementTypeId)+'[]';
        case 'tuple':return (t.readonly?'readonly ':'')+'['+t.elements.slice(0,20).map(e=>sub(e.typeId)+(e.optional?'?':'')).join(', ')+(t.elements.length>20?', …':'')+']';
        case 'function':case 'constructor':return (t.abstract?'abstract ':'')+(t.kind==='constructor'?'new ':'')+'('+t.parameters.slice(0,20).map((p,i)=>(p.rest?'...':'')+'p'+i+(p.optional?'?':'')+': '+sub(p.typeId)).join(', ')+(t.parameters.length>20?', …':'')+') => '+(t.predicate?(t.predicate.kind==='is'?'':'asserts ')+'p'+t.predicate.parameterIndex+(t.predicate.typeId===undefined?'':' is '+sub(t.predicate.typeId)):sub(t.returnTypeId));
        case 'recursive':case 'recursive-ref':return t.name+(t.typeArgumentIds.length?'<'+t.typeArgumentIds.map(sub).join(', ')+'>':'');
        case 'class-instance':return t.name+(t.typeArgumentIds?.length?'<'+t.typeArgumentIds.map(sub).join(', ')+'>':'');
        case 'class-constructor':return 'typeof '+t.name;
        case 'object':return '{ '+(t.callSignatureId===undefined?'':sub(t.callSignatureId)+'; ')+(t.constructSignatureId===undefined?'':sub(t.constructSignatureId)+'; ')+t.properties.slice(0,20).map(p=>(p.readonly?'readonly ':'')+(p.numericKey?p.name:JSON.stringify(p.name))+(p.optional?'?':'')+': '+sub(p.typeId)).join('; ')+(t.properties.length>20?'; …':'')+' }';
      }
    }
    return render(id,0);
  }
  return {types,keyword,literal,deferred,fact,widen,union,intersection,array,tuple,object,objectShape,recursive,recursiveReference,unfold,keyof,indexedAccess,mapped,mappedSource,templateLiteral,keyConditional,stringIntrinsic,classInstance,classConstructor,classSide,derivesFrom,signature,signatureOf,arity,assignable,display,typeParameter,generic,substitute,instantiate,inferCall,overload,overloadOf,selectOverload};
}
