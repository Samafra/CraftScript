import type { TsKeyword } from '../parser/typescript-ast.js';
import type { CompatibleType, CompatibleTypeId, CompatibleTypeFact, CompatibleDeferredReason, CompatibleAssignability } from './compatible-type-model.js';

const keywords: readonly TsKeyword[] = ['any','unknown','never','void','undefined','null','boolean','number','string','bigint','symbol','object'];

/** Interner privado de un análisis. Nunca usa objetos AST como tipos ni BigInt
 * en la salida JSON. Los literales numéricos -0 y 0 tienen la misma identidad. */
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
  function assignable(source:number,target:number):CompatibleAssignability {
    const s=types[source],t=types[target];
    if(!s||!t)throw new RangeError('Identidad de tipo fuera de este análisis');
    if(s.kind==='deferred'||t.kind==='deferred')return 'deferred';
    if(source===target)return 'yes';
    if(s.kind==='keyword'&&s.name==='never')return 'yes';
    if(t.kind==='keyword'&&(t.name==='any'||t.name==='unknown'))return 'yes';
    if(t.kind==='keyword'&&t.name==='never')return 'no';
    if(s.kind==='keyword'&&s.name==='any')return 'yes';
    if(s.kind==='keyword'&&s.name==='undefined'&&t.kind==='keyword'&&t.name==='void')return 'yes';
    if(s.kind==='literal'&&t.kind==='keyword'&&s.literalKind===t.name)return 'yes';
    return 'no';
  }
  function display(id:number):string {
    const t=types[id];
    return t.kind==='keyword'?t.name:t.kind==='deferred'?'diferido':t.literalKind==='bigint'?t.value+'n':JSON.stringify(t.value);
  }
  return {types,keyword,literal,deferred,fact,widen,assignable,display};
}
