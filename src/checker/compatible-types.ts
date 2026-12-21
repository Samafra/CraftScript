import type { TsKeyword } from '../parser/typescript-ast.js';
import type { CompatibleType, CompatibleTypeId, CompatibleTypeFact, CompatibleDeferredReason, CompatibleAssignability,
  CompatibleProperty, CompatibleTupleElement } from './compatible-type-model.js';

const keywords: readonly TsKeyword[] = ['any','unknown','never','void','undefined','null','boolean','number','string','bigint','symbol','object'];
const primitive=new Set<TsKeyword>(['number','string','boolean','bigint','symbol','null','undefined','void']);
const all=(results:readonly CompatibleAssignability[]):CompatibleAssignability=>
  results.includes('no')?'no':results.includes('deferred')?'deferred':'yes';
const some=(results:readonly CompatibleAssignability[]):CompatibleAssignability=>
  results.includes('yes')?'yes':results.includes('deferred')?'deferred':'no';
type Shape = readonly CompatibleProperty[];

/** Interner privado de un análisis: la identidad no depende del orden de
 * propiedades ni alternativas, ni de las etiquetas sintácticas de tupla. */
export function createCompatibleTypeTable() {
  const types: CompatibleType[]=[];
  const ids=new Map<string,CompatibleTypeId>();
  function intern(key:string, make:(id:number)=>CompatibleType):number {
    const known=ids.get(key);if(known!==undefined)return known;
    const id=types.length;types.push(Object.freeze(make(id)));ids.set(key,id);return id;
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
  function object(properties:Shape):number {
    const unknown=firstDeferred(properties.map(p=>p.typeId));if(unknown!==undefined)return unknown;
    const sorted=[...properties].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    if(sorted.some((p,i)=>i>0&&p.name===sorted[i-1].name))return deferred('unsupported-syntax');
    const frozen=Object.freeze(sorted.map(p=>Object.freeze({name:p.name,typeId:p.typeId,optional:p.optional,readonly:p.readonly})));
    return intern('object:'+JSON.stringify(frozen),id=>({id,kind:'object',properties:frozen}));
  }
  /** Proyección de intersecciones de registros compatibles. No se
   * inventa una relación para miembros solapados de tipos distintos. */
  function objectShape(id:number):Shape|undefined {
    const t=types[id];
    if(t.kind==='object')return t.properties;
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

  /** Relación ternaria y acotada. Los tipos son DAG; el límite no se
   * interpreta como incompatibilidad ni añade tipos a una tabla cerrada. */
  function assignable(source:number,target:number):CompatibleAssignability {
    if(!types[source]||!types[target])throw new RangeError('Identidad de tipo fuera de este análisis');
    const cache=new Map<string,CompatibleAssignability>();let budget=20000;
    const min=(elements:readonly CompatibleTupleElement[])=>elements.filter(e=>!e.optional).length;
    function compare(sid:number,tid:number,depth:number):CompatibleAssignability {
      const key=sid+':'+tid,hit=cache.get(key);if(hit!==undefined)return hit;
      if(depth>128||--budget<0)return 'deferred';
      const result=relation(sid,tid,depth);cache.set(key,result);return result;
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
      if(isKw(sid,'never'))return 'yes';
      if(isKw(tid,'any')||isKw(tid,'unknown'))return 'yes';
      if(isKw(tid,'never'))return s.kind==='intersection'?'deferred':'no';
      if(isKw(sid,'any'))return 'yes';
      if(s.kind==='union')return all(s.members.map(m=>next(m,tid)));
      if(t.kind==='union') {
        const match=some(t.members.map(m=>next(sid,m)));
        // TS puede descomponer un discriminante de un registro/tupla
        // para cubrir varias alternativas. Sin distribución contextual,
        // no concluir 'no' si un miembro estructural podría intervenir.
        if(match==='no'&&['object','array','tuple','intersection'].includes(s.kind)&&
          t.members.filter(m=>['object','array','tuple','intersection'].includes(types[m].kind)).length>1)
          return 'deferred';
        return match;
      }
      if(t.kind==='intersection')return all(t.members.map(m=>next(sid,m)));
      const sourceShape=objectShape(sid),targetShape=objectShape(tid);
      if(sourceShape&&targetShape) {
        const byName=new Map(sourceShape.map(p=>[p.name,p]));
        // Los tipos débiles sin ningún miembro común y los excess
        // properties se dejan a la comprobación contextual posterior.
        if(targetShape.length&&targetShape.every(p=>p.optional)&&sourceShape.length&&!targetShape.some(p=>byName.has(p.name)))return 'no';
        return all(targetShape.map(p=>{
          const from=byName.get(p.name);
          if(!from)return p.optional?'yes':'no';
          if(from.optional&&!p.optional)return 'no';
          return optional(from.typeId,p.typeId,from.optional,p.optional);
        }));
      }
      if(s.kind==='intersection') {
        // Una intersección es subtipo de cada componente; si esto no
        // basta, puede ser una marca, distribución o conflicto de campos.
        const components=some(s.members.map(m=>next(m,tid)));
        if(components==='yes')return 'yes';
        if(!sourceShape||!targetShape)return 'deferred';
      }
      if(isKw(tid,'object'))return ['object','array','tuple'].includes(s.kind)?'yes':'no';
      if(isKw(sid,'undefined')&&isKw(tid,'void'))return 'yes';
      if(s.kind==='literal'&&t.kind==='keyword'&&s.literalKind===t.name)return 'yes';
      if(t.kind==='object') {
        if(isKw(sid,'null')||isKw(sid,'undefined')||isKw(sid,'void')||isKw(sid,'unknown'))return 'no';
        if(!t.properties.length)return 'yes';
        // Miembros de prototipos/arrays/librerías no se presuponen.
        return 'deferred';
      }
      if(t.kind==='array'||t.kind==='tuple') {
        if(s.kind!=='array'&&s.kind!=='tuple')return s.kind==='object'||isKw(sid,'object')?'deferred':'no';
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
        case 'literal':return t.literalKind==='bigint'?t.value+'n':JSON.stringify(t.value);
        case 'union':case 'intersection':return '('+t.members.slice(0,20).map(sub).join(t.kind==='union'?' | ':' & ')+(t.members.length>20?' | …':'')+')';
        case 'array':return (t.readonly?'readonly ':'')+sub(t.elementTypeId)+'[]';
        case 'tuple':return (t.readonly?'readonly ':'')+'['+t.elements.slice(0,20).map(e=>sub(e.typeId)+(e.optional?'?':'')).join(', ')+(t.elements.length>20?', …':'')+']';
        case 'object':return '{ '+t.properties.slice(0,20).map(p=>(p.readonly?'readonly ':'')+JSON.stringify(p.name)+(p.optional?'?':'')+': '+sub(p.typeId)).join('; ')+(t.properties.length>20?'; …':'')+' }';
      }
    }
    return render(id,0);
  }
  return {types,keyword,literal,deferred,fact,widen,union,intersection,array,tuple,object,objectShape,assignable,display};
}
