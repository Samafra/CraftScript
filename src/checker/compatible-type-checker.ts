import { resolve } from 'node:path';
import type { BinderSpace, BinderSymbol } from '../binder/model.js';
import { resolveCompatibleProject } from '../binder/compatible-project.js';
import type { SemanticModule, SemanticProject, SemanticResolution, SemanticUse } from '../binder/semantic-model.js';
import type { CompatibleCompilerHost } from '../compiler/compatible-host.js';
import type { EcmaNode, EcmaCatchClause, EcmaRange, EcmaLiteral, EcmaVariableDeclarator, EcmaVariableDeclaration,
  EcmaExpression, EcmaAssignment, EcmaParameter, EcmaExportDefaultDeclaration, EcmaArray, EcmaObject, EcmaMember, EcmaDefaultFunctionDeclaration, EcmaFunctionExpression, EcmaArrow, EcmaCall, EcmaNewExpression, EcmaReturn, EcmaDefaultClassDeclaration, EcmaClassExpression, EcmaMethodDefinition, EcmaPropertyDefinition } from '../parser/ecmascript-ast.js';
import type { TsType, TsTypeQuery, TsIndexedAccessType, TsTypeAliasDeclaration, TsTypeAnnotation, TsAmbientVariable, TsAmbientVariableDeclaration, TsSignatureParameter, TsSatisfiesExpression, TsInterfaceDeclaration, TsPropertyKey, TsSignature, TsConstructorType, TsAmbientFunctionDeclaration, TsMethodSignature, TsAmbientClassDeclaration, TsClassMethodSignature, TsTypePredicate, TsTypeParameter, TsTypeParameterList, TsTypeArgumentList, TsFunctionOverloadDeclaration, TsClassMethodOverload } from '../parser/typescript-ast.js';
import type { CompatibleTypeProject, CompatibleTypedModule, CompatibleTypeFact, CompatibleNodeType, CompatibleSymbolType,
  CompatibleTypeDiagnostic, CompatibleTypeOptions, CompatibleDeferredReason, CompatibleProperty, CompatibleCallDiagnostic, CompatibleSignatureType, CompatibleClassDiagnostic, CompatibleClassMember, CompatibleMemberVisibility, CompatibleSignatureParameter, CompatibleClassConstructorType, CompatiblePredicate, CompatibleGenericDiagnostic, CompatibleIndexDiagnostic, CompatibleGenericType } from './compatible-type-model.js';
import { buildCompatibleFlow, refineCompatibleFlow, flowTargets, type FlowContract } from './compatible-flow.js';
import { createCompatibleTypeTable, isUnmodeledPrototypeMember } from './compatible-types.js';

type Space = Exclude<BinderSpace,'namespace'>;
type Fields = EcmaNode & Record<string,unknown>;
type WorkPlan = { dependencies: readonly Task[]; transform: (facts:readonly CompatibleTypeFact[])=>Plan };
type Plan = CompatibleTypeFact | WorkPlan;
interface Task { plan:()=>Plan; result?:CompatibleTypeFact }
interface Visit { node:Fields; parent?:Fields; key?:string; owner:Fields; chain:boolean }
type RuntimeFunction=EcmaDefaultFunctionDeclaration|EcmaFunctionExpression|EcmaArrow;
type ClassNode=EcmaDefaultClassDeclaration|EcmaClassExpression|TsAmbientClassDeclaration;
const classes=new Set(['ClassDeclaration','ClassExpression','TsAmbientClassDeclaration']);
const functions=new Set(['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression']);
interface Unit {
  module:SemanticModule;
  visits:Visit[];
  nodes:Map<EcmaNode,{task:Task;role:CompatibleNodeType['role']}>;
  declarations:Map<string,Task>;
  contexts:Map<EcmaNode,Map<'check'|'const',Task>>;
  declarationIndices:Map<string,number>;
  symbols:Map<string,Task>;
  imports:Map<number,SemanticResolution>;
  positions:Map<EcmaNode,Visit>;
  literalConsts:Map<number,EcmaNode>;
  flowOwners:Set<EcmaNode>;
  flow:ReturnType<typeof buildCompatibleFlow>;
  classes:Map<EcmaNode,{instance:Task;constructor:Task;instanceBody:Task;constructorBody:Task}>;
}
const range=(n:EcmaRange):Readonly<EcmaRange>=>Object.freeze({start:n.start,end:n.end,line:n.line,column:n.column,endLine:n.endLine,endColumn:n.endColumn});
const isNode=(v:unknown):v is Fields=>!!v&&typeof v==='object'&&'kind' in v&&typeof v.kind==='string'&&'start' in v;
const cast=<T>(v:unknown):T=>v as T;
const declarationKey=(id:number,index:number,space:Space)=>id+':'+index+':'+space;
const symbolKey=(id:number,space:Space)=>id+':'+space;
const typeKinds=new Set(['TsThisType','TsKeywordType','TsTypeReference','TsArrayType','TsParenthesizedType','TsUnionType','TsIntersectionType',
  'TsLiteralType','TsObjectType','TsTupleType','TsReadonlyType','TsFunctionType','TsConstructorType','TsIndexedAccessType','TsTypeOperator',
  'TsCallSignature','TsConstructSignature','TsMethodSignature','TsAmbientFunctionDeclaration','TsFunctionOverloadDeclaration','TsTypeQuery','TsImportType','TsConditionalType','TsInferType','TsTemplateLiteralType','TsMappedType','TsConstType','TsTypePredicate']);
const expressionKinds=new Set(['Identifier','Literal','ThisExpression','ParenthesizedExpression','ArrayExpression','ObjectExpression',
  'TemplateLiteral','TaggedTemplateExpression','MemberExpression','CallExpression','ChainExpression','UnaryExpression','UpdateExpression',
  'BinaryExpression','LogicalExpression','ConditionalExpression','AssignmentExpression','SequenceExpression','FunctionExpression',
  'ArrowFunctionExpression','AwaitExpression','YieldExpression','ImportExpression','MetaProperty','ClassExpression','NewExpression','Super',
  'PrivateIdentifier','TsInstantiationExpression','TsAsExpression','TsSatisfiesExpression','TsTypeAssertion','TsNonNullExpression']);

/** Recorrido de nodos genuinos, conservando el padre para distinguir claves,
 * specifiers, patrones y parámetros de expresiones; no recorre metadatos. */
