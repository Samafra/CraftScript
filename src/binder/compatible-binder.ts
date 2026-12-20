import { resolve } from 'node:path';
import type {
  EcmaNode, EcmaRange, EcmaProgram, EcmaStatement, EcmaBlock, EcmaIdentifier, EcmaLiteral,
  EcmaVariableDeclaration, EcmaDefaultFunctionDeclaration, EcmaFunctionExpression, EcmaArrow,
  EcmaDefaultClassDeclaration, EcmaClassExpression, EcmaPatternElement, EcmaRestElement,
  EcmaImportDeclaration, EcmaExportDeclaration, EcmaExportDefaultDeclaration, EcmaExportAllDeclaration,
  EcmaCatchClause, EcmaSwitch, EcmaStaticBlock,
} from '../parser/ecmascript-ast.js';
import type {
  TsNamespaceDeclaration, TsAmbientModuleDeclaration, TsEnumDeclaration, TsImportEqualsDeclaration,
  TsExportAssignment, TsTypeAliasDeclaration, TsInterfaceDeclaration, TsTypeParameter,
  TsInferType, TsMappedType, TsConditionalType, TsSignature, TsSignatureParameter, TsIndexSignature,
  TsFunctionOverloadDeclaration, TsAmbientClassDeclaration, TsAmbientFunctionDeclaration,
  TsAmbientVariableDeclaration,
} from '../parser/typescript-ast.js';
import { bindingNames } from '../parser/ecmascript-early-errors.js';
import { namespaceHasValue, namespaceStatements } from '../parser/typescript-namespaces.js';
import { parseCompatibleSource } from '../parser/ecmascript-parser.js';
import type {
  BinderAlias, BinderDeclaration, BinderDeclarationKind, BinderDiagnostic, BinderExportClause,
  BinderScope, BinderScopeKind, BinderSpace, BinderSymbol, CompatibleBinding,
} from './model.js';

const spaceOrder: readonly BinderSpace[] = ['value','type','namespace'];
const VALUE: readonly BinderSpace[] = ['value'];
const TYPE: readonly BinderSpace[] = ['type'];
const BOTH: readonly BinderSpace[] = ['value','type'];
const ALL: readonly BinderSpace[] = ['value','type','namespace'];
const range = (n: EcmaRange): Readonly<EcmaRange> => Object.freeze({
  start:n.start,end:n.end,line:n.line,column:n.column,endLine:n.endLine,endColumn:n.endColumn,
});
const moduleName = (n: EcmaIdentifier|EcmaLiteral): string =>
  n.kind==='Identifier'?n.name:String(n.value);

interface MutableScope {
  id:number;kind:BinderScopeKind;parentId:number|null;varScopeId:number;
  sharedScopeId?:number;ownerSymbolId?:number;label?:string;
  origins:Readonly<EcmaRange>[];names:Map<string,number>;
}
interface MutableSymbol {
  id:number;name:string;scopeId:number;spaces:Set<BinderSpace>;declarations:BinderDeclaration[];
  synthetic:boolean;
  representatives:Map<string,BinderDeclaration>;
}
interface Context {
  scope:number;
  /** Solo en la lista directa de un cuerpo namespace. */
  namespaceExports?:number;
  implicitExport?:boolean;
  ambient?:boolean;
  exportedAs?:string;
  directFunctionBody?:boolean;
  inferScope?:number;
}
interface DeclareOptions {
  exportedAs?:string;
  ambient?:boolean;
  alias?:BinderAlias;
  synthetic?:boolean;
  parameterProperty?:boolean;
  scopeOverride?:number;
}

/** Conflictos estructurales evidentes. No juzga compatibilidad de firmas,
 * modificadores, orden de inicialización ni destinos de aliases sin ligar. */
function mayMerge(a:BinderDeclaration,b:BinderDeclaration):boolean {
  if(a.alias||b.alias) return true;
  if(!a.spaces.some(s=>b.spaces.includes(s))) return true;
  const x=a.kind,y=b.kind;
  if((x==='interface'&&['interface','class'].includes(y))||(y==='interface'&&x==='class')) return true;
  const varLike=(k:BinderDeclarationKind)=>k==='var'||k==='function'||k==='overload'||k==='parameter';
  if(varLike(x)&&varLike(y)&&!(x==='parameter'&&y==='parameter')) return true;
  if(x===y&&['enum','namespace','infer-parameter'].includes(x)) return true;
  if((x==='namespace'&&['class','enum','function','overload'].includes(y))||
     (y==='namespace'&&['class','enum','function','overload'].includes(x))) return true;
  return false;
}

