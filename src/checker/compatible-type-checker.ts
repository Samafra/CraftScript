import { resolve } from 'node:path';
import type { BinderSpace, BinderSymbol } from '../binder/model.js';
import { resolveCompatibleProject } from '../binder/compatible-project.js';
import type { SemanticModule, SemanticProject, SemanticResolution, SemanticUse } from '../binder/semantic-model.js';
import type { CompatibleCompilerHost } from '../compiler/compatible-host.js';
import type { EcmaNode, EcmaRange, EcmaLiteral, EcmaVariableDeclarator, EcmaVariableDeclaration,
  EcmaExpression, EcmaAssignment, EcmaParameter, EcmaExportDefaultDeclaration } from '../parser/ecmascript-ast.js';
import type { TsType, TsTypeAliasDeclaration, TsTypeAnnotation, TsAmbientVariable, TsSignatureParameter, TsSatisfiesExpression } from '../parser/typescript-ast.js';
import type { CompatibleTypeProject, CompatibleTypedModule, CompatibleTypeFact, CompatibleNodeType, CompatibleSymbolType,
  CompatibleTypeDiagnostic, CompatibleTypeOptions, CompatibleDeferredReason } from './compatible-type-model.js';
import { createCompatibleTypeTable } from './compatible-types.js';

type Space = Exclude<BinderSpace,'namespace'>;
type Fields = EcmaNode & Record<string,unknown>;
type Plan = CompatibleTypeFact | { dependency: Task; transform?: (fact:CompatibleTypeFact)=>CompatibleTypeFact };
interface Task { plan:()=>Plan; result?:CompatibleTypeFact }
interface Visit { node:Fields; parent?:Fields; key?:string }
interface Unit {
  module:SemanticModule;
  visits:Visit[];
  nodes:Map<EcmaNode,{task:Task;role:CompatibleNodeType['role']}>;
  declarations:Map<string,Task>;
  declarationIndices:Map<string,number>;
  symbols:Map<string,Task>;
  imports:Map<number,SemanticResolution>;
}
const range=(n:EcmaRange):Readonly<EcmaRange>=>Object.freeze({start:n.start,end:n.end,line:n.line,column:n.column,endLine:n.endLine,endColumn:n.endColumn});
const isNode=(v:unknown):v is Fields=>!!v&&typeof v==='object'&&'kind' in v&&typeof v.kind==='string'&&'start' in v;
const cast=<T>(v:unknown):T=>v as T;
const declarationKey=(id:number,index:number)=>id+':'+index;
const symbolKey=(id:number,space:Space)=>id+':'+space;
const typeKinds=new Set(['TsThisType','TsKeywordType','TsTypeReference','TsArrayType','TsParenthesizedType','TsUnionType','TsIntersectionType',
  'TsLiteralType','TsObjectType','TsTupleType','TsReadonlyType','TsFunctionType','TsConstructorType','TsIndexedAccessType','TsTypeOperator',
  'TsTypeQuery','TsImportType','TsConditionalType','TsInferType','TsTemplateLiteralType','TsMappedType','TsConstType','TsTypePredicate']);
const expressionKinds=new Set(['Identifier','Literal','ThisExpression','ParenthesizedExpression','ArrayExpression','ObjectExpression',
  'TemplateLiteral','TaggedTemplateExpression','MemberExpression','CallExpression','ChainExpression','UnaryExpression','UpdateExpression',
  'BinaryExpression','LogicalExpression','ConditionalExpression','AssignmentExpression','SequenceExpression','FunctionExpression',
  'ArrowFunctionExpression','AwaitExpression','YieldExpression','ImportExpression','MetaProperty','ClassExpression','NewExpression','Super',
  'PrivateIdentifier','TsInstantiationExpression','TsAsExpression','TsSatisfiesExpression','TsTypeAssertion','TsNonNullExpression']);

/** Recorrido de nodos genuinos, conservando el padre para distinguir claves,
 * specifiers, patrones y parámetros de expresiones; no recorre metadatos. */
