import type { EcmaProgram, EcmaRange, EcmaStatement, EcmaVariableDeclaration } from './ecmascript-ast.js';
import type { TsImportEqualsDeclaration, TsNamespaceDeclaration } from './typescript-ast.js';
import { bindingNames } from './ecmascript-early-errors.js';
import { enumMemberName } from './typescript-enums.js';
import { namespaceStatements, type NamespaceAnalysis } from './typescript-namespaces.js';

type Fail=(at:EcmaRange,message:string)=>never;
interface ObjectValue {
  kind:'object';
  members:Map<string,Value>;
}
interface AliasValue {
  kind:'alias';
  node:TsImportEqualsDeclaration;
  scope:LocalScope;
  resolved?: ObjectValue | LeafValue;
}
interface LeafValue {kind:'leaf'}
type Value=ObjectValue|AliasValue|LeafValue|null;
const leaf:LeafValue={kind:'leaf'};
interface LocalScope {
  parent?:LocalScope;
  locals:Map<string,Value>;
  shared?:ObjectValue;
}

/** Prueba localizada de existencia de valor para alias internos. Solo
 * inspecciona declaraciones directas de módulo/namespace, sin consultar
 * módulos, inferir tipos o convertir alias de tipo en accesos runtime.
 * Una propiedad arbitraria de una instancia no es un namespace. */
export function validateLegacyAliases(program:EcmaProgram, namespaces:NamespaceAnalysis|undefined, fail:Fail):void {
  const groups=new Map<object,ObjectValue>();
  const aliases:AliasValue[]=[];
  const object=():ObjectValue=>({kind:'object',members:new Map()});
  function namespaceValue(n:TsNamespaceDeclaration):ObjectValue|undefined {
    const group=namespaces?.plans.get(n)?.group;
    if(!group) return;
    let value=groups.get(group);
    if(!value) {value=object();groups.set(group,value);}
    return value;
  }
  function put(scope:LocalScope,name:string,value:Value,exported=false):void {
    scope.locals.set(name,value);
    if(exported) scope.shared?.members.set(name,value);
  }
  function typeName(scope:LocalScope,name:string):void {
    if(!scope.locals.has(name)) scope.locals.set(name,null);
  }
  function declareVariables(n:EcmaVariableDeclaration,scope:LocalScope,exported=false):void {
    for(const d of n.declarations) for(const id of bindingNames(d.id,fail)) {
      put(scope,id.name,leaf,exported);
    }
  }
  /** var de bloques ordinarios puede sombrear la entidad exterior incluso
   * antes de su declaración. Funciones/clases/namespaces abren frontera. */
  function hoisted(value:unknown,scope:LocalScope):void {
    if(!value||typeof value!=='object') return;
    if(Array.isArray(value)) {value.forEach(v=>hoisted(v,scope));return;}
    const n=value as Record<string,unknown>;
    if(typeof n.kind!=='string') return;
    if(n.kind.startsWith('Ts')||['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression',
      'ClassDeclaration','ClassExpression','StaticBlock','ExportNamedDeclaration','ExportDefaultDeclaration'].includes(n.kind)) return;
    if(n.kind==='VariableDeclaration') {
      const d=value as EcmaVariableDeclaration;
      if(d.declarationKind==='var') declareVariables(d,scope);
      return;
    }
    Object.values(n).forEach(v=>hoisted(v,scope));
  }

  function index(list:EcmaStatement[],parent?:LocalScope,shared?:ObjectValue,self?:string):void {
    const scope:LocalScope={parent,locals:new Map(),shared};
    if(self&&shared) scope.locals.set(self,shared);
    for(const st of list) {
      const n=st.kind==='ExportNamedDeclaration'||st.kind==='ExportDefaultDeclaration'?st.declaration:st;
      if(!n) continue;
      const exported=st.kind==='ExportNamedDeclaration';
      switch(n.kind) {
        case 'TsNamespaceDeclaration': {
          const value=namespaceValue(n);
          if(value) put(scope,n.id.name,value,n.exported);
          else typeName(scope,n.id.name);
          break;
        }
        case 'TsEnumDeclaration': {
          if(n.ambient) {typeName(scope,n.id.name);break;}
          const previous=scope.locals.get(n.id.name);
          const value=previous?.kind==='object'?previous:object();
          for(const m of n.members) value.members.set(enumMemberName(m),leaf);
          put(scope,n.id.name,value,n.exported);
          break;
        }
        case 'TsImportEqualsDeclaration': {
          if(n.ambient||n.typeOnly) {typeName(scope,n.id.name);break;}
          const alias:AliasValue={kind:'alias',node:n,scope};
          aliases.push(alias);put(scope,n.id.name,alias,n.exported);break;
        }
        case 'VariableDeclaration': declareVariables(n,scope,exported);break;
        case 'FunctionDeclaration':case 'ClassDeclaration':
          if(n.id) put(scope,n.id.name,leaf,exported);break;
        case 'ImportDeclaration':
          for(const spec of n.specifiers) put(scope,spec.local.name,null);
          break;
        case 'TsAmbientVariableDeclaration':
          for(const d of n.declarations) typeName(scope,d.id.name);break;
        case 'TsAmbientClassDeclaration':case 'TsAmbientFunctionDeclaration':
        case 'TsTypeAliasDeclaration':case 'TsInterfaceDeclaration':
          typeName(scope,n.id.name);break;
        default: hoisted(n,scope);
      }
    }
    // Primero todos los nombres directos. Los cuerpos fusionados comparten
    // la misma tabla de miembros, pero nunca las declaraciones privadas.
    for(const st of list) if(st.kind==='TsNamespaceDeclaration') {
      const value=namespaceValue(st);
      if(value) index(namespaceStatements(st),scope,value,st.id.name);
    }
  }
  index(program.body);

  function lookup(scope:LocalScope,name:string):Value {
    for(let s:LocalScope|undefined=scope;s;s=s.parent) {
      if(s.locals.has(name)) return s.locals.get(name)!;
      if(s.shared?.members.has(name)) return s.shared.members.get(name)!;
    }
    return null;
  }

  const active=new Set<AliasValue>();
  function resolve(alias:AliasValue):ObjectValue|LeafValue {
    if(alias.resolved) return alias.resolved;
    const {node,scope}=alias;
    if(active.has(alias)||active.size>=128) fail(node,'Alias interno cíclico o excesivamente encadenado');
    if(node.target.kind!=='TsEntityNameReference') fail(node,'Alias externo con valor requiere backend CommonJS');
    active.add(alias);
    try {
      const [root,...tail]=node.target.name;
      function concrete(value:Value,at:EcmaRange):ObjectValue|LeafValue {
        if(!value) fail(at,'No se puede demostrar el valor del alias interno sin binder: usa una entidad local de valor');
        return value.kind==='alias'?resolve(value):value;
      }
      let value=concrete(lookup(scope,root.name),root);
      if(value.kind!=='object') fail(root,'La raíz del alias debe ser un namespace o enum local de valor');
      for(const name of tail) {
        if(value.kind!=='object') fail(name,'El alias no puede atravesar una propiedad de valor ordinaria sin binder');
        value=concrete(value.members.get(name.name)??null,name);
      }
      alias.resolved=value;
      return value;
    }finally{active.delete(alias);}
  }
  for(const alias of aliases) resolve(alias);
}