/** FunctionDeclarationInstantiation separa el entorno var cuando los
 * parámetros contienen expresiones (defaults o claves calculadas). Rest
 * y patrones sin expresiones no crean esa segunda frontera. */
function containsParameterExpression(n:EcmaPatternElement|EcmaRestElement|null):boolean {
  if(!n) return false;
  switch(n.kind) {
    case 'AssignmentPattern':return true;
    case 'RestElement':return containsParameterExpression(n.argument);
    case 'ArrayPattern':return n.elements.some(containsParameterExpression);
    case 'ObjectPattern':return n.properties.some(p=>p.kind==='RestElement'?
      containsParameterExpression(p.argument):p.computed||containsParameterExpression(p.value));
    default:return false;
  }
}

/** Namespace ambiental: no genera JS pero puede describir un valor.
 * Un import = exportado no type-only aporta el lado de valor del
 * namespace, aunque el miembro alias termine nombrando solo un tipo. */
function ambientNamespaceValue(n:TsNamespaceDeclaration):boolean {
  return namespaceStatements(n).some(s=>s.kind==='TsNamespaceDeclaration'?ambientNamespaceValue(s):
    s.kind==='TsImportEqualsDeclaration'?s.exported&&!s.typeOnly:
    ['TsAmbientVariableDeclaration','TsAmbientFunctionDeclaration','TsAmbientClassDeclaration','TsEnumDeclaration'].includes(s.kind));
}

/**
 * I.4.A: construir las tablas de declaraciones de una unidad ya parseada.
 * Sin I/O, ejecución, resolución de referencias de uso o tipos, ni mutación
 * del AST. Las tablas de identidad son privadas de cada resultado.
 */