function visits(ast:EcmaNode):Visit[] {
  const result:Visit[]=[],stack:Visit[]=[{node:cast<Fields>(ast)}],seen=new Set<EcmaNode>();
  while(stack.length) {
    const v=stack.pop()!;if(seen.has(v.node))continue;seen.add(v.node);result.push(v);
    const children:Visit[]=[];
    for(const [key,value] of Object.entries(v.node)) {
      for(const child of Array.isArray(value)?value:[value])if(isNode(child))children.push({node:child,parent:v.node,key});
    }
    for(let i=children.length-1;i>=0;i--)stack.push(children[i]);
  }
  return result;
}

/** Las posiciones con literales/identificadores no evaluados quedan fuera de
 * los hechos de expresión. Las referencias cualificadas se tipan completas. */
function expressionPosition(v:Visit,mod:SemanticModule):boolean {
  const {node,parent,key}=v;
  if(!expressionKinds.has(node.kind)||!parent)return false;
  if(node.kind==='Identifier') {
    const ref=mod.binding.referenceOf(node);
    return !!ref&&ref.path.length===1&&['read','write','read-write','heritage-value'].includes(ref.target.role);
  }
  if(node.kind==='Literal') {
    if(typeKinds.has(parent.kind)||parent.kind.startsWith('Ts')&&
      !['TsAsExpression','TsTypeAssertion','TsSatisfiesExpression','TsNonNullExpression'].includes(parent.kind)&&key!=='initializer')return false;
    if(['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration','ImportSpecifier','ExportSpecifier','ImportAttribute'].includes(parent.kind))return false;
  }
  if(key==='key'&&!parent.computed)return false;
  return true;
}

/** I.4.E: sobre el grafo ya ligado; no muta AST, no evalúa fuentes y no
 * activa checkProject, compileProject, Vite ni LSP. */