function visits(ast:EcmaNode):Visit[] {
  const result:Visit[]=[],stack:Visit[]=[{node:cast<Fields>(ast),owner:cast<Fields>(ast),chain:false}],seen=new Set<EcmaNode>();
  while(stack.length) {
    const v=stack.pop()!;if(seen.has(v.node))continue;seen.add(v.node);result.push(v);
    const children:Visit[]=[];
    for(const [key,value] of Object.entries(v.node)) {
      for(const child of Array.isArray(value)?value:[value])if(isNode(child))children.push({node:child,parent:v.node,key,owner:functions.has(v.node.kind)?v.node:v.owner,chain:v.chain||v.node.kind==='ChainExpression'});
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
  const gather=(dependencies:readonly Task[],transform:WorkPlan['transform']):WorkPlan=>({dependencies,transform});
  const follow=(dependency:Task,transform:(fact:CompatibleTypeFact)=>CompatibleTypeFact=f=>f):WorkPlan=>
    gather([dependency],facts=>transform(facts[0]));
  const known=(fact:CompatibleTypeFact)=>table.types[fact.typeId].kind!=='deferred';
  const diagnostics:(SemanticProject['diagnostics'][number]|CompatibleTypeDiagnostic|CompatibleCallDiagnostic|CompatibleClassDiagnostic|CompatibleGenericDiagnostic|CompatibleIndexDiagnostic)[]=[...project.diagnostics];
  const units=new Map<string,Unit>(project.modules.map(module=>[module.filePath,{module,visits:visits(module.ast),
    nodes:new Map(),declarations:new Map(),contexts:new Map(),declarationIndices:new Map(module.binding.symbols.flatMap(s=>s.declarations.map((d,i)=>[s.id+':'+d.range.start+':'+d.range.end,i] as const))),symbols:new Map(),imports:new Map(module.imports.map(i=>[i.symbolId,i.resolution])),positions:new Map(),literalConsts:new Map(),flowOwners:new Set(),classes:new Map(),flow:null!}]));

  // En flujo aún diferido, no emitir conclusiones sobre una llamada posiblemente
  // estrechada en ramas, bucles o encadenamientos opcionales.
  // Los miembros de un valor de clase son lecturas de propiedades, no
  // constantes léxicas. Una rama, escritura o assertion puede estrecharlos,
  // incluso si el símbolo de la clase conserva exactamente su constructor.
  const memberFlow=new Set<Unit>();
  const hasAssertions=[...units.values()].some(u=>u.visits.some(v=>v.node.kind==='TsTypePredicate'&&v.node.asserts));
  for(const unit of units.values())for(const v of unit.visits) {
    unit.positions.set(v.node,v);
    if(['IfStatement','SwitchStatement','ConditionalExpression','LogicalExpression','ForStatement','ForInStatement','ForOfStatement','WhileStatement','DoWhileStatement','TryStatement'].includes(v.node.kind)) {
      unit.flowOwners.add(v.owner);memberFlow.add(unit);
    }
    if(v.node.kind==='AssignmentExpression'||v.node.kind==='UpdateExpression')memberFlow.add(unit);
  }

  const flowContracts=new Map<string,Map<number,FlowContract>>();
  for(const unit of units.values()){
    const contracts=new Map<number,FlowContract>();flowContracts.set(unit.module.filePath,contracts);
    for(const {node} of unit.visits){
      if(node.kind==='FunctionDeclaration'||node.kind==='TsAmbientFunctionDeclaration'){
        const n=cast<EcmaDefaultFunctionDeclaration|TsAmbientFunctionDeclaration>(node);
        if(!n.id||n.typeParameters||'async' in n&&n.async||'generator' in n&&n.generator)continue;
        const p=n.kind==='TsAmbientFunctionDeclaration'?n.returnType:n.returnType?.type;
        if(p?.kind!=='TsTypePredicate')continue;
        const entries=predicateParameters(n),index=predicateIndex(p,entries);
        if(index<0)continue;
        const id=unit.module.binding.symbolOfDeclaration(n.id);
        if(id!==undefined)contracts.set(id,{kind:p.asserts?'assertion':'predicate',index,arity:entries.length});
      }else if(node.kind==='ClassDeclaration'){
        const n=cast<EcmaDefaultClassDeclaration>(node);
        // No afirmar identidad runtime de clases genéricas o clases con
        // claves computadas (incluido Symbol.hasInstance).
        if(!n.id||n.typeParameters||n.body.body.some(e=>'computed' in e&&e.computed))continue;
        const id=unit.module.binding.symbolOfDeclaration(n.id);
        if(id!==undefined)contracts.set(id,{kind:'class'});
      }
    }
  }
  for(const unit of units.values())unit.flow=buildCompatibleFlow(unit.module,unit.visits,n=>{
    const use=unit.module.referenceOf(n),t=use?.resolution.target;
    return use?.resolution.status==='resolved'&&t?.kind==='symbol'&&t.valueDeclarationIndices.length===1&&use.declarationIndices.length===1?
      flowContracts.get(t.filePath)?.get(t.symbolId):undefined;
  });

  // Solo autorreferencias guardadas por un campo, array o tupla.
  // Los argumentos recursivos deben ser exactamente los parámetros
  // léxicos originales; no crear familias de instancias infinitas.
  type RecursiveDeclaration={declarationId:string;name:string;params:readonly TsTypeParameter[]};
  const recursiveDeclarations=new WeakMap<EcmaNode,RecursiveDeclaration>(),recursiveReferences=new WeakMap<EcmaNode,RecursiveDeclaration>();
  for(const unit of units.values())for(const {node} of unit.visits){
    if(node.kind!=='TsTypeAliasDeclaration'&&node.kind!=='TsInterfaceDeclaration')continue;
    const n=cast<TsTypeAliasDeclaration|TsInterfaceDeclaration>(node),symbol=unit.module.binding.symbolOfDeclaration(n.id);
    if(symbol===undefined||unit.module.binding.symbols[symbol].declarations.length!==1)continue;
    const body=n.kind==='TsTypeAliasDeclaration'?n.type:n.body,params=n.typeParameters?.params??[];
    if(params.length>64||params.some(p=>p.modifiers.length))continue;
    const refs:EcmaNode[]=[];let valid=true;
    for(const v of visits(body)){
      if(v.node.kind!=='TsTypeReference')continue;
      const ref=cast<Extract<TsType,{kind:'TsTypeReference'}>>(v.node),use=unit.module.referenceOf(ref.name[0]),target=use?.resolution.target;
      if(use?.resolution.status!=='resolved'||target?.kind!=='symbol'||target.filePath!==unit.module.filePath||target.symbolId!==symbol)continue;
      refs.push(ref);
      const args=ref.typeArguments?.types??[];
      if(ref.name.length!==1||args.length!==params.length||args.some((arg,i)=>{
        if(arg.kind!=='TsTypeReference'||arg.name.length!==1||arg.typeArguments)return true;
        const u=unit.module.referenceOf(arg.name[0])?.resolution.target;
        return u?.kind!=='symbol'||u.filePath!==unit.module.filePath||u.symbolId!==unit.module.binding.symbolOfDeclaration(params[i].id);
      })){valid=false;break;}
      let parent=unit.positions.get(v.node)?.parent,guard=false;
      while(parent&&parent!==node){
        if(['TsPropertySignature','TsArrayType','TsTupleElement'].includes(parent.kind))guard=true;
        else if(!['TsObjectType','TsTupleType','TsUnionType','TsParenthesizedType','TsReadonlyType'].includes(parent.kind)){valid=false;break;}
        parent=unit.positions.get(parent)?.parent;
      }
      if(!guard||!valid){valid=false;break;}
    }
    if(!valid||!refs.length)continue;
    const info={declarationId:unit.module.filePath+':'+n.id.start,name:n.id.name,params};
    recursiveDeclarations.set(node,info);
    for(const ref of refs)recursiveReferences.set(ref,info);
  }
  function recursivePlan(unit:Unit,n:EcmaNode,body:()=>Plan):Plan {
    const info=recursiveDeclarations.get(n);if(!info)return body();
    return gather([...info.params.map(p=>nodeTask(unit,p.id,'declaration')),task(body)],facts=>
      table.fact(table.recursive(info.declarationId,info.name,facts.slice(0,-1).map(f=>f.typeId),facts.at(-1)!.typeId)));
  }

  // Grafo de tareas de aridad arbitraria, no llamadas recursivas:
  // una arista hacia una tarea activa se difiere sin cancelar hermanos.
  function evaluate(root:Task):CompatibleTypeFact {
    interface Frame {task:Task;plan?:WorkPlan;values:CompatibleTypeFact[]}
    const stack:Frame[]=[{task:root,values:[]}],active=new Set<Task>();
    while(stack.length) {
      const current=stack[stack.length-1];
      if(current.task.result){active.delete(current.task);stack.pop();continue;}
      if(!current.plan) {
        const plan=current.task.plan();
        if(!('dependencies' in plan)){current.task.result=plan;stack.pop();continue;}
        current.plan=plan;active.add(current.task);
      }
      const plan=current.plan;
      if(current.values.length===plan.dependencies.length) {
        const result=plan.transform(current.values);
        if('dependencies' in result){current.plan=result;current.values=[];continue;}
        current.task.result=result;active.delete(current.task);stack.pop();continue;
      }
      const child=plan.dependencies[current.values.length];
      if(child.result)current.values.push(child.result);
      else if(active.has(child))current.values.push(deferred('cycle'));
      else stack.push({task:child,values:[]});
    }
    return root.result!;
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
    return t.kind==='keyword'?!['null','undefined','never'].includes(t.name):
      ['union','intersection','object','array','tuple','class-instance'].includes(t.kind);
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
  const signaturePriorities=new WeakMap<Task,boolean>();
  function literalPriority(n:EcmaNode):boolean {
    // TS clasifica por el nodo de anotación, no el tipo ya expandido:
    // AliasLiteral o ("a") no adelantan la firma.
    return cast<EcmaNode&TsSignature>(n).params.some(p=>!p.rest&&
      (p.typeAnnotation?.type.kind==='TsLiteralType'||
        p.typeAnnotation?.type.kind==='TsKeywordType'&&p.typeAnnotation.type.name==='null'));
  }
  function selected(unit:Unit,symbol:BinderSymbol,space:Space,indices:readonly number[]):Task {
    const matches=indices.filter(i=>symbol.declarations[i]?.spaces.includes(space));
    if(matches.length!==1){
      // Las contribuciones de la misma identidad léxica se agrupan en
      // orden textual. Nunca exponer la implementación como sobrecarga.
      const ordered=[...matches].sort((a,b)=>symbol.declarations[a].range.start-symbol.declarations[b].range.start);
      const declarations=ordered.map(i=>symbol.declarations[i]);
      const signatures=ordered.filter(i=>symbol.declarations[i].kind==='overload');
      const ambient=declarations.length>1&&declarations.every(d=>d.kind==='function'&&d.ambient);
      const implemented=signatures.length>0&&declarations.filter(d=>d.kind==='function'&&!d.ambient).length===1&&
        declarations.every(d=>d.kind==='overload'||d.kind==='function'&&!d.ambient)&&declarations.at(-1)?.kind==='function';
      if(space==='value'&&(ambient||implemented)){
        const deps=(ambient?ordered:signatures).map(i=>unit.declarations.get(declarationKey(symbol.id,i,space)));
        if(deps.every((d):d is Task=>!!d))return task(()=>gather(deps,facts=>table.fact(table.overload('function',facts.map(f=>f.typeId),deps.map(d=>!!signaturePriorities.get(d))))));
      }
      return task(()=>deferred(matches.length?'multiple-declarations':'unresolved-symbol'));
    }
    return unit.declarations.get(declarationKey(symbol.id,matches[0],space))??task(()=>deferred('unsupported-syntax'));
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
  /** Las plantillas se ligan por identidad de declaración, nunca por
   * coincidencia textual del nombre del parámetro. */
  function genericPlan(unit:Unit,params:TsTypeParameterList,category:CompatibleGenericType['category'],body:()=>Plan):Plan {
    if(params.params.length>64||params.params.some(p=>p.modifiers.length))return deferred('generic');
    const deps=params.params.map(p=>nodeTask(unit,p.id,'declaration'));
    return gather([...deps,task(body)],facts=>table.fact(table.generic(category,facts.slice(0,-1).map(f=>f.typeId),facts.at(-1)!.typeId)));
  }
  function typeParameterPlan(unit:Unit,n:TsTypeParameter):Plan {
    if(n.modifiers.length)return deferred('generic');
    const deps=[...(n.constraint?[nodeTask(unit,n.constraint,'type')]:[]),...(n.defaultType?[nodeTask(unit,n.defaultType,'type')]:[])];
    return gather(deps,facts=>table.fact(table.typeParameter({declarationId:unit.module.filePath+':'+n.id.start,name:n.id.name,
      ...(n.constraint?{constraintTypeId:facts[0].typeId}:{}),...(n.defaultType?{defaultTypeId:facts.at(-1)!.typeId}:{})})));
  }
  const applications=new Map<EcmaNode,{unit:Unit;args:TsTypeArgumentList|undefined;template:CompatibleGenericType;result:ReturnType<typeof table.instantiate>}>();
  function applicationPlan(unit:Unit,node:EcmaNode,base:Task,args:TsTypeArgumentList|undefined,category:CompatibleGenericType['category']):Plan {
    return gather([base,...(args?.types??[]).map(t=>nodeTask(unit,t,'type'))],facts=>{
      const f=facts[0],t=table.types[f.typeId];
      if(t.kind!=='generic'||t.category!==category)return args?deferred('generic'):f;
      if(f.flowSensitive&&category==='signature')return deferred('flow-dependent');
      // En las referencias de valor solo se aplica con argumentos explícitos.
      if(category==='signature'&&!args)return deferred('generic');
      const result=table.instantiate(t,facts.slice(1).map(a=>a.typeId));
      applications.set(node,{unit,args,template:t,result});
      return table.fact(result.typeId);
    });
  }
  function typePlan(unit:Unit,node:EcmaNode):Plan {
    const n=cast<TsType|TsMethodSignature|TsAmbientFunctionDeclaration|TsFunctionOverloadDeclaration|TsTypePredicate| (EcmaNode<'TsCallSignature'|'TsConstructSignature'>&TsSignature)>(node);
    switch(n.kind) {
      case 'TsKeywordType':return keyword(n.name);
      case 'TsTypePredicate':return keyword(n.asserts?'void':'boolean');
      case 'TsLiteralType':return literal(n.literal,n.negative);
      case 'TsParenthesizedType':return follow(nodeTask(unit,n.type,'type'),staticFact);
      case 'TsUnionType':case 'TsIntersectionType':
        return gather(n.types.map(t=>nodeTask(unit,t,'type')),facts=>table.fact(
          n.kind==='TsUnionType'?table.union(facts.map(f=>f.typeId)):table.intersection(facts.map(f=>f.typeId))));
      case 'TsTypeOperator':return n.operator==='keyof'?
        follow(nodeTask(unit,n.type,'type'),f=>table.fact(table.keyof(f.typeId))):deferred('unsupported-syntax');
      case 'TsIndexedAccessType':return gather([nodeTask(unit,n.objectType,'type'),nodeTask(unit,n.indexType,'type')],([object,index])=>
        table.fact(table.indexedAccess(object.typeId,index.typeId).typeId));
      case 'TsMappedType': {
        if(!n.type)return deferred('unsupported-syntax');
        let domain=n.constraint;while(domain.kind==='TsParenthesizedType')domain=domain.type;
        const source=domain.kind==='TsTypeOperator'&&domain.operator==='keyof'?domain.type:undefined;
        const modifier=(m:typeof n.readonlyModifier)=>m===null?'preserve':m==='-'?'remove':'add';
        return gather([nodeTask(unit,n.parameter,'declaration'),nodeTask(unit,n.constraint,'type'),nodeTask(unit,n.type,'type'),
          ...(source?[nodeTask(unit,source,'type')]:[]),...(n.nameType?[nodeTask(unit,n.nameType,'type')]:[])],facts=>{
            const [parameter,constraint,value]=facts;
            return table.fact(table.mapped({parameterTypeId:parameter.typeId,constraintTypeId:constraint.typeId,valueTypeId:value.typeId,
              sourceTypeId:(source?facts[3].typeId:undefined)??table.mappedSource(constraint.typeId),
              nameTypeId:n.nameType?facts.at(-1)!.typeId:undefined,
              readonlyModifier:modifier(n.readonlyModifier),optionalModifier:modifier(n.optionalModifier)}));
          });
      }
      case 'TsTemplateLiteralType':
        return gather(n.types.map(t=>nodeTask(unit,t,'type')),facts=>table.fact(table.templateLiteral(
          n.quasis.map(q=>q.cooked??q.raw),facts.map(f=>f.typeId))));
      case 'TsInferType':return unit.nodes.has(n.id)?follow(nodeTask(unit,n.id,'declaration'),staticFact):deferred('unsupported-syntax');
      case 'TsConditionalType': {
        const inferred=visits(n.extendsType).filter(v=>{
          if(v.node.kind!=='TsInferType')return false;
          let parent=unit.positions.get(v.node)?.parent;
          while(parent&&parent.kind!=='TsConditionalType')parent=unit.positions.get(parent)?.parent;
          return parent===node;
        }).map(v=>cast<Extract<TsType,{kind:'TsInferType'}>>(v.node));
        if(inferred.length>64)return deferred('unsupported-syntax');
        return gather([...([n.checkType,n.extendsType,n.trueType,n.falseType].map(t=>nodeTask(unit,t,'type'))),
          ...inferred.map(t=>nodeTask(unit,t.id,'declaration'))],([check,ext,yes,no,...params])=>{
          let syntax=n.checkType;while(syntax.kind==='TsParenthesizedType')syntax=syntax.type;
          const bindings=params.map(f=>table.types[f.typeId]);
          if(bindings.some(t=>t.kind!=='type-parameter'||!t.inferred))return deferred('unsupported-syntax');
          const distributed=syntax.kind==='TsTypeReference'&&table.types[check.typeId].kind==='type-parameter';
          return table.fact(table.keyConditional(check.typeId,ext.typeId,yes.typeId,no.typeId,distributed,
            distributed?check.typeId:undefined,bindings.map(t=>({parameterTypeId:t.id,...(t.kind==='type-parameter'&&t.constraintTypeId!==undefined?{constraintTypeId:t.constraintTypeId}:{})}))));
        });
      }
      case 'TsArrayType':return follow(nodeTask(unit,n.elementType,'type'),f=>table.fact(table.array(f.typeId)));
      case 'TsTupleType': {
        if(n.elements.some(e=>e.rest))return deferred('unsupported-syntax');
        return gather(n.elements.map(e=>nodeTask(unit,e.type,'type')),facts=>table.fact(table.tuple(
          facts.map((f,i)=>({typeId:f.typeId,optional:n.elements[i].optional})))));
      }
      case 'TsReadonlyType':return follow(nodeTask(unit,n.type,'type'),f=>{
        const t=table.types[f.typeId];
        return t.kind==='array'?table.fact(table.array(t.elementTypeId,true)):
          t.kind==='tuple'?table.fact(table.tuple(t.elements,true)):f;
      });
      case 'TsFunctionType':case 'TsConstructorType':case 'TsMethodSignature':case 'TsCallSignature':case 'TsConstructSignature':case 'TsAmbientFunctionDeclaration':case 'TsFunctionOverloadDeclaration':
        return signaturePlan(unit,n);
      case 'TsObjectType': {
        const properties:{name:string;numericKey?:true;optional:boolean;readonly:boolean;nodes:EcmaNode[];method:boolean}[]=[];
        const calls:EcmaNode[]=[],constructs:EcmaNode[]=[];
        const byName=new Map<string,(typeof properties)[number]>();
        for(const m of n.members) {
          if(m.kind==='TsCallSignature'){calls.push(m);continue;}
          if(m.kind==='TsConstructSignature'){constructs.push(m);continue;}
          if(m.kind!=='TsPropertySignature'&&m.kind!=='TsMethodSignature')return deferred('unsupported-syntax');
          const name=propertyName(m.key);
          if(name===undefined)return deferred('unsupported-syntax');
          const prior=byName.get(name);
          if(prior){
            if(!prior.method||m.kind!=='TsMethodSignature'||m.optional!==prior.optional||prior.numericKey!==numericKey(m.key))return deferred('unsupported-syntax');
            prior.nodes.push(m);continue;
          }
          const prop={name,numericKey:numericKey(m.key),optional:m.optional,readonly:m.kind==='TsPropertySignature'&&m.readonly,
            nodes:[m.kind==='TsPropertySignature'?m.type:m],method:m.kind==='TsMethodSignature'};
          properties.push(prop);byName.set(name,prop);
        }
        const family=(nodes:EcmaNode[],kind:CompatibleSignatureType['kind'])=>task(()=>gather(
          nodes.map(p=>nodeTask(unit,p,'type')),facts=>table.fact(table.overload(kind,facts.map(f=>f.typeId),nodes.map(literalPriority)))));
        const deps=[...properties.map(p=>p.nodes.length===1?nodeTask(unit,p.nodes[0],'type'):family(p.nodes,'function')),
          ...(calls.length?[family(calls,'function')]:[]),...(constructs.length?[family(constructs,'constructor')]:[])];
        return gather(deps,facts=>table.fact(table.object(
          properties.map((p,i)=>({name:p.name,numericKey:p.numericKey,optional:p.optional,readonly:p.readonly,typeId:facts[i].typeId})),
          calls.length?facts[properties.length].typeId:undefined,constructs.length?facts[properties.length+(calls.length?1:0)].typeId:undefined)));
      }
      case 'TsTypeReference':case 'TsTypeQuery': {
        const recursive=recursiveReferences.get(node);
        if(recursive)return gather(recursive.params.map(p=>nodeTask(unit,p.id,'declaration')),facts=>
          table.fact(table.recursiveReference(recursive.declarationId,recursive.name,facts.map(f=>f.typeId))));
        const use=unit.module.referenceOf(n.name[0]);
        // Intrínsecos de cadena del lenguaje de referencia: una
        // declaración/importación homónima conserva su prioridad.
        if(n.kind==='TsTypeReference'&&n.name.length===1&&use?.resolution.status==='unresolved'&&n.typeArguments?.types.length===1){
          const name=n.name[0].name;
          if(name==='Uppercase'||name==='Lowercase'||name==='Capitalize'||name==='Uncapitalize')
            return follow(nodeTask(unit,n.typeArguments.types[0],'type'),f=>table.fact(table.stringIntrinsic(name,f.typeId)));
        }
        const plan=reference(unit,unit.module.referenceOf(n.name[0]),n.kind==='TsTypeQuery'?'value':'type');
        if(n.kind==='TsTypeQuery')return n.typeArguments?deferred('generic'):asStatic(plan,true,literalConstQuery(unit,n));
        return 'dependencies' in plan?applicationPlan(unit,n,plan.dependencies[0],n.typeArguments,'type'):plan;
      }
      case 'TsImportType': {
        const plan=reference(unit,unit.module.importTypeOf(n),n.isTypeOf?'value':'type');
        if(n.isTypeOf)return n.typeArguments?deferred('generic'):asStatic(plan,true);
        return 'dependencies' in plan?applicationPlan(unit,n,plan.dependencies[0],n.typeArguments,'type'):plan;
      }
      default:return deferred('unsupported-syntax');
    }
  }
  function predicateParameters(n:RuntimeFunction|TsAmbientFunctionDeclaration| (EcmaNode&TsSignature)) {
    return n.params.map(p=>{
      if(p.kind==='TsSignatureParameter')return p.binding.kind==='Identifier'&&p.typeAnnotation&&!p.optional&&!p.rest&&!p.receiver?
        {name:p.binding.name,annotation:p.typeAnnotation}:null;
      return p.kind==='Identifier'&&p.typeAnnotation&&!p.optional&&p.name!=='this'?{name:p.name,annotation:p.typeAnnotation}:null;
    });
  }
  function predicateIndex(p:TsTypePredicate,entries:ReturnType<typeof predicateParameters>):number {
    if(p.parameter.kind!=='Identifier'||entries.some(e=>!e)||!p.type&&!p.asserts)return -1;
    return entries.findIndex(e=>e?.name===(p.parameter as {name:string}).name);
  }
  function predicatePlan(unit:Unit,n:RuntimeFunction|(EcmaNode&TsSignature),p:TsTypePredicate,method=false):Plan {
    const entries=predicateParameters(n),index=predicateIndex(p,entries);
    if(index<0)return deferred('unsupported-syntax');
    const deps=entries.map(e=>nodeTask(unit,e!.annotation,'annotation'));
    if(p.type)deps.push(nodeTask(unit,p.type,'type'));
    return gather(deps,facts=>{
      const target=p.type?facts[entries.length].typeId:undefined;
      if(target!==undefined&&table.assignable(target,facts[index].typeId)!=='yes')return deferred('unsupported-syntax');
      const predicate:CompatiblePredicate={kind:p.asserts?(p.type?'asserts-is':'asserts-truthy'):'is',parameterIndex:index,...(target===undefined?{}:{typeId:target})};
      return table.fact(table.signature('function',entries.map((_,i)=>({typeId:facts[i].typeId,optional:false,rest:false})),
        table.keyword(p.asserts?'void':'boolean'),method,false,predicate));
    });
  }
  function flowPlan(unit:Unit,n:EcmaNode,binding:Task,use?:SemanticUse):Plan {
    const target=use?.resolution.target,owner=unit.positions.get(n)?.owner;
    // Un contrato importado no tiene inicializador local. En flujo lineal
    // se usa su anotación; con ramas o assertions no se inventa una
    // precisión que este CFG todavía no puede demostrar.
    if(target&&units.get(target.filePath)?.module.declarationFile&&owner&&
      !unit.flowOwners.has(owner)&&!hasAssertions) return follow(binding,staticFact);
    const state=unit.flow.uses.get(n),keys=flowTargets(state);
    const targets=keys.map(key=>unit.flow.targets.get(key)!);
    return gather([binding,...targets.map(t=>nodeTask(unit,t.node,'expression'))],facts=>{
      const resolved=new Map(keys.map((key,i)=>[key,{contract:targets[i].kind,type:table.types[facts[i+1].typeId]}] as const));
      return refineCompatibleFlow(table,readFact(facts[0]),state,key=>resolved.get(key));
    });
  }
  function signaturePlan(unit:Unit,n:EcmaNode&TsSignature,body=false):Plan {
    if('async' in n&&n.async)return deferred('unsupported-syntax');
    if(n.typeParameters&&!body)return n.kind==='TsConstructorType'||n.kind==='TsConstructSignature'||n.returnType?.kind==='TsTypePredicate'?deferred('generic'):
      genericPlan(unit,n.typeParameters,'signature',()=>signaturePlan(unit,n,true));
    if(n.returnType?.kind==='TsTypePredicate')return n.kind==='TsConstructorType'||n.kind==='TsConstructSignature'?deferred('unsupported-syntax'):
      predicatePlan(unit,n,n.returnType,n.kind==='TsMethodSignature');
    if(!n.returnType||n.params.some(p=>p.receiver||p.binding.kind!=='Identifier'||!p.typeAnnotation))
      return deferred('unsupported-syntax');
    const deps=[...n.params.map(p=>nodeTask(unit,p.typeAnnotation!,'annotation')),nodeTask(unit,n.returnType,'type')];
    const construct=n.kind==='TsConstructorType'||n.kind==='TsConstructSignature';
    return gather(deps,facts=>table.fact(table.signature(construct?'constructor':'function',
      n.params.map((p,i)=>({typeId:facts[i].typeId,optional:p.optional,rest:p.rest})),facts[facts.length-1].typeId,
      (n.kind==='TsMethodSignature'||n.kind==='TsClassMethodSignature'||n.kind==='TsClassMethodOverload'),n.kind==='TsConstructorType'&&cast<TsConstructorType>(n).abstract)));
  }
  function parameterId(n:EcmaParameter) {
    return n.kind==='Identifier'?n:n.kind==='AssignmentPattern'&&n.left.kind==='Identifier'?n.left:
      n.kind==='RestElement'&&n.argument.kind==='Identifier'?n.argument:undefined;
  }
  // El contexto pertenece a la posición sintáctica, no al nombre del
  // parámetro ni a un candidato de sobrecarga. Las tareas comparten el
  // detector de ciclos del DAG y no mutan el AST ni el binder.
  const expectedTypes=new WeakMap<EcmaNode,Task>();
  function expectedType(unit:Unit,n:EcmaNode):Task {
    const cached=expectedTypes.get(n);if(cached)return cached;
    const value=task(()=>expectedPlan(unit,n));expectedTypes.set(n,value);return value;
  }
  const noContext=()=>deferred('no-annotation-or-initializer');
  function callbackSignature(id:number):CompatibleSignatureType|undefined {
    const t=table.types[id];
    // Un destino opcional con una única alternativa invocable conserva
    // el contrato. No fusionar uniones de firmas ni sobrecargas.
    const candidates=t.kind==='union'?t.members.filter(m=>{
      const a=table.types[m];return !(a.kind==='keyword'&&(a.name==='undefined'||a.name==='null'));
    }):[id];
    if(candidates.length!==1)return;
    const sig=table.signatureOf(candidates[0],'function');
    if(sig&&!sig.predicate)return sig;
  }
  function callbackReturn(unit:Unit,n:RuntimeFunction):Plan {
    if(n.async||'generator' in n&&n.generator)return noContext();
    if(n.returnType)return follow(nodeTask(unit,n.returnType,'annotation'),staticFact);
    if(n.kind==='FunctionDeclaration'||n.typeParameters)return noContext();
    return follow(expectedType(unit,n),f=>{
      const sig=callbackSignature(f.typeId);return sig?table.fact(sig.returnTypeId):noContext();
    });
  }
  function assignmentTarget(unit:Unit,n:EcmaAssignment):Task|undefined {
    if(n.operator!=='='||n.left.kind!=='Identifier')return;
    const use=expressionUse(unit,n.left),target=use?.resolution.target;
    if(use?.resolution.status!=='resolved'||target?.kind!=='symbol'||target.filePath!==unit.module.filePath)return;
    const symbol=unit.module.binding.symbols[target.symbolId];
    if(use.declarationIndices.length!==1||!['let','var','parameter','catch-parameter'].includes(symbol.declarations[use.declarationIndices[0]].kind))return;
    if(unit.module.binding.referenceOf(n.left)?.symbolId!==symbol.id)return;
    return selected(unit,symbol,'value',use.declarationIndices);
  }
  function expectedPlan(unit:Unit,n:EcmaNode):Plan {
    const visit=unit.positions.get(n),parent=visit?.parent,key=visit?.key;
    if(!parent)return noContext();
    if(parent.kind==='ParenthesizedExpression'||parent.kind==='ConditionalExpression'&&(key==='consequent'||key==='alternate'))
      return follow(expectedType(unit,parent));
    if((parent.kind==='VariableDeclarator'&&key==='init'||parent.kind==='PropertyDefinition'&&key==='value'||
      parent.kind==='AssignmentPattern'&&key==='right')&&parent.typeAnnotation)
      return follow(nodeTask(unit,cast<TsTypeAnnotation>(parent.typeAnnotation),'annotation'),staticFact);
    if(['TsSatisfiesExpression','TsAsExpression','TsTypeAssertion'].includes(parent.kind)&&key==='expression'&&
      cast<EcmaNode>(parent.type).kind!=='TsConstType')
      return follow(nodeTask(unit,cast<TsSatisfiesExpression>(parent).type,'type'),staticFact);
    if(parent.kind==='AssignmentExpression'&&key==='right'){
      const target=assignmentTarget(unit,cast<EcmaAssignment>(parent));return target?follow(target,staticFact):noContext();
    }
    if(parent.kind==='ReturnStatement'&&key==='argument'&&visit&&functions.has(visit.owner.kind))
      return callbackReturn(unit,cast<RuntimeFunction>(visit.owner));
    if(parent.kind==='ArrowFunctionExpression'&&key==='body')return callbackReturn(unit,cast<EcmaArrow>(parent));
    if((parent.kind==='Property'||parent.kind==='ObjectMethod')&&key==='value'&&!parent.computed){
      const object=unit.positions.get(parent)?.parent;
      const name=propertyName(cast<EcmaExpression>(parent.key));
      if(object?.kind!=='ObjectExpression'||name===undefined||name==='__proto__'||parent.kind==='ObjectMethod'&&parent.methodKind!=='method')return noContext();
      const properties=cast<EcmaObject>(object).properties;
      if(properties.some(p=>p.kind==='SpreadElement'||p.computed)||properties.filter(p=>p.kind!=='SpreadElement'&&propertyName(p.key)===name).length!==1)return noContext();
      return follow(expectedType(unit,object),f=>{
        const prop=table.objectShape(f.typeId)?.find(p=>p.name===name);
        return prop?table.fact(prop.typeId):noContext();
      });
    }
    if(parent.kind==='ArrayExpression'&&key==='elements'){
      const elements=cast<EcmaArray>(parent).elements,index=elements.indexOf(cast<EcmaExpression>(n));
      if(index<0||elements.some(e=>!e||e.kind==='SpreadElement'))return noContext();
      return follow(expectedType(unit,parent),f=>{
        const t=table.types[f.typeId],id=t.kind==='array'?t.elementTypeId:t.kind==='tuple'?t.elements[index]?.typeId:undefined;
        return id===undefined?noContext():table.fact(id);
      });
    }
    if((parent.kind==='CallExpression'||parent.kind==='NewExpression')&&key==='arguments'){
      const call=cast<EcmaCall|EcmaNewExpression>(parent),index=call.arguments.indexOf(cast<EcmaExpression>(n));
      // Nunca pedir la firma inferida por los propios argumentos: los
      // candidatos genéricos y sobrecargados no son un contexto único.
      if(index<0||call.arguments.some(a=>a.kind==='SpreadElement')||call.callee.kind==='Super'||
        call.kind==='CallExpression'&&call.optional||unit.positions.get(call)?.chain)return noContext();
      const base=call.typeArguments?callTarget(unit,call):nodeTask(unit,call.callee,'expression');
      if(!base)return noContext();
      return follow(base,f=>{
        const sig=callSignature(unit,call,f);
        if(!sig||sig.abstract||sig.predicate)return noContext();
        const p=sig.parameters[Math.min(index,sig.parameters.length-1)];
        if(!p||index>=sig.parameters.length&&!p.rest)return noContext();
        const t=table.types[p.typeId];
        return p.rest?t.kind==='array'?table.fact(t.elementTypeId):noContext():table.fact(p.typeId);
      });
    }
    return noContext();
  }
  function parameterPlan(unit:Unit,n:EcmaParameter):Plan {
    if(!parameterId(n)||parameterId(n)!.name==='this')return deferred('unsupported-syntax');
    if(n.typeAnnotation)return follow(nodeTask(unit,n.typeAnnotation,'annotation'),staticFact);
    const parent=unit.positions.get(n)?.parent;
    const fallback=():Plan=>n.kind==='AssignmentPattern'?follow(nodeTask(unit,n.right,'expression'),f=>f.flowSensitive?deferred('flow-dependent'):table.widen(f)):noContext();
    if(!parent||!['ArrowFunctionExpression','FunctionExpression'].includes(parent.kind))return fallback();
    const fn=cast<RuntimeFunction>(parent);
    if(fn.typeParameters||fn.async||'generator' in fn&&fn.generator)return fallback();
    return gather([expectedType(unit,fn)],([f])=>{
      const sig=callbackSignature(f.typeId);
      if(!sig)return fallback();
      const index=fn.params.indexOf(n),p=sig.parameters[Math.min(index,sig.parameters.length-1)];
      if(!p||index<0||index>=sig.parameters.length&&!p.rest)return noContext();
      // Defaults, rest de la propia flecha y destructuring necesitan
      // tratamiento de patrones y widening adicional.
      if(n.kind!=='Identifier')return deferred('unsupported-syntax');
      const t=table.types[p.typeId],id=p.rest&&t.kind==='array'?t.elementTypeId:p.typeId;
      return table.fact(p.optional?table.union([id,table.keyword('undefined')]):id);
    });
  }
  /** La lectura directa de un parámetro propio en un cuerpo formado
   * por un único retorno no depende de ramas ni de asignaciones previas.
   * No extender esta excepción a capturas, defaults con efectos o bloques. */
  function directParameter(unit:Unit,n:RuntimeFunction,arg:EcmaExpression,contextualMember=false):boolean {
    if(n.params.some(p=>p.kind==='AssignmentPattern'))return false;
    if(n.body.kind==='BlockStatement'&&(n.body.body.length!==1||n.body.body[0].kind!=='ReturnStatement'||n.body.body[0].argument!==arg))return false;
    if(n.body.kind!=='BlockStatement'&&n.body!==arg)return false;
    // En un retorno contextual simple también se conocen las lecturas
    // de miembros declarados, sin calls, efectividad opcional ni escrituras.
    if(contextualMember)while(arg.kind==='ParenthesizedExpression'||arg.kind==='MemberExpression'&&!arg.optional&&
      (!arg.computed||arg.property.kind==='Literal'))arg=arg.kind==='ParenthesizedExpression'?arg.expression:arg.object;
    if(arg.kind!=='Identifier')return false;
    const ref=unit.module.binding.referenceOf(arg);
    return ref?.symbolId!==null&&ref?.symbolId!==undefined&&n.params.some(p=>{
      const id=parameterId(p);return id!==undefined&&unit.module.binding.symbolOfDeclaration(id)===ref.symbolId;
    });
  }
  function runtimePlan(unit:Unit,n:RuntimeFunction,contextual=false,body=false):Plan {
    if(n.typeParameters&&!body)return !n.returnType||n.returnType.type.kind==='TsTypePredicate'?deferred('generic'):
      genericPlan(unit,n.typeParameters,'signature',()=>runtimePlan(unit,n,contextual,true));
    if(n.async||('generator' in n&&n.generator))return deferred('unsupported-syntax');
    if(n.returnType?.type.kind==='TsTypePredicate')return predicatePlan(unit,n,n.returnType.type,
      ['ObjectMethod','MethodDefinition'].includes(unit.positions.get(n)?.parent?.kind??''));
    const params=n.params.map(p=>task(()=>parameterPlan(unit,p)));
    // Los retornos frescos conservan su forma literal durante una
    // asignación contextual; el hecho de expresión independiente ensancha.
    const inferred=(arg:EcmaExpression)=>task(()=>gather([
      contextual?contextTask(unit,arg,'check'):nodeTask(unit,arg,'expression'),task(()=>callbackReturn(unit,n))
    ],([f,target])=>{
      if(f.flowSensitive&&!directParameter(unit,n,arg,known(target)))return deferred('flow-dependent');
      if(contextual)return staticFact(f);
      const actual=staticFact(f),t=table.types[target.typeId],a=table.types[f.typeId];
      // Una unión de literales o una anotación literal del destino
      // conserva el retorno fresco; un contrato amplio no lo congela.
      if(a.kind==='literal'&&f.widening){
        const members=t.kind==='union'?t.members:[t.id];
        if(members.some(id=>{
          const m=table.types[id];return m.kind==='literal'&&m.literalKind===a.literalKind||
            m.kind==='keyword'&&m.name==='boolean'&&a.literalKind==='boolean';
        }))return actual;
      }
      // La forma contextual de un retorno compuesto puede diferir de
      // su forma inferida habitual (tupla, literales de propiedades).
      // No exponer ese widening como hecho de expresión de satisfies.
      if(known(target)){
        const pending:EcmaExpression[]=[arg];
        while(pending.length){
          const operand=pending.pop()!;
          if(operand.kind==='ArrayExpression'||operand.kind==='ObjectExpression')return deferred('flow-dependent');
          if(operand.kind==='ParenthesizedExpression')pending.push(operand.expression);
          if(operand.kind==='ConditionalExpression')pending.push(operand.consequent,operand.alternate);
        }
      }
      return table.widen(f.flowSensitive?actual:f);
    }));
    let result:Task;
    if(n.returnType)result=nodeTask(unit,n.returnType,'annotation');
    else if(n.body.kind!=='BlockStatement')result=inferred(n.body);
    else if(!n.body.body.length)result=task(()=>keyword('void'));
    else if(n.body.body.length===1&&n.body.body[0].kind==='ReturnStatement') {
      const arg=n.body.body[0].argument;
      result=arg?inferred(arg):task(()=>keyword('void'));
    } else return deferred('flow-dependent');
    return gather([...params,result],facts=>table.fact(table.signature('function',
      n.params.map((p,i)=>({typeId:facts[i].typeId,optional:!!p.optional||p.kind==='AssignmentPattern',rest:p.kind==='RestElement'})),
      facts[facts.length-1].typeId,['ObjectMethod','MethodDefinition'].includes(unit.positions.get(n)?.parent?.kind??''))));
  }
  const classIdentity=(unit:Unit,n:ClassNode)=>unit.module.filePath+':'+n.start;
  const className=(n:ClassNode)=>n.id?.name??'clase anónima';
  const abstractClass=(n:ClassNode)=>'abstract' in n&&!!n.abstract;
  function visibility(modifiers:readonly string[]|undefined,privateName=false):CompatibleMemberVisibility {
    return privateName?'ecmascript-private':modifiers?.includes('private')?'private':modifiers?.includes('protected')?'protected':'public';
  }
  function classTasks(unit:Unit,n:ClassNode) {
    const cached=unit.classes.get(n);if(cached)return cached;
    const instanceBody=task(()=>classPlan(unit,n,false)),constructorBody=task(()=>classPlan(unit,n,true));
    const params=n.typeParameters;
    const pair={instanceBody,constructorBody,instance:params?task(()=>genericPlan(unit,params,'type',()=>follow(instanceBody))):instanceBody,
      constructor:params?task(()=>genericPlan(unit,params,'signature',()=>follow(constructorBody))):constructorBody};
    unit.classes.set(n,pair);return pair;
  }
  function heritage(unit:Unit,n:ClassNode):Task|undefined {
    if(n.kind==='TsAmbientClassDeclaration') {
      if(!n.extends)return;
      const base=n.extends;
      return task(()=>{
        const plan=reference(unit,unit.module.referenceOf(base.name[0]),'value');
        return base.typeArguments&&'dependencies' in plan?applicationPlan(unit,base,plan.dependencies[0],base.typeArguments,'signature'):plan;
      });
    }
    return n.superClass?nodeTask(unit,n.superClass,'expression'):undefined;
  }
  function classMemberName(key:EcmaExpression):string|undefined {
    // El AST conserva el identificador privado sin su prefijo de código.
    return key.kind==='PrivateIdentifier'?'#'+key.name.replace(/^#/,''):propertyName(key);
  }
  function classPlan(unit:Unit,n:ClassNode,statics:boolean):Plan {
    const base=heritage(unit,n),classId=classIdentity(unit,n);
    const members:{name:string;task:Task;meta:Omit<CompatibleClassMember,'typeId'|'name'>}[]=[];
    const constructors: (EcmaMethodDefinition|TsClassMethodSignature)[]=[];
    const constructorOverloads:TsClassMethodOverload[]=[];
    type Method=EcmaMethodDefinition|TsClassMethodSignature|TsClassMethodOverload;
    const methodGroups=new Map<string,Method[]>();
    for(const m of n.body.body){
      if((m.kind!=='MethodDefinition'&&m.kind!=='TsClassMethodSignature'&&m.kind!=='TsClassMethodOverload')||
        m.methodKind!=='method'||m.static!==statics||m.computed&&m.key.kind!=='Literal')continue;
      const name=classMemberName(m.key);if(name===undefined)continue;
      const group=methodGroups.get(name)??[];group.push(m);methodGroups.set(name,group);
    }
    const ownNames=new Set<string>();
    function add(name:string,dependency:Task,modifiers:readonly string[]|undefined,optional:boolean,kind:CompatibleClassMember['memberKind'],privateName=false,numeric?:true) {
      if(ownNames.has(name))return false;
      ownNames.add(name);
      members.push({name,task:dependency,meta:{...(numeric?{numericKey:numeric}:{}),visibility:visibility(modifiers,privateName),declaringClass:classId,memberKind:kind,
        static:statics,abstract:!!modifiers?.includes('abstract'),override:!!modifiers?.includes('override'),optional,readonly:!!modifiers?.includes('readonly')}});
      return true;
    }
    for(const m of n.body.body) {
      if(m.kind==='StaticBlock')continue;
      if('methodKind' in m&&m.methodKind==='constructor') {
        if(m.kind==='TsClassMethodOverload')constructorOverloads.push(m);
        else if(m.kind==='MethodDefinition'||m.kind==='TsClassMethodSignature')constructors.push(m);
        if(!statics&&m.kind==='MethodDefinition')for(const p of m.value.params) {
          if(!p.parameterProperty)continue;
          const name=parameterId(p)?.name;
          if(name===undefined||!add(name,task(()=>parameterPlan(unit,p)),p.parameterProperty.modifiers,!!p.optional,'field'))
            return deferred('unsupported-syntax');
        }
        continue;
      }
      if(m.static!==statics)continue;
      // Una clave calculada no conocida puede añadir o sustituir miembros.
      // Los accessors requieren contratos separados de lectura/escritura.
      if(m.computed&&m.key.kind!=='Literal'||'methodKind' in m&&m.methodKind!=='method')return deferred('unsupported-syntax');
      const name=classMemberName(m.key);if(name===undefined)return deferred('unsupported-syntax');
      let dependency:Task;
      const kind='methodKind' in m?'method':'field';
      if(m.kind==='PropertyDefinition'||m.kind==='TsClassPropertySignature') {
        const annotation=m.typeAnnotation;
        const initializer=m.kind==='PropertyDefinition'?m.value:null;
        if(annotation)dependency=nodeTask(unit,annotation,'annotation');
        else if(initializer)dependency=task(()=>follow(nodeTask(unit,initializer,'expression'),f=>{
          if(f.flowSensitive)return deferred('flow-dependent');
          // Los campos readonly conservan un literal fresco; los mutables ensanchan.
          return m.modifiers?.includes('readonly')?staticFact(f):table.widen(f);
        }));
        else dependency=task(()=>deferred('no-annotation-or-initializer'));
      } else {
        const group=methodGroups.get(name);
        if(group&&group.length>1){
          if(group[0]!==m)continue;
          if(group.some(g=>numericKey(g.key)!==numericKey(m.key)))return deferred('unsupported-syntax');
          const visible=group.filter(g=>g.kind!=='MethodDefinition');
          const valid=(group.every(g=>g.kind==='TsClassMethodSignature')||
            group.at(-1)?.kind==='MethodDefinition'&&group.slice(0,-1).every(g=>g.kind==='TsClassMethodOverload'))&&
            group.every(g=>visibility(g.modifiers,g.key.kind==='PrivateIdentifier')===visibility(m.modifiers,m.key.kind==='PrivateIdentifier')&&
              !!g.optional===!!m.optional&&!!g.modifiers?.includes('abstract')===!!m.modifiers?.includes('abstract'));
          dependency=valid?task(()=>gather(visible.map(g=>task(()=>signaturePlan(unit,cast<TsClassMethodSignature|TsClassMethodOverload>(g)))),
            facts=>table.fact(table.overload('function',facts.map(f=>f.typeId),visible.map(literalPriority))))):task(()=>deferred('multiple-declarations'));
        }else if(m.kind==='MethodDefinition')dependency=nodeTask(unit,m.value,'expression');
        else if(m.kind==='TsClassMethodSignature')dependency=task(()=>signaturePlan(unit,m));
        else dependency=task(()=>deferred('multiple-declarations'));
      }
      if(ownNames.has(name)) {
        // No elegir una implementación o sobrecarga por orden textual.
        if(m.kind==='TsClassMethodOverload'||m.kind==='MethodDefinition'||m.kind==='TsClassMethodSignature') {
          const prior=members.find(x=>x.name===name)!;
          if(prior.meta.memberKind!=='method')return deferred('unsupported-syntax');
          prior.task=task(()=>deferred('multiple-declarations'));continue;
        }
        return deferred('unsupported-syntax');
      }
      if(!add(name,dependency,m.modifiers,!!m.optional,kind,m.key.kind==='PrivateIdentifier',numericKey(m.key)))return deferred('unsupported-syntax');
    }
    const ctor=constructors.length===1?constructors[0]:undefined;
    const constructorGroup=constructorOverloads.length?constructorOverloads:
      constructors.length>1&&constructors.every(m=>m.kind==='TsClassMethodSignature')?constructors:[];
    const ctorMeta=ctor??constructors[0]??constructorOverloads[0];
    const constructorGroupValid=constructorGroup.length>0&&(!constructorOverloads.length||ctor?.kind==='MethodDefinition')&&
      constructorGroup.every(m=>visibility(m.modifiers)===visibility(ctorMeta?.modifiers)&&
        !('typeParameters' in m&&m.typeParameters)&&!('async' in m&&m.async));
    const specs=constructorGroup.length?(constructorGroupValid?constructorGroup:[]):ctor?[ctor]:[];
    const paramLists=specs.map(m=>m.kind==='MethodDefinition'?m.value.params:m.params);
    const paramTasks=statics?paramLists.flatMap(params=>params.map(p=>task(()=>p.kind==='TsSignatureParameter'?
      p.receiver||p.binding.kind!=='Identifier'||!p.typeAnnotation?deferred('unsupported-syntax'):follow(nodeTask(unit,p.typeAnnotation,'annotation'),staticFact):
      parameterPlan(unit,p)))):[];
    const params=n.typeParameters?.params??[];
    const deps=[...params.map(p=>nodeTask(unit,p.id,'declaration')),...(base?[base]:[]),...(statics?[classTasks(unit,n).instanceBody]:[]),...members.map(m=>m.task),...paramTasks];
    return gather(deps,facts=>{
      let offset=params.length;
      const typeArgumentIds=n.typeParameters?facts.slice(0,offset).map(f=>f.typeId):undefined;
      const baseFact=base?facts[offset++]:undefined;
      const baseType=baseFact?table.types[baseFact.typeId]:undefined;
      if(baseType&&baseType.kind!=='class-constructor')return baseType?.kind==='deferred'?baseFact!:deferred('unsupported-syntax');
      const instance=statics?facts[offset++]:undefined;
      if(instance&&!known(instance))return instance;
      const inherited=baseType?(statics?baseType:table.classSide(baseType.instanceTypeId)):undefined;
      const merged=new Map<string,CompatibleClassMember>();
      // ECMAScript #privados homónimos de clases distintas son miembros distintos.
      const key=(m:CompatibleClassMember)=>m.visibility==='ecmascript-private'?m.declaringClass+':'+m.name:m.name;
      for(const m of inherited?.members??[])merged.set(key(m),m);
      for(const spec of members) {
        const member={name:spec.name,typeId:facts[offset++].typeId,...spec.meta};
        const previous=merged.get(key(member));
        if(previous&&(previous.visibility==='private'||member.visibility==='private'))return deferred('unsupported-syntax');
        merged.set(key(member),member);
      }
      const data={classId,name:className(n),abstract:abstractClass(n),members:[...merged.values()],
        ...(typeArgumentIds===undefined?{}:{typeArgumentIds}),
        ...(inherited?{baseTypeId:inherited.id}:{})};
      if(!statics)return table.fact(table.classInstance(data));
      let constructorVisibility:CompatibleClassConstructorType['constructorVisibility']=ctorMeta?
        visibility(ctorMeta.modifiers) as CompatibleClassConstructorType['constructorVisibility']:'public';
      const make=(parameters:readonly CompatibleSignatureParameter[])=>table.signature('constructor',parameters,instance!.typeId,false,abstractClass(n));
      let signatureId:number;
      if(constructorGroup.length&&!constructorGroupValid||constructors.length>1&&!constructorGroup.length)signatureId=table.deferred('multiple-declarations');
      else if(paramLists.length){
        const ids=paramLists.map(params=>make(params.map(p=>({typeId:facts[offset++].typeId,
          optional:p.kind==='TsSignatureParameter'?p.optional:!!p.optional||p.kind==='AssignmentPattern',
          rest:p.kind==='TsSignatureParameter'?p.rest:p.kind==='RestElement'}))));
        signatureId=table.overload('constructor',ids,specs.map(m=>m.kind!=='MethodDefinition'&&literalPriority(m)));
      }else if(baseType){
        constructorVisibility=baseType.constructorVisibility;
        const inheritedSig=table.types[baseType.constructSignatureId];
        signatureId=inheritedSig.kind==='constructor'?make(inheritedSig.parameters):
          inheritedSig.kind==='overload'&&inheritedSig.signatureKind==='constructor'?
            table.overload('constructor',inheritedSig.signatureTypeIds.map(id=>make((table.types[id] as CompatibleSignatureType).parameters)),inheritedSig.literalPriority):
            baseType.constructSignatureId;
      }else signatureId=make([]);
      return table.fact(table.classConstructor({...data,instanceTypeId:instance!.typeId,constructSignatureId:signatureId,constructorVisibility}));
    });
  }
  function nearestClass(unit:Unit,node:EcmaNode):ClassNode|undefined {
    let current=unit.positions.get(node)?.parent;
    while(current) {
      if(classes.has(current.kind))return cast<ClassNode>(current);
      current=unit.positions.get(current)?.parent;
    }
  }
  /** this se limita al receptor léxico de un método/campo de clase;
   * una función ordinaria anidada introduce otro this; las flechas no. */
  function thisClass(unit:Unit,node:EcmaNode):{node:ClassNode;static:boolean}|undefined {
    let current=unit.positions.get(node)?.parent;
    while(current) {
      if(functions.has(current.kind)&&current.kind!=='ArrowFunctionExpression') {
        const parent=unit.positions.get(current)?.parent;
        if(parent?.kind!=='MethodDefinition')return;
        const owner=nearestClass(unit,parent);
        return owner?{node:owner,static:!!parent.static}:undefined;
      }
      if(current.kind==='PropertyDefinition'||current.kind==='StaticBlock') {
        const owner=nearestClass(unit,current);
        return owner?{node:owner,static:current.kind==='StaticBlock'||!!current.static}:undefined;
      }
      if(classes.has(current.kind))return;
      current=unit.positions.get(current)?.parent;
    }
  }
  /** La forma habitual conserva el ensanchamiento de arrays y objetos.
   * Para un patrón de tupla, un literal de array cerrado puede aportar
   * además sus posiciones, ensanchadas individualmente. */
  function inferenceTuple(unit:Unit,n:EcmaExpression):Task {
    while(n.kind==='ParenthesizedExpression')n=n.expression;
    if(n.kind!=='ArrayExpression'||n.elements.some(e=>!e||e.kind==='SpreadElement'))return task(()=>deferred('generic'));
    return task(()=>gather(n.elements.map(e=>nodeTask(unit,e!,'expression')),facts=>
      facts.some(f=>!known(f)||f.flowSensitive)?deferred('flow-dependent'):
        table.fact(table.tuple(facts.map(f=>({typeId:table.widen(f).typeId,optional:false}))))));
  }
  const overloadCalls=new WeakMap<EcmaNode,{callee:CompatibleTypeFact;status:'selected'|'none'|'deferred'}>();
  function overloadCallPlan(unit:Unit,n:EcmaCall|EcmaNewExpression,callee:CompatibleTypeFact):Plan|undefined {
    const kind=n.kind==='CallExpression'?'function':'constructor';
    const family=table.overloadOf(callee.typeId,kind);if(!family)return;
    const owner=unit.positions.get(n)?.owner,t=table.types[callee.typeId];
    // Conservar las comprobaciones de accesibilidad y abstract del
    // constructor original; una firma elegida no las puede ocultar.
    if(t.kind==='class-constructor'&&(t.constructorVisibility!=='public'||t.abstract))return callee;
    if(callee.flowSensitive&&(hasAssertions||owner&&unit.flowOwners.has(owner)))return callee;
    if(n.arguments.length>256)return deferred('multiple-declarations');
    return gather((n.arguments as EcmaExpression[]).map(a=>contextTask(unit,a,'check')),facts=>{
      const selected=table.selectOverload(family,facts);
      overloadCalls.set(n,{callee,status:selected.status});
      return selected.status==='selected'?table.fact(selected.signature.id):deferred('multiple-declarations');
    });
  }
  const inferredCalls=new WeakMap<EcmaNode,{contextSafe:boolean}>();
  function inferredCallPlan(unit:Unit,n:EcmaCall|EcmaNewExpression,base:Task):Plan {
    return gather([base],([callee])=>{
      const overload=overloadCallPlan(unit,n,callee);if(overload)return overload;
      const template=table.types[callee.typeId];
      if(template.kind!=='generic'||template.category!=='signature'||callee.flowSensitive)return callee;
      if(n.kind==='NewExpression'&&table.types[template.bodyTypeId].kind!=='class-constructor')return deferred('generic');
      const args=n.arguments as EcmaExpression[];
      if(args.length>256)return deferred('generic');
      const deps=args.map(a=>nodeTask(unit,a,'expression'));
      return gather([...deps,...args.map(a=>inferenceTuple(unit,a)),...args.map(a=>contextTask(unit,a,'check'))],facts=>{
        const result=table.inferCall(template,facts.slice(0,args.length).map((f,i)=>({
          ...f,...(known(facts[args.length+i])?{tupleTypeId:facts[args.length+i].typeId}:{}),
          ...(known(facts[args.length*2+i])&&!facts[args.length*2+i].flowSensitive?{narrowTypeId:facts[args.length*2+i].typeId}:{})
        })));
        if(!result)return deferred('generic');
        inferredCalls.set(n,{contextSafe:result.contextSafe});
        return result.fact;
      });
    });
  }
  const specializedCalls=new WeakMap<EcmaNode,Task>();
  function callTarget(unit:Unit,n:EcmaCall|EcmaNewExpression):Task|undefined {
    if(n.arguments.some(a=>a.kind==='SpreadElement')||n.kind==='CallExpression'&&n.optional||
      unit.positions.get(n)?.chain||n.callee.kind==='Super')return;
    const base=nodeTask(unit,n.callee,'expression');
    let t=specializedCalls.get(n);if(!t){t=task(()=>n.typeArguments?applicationPlan(unit,n,base,n.typeArguments,'signature'):inferredCallPlan(unit,n,base));specializedCalls.set(n,t);}
    return t;
  }
  function callSignature(unit:Unit,n:EcmaCall|EcmaNewExpression,f:CompatibleTypeFact):CompatibleSignatureType|undefined|null {
    const owner=unit.positions.get(n)?.owner;
    if(f.flowSensitive&&(hasAssertions||owner&&unit.flowOwners.has(owner)))return null;
    const t=table.types[f.typeId];
    if(n.kind==='NewExpression'&&t.kind==='class-constructor'&&t.constructorVisibility!=='public') {
      const current=nearestClass(unit,n);
      if(!current||classIdentity(unit,current)!==t.classId)return null;
      const sig=table.types[t.constructSignatureId];return sig.kind==='constructor'?sig:null;
    }
    return table.signatureOf(f.typeId,n.kind==='CallExpression'?'function':'constructor');
  }
  /** Una consulta local posterior a un const literal cerrado, en el
   * mismo cuerpo sin ramas, escrituras ni assertions, conserva la
   * forma inferida. No extender a aliases, unions ni bindings mutables. */
  function literalConstQuery(unit:Unit,n:TsTypeQuery):boolean {
    if(n.name.length!==1||hasAssertions||memberFlow.has(unit))return false;
    const use=unit.module.referenceOf(n.name[0]),target=use?.resolution.target;
    if(use?.resolution.status!=='resolved'||target?.kind!=='symbol'||target.filePath!==unit.module.filePath||use.declarationIndices.length!==1)return false;
    const declaration=unit.literalConsts.get(target.symbolId);
    return !!declaration&&declaration.end<=n.start&&unit.positions.get(declaration)?.owner===unit.positions.get(n)?.owner;
  }
  function asStatic(plan:Plan,valueQuery:boolean,literalConst=false):Plan {
    return 'dependencies' in plan?follow(plan.dependencies[0],f=>valueQuery&&(f.flowSensitive||mayNarrow(f))&&!(literalConst&&['object','array','tuple'].includes(table.types[f.typeId].kind))?deferred('flow-dependent'):staticFact(f)):plan;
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
  /** Las operaciones primitivas homogéneas mantienen su familia incluso
   * si el flujo estrecha una lectura a uno de sus literales. No intentar
   * coerciones de objetos, any, uniones mixtas ni sobrecargas de operadores. */
  function primitiveFamily(id:number):'number'|'bigint'|'string'|'boolean'|undefined {
    const t=table.types[id],kind=t.kind==='literal'?t.literalKind:t.kind==='keyword'?t.name:undefined;
    return kind==='number'||kind==='bigint'||kind==='string'||kind==='boolean'?kind:undefined;
  }
  function expressionPlan(unit:Unit,n:EcmaExpression):Plan {
    switch(n.kind) {
      case 'Literal':return literal(n,false,true);
      case 'FunctionExpression':case 'ArrowFunctionExpression':return runtimePlan(unit,n);
      case 'ClassExpression':return follow(classTasks(unit,n).constructor);
      case 'ThisExpression': {
        const c=thisClass(unit,n);if(!c)return deferred('unsupported-syntax');
        const pair=classTasks(unit,c.node);
        return follow(c.static?pair.constructorBody:pair.instanceBody,f=>known(f)?table.fact(f.typeId,false,true):f);
      }
      case 'CallExpression':case 'NewExpression': {
        const target=callTarget(unit,n);if(!target)return deferred('unsupported-syntax');
        return follow(target,f=>{
          if(!known(f))return f;
          const signature=callSignature(unit,n,f);
          return signature&&!signature.abstract?table.fact(signature.returnTypeId,!!inferredCalls.get(n)&&f.widening):deferred('flow-dependent');
        });
      }
      case 'TsInstantiationExpression':return applicationPlan(unit,n,nodeTask(unit,n.expression,'expression'),n.typeArguments,'signature');
      case 'ArrayExpression':case 'ObjectExpression':return containerPlan(unit,n,'infer');
      case 'Identifier':case 'MemberExpression': {
        const use=expressionUse(unit,n);
        // undefined es el único valor intrínseco de este bloque; respetar
        // cualquier binding léxico o candidato incompatible existente.
        if(n.kind==='Identifier'&&n.name==='undefined'&&use?.resolution.status==='unresolved'&&
          unit.module.binding.referenceOf(n)?.status==='unresolved')return keyword('undefined');
        if(n.kind==='Identifier'&&!use) {
          // Una raíz léxica de una ruta de propiedades conserva SU tipo,
          // no el tipo terminal del miembro resuelto por el grafo.
          const root=unit.module.binding.referenceOf(n);
          const global=unit.module.referenceOf(n)?.globalRoot;
          if(global) {
            const plan=reference(unit,global,'value');
            return 'dependencies' in plan?flowPlan(unit,n,plan.dependencies[0],global):plan;
          }
          if(root&&root.path.length>1&&root.symbolId!==null&&root.matchedSpace==='value'&&
            (root.status==='resolved'||root.status==='deferred-alias')) {
            const s=unit.module.binding.symbols[root.symbolId];
            const binding=root.status==='deferred-alias'?symbolTask(unit,s,'value'):selected(unit,s,'value',root.declarationIndices);
            return flowPlan(unit,n,binding);
          }
        }
        if(n.kind==='MemberExpression'&&(!use||use.resolution.status==='deferred-member'))return memberPlan(unit,n);
        const plan=reference(unit,use,'value');
        return 'dependencies' in plan?flowPlan(unit,n,plan.dependencies[0],use):plan;
      }
      case 'ConditionalExpression':return gather([nodeTask(unit,n.consequent,'expression'),nodeTask(unit,n.alternate,'expression')],([a,b])=>{
        // Los brazos ya leen sus propios hechos de flujo. No ensanchar
        // una unión de literales frescos como si fuera un solo literal.
        if(!known(a)||!known(b)||a.flowSensitive||b.flowSensitive)return deferred('flow-dependent');
        if(a.typeId===b.typeId&&a.widening===b.widening)return a;
        if(a.widening||b.widening)return deferred('flow-dependent');
        return table.fact(table.union([a.typeId,b.typeId]));
      });
      case 'ParenthesizedExpression':return follow(nodeTask(unit,n.expression,'expression'));
      case 'BinaryExpression':return gather([nodeTask(unit,n.left,'expression'),nodeTask(unit,n.right,'expression')],([a,b])=>{
        const left=primitiveFamily(a.typeId),right=primitiveFamily(b.typeId);
        if(!left||!right)return deferred('unsupported-syntax');
        if(n.operator==='+'&&(left==='string'||right==='string'))return keyword('string');
        if(['+','-','*','/','%','**','<<','>>','&','|','^','>>>'].includes(n.operator)&&left===right&&
          (left==='number'||left==='bigint'&&n.operator!=='>>>'))return keyword(left);
        if(['===','!==','==','!=','<','>','<=','>='].includes(n.operator)&&left===right)return keyword('boolean');
        return deferred('unsupported-syntax');
      });
      case 'UnaryExpression': {
        if(n.operator==='void')return keyword('undefined');
        if(n.argument.kind==='Literal'&&
          ((n.operator==='-'&&['number','bigint'].includes(n.argument.literalKind))||
           (n.operator==='+'&&n.argument.literalKind==='number')))
          return literal(n.argument,n.operator==='-',true);
        if(['+','-','~'].includes(n.operator))return follow(nodeTask(unit,n.argument,'expression'),f=>{
          const family=primitiveFamily(f.typeId);
          return family==='number'||family==='bigint'&&n.operator!=='+'?keyword(family):deferred('unsupported-syntax');
        });
        return deferred('unsupported-syntax');
      }
      case 'TsAsExpression':case 'TsTypeAssertion':
        if(n.type.kind==='TsConstType') {
          let operand=n.expression;
          while(operand.kind==='ParenthesizedExpression')operand=operand.expression;
          if(operand.kind==='ArrayExpression'||operand.kind==='ObjectExpression')return follow(contextTask(unit,operand,'const'),staticFact);
          if(operand.kind!=='Literal'&&!(operand.kind==='UnaryExpression'&&operand.argument.kind==='Literal'))
            return deferred('unsupported-syntax');
          return follow(nodeTask(unit,n.expression,'expression'),f=>
            table.types[f.typeId].kind==='literal'?staticFact(f):deferred('unsupported-syntax'));
        }
        return follow(nodeTask(unit,n.type,'type'),staticFact);
      case 'TsSatisfiesExpression': {
        let operand=n.expression;
        while(operand.kind==='ParenthesizedExpression')operand=operand.expression;
        // La expresión satisface el contrato sin convertirse en él. La
        // forma de arrays/objetos de satisfies aún requiere widening propio.
        if(operand.kind==='ArrowFunctionExpression'||operand.kind==='FunctionExpression')
          return follow(nodeTask(unit,n.expression,'expression'));
        if(operand.kind==='Literal'&&['number','string','bigint'].includes(operand.literalKind))
          return follow(nodeTask(unit,n.expression,'expression'));
        return deferred('unsupported-syntax');
      }
      // Los operadores compuestos siguen diferidos.
      default:return deferred('unsupported-syntax');
    }
  }
  /** Lectura estática acotada de una propiedad declarada, sin
   * diagnosticar accesos ausentes, escrituras ni narrowing. */
  function memberPlan(unit:Unit,n:EcmaMember):Plan {
    if(n.optional||n.computed&&n.property.kind!=='Literal')return deferred('unsupported-syntax');
    const name=classMemberName(n.property);
    if(name===undefined)return deferred('unsupported-syntax');
    return follow(nodeTask(unit,n.object,'expression'),receiver=>{
      if(!known(receiver))return receiver;
      const shape=table.objectShape(receiver.typeId),t=table.types[table.unfold(receiver.typeId)];
      const side=table.classSide(receiver.typeId);
      // Los miembros no públicos se leen solo a través de this léxico;
      // la comprobación completa de acceso protegido queda diferida.
      const c=n.object.kind==='ThisExpression'?thisClass(unit,n):undefined;
      const local=c?side?.members.find(p=>p.name===name&&
        (p.visibility==='public'||p.visibility==='protected'||p.declaringClass===classIdentity(unit,c.node))):undefined;
      const bracket=n.computed?side?.members.find(p=>p.name===name&&p.visibility!=='ecmascript-private'):undefined;
      const p=local??bracket??shape?.find(p=>p.name===name);
      let id:number|undefined;
      const withUndefined=(id:number,optional:boolean)=>optional?table.union([id,table.keyword('undefined')]):id;
      if(p)id=withUndefined(p.typeId,p.optional);
      else if(t.kind==='array'||t.kind==='tuple') {
        if(name==='length') {
          if(t.kind==='array')id=table.keyword('number');
          else {
            const max=t.elements.length,min=t.elements.filter(e=>!e.optional).length;
            if(max-min<=128)id=table.union(Array.from({length:max-min+1},(_,i)=>table.literal('number',min+i)));
          }
        } else if(/^(0|[1-9]\d*)$/.test(name)&&Number.isSafeInteger(Number(name))) {
          if(t.kind==='array')id=t.elementTypeId;
          else {const e=t.elements[Number(name)];if(e)id=withUndefined(e.typeId,e.optional);}
        }
      }
      if(id===undefined)return deferred('unsupported-syntax');
      const read=table.fact(id,false,receiver.flowSensitive);
      // Conservar la precisión de las lecturas simples de miembros estáticos
      // cuando no hay señales de refinamiento. No emitir falsos rechazos
      // por un narrowing de C.x o C.prototype reservado para el CFG.
      if(t.kind==='class-constructor'&&(hasAssertions||memberFlow.has(unit)))return readFact(read);
      return read;
    });
  }
  function numericKey(key:TsPropertyKey|EcmaExpression):true|undefined {
    const value=key.kind==='TsComputedTypeKey'&&!Array.isArray(key.value)?key.value:key;
    if(value.kind==='Literal'&&value.literalKind==='number')return true;
  }
  function propertyName(key:TsPropertyKey|EcmaExpression):string|undefined {
    if(key.kind==='TsComputedTypeKey')return Array.isArray(key.value)?undefined:propertyName(key.value);
    if(key.kind==='Identifier')return key.name;
    if(key.kind==='Literal'&&(key.literalKind==='string'||key.literalKind==='number'))return String(key.value);
  }
  /** La forma contextual de un literal no se confunde con su hecho
   * inferido: [1,2] se infiere number[], pero puede inicializar [1,2].
   * Solo se usan formas cerradas; spreads, agujeros, accessors y claves
   * dinámicas conservan el estado diferido. */
  function contextTask(unit:Unit,n:EcmaExpression,mode:'check'|'const'):Task {
    let cache=unit.contexts.get(n);
    if(!cache){cache=new Map();unit.contexts.set(n,cache);}
    const existing=cache.get(mode);if(existing)return existing;
    const value=task(()=>{
      if(n.kind==='ParenthesizedExpression')return follow(contextTask(unit,n.expression,mode));
      // TS 7 admite un literal con as const directamente contextualizado
      // por una tupla/array mutable (no equivale a leer un valor readonly).
      // Una aserción explícita a readonly T[] mantiene su restricción.
      if(mode==='check'&&(n.kind==='TsAsExpression'||n.kind==='TsTypeAssertion')&&n.type.kind==='TsConstType') {
        let operand=n.expression;
        while(operand.kind==='ParenthesizedExpression')operand=operand.expression;
        if(operand.kind==='ArrayExpression'||operand.kind==='ObjectExpression')
          return follow(contextTask(unit,operand,mode));
      }
      if(n.kind==='ArrayExpression'||n.kind==='ObjectExpression')return containerPlan(unit,n,mode);
      if(mode==='check'&&n.kind==='ConditionalExpression')return gather([contextTask(unit,n.consequent,mode),contextTask(unit,n.alternate,mode)],([a,b])=>
        known(a)&&known(b)&&!a.flowSensitive&&!b.flowSensitive?table.fact(table.union([a.typeId,b.typeId])):deferred('flow-dependent'));
      if(mode==='check'&&(n.kind==='FunctionExpression'||n.kind==='ArrowFunctionExpression'))return runtimePlan(unit,n,true);
      if(mode==='check'&&n.kind==='CallExpression')return follow(nodeTask(unit,n,'expression'),f=>
        inferredCalls.get(n)?.contextSafe===false?deferred('generic'):f);
      return follow(nodeTask(unit,n,'expression'));
    });
    cache.set(mode,value);return value;
  }
  function containerPlan(unit:Unit,n:EcmaArray|EcmaObject,mode:'infer'|'check'|'const'):Plan {
    const children:EcmaExpression[]=[],names:string[]=[],numeric:(true|undefined)[]=[];
    if(n.kind==='ArrayExpression') {
      for(const e of n.elements) {
        if(!e||e.kind==='SpreadElement')return deferred('unsupported-syntax');
        children.push(e);
      }
      if(!children.length&&mode==='infer')return deferred('flow-dependent');
    } else {
      for(const p of n.properties) {
        if((p.kind!=='Property'&&(p.kind!=='ObjectMethod'||p.methodKind!=='method'))||p.computed)return deferred('unsupported-syntax');
        const name=propertyName(p.key);
        if(name===undefined||name==='__proto__')return deferred('unsupported-syntax');
        names.push(name);numeric.push(numericKey(p.key));children.push(p.value);
      }
    }
    const deps=children.map(e=>mode==='infer'?nodeTask(unit,e,'expression'):contextTask(unit,e,mode));
    return gather(deps,facts=>{
      const unknown=facts.find(f=>!known(f));if(unknown)return unknown;
      if(facts.some(f=>f.flowSensitive))return deferred('flow-dependent');
      const items=mode==='infer'?facts.map(table.widen):facts;
      if(n.kind==='ArrayExpression')return table.fact(mode==='infer'?
        table.array(table.union(items.map(f=>f.typeId))):
        table.tuple(items.map(f=>({typeId:f.typeId,optional:false})),mode==='const'));
      return table.fact(table.object(items.map((f,i)=>({name:names[i],numericKey:numeric[i],typeId:f.typeId,optional:false,readonly:mode==='const'}))));
    });
  }
  function interfacePlan(unit:Unit,n:TsInterfaceDeclaration,body=false):Plan {
    if(n.typeParameters&&!body)return genericPlan(unit,n.typeParameters,'type',()=>recursivePlan(unit,n,()=>interfacePlan(unit,n,true)));
    if(!body&&recursiveDeclarations.has(n))return recursivePlan(unit,n,()=>interfacePlan(unit,n,true));
    const deps=[...n.extends.map(t=>nodeTask(unit,t,'type')),nodeTask(unit,n.body,'type')];
    return gather(deps,facts=>{
      const unknown=facts.find(f=>!known(f));if(unknown)return unknown;
      const properties=new Map<string,CompatibleProperty>();
      let call:number|undefined,construct:number|undefined;
      for(const f of facts) {
        const shape=table.objectShape(f.typeId),t=table.types[table.unfold(f.typeId)];
        if(!shape)return deferred('unsupported-syntax');
        // Conservar también los alias de intersección de registros de I.4.F;
        // no descartar silenciosamente ninguna firma de sus componentes.
        const bases=t.kind==='intersection'?t.members.map(id=>table.types[id]):[t];
        const inheritedKeys=new Map<string,true|undefined>();
        for(const base of bases) {
          if(base.kind!=='object')return deferred('unsupported-syntax');
          for(const p of base.properties){
            if(inheritedKeys.has(p.name)&&inheritedKeys.get(p.name)!==p.numericKey)return deferred('unsupported-syntax');
            inheritedKeys.set(p.name,p.numericKey);
          }
          if(base.callSignatureId!==undefined){if(call!==undefined&&call!==base.callSignatureId)return deferred('multiple-declarations');call=base.callSignatureId;}
          if(base.constructSignatureId!==undefined){if(construct!==undefined&&construct!==base.constructSignatureId)return deferred('multiple-declarations');construct=base.constructSignatureId;}
        }
        for(const p of shape) {
          const prior=properties.get(p.name);
          if(prior&&(prior.typeId!==p.typeId||prior.optional!==p.optional||prior.readonly!==p.readonly||prior.numericKey!==p.numericKey))
            return deferred('unsupported-syntax');
          properties.set(p.name,p);
        }
      }
      return table.fact(table.object([...properties.values()],call,construct));
    });
  }
  function register(unit:Unit,node:EcmaNode,plan:()=>Plan,typeTask?:Task):void {
    const id=unit.module.binding.symbolOfDeclaration(node);if(id===undefined)return;
    const index=unit.declarationIndices.get(id+':'+node.start+':'+node.end);
    if(index===undefined)return;
    const t=task(plan);
    const symbol=unit.module.binding.symbols[id];
    for(const space of symbol.declarations[index].spaces)if(space!=='namespace')
      unit.declarations.set(declarationKey(id,index,space),space==='type'&&typeTask?typeTask:t);
    unit.nodes.set(node,{task:t,role:'declaration'});
  }
  function variable(unit:Unit,d:EcmaVariableDeclarator,kind:EcmaVariableDeclaration['declarationKind']):void {
    if(d.id.kind!=='Identifier')return;
    if(kind==='const'&&!d.typeAnnotation&&d.init){
      let operand=d.init;
      while(operand.kind==='ParenthesizedExpression'||(operand.kind==='TsAsExpression'||operand.kind==='TsTypeAssertion')&&operand.type.kind==='TsConstType')
        operand=operand.expression;
      const symbol=unit.module.binding.symbolOfDeclaration(d.id);
      if(symbol!==undefined&&(operand.kind==='ObjectExpression'||operand.kind==='ArrayExpression'))unit.literalConsts.set(symbol,d);
    }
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
    else if(node.kind==='CatchClause') {
      const n=cast<EcmaCatchClause>(node);
      if(n.param?.kind==='Identifier')register(unit,n.param,()=>{
        if(!n.typeAnnotation)return keyword('unknown');
        const t=n.typeAnnotation.type;
        return t.kind==='TsKeywordType'&&(t.name==='unknown'||t.name==='any')?keyword(t.name):deferred('unsupported-syntax');
      });
    } else if(node.kind==='TsTypeAliasDeclaration') {
      const n=cast<TsTypeAliasDeclaration>(node);
      register(unit,n.id,()=>n.typeParameters?genericPlan(unit,n.typeParameters,'type',()=>recursivePlan(unit,n,()=>follow(nodeTask(unit,n.type,'type'),staticFact))):recursivePlan(unit,n,()=>follow(nodeTask(unit,n.type,'type'),staticFact)));
    } else if(node.kind==='TsInferType') {
      const n=cast<Extract<TsType,{kind:'TsInferType'}>>(node);
      register(unit,n.id,()=>gather(n.constraint?[nodeTask(unit,n.constraint,'type')]:[],facts=>table.fact(table.typeParameter({
        declarationId:unit.module.filePath+':'+n.id.start,name:n.id.name,inferred:true,...(n.constraint?{constraintTypeId:facts[0].typeId}:{})}))));
    } else if(node.kind==='TsMappedType') {
      const n=cast<Extract<TsType,{kind:'TsMappedType'}>>(node);
      register(unit,n.parameter,()=>follow(nodeTask(unit,n.constraint,'type'),f=>table.fact(table.typeParameter({
        declarationId:unit.module.filePath+':'+n.parameter.start,name:n.parameter.name,constraintTypeId:f.typeId}))));
    } else if(node.kind==='TsTypeParameter') {
      const n=cast<TsTypeParameter>(node);register(unit,n.id,()=>typeParameterPlan(unit,n));
    } else if(node.kind==='TsInterfaceDeclaration') {
      const n=cast<TsInterfaceDeclaration>(node);
      register(unit,n.id,()=>interfacePlan(unit,n));
    } else if(node.kind==='TsAmbientVariable') {
      const n=cast<TsAmbientVariable>(node);
      // Un const declarado en un contrato externo tiene un tipo fijo.
      // No deducimos un inicializador; un literal anotado sí es conocido.
      const fixed=unit.module.declarationFile&&parent?.kind==='TsAmbientVariableDeclaration'&&
        cast<TsAmbientVariableDeclaration>(parent).declarationKind==='const';
      register(unit,n.id,()=>follow(nodeTask(unit,n.typeAnnotation,'annotation'),f=>known(f)?table.fact(f.typeId,false,!fixed||mayNarrow(f)):f));
    } else if(classes.has(node.kind)) {
      const n=cast<ClassNode>(node),pair=classTasks(unit,n);
      if(n.id||n.kind!=='ClassExpression')register(unit,n.id??n,()=>follow(pair.constructor),pair.instance);
      unit.nodes.set(node,{task:pair.constructor,role:n.kind==='ClassExpression'?'expression':'declaration'});
    } else if(functions.has(node.kind)) {
      const n=cast<RuntimeFunction>(node);
      if(n.kind!=='ArrowFunctionExpression'&&(n.id||n.kind==='FunctionDeclaration'))
        register(unit,n.id??n,()=>runtimePlan(unit,n));
    } else if(node.kind==='TsAmbientFunctionDeclaration'||node.kind==='TsFunctionOverloadDeclaration') {
      const n=cast<TsAmbientFunctionDeclaration|TsFunctionOverloadDeclaration>(node);
      register(unit,n.id,()=>signaturePlan(unit,n));
      const registered=unit.nodes.get(n.id)?.task;if(registered)signaturePriorities.set(registered,literalPriority(n));
    } else if(parent&&functions.has(parent.kind)&&key==='params') {
      const n=cast<EcmaParameter>(node),id=parameterId(n);
      if(id)register(unit,id,()=>{
        return follow(task(()=>parameterPlan(unit,n)),f=>
          known(f)?table.fact(n.optional?table.union([f.typeId,table.keyword('undefined')]):f.typeId,false,true):f);
      });
    } else if(node.kind==='TsSignatureParameter') {
      const n=cast<TsSignatureParameter>(node);
      if(n.binding.kind==='Identifier'&&!n.receiver)register(unit,n.binding,()=>n.typeAnnotation?
        follow(nodeTask(unit,n.typeAnnotation,'annotation'),f=>known(f)?table.fact(n.optional?table.union([f.typeId,table.keyword('undefined')]):f.typeId,false,true):f):deferred('no-annotation-or-initializer'));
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

  function compareFact(unit:Unit,source:EcmaRange,from:CompatibleTypeFact,to:CompatibleTypeFact,operation:CompatibleTypeDiagnostic['operation']):void {
    if(from.flowSensitive||table.assignable(from.typeId,to.typeId)!=='no')return;
    diagnostics.push(Object.freeze({code:'COMPATIBLE_TYPE_NOT_ASSIGNABLE',phase:'TypeChecker',severity:'error',
      message:'El tipo '+table.display(from.typeId)+' no es asignable a '+table.display(to.typeId),
      filePath:unit.module.filePath,line:source.line,column:source.column,range:range(source),
      sourceTypeId:from.typeId,targetTypeId:to.typeId,operation}));
  }
  function check(unit:Unit,source:EcmaExpression,target:Task,operation:CompatibleTypeDiagnostic['operation']):void {
    compareFact(unit,source,evaluate(contextTask(unit,source,'check')),evaluate(target),operation);
  }
  function checkCall(unit:Unit,n:EcmaCall|EcmaNewExpression):void {
    const target=callTarget(unit,n);if(!target)return;
    const fact=evaluate(target),selection=overloadCalls.get(n);
    const operation=n.kind==='CallExpression'?'call':'construct';
    if(selection?.status==='none'){
      diagnostics.push(Object.freeze({code:'COMPATIBLE_NO_MATCHING_OVERLOAD',phase:'TypeChecker',severity:'error',
        message:'Ninguna sobrecarga acepta estos argumentos',filePath:unit.module.filePath,line:n.line,column:n.column,
        range:range(n),calleeTypeId:selection.callee.typeId,operation}));
      return;
    }
    if(!known(fact))return;
    const sig=callSignature(unit,n,fact);
    const emit=(code:CompatibleCallDiagnostic['code'],message:string)=>diagnostics.push(Object.freeze({
      code,phase:'TypeChecker',severity:'error',message,filePath:unit.module.filePath,line:n.line,column:n.column,
      range:range(n),calleeTypeId:fact.typeId,operation}));
    const actual=table.types[fact.typeId];
    const owner=unit.positions.get(n)?.owner;
    const flowDependent=fact.flowSensitive&&(hasAssertions||owner&&unit.flowOwners.has(owner));
    if(n.kind==='NewExpression'&&actual.kind==='class-constructor'&&actual.constructorVisibility!=='public'&&!nearestClass(unit,n)&&!flowDependent) {
      emit('COMPATIBLE_CONSTRUCTOR_ACCESS','El constructor no es público');return;
    }
    if(n.kind==='NewExpression'&&actual.kind==='class-constructor'&&actual.abstract&&!flowDependent) {
      emit('COMPATIBLE_ABSTRACT_CONSTRUCT','No se puede construir una clase abstracta');return;
    }
    if(!sig) {
      // No diagnosticar any, librerías, clases, uniones o tipos cuyo
      // prototipo/flujo aún no se ha modelado.
      const t=table.types[fact.typeId];
      if(sig===undefined&&(t.kind==='function'||t.kind==='constructor'||t.kind==='class-constructor'||t.kind==='literal'||
        t.kind==='keyword'&&!['any','object','never','unknown'].includes(t.name)||t.kind==='object'&&(t.callSignatureId!==undefined||t.constructSignatureId!==undefined)))
        emit('COMPATIBLE_CALL_KIND',operation==='call'?'El tipo no tiene firma de llamada':'El tipo no tiene firma de construcción');
      return;
    }
    if(sig.abstract){emit('COMPATIBLE_ABSTRACT_CONSTRUCT','No se puede construir una firma abstracta');return;}
    const {min,max}=table.arity(sig),count=n.arguments.length;
    if(count<min||max!==null&&count>max) {
      emit('COMPATIBLE_CALL_ARITY','Número de argumentos incorrecto: '+count+'; se esperan '+min+' a '+(max??'sin límite'));return;
    }
    for(let i=0;i<count;i++) {
      const arg=n.arguments[i];if(arg.kind==='SpreadElement')return;
      const p=sig.parameters[Math.min(i,sig.parameters.length-1)];
      if(!p)continue;
      const t=table.types[p.typeId],id=p.rest&&t.kind==='array'?t.elementTypeId:p.typeId;
      compareFact(unit,arg,evaluate(contextTask(unit,arg,'check')),table.fact(p.optional?table.union([id,table.keyword('undefined')]):id),'argument');
    }
  }
  function checkReturn(unit:Unit,n:RuntimeFunction,source:EcmaExpression|undefined,at:EcmaRange):void {
    if(!n.returnType||n.typeParameters||n.async||('generator' in n&&n.generator))return;
    const target=evaluate(nodeTask(unit,n.returnType,'annotation'));
    const from=source?evaluate(contextTask(unit,source,'check')):keyword('undefined');
    compareFact(unit,at,source&&directParameter(unit,n,source)?staticFact(from):from,target,'return');
  }
  function checkClass(unit:Unit,n:ClassNode):void {
    const pair=classTasks(unit,n);
    const own=evaluate(pair.instanceBody);
    const report=(code:CompatibleClassDiagnostic['code'],member:CompatibleClassMember,receiverTypeId:number,message:string,operation:CompatibleClassDiagnostic['operation'])=>{
      const at=n.id??n;
      diagnostics.push(Object.freeze({code,phase:'TypeChecker',severity:'error',message,filePath:unit.module.filePath,
        line:at.line,column:at.column,range:range(at),receiverTypeId,member:member.name,operation}));
    };
    const instance=table.classSide(own.typeId);
    if(instance&&!instance.abstract)for(const m of instance.members)if(m.abstract)
      report('COMPATIBLE_CLASS_ABSTRACT_MEMBER',m,instance.id,'Falta implementar el miembro abstracto '+m.name,'member-implementation');
    for(const contract of n.implements??[]) {
      const target=evaluate(nodeTask(unit,contract,'type'));
      compareFact(unit,contract,own,target,'implements');
    }
    const base=heritage(unit,n),at=n.kind==='TsAmbientClassDeclaration'?n.extends:n.superClass;
    if(base&&at) {
      const parent=table.types[evaluate(base).typeId];
      if(parent.kind==='class-constructor')compareFact(unit,at,own,table.fact(parent.instanceTypeId),'extends');
      // Los constructores de una subclase pueden tener otra aridad. La
      // cara estática solo verifica los miembros heredables sobreescritos.
      const derived=table.classSide(evaluate(pair.constructorBody).typeId);
      if(parent.kind==='class-constructor') {
        for(const [side,baseSide] of [[instance,table.classSide(parent.instanceTypeId)],[derived,parent]] as const) {
          if(side&&baseSide)for(const member of side.members)if(member.declaringClass===side.classId&&member.override&&
            !baseSide.members.some(m=>m.name===member.name&&m.visibility!=='ecmascript-private')&&
            !isUnmodeledPrototypeMember(member.name,side.kind==='class-constructor'))
            report('COMPATIBLE_CLASS_INVALID_OVERRIDE',member,side.id,'No existe un miembro base para override '+member.name,'member-override');
        }
      }
      if(parent.kind==='class-constructor'&&derived?.kind==='class-constructor')for(const member of derived.members) {
        if(member.declaringClass!==derived.classId||member.visibility==='ecmascript-private')continue;
        const prior=parent.members.find(p=>p.name===member.name&&p.visibility!=='ecmascript-private');
        if(prior&&prior.visibility==='public'&&member.visibility==='public')
          compareFact(unit,at,table.fact(member.typeId),table.fact(prior.typeId),'extends');
      }
    }
  }
  function checkMember(unit:Unit,n:EcmaMember,parent:Fields|undefined,key:string|undefined):void {
    if(n.optional||unit.positions.get(n)?.chain||n.computed&&n.property.kind!=='Literal')return;
    // No resolver aquí la accesibilidad de this/super o receptores
    // dentro de una clase; sus excepciones requieren el contexto completo.
    if(nearestClass(unit,n))return;
    const receiver=evaluate(nodeTask(unit,n.object,'expression')),side=table.classSide(receiver.typeId);
    if(!side)return;
    const owner=unit.positions.get(n)?.owner;
    if(receiver.flowSensitive&&(hasAssertions||owner&&unit.flowOwners.has(owner)))return;
    const name=classMemberName(n.property);if(name===undefined)return;
    const member=side.members.find(m=>m.name===name&&m.visibility!=='ecmascript-private');
    if(!member)return;
    const write=parent?.kind==='AssignmentExpression'&&key==='left'||parent?.kind==='UpdateExpression'&&key==='argument';
    const emit=(code:CompatibleClassDiagnostic['code'],message:string)=>diagnostics.push(Object.freeze({
      code,phase:'TypeChecker',severity:'error',message,filePath:unit.module.filePath,line:n.line,column:n.column,
      range:range(n),receiverTypeId:receiver.typeId,member:name,operation:write?'member-write':'member-access'}));
    // TS admite el acceso por string entre corchetes a private/protected;
    // conservar esa excepción y no validar claves calculadas dinámicas.
    if(member.visibility!=='public'&&!n.computed){emit('COMPATIBLE_CLASS_MEMBER_ACCESS','El miembro '+name+' no es público');return;}
    if(write&&member.readonly){emit('COMPATIBLE_CLASS_READONLY','El miembro '+name+' es readonly');return;}
    if(write&&parent?.kind==='AssignmentExpression'&&parent.operator==='=') {
      const rhs=cast<EcmaAssignment>(parent).right;
      const typeId=member.optional?table.union([member.typeId,table.keyword('undefined')]):member.typeId;
      compareFact(unit,rhs,evaluate(contextTask(unit,rhs,'check')),table.fact(typeId),'assignment');
    }
  }
  for(const unit of units.values())for(const {node,owner,parent,key} of unit.visits) {
    if(node.kind==='TsIndexedAccessType'){
      const n=cast<TsIndexedAccessType>(node);
      const object=evaluate(nodeTask(unit,n.objectType,'type')),index=evaluate(nodeTask(unit,n.indexType,'type'));
      const result=table.indexedAccess(object.typeId,index.typeId);
      if(result.invalid)diagnostics.push(Object.freeze({code:'COMPATIBLE_INVALID_TYPE_INDEX',phase:'TypeChecker',severity:'error',
        message:'El tipo '+table.display(index.typeId)+' no puede indexar '+table.display(object.typeId),
        filePath:unit.module.filePath,line:n.indexType.line,column:n.indexType.column,range:range(n.indexType),
        objectTypeId:object.typeId,indexTypeId:index.typeId,operation:'indexed-access'}));
    } else if(node.kind==='TsTypeParameter'){
      const n=cast<TsTypeParameter>(node);if(n.defaultType&&n.constraint&&!n.modifiers.length)
        compareFact(unit,n.defaultType,evaluate(nodeTask(unit,n.defaultType,'type')),evaluate(nodeTask(unit,n.constraint,'type')),'type-parameter-default');
    } else if(node.kind==='TsTypePredicate'&&parent){
      const predicate=cast<TsTypePredicate>(node);
      const signature=parent.kind==='TsTypeAnnotation'?unit.positions.get(parent)?.parent:parent;
      if(signature&&Array.isArray(signature.params)&&!signature.typeParameters&&predicate.type){
        const entries=predicateParameters(cast<RuntimeFunction|(EcmaNode&TsSignature)>(signature)),index=predicateIndex(predicate,entries);
        if(index>=0)compareFact(unit,predicate.type,evaluate(nodeTask(unit,predicate.type,'type')),
          evaluate(nodeTask(unit,entries[index]!.annotation,'annotation')),'predicate');
      }
    }
    else if(classes.has(node.kind))checkClass(unit,cast<ClassNode>(node));
    else if(node.kind==='PropertyDefinition') {
      const m=cast<EcmaPropertyDefinition>(node);
      if(m.typeAnnotation&&m.value)check(unit,m.value,nodeTask(unit,m.typeAnnotation,'annotation'),'initializer');
    } else if(node.kind==='MemberExpression')checkMember(unit,cast<EcmaMember>(node),parent,key);
    else if(node.kind==='CallExpression'||node.kind==='NewExpression')checkCall(unit,cast<EcmaCall|EcmaNewExpression>(node));
    else if(node.kind==='ReturnStatement'&&functions.has(owner.kind)) {
      const r=cast<EcmaReturn>(node);checkReturn(unit,cast<RuntimeFunction>(owner),r.argument??undefined,r.argument??r);
    } else if(node.kind==='ArrowFunctionExpression') {
      const n=cast<EcmaArrow>(node);if(n.body.kind!=='BlockStatement')checkReturn(unit,n,n.body,n.body);
    } else if(parent&&functions.has(parent.kind)&&key==='params') {
      const n=cast<EcmaParameter>(node),f=cast<RuntimeFunction>(parent);
      if(n.kind==='AssignmentPattern'&&n.typeAnnotation&&!f.typeParameters)check(unit,n.right,nodeTask(unit,n.typeAnnotation,'annotation'),'parameter-default');
    } else if(node.kind==='VariableDeclarator') {
      const d=cast<EcmaVariableDeclarator>(node);
      if(d.id.kind==='Identifier'&&d.init&&d.typeAnnotation)check(unit,d.init,nodeTask(unit,d.typeAnnotation,'annotation'),'initializer');
    } else if(node.kind==='AssignmentExpression') {
      const n=cast<EcmaAssignment>(node);
      const target=assignmentTarget(unit,n);
      if(target)check(unit,n.right,target,'assignment');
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
    modules.push(Object.freeze({filePath:unit.module.filePath,nodes:Object.freeze(nodes),symbols:Object.freeze(symbols),flows:unit.flow.graphs,
      typeOf:(node:EcmaNode)=>byNode.get(node),symbolType:(id:number,space:Space)=>bySymbol.get(symbolKey(id,space))}));
  }
  for(const [node,{unit,args,template,result}] of applications){
    if(result.arity){
      const at=args??node,{min,max}=result.arity;
      diagnostics.push(Object.freeze({code:'COMPATIBLE_TYPE_ARGUMENT_ARITY',phase:'TypeChecker',severity:'error',
        message:'Número de argumentos de tipo incorrecto: '+(args?.types.length??0)+'; se esperan '+min+' a '+max,
        filePath:unit.module.filePath,line:at.line,column:at.column,range:range(at),genericTypeId:template.id,operation:'type-arguments'}));
    }else if(result.mismatch&&args?.types[result.mismatch.index]){
      const {index,source,target}=result.mismatch;
      compareFact(unit,args.types[index],table.fact(source),table.fact(target),'type-argument');
    }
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