export function bindCompatibleProgram(program:EcmaProgram,filePath:string):CompatibleBinding {
  const path=resolve(filePath);
  const scopes:MutableScope[]=[];
  const symbols:MutableSymbol[]=[];
  const diagnostics:BinderDiagnostic[]=[];
  const exportClauses:BinderExportClause[]=[];
  const nodeScopes=new WeakMap<EcmaNode,number>();
  const declarationSymbols=new WeakMap<EcmaNode,number>();
  const namespaceTables=new Map<number,number>();
  const enumTables=new Map<number,number>();

  function newScope(kind:BinderScopeKind,parentId:number|null,node:EcmaRange,
    options:{boundary?:boolean;sharedScopeId?:number;ownerSymbolId?:number;label?:string}={}):number {
    const id=scopes.length;
    const {boundary, ...metadata}=options;
    const varScopeId=boundary||parentId===null?id:scopes[parentId].varScopeId;
    scopes.push({id,kind,parentId,varScopeId,...metadata,origins:[range(node)],names:new Map()});
    return id;
  }
  function mark(node:EcmaNode,scope:number):void {nodeScopes.set(node,scope);}
  function child(ctx:Context,scope:number):Context {
    return {scope,ambient:ctx.ambient,inferScope:ctx.inferScope};
  }
  function symbol(name:string,id:number,synthetic:boolean):MutableSymbol {
    const table=scopes[id].names;
    const existing=synthetic?undefined:table.get(name);
    if(existing!==undefined) return symbols[existing];
    const s:MutableSymbol={id:symbols.length,name,scopeId:id,spaces:new Set(),declarations:[],synthetic,representatives:new Map()};
    symbols.push(s);
    if(!synthetic) table.set(name,s.id);
    return s;
  }
  function declare(name:string,node:EcmaNode,kind:BinderDeclarationKind,spaces_:readonly BinderSpace[],
    ctx:Context,options:DeclareOptions={}):number {
    const explicit=options.exportedAs??ctx.exportedAs;
    const implicit=explicit===undefined&&!!ctx.implicitExport;
    const exportedAs=explicit??(implicit?name:null);
    const id=options.scopeOverride??(ctx.namespaceExports!==undefined&&exportedAs!==null?ctx.namespaceExports:
      kind==='var'||((kind==='function'||kind==='overload')&&ctx.directFunctionBody)?scopes[ctx.scope].varScopeId:ctx.scope);
    const s=symbol(name,id,!!options.synthetic);
    const d:BinderDeclaration=Object.freeze({
      kind,range:range(node),spaces:Object.freeze([...spaces_]),ambient:options.ambient??!!ctx.ambient,
      exportedAs,implicitExport:implicit,parameterProperty:!!options.parameterProperty,
      locationScopeId:ctx.scope,...(options.alias?{alias:options.alias}:{}),
    });
    // Las reglas dependen del kind/espacios/alias, no del número de
    // declaraciones. Conservar la primera por categoría evita O(n²)
    // para miles de var, firmas o interfaces fusionadas.
    const conflict=[...s.representatives.values()].find(previous=>!mayMerge(previous,d));
    const key=d.kind+':'+d.spaces.join(',')+':'+!!d.alias;
    if(!s.representatives.has(key)) s.representatives.set(key,d);
    if(conflict) diagnostics.push(Object.freeze({
      code:'BINDER_DUPLICATE_DECLARATION',phase:'Binder',severity:'error',
      message:'Declaraciones incompatibles en el mismo espacio: '+name,
      filePath:path,line:node.line,column:node.column,range:d.range,previous:conflict.range,
    }));
    s.declarations.push(d);
    for(const space of spaces_) s.spaces.add(space);
    mark(node,ctx.scope);
    declarationSymbols.set(node,s.id);
    return s.id;
  }
  function named(id:EcmaIdentifier,kind:BinderDeclarationKind,spaces_:readonly BinderSpace[],ctx:Context,
    options:DeclareOptions={}):number {return declare(id.name,id,kind,spaces_,ctx,options);}
  function pattern(node:EcmaPatternElement|EcmaRestElement,kind:BinderDeclarationKind,ctx:Context,options:DeclareOptions={}):void {
    for(const id of bindingNames(node,(at,message)=>{throw new TypeError(message+' ('+at.line+':'+at.column+')');})) {
      named(id,kind,VALUE,ctx,options);
    }
    visit(node,ctx);
  }
  function directExport(ctx:Context,name:string,exported:boolean,defaultExport=false):DeclareOptions {
    return exported||defaultExport?{exportedAs:defaultExport?'default':name}:ctx.exportedAs!==undefined?{exportedAs:ctx.exportedAs}:{};
  }
  const exportContext=(ctx:Context,exportedAs:string):Context=>({...ctx,exportedAs});

  function visitChildren(node:EcmaNode,ctx:Context,skip:readonly string[]=[]):void {
    // Recorrido estructural: solo nodos del AST, nunca se ejecuta una
    // expresión. Cada forma que introduce ámbitos usa un caso explícito.
    for(const [key,value] of Object.entries(node)) if(!skip.includes(key)) visit(value,ctx);
  }
  function visitList(body:EcmaStatement[],ctx:Context):void {for(const s of body) visit(s,ctx);}
  function block(node:EcmaBlock,ctx:Context,kind:BinderScopeKind='block',boundary=false):void {
    const inner=newScope(kind,ctx.scope,node,{boundary});
    mark(node,inner);visitList(node.body,child(ctx,inner));
  }
  function functionNode(n:EcmaDefaultFunctionDeclaration|EcmaFunctionExpression|EcmaArrow,ctx:Context):void {
    let owner:number|undefined;
    if(n.kind==='FunctionDeclaration') {
      if(n.id) owner=named(n.id,'function',VALUE,ctx);
      else if(ctx.exportedAs==='default') owner=declare('default',n,'function',VALUE,ctx,{synthetic:true});
    }
    const fn=newScope('function',ctx.scope,n,{ownerSymbolId:owner});
    const fctx=child(ctx,fn);
    if(n.kind==='FunctionExpression'&&n.id) scopes[fn].ownerSymbolId=named(n.id,'function',VALUE,fctx);
    mark(n,fn);
    visit(n.typeParameters,fctx);
    const params=newScope('parameters',fn,n,{boundary:true,ownerSymbolId:scopes[fn].ownerSymbolId});
    const pctx=child(fctx,params);
    for(const p of n.params) pattern(p,'parameter',pctx,{parameterProperty:!!p.parameterProperty});
    visit(n.returnType,pctx);
    if(n.body.kind==='BlockStatement') {
      // Defaults o claves calculadas requieren una frontera de var
      // propia; rest/patrones sin expresiones comparten los bindings.
      const separate=n.params.some(containsParameterExpression);
      const body=newScope('function-body',params,n.body,{boundary:separate,ownerSymbolId:scopes[fn].ownerSymbolId});
      mark(n.body,body);
      visitList(n.body.body,{...child(pctx,body),directFunctionBody:true});
    } else visit(n.body,pctx);
  }
  function classNode(n:EcmaDefaultClassDeclaration|EcmaClassExpression|TsAmbientClassDeclaration,ctx:Context):void {
    let owner:number|undefined;
    const ambient=n.kind==='TsAmbientClassDeclaration';
    if(n.kind!=='ClassExpression') {
      if(n.id) owner=named(n.id,'class',BOTH,ctx,ambient?{ambient:true,...directExport(ctx,n.id.name,n.exported,!!n.defaultExport)}:{});
      else if(ctx.exportedAs==='default') owner=declare('default',n,'class',BOTH,ctx,{synthetic:true});
    }
    const inner=newScope('class',ctx.scope,n,{ownerSymbolId:owner});
    const local=child(ctx,inner);
    if(ambient) local.ambient=true;
    if(n.kind==='ClassExpression'&&n.id) scopes[inner].ownerSymbolId=named(n.id,'class',BOTH,local);
    mark(n,inner);mark(n.body,inner);
    visit(n.typeParameters,local);
    visit(n.kind==='TsAmbientClassDeclaration'?n.extends:n.superClass,local);
    visit(n.implements,local);
    visit(n.body.body,local);
  }
  function signature(n:EcmaNode&TsSignature,ctx:Context,owner?:number):void {
    // Computed property names belong to the outer scope, not parameters.
    const raw=n as EcmaNode&{key?:unknown};
    visit(raw.key,ctx);
    const inner=newScope('signature',ctx.scope,n,{ownerSymbolId:owner});
    mark(n,inner);visitChildren(n,child(ctx,inner),['id','key']);
  }
  function namespace(n:TsNamespaceDeclaration,ctx:Context):void {
    const spaces_:readonly BinderSpace[]=(n.ambient?ambientNamespaceValue(n):namespaceHasValue(n))?['value','namespace']:['namespace'];
    const owner=named(n.id,'namespace',spaces_,ctx,{ambient:n.ambient,...directExport(ctx,n.id.name,n.exported)});
    let table=namespaceTables.get(owner);
    if(table===undefined) {
      table=newScope('namespace-exports',symbols[owner].scopeId,n,{ownerSymbolId:owner});
      namespaceTables.set(owner,table);
    } else scopes[table].origins.push(range(n));
    const body=newScope('namespace-body',ctx.scope,n.body,{boundary:true,sharedScopeId:table,ownerSymbolId:owner});
    mark(n,body);
    if(n.body.kind==='BlockStatement') mark(n.body,body);
    visitList(namespaceStatements(n),{...child(ctx,body),namespaceExports:table,
      implicitExport:n.ambient,ambient:n.ambient||ctx.ambient});
  }
  function enumeration(n:TsEnumDeclaration,ctx:Context):void {
    const owner=named(n.id,'enum',ALL,ctx,{ambient:n.ambient,...directExport(ctx,n.id.name,n.exported)});
    let table=enumTables.get(owner);
    if(table===undefined) {
      table=newScope('enum-members',symbols[owner].scopeId,n,{ownerSymbolId:owner});
      enumTables.set(owner,table);
    } else scopes[table].origins.push(range(n));
    const body=newScope('enum-body',ctx.scope,n,{sharedScopeId:table,ownerSymbolId:owner});
    mark(n,body);
    const ectx={...child(ctx,body),ambient:n.ambient||ctx.ambient};
    for(const m of n.members) {
      mark(m,body);
      declare(moduleName(m.key),m.key,'enum-member',BOTH,ectx,{scopeOverride:table});
      visit(m.initializer,ectx);
    }
  }
  function importDeclaration(n:EcmaImportDeclaration,ctx:Context):void {
    for(const s of n.specifiers) {
      mark(s,ctx.scope);
      const typeOnly=!!(n.typeOnly||s.typeOnly);
      const imported=s.kind==='ImportNamespaceSpecifier'?'*':s.kind==='ImportDefaultSpecifier'?'default':moduleName(s.imported);
      const alias:BinderAlias=Object.freeze({kind:'esm',source:n.source.value,imported,typeOnly});
      const spaces_:readonly BinderSpace[]=s.kind==='ImportNamespaceSpecifier'?
        (typeOnly?['namespace']:['value','namespace']):(typeOnly?['type','namespace']:ALL);
      named(s.local,'import-alias',spaces_,{...ctx,implicitExport:false},{alias});
    }
    visitChildren(n,ctx);
  }
  function importEquals(n:TsImportEqualsDeclaration,ctx:Context):void {
    const alias:BinderAlias=n.target.kind==='TsExternalModuleReference'?
      Object.freeze({kind:'require',source:n.target.source.value,typeOnly:n.typeOnly}):
      Object.freeze({kind:'entity',target:Object.freeze(n.target.name.map(i=>i.name)),typeOnly:n.typeOnly});
    named(n.id,'import-alias',n.typeOnly?['type','namespace']:ALL,{...ctx,implicitExport:false},
      {alias,ambient:n.ambient,...directExport(ctx,n.id.name,n.exported)});
    visitChildren(n,ctx);
  }
  function clause(ctx:Context,n:EcmaNode,kind:BinderExportClause['kind'],localName:string|null,
    exportedName:string|null,source:string|null,typeOnly:boolean):void {
    exportClauses.push(Object.freeze({scopeId:ctx.scope,kind,range:range(n),localName,exportedName,source,typeOnly}));
  }
  function exportNamed(n:EcmaExportDeclaration,ctx:Context):void {
    if(n.declaration) {
      // Variables pueden declarar varios nombres; cada uno exporta su
      // nombre, no una etiqueta común. Las demás declaraciones son nombradas.
      if(n.declaration.kind==='VariableDeclaration') variables(n.declaration,ctx,true);
      else visit(n.declaration,exportContext(ctx,n.declaration.id.name));
    } else for(const spec of n.specifiers) clause(ctx,spec,'specifier',moduleName(spec.local),
      moduleName(spec.exported),n.source?.value??null,!!(n.typeOnly||spec.typeOnly));
    if(!n.declaration) visitChildren(n,ctx);
  }
  function variables(n:EcmaVariableDeclaration,ctx:Context,exported=false):void {
    mark(n,ctx.scope);
    for(const d of n.declarations) {
      mark(d,ctx.scope);
      for(const id of bindingNames(d.id,(at,message)=>{throw new TypeError(message+' ('+at.line+':'+at.column+')');})) {
        named(id,n.declarationKind,VALUE,ctx,exported?{exportedAs:id.name}:{});
      }
      visitChildren(d,ctx);
    }
  }

  function visit(value:unknown,ctx:Context):void {
    if(!value||typeof value!=='object') return;
    if(Array.isArray(value)) {for(const item of value) visit(item,ctx);return;}
    if(!('kind' in value)||typeof value.kind!=='string') return;
    const n=value as EcmaNode;
    mark(n,ctx.scope);
    switch(n.kind) {
      case 'VariableDeclaration':variables(n as EcmaVariableDeclaration,ctx);return;
      case 'FunctionDeclaration':case 'FunctionExpression':case 'ArrowFunctionExpression':
        functionNode(n as EcmaDefaultFunctionDeclaration|EcmaFunctionExpression|EcmaArrow,ctx);return;
      case 'ClassDeclaration':case 'ClassExpression':case 'TsAmbientClassDeclaration':
        classNode(n as EcmaDefaultClassDeclaration|EcmaClassExpression|TsAmbientClassDeclaration,ctx);return;
      case 'BlockStatement':block(n as EcmaBlock,ctx);return;
      case 'StaticBlock': {
        const node=n as EcmaStaticBlock,inner=newScope('static-block',ctx.scope,node,{boundary:true});
        mark(node,inner);visitList(node.body,child(ctx,inner));return;
      }
      case 'ForStatement':case 'ForInStatement':case 'ForOfStatement': {
        const inner=newScope('loop',ctx.scope,n);
        mark(n,inner);visitChildren(n,child(ctx,inner));return;
      }
      case 'SwitchStatement': {
        const node=n as EcmaSwitch;visit(node.discriminant,ctx);
        const inner=newScope('switch',ctx.scope,node);
        mark(node,inner);visit(node.cases,child(ctx,inner));return;
      }
      case 'CatchClause': {
        const node=n as EcmaCatchClause,inner=newScope('catch',ctx.scope,node);
        mark(node,inner);
        const local=child(ctx,inner);
        if(node.param) pattern(node.param,'catch-parameter',local);
        visit(node.typeAnnotation,local);visit(node.body,local);return;
      }
      case 'ImportDeclaration':importDeclaration(n as EcmaImportDeclaration,ctx);return;
      case 'ExportNamedDeclaration':exportNamed(n as EcmaExportDeclaration,ctx);return;
      case 'ExportDefaultDeclaration': {
        const node=n as EcmaExportDefaultDeclaration;
        if(node.declaration.kind==='FunctionDeclaration'||node.declaration.kind==='ClassDeclaration') {
          visit(node.declaration,exportContext(ctx,'default'));
        } else {
          declare('default',node,'default-expression',VALUE,ctx,{synthetic:true,exportedAs:'default'});
          visit(node.declaration,ctx);
        }
        return;
      }
      case 'ExportAllDeclaration': {
        const node=n as EcmaExportAllDeclaration;
        clause(ctx,node,node.exported?'namespace-star':'star',null,node.exported?moduleName(node.exported):null,node.source.value,!!node.typeOnly);
        visitChildren(node,ctx);return;
      }
      case 'TsTypeAliasDeclaration':case 'TsInterfaceDeclaration': {
        const node=n as TsTypeAliasDeclaration|TsInterfaceDeclaration;
        const owner=named(node.id,node.kind==='TsInterfaceDeclaration'?'interface':'type-alias',TYPE,ctx,
          directExport(ctx,node.id.name,node.exported,node.kind==='TsInterfaceDeclaration'&&node.defaultExport));
        const inner=newScope('type-declaration',ctx.scope,node,{ownerSymbolId:owner});
        mark(node,inner);visitChildren(node,child(ctx,inner),['id']);return;
      }
      case 'TsTypeParameter': {
        const node=n as TsTypeParameter;named(node.id,'type-parameter',TYPE,ctx);
        visitChildren(node,ctx,['id']);return;
      }
      case 'TsConditionalType': {
        const node=n as TsConditionalType;visit(node.checkType,ctx);
        const inner=newScope('conditional-infer',ctx.scope,node);
        // El patrón extends declara infer, pero sus referencias ordinarias
        // solo ven el ámbito exterior. Los infer son visibles en trueType.
        visit(node.extendsType,{...ctx,inferScope:inner});
        visit(node.trueType,child(ctx,inner));visit(node.falseType,ctx);return;
      }
      case 'TsInferType': {
        const node=n as TsInferType;
        // La variable pertenece al patrón extends del condicional, incluso
        // si aparece dentro de una firma o un tipo de objeto anidado.
        if(ctx.inferScope!==undefined) named(node.id,'infer-parameter',TYPE,ctx,{scopeOverride:ctx.inferScope});
        else mark(node.id,ctx.scope);
        visit(node.constraint,ctx);return;
      }
      case 'TsMappedType': {
        const node=n as TsMappedType;visit(node.constraint,ctx);
        const inner=newScope('mapped-type',ctx.scope,node);
        mark(node,inner);const local=child(ctx,inner);
        named(node.parameter,'mapped-parameter',TYPE,local);
        visit(node.nameType,local);visit(node.type,local);return;
      }
      case 'TsSignatureParameter': {
        const node=n as TsSignatureParameter;
        if(node.receiver) visit(node.binding,ctx);
        else pattern(node.binding,'signature-parameter',ctx);
        visit(node.typeAnnotation,ctx);return;
      }
      case 'TsIndexSignature': {
        const node=n as TsIndexSignature,inner=newScope('signature',ctx.scope,node);
        mark(node,inner);const local=child(ctx,inner);
        named(node.parameter,'signature-parameter',VALUE,local);
        visit(node.keyType,local);visit(node.type,local);return;
      }
      case 'TsFunctionType':case 'TsConstructorType':case 'TsMethodSignature':case 'TsCallSignature':
      case 'TsConstructSignature':case 'TsClassMethodSignature':case 'TsClassMethodOverload':
        signature(n as EcmaNode&TsSignature,ctx);return;
      case 'TsFunctionOverloadDeclaration':case 'TsAmbientFunctionDeclaration': {
        const node=n as TsFunctionOverloadDeclaration|TsAmbientFunctionDeclaration;
        const ambient=node.kind==='TsAmbientFunctionDeclaration';
        const owner=named(node.id,ambient?'function':'overload',VALUE,ctx,
          {...directExport(ctx,node.id.name,node.exported,!!node.defaultExport),ambient});
        signature(node,{...ctx,ambient:ambient||ctx.ambient},owner);return;
      }
      case 'TsAmbientVariableDeclaration': {
        const node=n as TsAmbientVariableDeclaration;
        for(const d of node.declarations) {
          mark(d,ctx.scope);named(d.id,node.declarationKind,VALUE,ctx,{ambient:true,...directExport(ctx,d.id.name,node.exported)});
          visit(d.typeAnnotation,ctx);
        }
        return;
      }
      case 'TsNamespaceDeclaration':namespace(n as TsNamespaceDeclaration,ctx);return;
      case 'TsEnumDeclaration':enumeration(n as TsEnumDeclaration,ctx);return;
      case 'TsAmbientModuleDeclaration': {
        const node=n as TsAmbientModuleDeclaration;
        const inner=newScope(node.global?'ambient-global':'ambient-module',ctx.scope,node,
          {boundary:true,label:node.global?'global':node.name?.value});
        mark(node,inner);visit(node.name,ctx);
        if(node.body) {mark(node.body,inner);visitList(node.body.body,{...child(ctx,inner),ambient:true});}
        return;
      }
      case 'TsImportEqualsDeclaration':importEquals(n as TsImportEqualsDeclaration,ctx);return;
      case 'TsExportAssignment': {
        const node=n as TsExportAssignment;
        clause(ctx,node,'export-assignment',node.target.name.map(i=>i.name).join('.'),null,null,false);
        visitChildren(node,ctx);return;
      }
      default:visitChildren(n,ctx);
    }
  }
  const rootScopeId=newScope('module',null,program,{boundary:true});
  mark(program,rootScopeId);visitList(program.body,{scope:rootScopeId});
  const finalSymbols:readonly BinderSymbol[]=Object.freeze(symbols.map(s=>Object.freeze({
    id:s.id,name:s.name,scopeId:s.scopeId,synthetic:s.synthetic,
    spaces:Object.freeze(spaceOrder.filter(k=>s.spaces.has(k))),
    declarations:Object.freeze([...s.declarations]),
  })));
  const finalScopes:readonly BinderScope[]=Object.freeze(scopes.map(s=>{
    const {names,origins,...metadata}=s;
    return Object.freeze({...metadata,origins:Object.freeze([...origins]),
      bindings:Object.freeze([...names].map(([name,symbolId])=>Object.freeze({name,symbolId}))),
    });
  }));
  return Object.freeze({
    filePath:path,rootScopeId,scopes:finalScopes,symbols:finalSymbols,
    exportClauses:Object.freeze(exportClauses),diagnostics:Object.freeze(diagnostics),
    scopeOf:(node:EcmaNode)=>nodeScopes.get(node),
    symbolOfDeclaration:(node:EcmaNode)=>declarationSymbols.get(node),
    ownSymbol(scopeId:number,name:string,space:BinderSpace) {
      const id=scopes[scopeId]?.names.get(name);
      const found=id===undefined?undefined:finalSymbols[id];
      return found?.spaces.includes(space)?found:undefined;
    },
  });
}

/** La misma gramática por extensión (.csc compatible / .mjs ECMAScript).
 * No consulta el host ni enlaza módulos. */
export function bindCompatibleSource(source:string,filePath:string):CompatibleBinding {
  return bindCompatibleProgram(parseCompatibleSource(source,filePath),filePath);
}