export function analyzeCompatibleTypes(project:SemanticProject):CompatibleTypeProject {
  const table=createCompatibleTypeTable();
  const deferred=(reason:CompatibleDeferredReason)=>table.fact(table.deferred(reason));
  const keyword=(name:Parameters<typeof table.keyword>[0])=>table.fact(table.keyword(name));
  const task=(plan:()=>Plan):Task=>({plan});
  const follow=(dependency:Task,transform?:(fact:CompatibleTypeFact)=>CompatibleTypeFact):Plan=>({dependency,transform});
  const known=(fact:CompatibleTypeFact)=>table.types[fact.typeId].kind!=='deferred';
  const diagnostics:(SemanticProject['diagnostics'][number]|CompatibleTypeDiagnostic)[]=[...project.diagnostics];
  const units=new Map<string,Unit>(project.modules.map(module=>[module.filePath,{module,visits:visits(module.ast),
    nodes:new Map(),declarations:new Map(),declarationIndices:new Map(module.binding.symbols.flatMap(s=>s.declarations.map((d,i)=>[s.id+':'+d.range.start+':'+d.range.end,i] as const))),symbols:new Map(),imports:new Map(module.imports.map(i=>[i.symbolId,i.resolution]))}]));

  // Todas las dependencias de este primer modelo son unarias (alias,
  // anotación, consulta o inicializador). Resolver con pila explícita
  // y memoización permite cadenas largas y ciclos entre archivos.
  function evaluate(root:Task):CompatibleTypeFact {
    const chain:{task:Task;transform?: (f:CompatibleTypeFact)=>CompatibleTypeFact}[]=[];
    const active=new Set<Task>();
    let current=root,result:CompatibleTypeFact;
    for(;;) {
      if(current.result){result=current.result;break;}
      if(active.has(current)){result=deferred('cycle');break;}
      active.add(current);
      const plan=current.plan();
      if(!('dependency' in plan)){result=current.result=plan;break;}
      chain.push({task:current,transform:plan.transform});current=plan.dependency;
    }
    for(let i=chain.length-1;i>=0;i--) {
      const item=chain[i];result=item.transform?item.transform(result):result;item.task.result=result;
    }
    return result;
  }

  function literal(n:EcmaLiteral,negative=false,widening=false):CompatibleTypeFact {
    if(n.literalKind==='null')return keyword('null');
    if(n.literalKind==='regexp')return deferred('unsupported-syntax');
    let value=cast<number|string|boolean>(n.value);
    if(negative) {
      if(n.literalKind==='number')value=-cast<number>(value);
      else if(n.literalKind==='bigint')value=(-BigInt(cast<string>(value))).toString();
      else return deferred('unsupported-syntax');
    }
    const id=table.literal(n.literalKind,value);
    return table.fact(id,table.types[id].kind==='literal'&&widening);
  }
  const staticFact=(f:CompatibleTypeFact)=>known(f)?table.fact(f.typeId):f;
  // Incluso un const de tipo amplio (p. ej. 1 as unknown) puede
  // estrecharse en una rama. No confundir inmutabilidad con precisión.
  function mayNarrow(f:CompatibleTypeFact):boolean {
    const t=table.types[f.typeId];
    return t.kind==='keyword'&&!['null','undefined','never'].includes(t.name);
  }
  function readFact(f:CompatibleTypeFact):CompatibleTypeFact {
    return known(f)&&mayNarrow(f)?table.fact(f.typeId,f.widening,true):f;
  }
  function reference(unit:Unit,use:SemanticUse|undefined,space:Space):Plan {
    if(!use||use.resolution.status!=='resolved'||!use.resolution.target)return deferred('unresolved-symbol');
    const target=use.resolution.target;
    if(target.kind==='module-namespace')return deferred('namespace');
    const dest=units.get(target.filePath);
    if(!dest)return deferred('unresolved-symbol');
    return follow(selected(dest,dest.module.binding.symbols[target.symbolId],space,use.declarationIndices));
  }
  function selected(unit:Unit,symbol:BinderSymbol,space:Space,indices:readonly number[]):Task {
    const matches=indices.filter(i=>symbol.declarations[i]?.spaces.includes(space));
    if(matches.length!==1)return task(()=>deferred(matches.length?'multiple-declarations':'unresolved-symbol'));
    return unit.declarations.get(declarationKey(symbol.id,matches[0]))??task(()=>deferred('unsupported-syntax'));
  }
  function symbolTask(unit:Unit,symbol:BinderSymbol,space:Space):Task {
    const key=symbolKey(symbol.id,space),cached=unit.symbols.get(key);
    if(cached)return cached;
    const value=task(()=>{
      // Los imports ESM conservan el destino real; un alias sin destino
      // o un namespace no se convierten en any ni en object estructural.
      const imp=unit.imports.get(symbol.id);
      if(imp) {
        const t=imp.target;
        if(imp.status!=='resolved'||!t)return deferred('unresolved-symbol');
        if(t.kind==='module-namespace')return deferred('namespace');
        if(!t.spaces.includes(space)||space==='value'&&!t.valueAvailable)return deferred('unresolved-symbol');
        const dest=units.get(t.filePath)!;
        return follow(selected(dest,dest.module.binding.symbols[t.symbolId],space,space==='value'?t.valueDeclarationIndices:t.declarationIndices));
      }
      return follow(selected(unit,symbol,space,symbol.declarations.map((_,i)=>i)));
    });
    unit.symbols.set(key,value);return value;
  }
  function nodeTask(unit:Unit,node:EcmaNode,role:CompatibleNodeType['role']):Task {
    const cached=unit.nodes.get(node);if(cached)return cached.task;
    const t=task(()=>role==='annotation'?follow(nodeTask(unit,cast<TsTypeAnnotation>(node).type,'type'),staticFact):
      role==='type'?typePlan(unit,node):expressionPlan(unit,cast<EcmaExpression>(node)));
    unit.nodes.set(node,{task:t,role});return t;
  }
  function typePlan(unit:Unit,node:EcmaNode):Plan {
    const n=cast<TsType>(node);
    switch(n.kind) {
      case 'TsKeywordType':return keyword(n.name);
      case 'TsLiteralType':return literal(n.literal,n.negative);
      case 'TsParenthesizedType':return follow(nodeTask(unit,n.type,'type'),staticFact);
      case 'TsTypeReference':case 'TsTypeQuery': {
        if(n.typeArguments)return deferred('generic');
        return asStatic(reference(unit,unit.module.referenceOf(n.name[0]),n.kind==='TsTypeQuery'?'value':'type'),n.kind==='TsTypeQuery');
      }
      case 'TsImportType': {
        if(n.typeArguments)return deferred('generic');
        return asStatic(reference(unit,unit.module.importTypeOf(n),n.isTypeOf?'value':'type'),n.isTypeOf);
      }
      default:return deferred('unsupported-syntax');
    }
  }
  function asStatic(plan:Plan,valueQuery:boolean):Plan {
    return 'dependency' in plan?follow(plan.dependency,f=>valueQuery&&(f.flowSensitive||mayNarrow(f))?deferred('flow-dependent'):staticFact(f)):plan;
  }
  function expressionUse(unit:Unit,node:EcmaExpression):SemanticUse|undefined {
    if(node.kind==='Identifier') {
      const ref=unit.module.binding.referenceOf(node);
      return ref?.path.length===1?unit.module.referenceOf(node):undefined;
    }
    if(node.kind!=='MemberExpression')return;
    let current:EcmaExpression=node;let length=1;
    while(current.kind==='MemberExpression'&&!current.computed&&!current.optional&&current.property.kind==='Identifier') {
      length++;current=current.object;
    }
    if(current.kind!=='Identifier')return;
    const ref=unit.module.binding.referenceOf(current);
    return ref?.path.length===length?unit.module.referenceOf(current):undefined;
  }
  function expressionPlan(unit:Unit,n:EcmaExpression):Plan {
    switch(n.kind) {
      case 'Literal':return literal(n,false,true);
      case 'Identifier':case 'MemberExpression': {
        const use=expressionUse(unit,n);
        // undefined es el único valor intrínseco de este bloque; respetar
        // cualquier binding léxico o candidato incompatible existente.
        if(n.kind==='Identifier'&&n.name==='undefined'&&use?.resolution.status==='unresolved'&&
          unit.module.binding.referenceOf(n)?.status==='unresolved')return keyword('undefined');
        const plan=reference(unit,use,'value');
        return 'dependency' in plan?follow(plan.dependency,readFact):plan;
      }
      case 'ParenthesizedExpression':return follow(nodeTask(unit,n.expression,'expression'));
      case 'UnaryExpression': {
        if(n.operator==='void')return keyword('undefined');
        if(n.argument.kind==='Literal'&&
          ((n.operator==='-'&&['number','bigint'].includes(n.argument.literalKind))||
           (n.operator==='+'&&n.argument.literalKind==='number')))
          return literal(n.argument,n.operator==='-',true);
        return deferred('unsupported-syntax');
      }
      case 'TsAsExpression':case 'TsTypeAssertion':
        if(n.type.kind==='TsConstType') {
          let operand=n.expression;
          while(operand.kind==='ParenthesizedExpression')operand=operand.expression;
          if(operand.kind!=='Literal'&&!(operand.kind==='UnaryExpression'&&operand.argument.kind==='Literal'))
            return deferred('unsupported-syntax');
          return follow(nodeTask(unit,n.expression,'expression'),f=>
            table.types[f.typeId].kind==='literal'?staticFact(f):deferred('unsupported-syntax'));
        }
        return follow(nodeTask(unit,n.type,'type'),staticFact);
      // El tipo contextual de satisfies, los operadores compuestos y
      // el narrowing quedan pendientes; sí se comprueba su relación inicial.
      default:return deferred('unsupported-syntax');
    }
  }
  function register(unit:Unit,node:EcmaNode,plan:()=>Plan):void {
    const id=unit.module.binding.symbolOfDeclaration(node);if(id===undefined)return;
    const index=unit.declarationIndices.get(id+':'+node.start+':'+node.end);
    if(index===undefined)return;
    const t=task(plan);
    unit.declarations.set(declarationKey(id,index),t);unit.nodes.set(node,{task:t,role:'declaration'});
  }
  function variable(unit:Unit,d:EcmaVariableDeclarator,kind:EcmaVariableDeclaration['declarationKind']):void {
    if(d.id.kind!=='Identifier')return;
    register(unit,d.id,()=>{
      if(d.typeAnnotation)return follow(nodeTask(unit,d.typeAnnotation,'annotation'),f=>{
        const type=table.types[f.typeId];
        return known(f)?table.fact(f.typeId,false,kind!=='const'||type.kind!=='literal'):f;
      });
      if(!d.init)return deferred('no-annotation-or-initializer');
      return follow(nodeTask(unit,d.init,'expression'),f=>{
        if(!known(f))return f;
        if(f.flowSensitive)return deferred('flow-dependent');
        const type=table.types[f.typeId];
        if(kind!=='const'&&type.kind==='keyword'&&(type.name==='null'||type.name==='undefined'))return deferred('flow-dependent');
        const inferred=kind==='const'?f:table.widen(f);
        return table.fact(inferred.typeId,inferred.widening,kind!=='const'||mayNarrow(inferred));
      });
    });
  }
  // Registrar todas las declaraciones antes de evaluar cualquier tipo:
  // el orden textual y el orden del grafo no limitan la resolución.
  for(const unit of units.values())for(const {node,parent,key} of unit.visits) {
    if(node.kind==='VariableDeclarator'&&parent?.kind==='VariableDeclaration')
      variable(unit,cast<EcmaVariableDeclarator>(node),cast<EcmaVariableDeclaration>(parent).declarationKind);
    else if(node.kind==='TsTypeAliasDeclaration') {
      const n=cast<TsTypeAliasDeclaration>(node);
      register(unit,n.id,()=>n.typeParameters?deferred('generic'):follow(nodeTask(unit,n.type,'type'),staticFact));
    } else if(node.kind==='TsAmbientVariable') {
      const n=cast<TsAmbientVariable>(node);
      register(unit,n.id,()=>follow(nodeTask(unit,n.typeAnnotation,'annotation'),f=>known(f)?table.fact(f.typeId,false,true):f));
    } else if(parent&&['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(parent.kind)&&key==='params') {
      const n=cast<EcmaParameter>(node);
      const id=n.kind==='Identifier'?n:n.kind==='AssignmentPattern'&&n.left.kind==='Identifier'?n.left:undefined;
      if(id)register(unit,id,()=>n.optional?deferred('unsupported-syntax'):n.typeAnnotation?
        follow(nodeTask(unit,n.typeAnnotation,'annotation'),f=>known(f)?table.fact(f.typeId,false,true):f):deferred('no-annotation-or-initializer'));
    } else if(node.kind==='TsSignatureParameter') {
      const n=cast<TsSignatureParameter>(node);
      if(n.binding.kind==='Identifier'&&!n.receiver)register(unit,n.binding,()=>n.optional||n.rest?deferred('unsupported-syntax'):n.typeAnnotation?
        follow(nodeTask(unit,n.typeAnnotation,'annotation'),f=>known(f)?table.fact(f.typeId,false,true):f):deferred('no-annotation-or-initializer'));
    } else if(node.kind==='ExportDefaultDeclaration') {
      const n=cast<EcmaExportDefaultDeclaration>(node);
      if(expressionKinds.has(n.declaration.kind))register(unit,n,()=>follow(nodeTask(unit,n.declaration,'expression')));
    }
  }
  for(const unit of units.values())for(const v of unit.visits) {
    if(v.node.kind==='TsTypeAnnotation')nodeTask(unit,v.node,'annotation');
    else if(typeKinds.has(v.node.kind))nodeTask(unit,v.node,'type');
    else if(!unit.nodes.has(v.node)&&expressionPosition(v,unit.module))nodeTask(unit,v.node,'expression');
  }

  function check(unit:Unit,source:EcmaExpression,target:Task,operation:CompatibleTypeDiagnostic['operation']):void {
    const from=evaluate(nodeTask(unit,source,'expression')),to=evaluate(target);
    if(from.flowSensitive||table.assignable(from.typeId,to.typeId)!=='no')return;
    diagnostics.push(Object.freeze({code:'COMPATIBLE_TYPE_NOT_ASSIGNABLE',phase:'TypeChecker',severity:'error',
      message:'El tipo '+table.display(from.typeId)+' no es asignable a '+table.display(to.typeId),
      filePath:unit.module.filePath,line:source.line,column:source.column,range:range(source),
      sourceTypeId:from.typeId,targetTypeId:to.typeId,operation}));
  }
  for(const unit of units.values())for(const {node} of unit.visits) {
    if(node.kind==='VariableDeclarator') {
      const d=cast<EcmaVariableDeclarator>(node);
      if(d.id.kind==='Identifier'&&d.init&&d.typeAnnotation)check(unit,d.init,nodeTask(unit,d.typeAnnotation,'annotation'),'initializer');
    } else if(node.kind==='AssignmentExpression') {
      const n=cast<EcmaAssignment>(node);
      if(n.operator!=='='||n.left.kind!=='Identifier')continue;
      const use=expressionUse(unit,n.left),target=use?.resolution.target;
      if(use?.resolution.status!=='resolved'||target?.kind!=='symbol'||target.filePath!==unit.module.filePath)continue;
      const symbol=unit.module.binding.symbols[target.symbolId];
      if(use.declarationIndices.length!==1||!['let','var','parameter'].includes(symbol.declarations[use.declarationIndices[0]].kind))continue;
      // No asignación a imports ni a propiedades: únicamente el binding
      // local mutable en su tipo declarado/inferido, sin narrowing.
      const lexical=unit.module.binding.referenceOf(n.left);
      if(lexical?.symbolId!==symbol.id)continue;
      check(unit,n.right,selected(unit,symbol,'value',use.declarationIndices),'assignment');
    } else if(node.kind==='TsSatisfiesExpression') {
      const n=cast<TsSatisfiesExpression>(node);check(unit,n.expression,nodeTask(unit,n.type,'type'),'satisfies');
    }
  }

  const modules:CompatibleTypedModule[]=[];
  for(const unit of units.values()) {
    const nodes:CompatibleNodeType[]=[],byNode=new WeakMap<EcmaNode,CompatibleNodeType>();
    const symbols:CompatibleSymbolType[]=[],bySymbol=new Map<string,CompatibleSymbolType>();
    for(const [node,{task:t,role}] of unit.nodes) {
      const item=Object.freeze({...evaluate(t),nodeKind:node.kind,role,range:range(node)});
      nodes.push(item);byNode.set(node,item);
    }
    nodes.sort((a,b)=>a.range.start-b.range.start||a.range.end-b.range.end);
    for(const s of unit.module.binding.symbols)for(const space of s.spaces)if(space!=='namespace') {
      const item=Object.freeze({...evaluate(symbolTask(unit,s,space)),symbolId:s.id,name:s.name,space});
      symbols.push(item);bySymbol.set(symbolKey(s.id,space),item);
    }
    modules.push(Object.freeze({filePath:unit.module.filePath,nodes:Object.freeze(nodes),symbols:Object.freeze(symbols),
      typeOf:(node:EcmaNode)=>byNode.get(node),symbolType:(id:number,space:Space)=>bySymbol.get(symbolKey(id,space))}));
  }
  const order=new Map(modules.map((m,i)=>[m.filePath,i]));
  diagnostics.sort((a,b)=>(order.get(a.filePath!)??0)-(order.get(b.filePath!)??0)||a.range.start-b.range.start||a.range.end-b.range.end);
  const byPath=new Map(modules.map(m=>[m.filePath,m]));
  return Object.freeze({entryPath:project.entryPath,semanticProject:project,types:Object.freeze(table.types),modules:Object.freeze(modules),
    diagnostics:Object.freeze(diagnostics),moduleOf:(filePath:string)=>byPath.get(project.moduleOf(resolve(filePath))?.filePath??resolve(filePath)),
    isAssignable:table.assignable});
}

export function checkCompatibleTypesProject(entryFile:string,host?:CompatibleCompilerHost,overrides?:ReadonlyMap<string,string>,
  options:CompatibleTypeOptions={}):CompatibleTypeProject {
  return analyzeCompatibleTypes(resolveCompatibleProject(entryFile,host,overrides,options));
}
