import { resolve } from 'node:path';
import type { BinderSpace, BinderSymbol } from '../binder/model.js';
import { resolveCompatibleProject } from '../binder/compatible-project.js';
import type { SemanticModule, SemanticProject, SemanticResolution, SemanticUse } from '../binder/semantic-model.js';
import type { CompatibleCompilerHost } from '../compiler/compatible-host.js';
import type { EcmaNode, EcmaRange, EcmaLiteral, EcmaVariableDeclarator, EcmaVariableDeclaration,
  EcmaExpression, EcmaAssignment, EcmaParameter, EcmaExportDefaultDeclaration, EcmaArray, EcmaObject, EcmaMember } from '../parser/ecmascript-ast.js';
import type { TsType, TsTypeAliasDeclaration, TsTypeAnnotation, TsAmbientVariable, TsSignatureParameter, TsSatisfiesExpression, TsInterfaceDeclaration, TsPropertyKey } from '../parser/typescript-ast.js';
import type { CompatibleTypeProject, CompatibleTypedModule, CompatibleTypeFact, CompatibleNodeType, CompatibleSymbolType,
  CompatibleTypeDiagnostic, CompatibleTypeOptions, CompatibleDeferredReason, CompatibleProperty } from './compatible-type-model.js';
import { createCompatibleTypeTable } from './compatible-types.js';

type Space = Exclude<BinderSpace,'namespace'>;
type Fields = EcmaNode & Record<string,unknown>;
type WorkPlan = { dependencies: readonly Task[]; transform: (facts:readonly CompatibleTypeFact[])=>CompatibleTypeFact };
type Plan = CompatibleTypeFact | WorkPlan;
interface Task { plan:()=>Plan; result?:CompatibleTypeFact }
interface Visit { node:Fields; parent?:Fields; key?:string }
interface Unit {
  module:SemanticModule;
  visits:Visit[];
  nodes:Map<EcmaNode,{task:Task;role:CompatibleNodeType['role']}>;
  declarations:Map<string,Task>;
  contexts:Map<EcmaNode,Map<'check'|'const',Task>>;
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
  const gather=(dependencies:readonly Task[],transform:WorkPlan['transform']):WorkPlan=>({dependencies,transform});
  const follow=(dependency:Task,transform:(fact:CompatibleTypeFact)=>CompatibleTypeFact=f=>f):WorkPlan=>
    gather([dependency],facts=>transform(facts[0]));
  const known=(fact:CompatibleTypeFact)=>table.types[fact.typeId].kind!=='deferred';
  const diagnostics:(SemanticProject['diagnostics'][number]|CompatibleTypeDiagnostic)[]=[...project.diagnostics];
  const units=new Map<string,Unit>(project.modules.map(module=>[module.filePath,{module,visits:visits(module.ast),
    nodes:new Map(),declarations:new Map(),contexts:new Map(),declarationIndices:new Map(module.binding.symbols.flatMap(s=>s.declarations.map((d,i)=>[s.id+':'+d.range.start+':'+d.range.end,i] as const))),symbols:new Map(),imports:new Map(module.imports.map(i=>[i.symbolId,i.resolution]))}]));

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
        current.task.result=plan.transform(current.values);active.delete(current.task);stack.pop();continue;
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
      ['union','intersection','object','array','tuple'].includes(t.kind);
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
      case 'TsUnionType':case 'TsIntersectionType':
        return gather(n.types.map(t=>nodeTask(unit,t,'type')),facts=>table.fact(
          n.kind==='TsUnionType'?table.union(facts.map(f=>f.typeId)):table.intersection(facts.map(f=>f.typeId))));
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
      case 'TsObjectType': {
        const properties: {name:string;optional:boolean;readonly:boolean;type:TsType}[]=[];
        for(const m of n.members) {
          if(m.kind!=='TsPropertySignature')return deferred('unsupported-syntax');
          const name=propertyName(m.key);
          if(name===undefined)return deferred('unsupported-syntax');
          properties.push({name,optional:m.optional,readonly:m.readonly,type:m.type});
        }
        return gather(properties.map(p=>nodeTask(unit,p.type,'type')),facts=>table.fact(table.object(
          properties.map((p,i)=>({name:p.name,optional:p.optional,readonly:p.readonly,typeId:facts[i].typeId})))));
      }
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
    return 'dependencies' in plan?follow(plan.dependencies[0],f=>valueQuery&&(f.flowSensitive||mayNarrow(f))?deferred('flow-dependent'):staticFact(f)):plan;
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
          if(root&&root.path.length>1&&root.symbolId!==null&&root.matchedSpace==='value'&&
            (root.status==='resolved'||root.status==='deferred-alias')) {
            const s=unit.module.binding.symbols[root.symbolId];
            const binding=root.status==='deferred-alias'?symbolTask(unit,s,'value'):selected(unit,s,'value',root.declarationIndices);
            return follow(binding,readFact);
          }
        }
        if(n.kind==='MemberExpression'&&(!use||use.resolution.status==='deferred-member'))return memberPlan(unit,n);
        const plan=reference(unit,use,'value');
        return 'dependencies' in plan?follow(plan.dependencies[0],readFact):plan;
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
          if(operand.kind==='ArrayExpression'||operand.kind==='ObjectExpression')return follow(contextTask(unit,operand,'const'),staticFact);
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
  /** Lectura estática acotada de una propiedad declarada, sin
   * diagnosticar accesos ausentes, escrituras ni narrowing. */
  function memberPlan(unit:Unit,n:EcmaMember):Plan {
    if(n.optional||n.computed&&n.property.kind!=='Literal')return deferred('unsupported-syntax');
    const name=propertyName(n.property);
    if(name===undefined)return deferred('unsupported-syntax');
    return follow(nodeTask(unit,n.object,'expression'),receiver=>{
      if(!known(receiver))return receiver;
      const shape=table.objectShape(receiver.typeId),t=table.types[receiver.typeId];
      const p=shape?.find(p=>p.name===name);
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
      return id===undefined?deferred('unsupported-syntax'):table.fact(id,false,receiver.flowSensitive);
    });
  }
  function propertyName(key:TsPropertyKey|EcmaExpression):string|undefined {
    if(key.kind==='Identifier')return key.name;
    if(key.kind==='Literal'&&(key.literalKind==='string'||key.literalKind==='number'))return String(key.value);
  }
  /** La forma contextual de un literal no se confunde con su hecho
   * inferido: [1,2] se infiere number[], pero puede inicializar [1,2].
   * Solo se usan formas cerradas; spreads, agujeros, métodos y claves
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
      return follow(nodeTask(unit,n,'expression'));
    });
    cache.set(mode,value);return value;
  }
  function containerPlan(unit:Unit,n:EcmaArray|EcmaObject,mode:'infer'|'check'|'const'):Plan {
    const children:EcmaExpression[]=[],names:string[]=[];
    if(n.kind==='ArrayExpression') {
      for(const e of n.elements) {
        if(!e||e.kind==='SpreadElement')return deferred('unsupported-syntax');
        children.push(e);
      }
      if(!children.length&&mode==='infer')return deferred('flow-dependent');
    } else {
      for(const p of n.properties) {
        if(p.kind!=='Property'||p.computed)return deferred('unsupported-syntax');
        const name=propertyName(p.key);
        if(name===undefined||name==='__proto__')return deferred('unsupported-syntax');
        names.push(name);children.push(p.value);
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
      return table.fact(table.object(items.map((f,i)=>({name:names[i],typeId:f.typeId,optional:false,readonly:mode==='const'}))));
    });
  }
  function interfacePlan(unit:Unit,n:TsInterfaceDeclaration):Plan {
    if(n.typeParameters)return deferred('generic');
    const deps=[...n.extends.map(t=>nodeTask(unit,t,'type')),nodeTask(unit,n.body,'type')];
    return gather(deps,facts=>{
      const unknown=facts.find(f=>!known(f));if(unknown)return unknown;
      const properties=new Map<string,CompatibleProperty>();
      for(const f of facts) {
        const shape=table.objectShape(f.typeId);if(!shape)return deferred('unsupported-syntax');
        for(const p of shape) {
          const prior=properties.get(p.name);
          if(prior&&(prior.typeId!==p.typeId||prior.optional!==p.optional||prior.readonly!==p.readonly))
            return deferred('unsupported-syntax');
          properties.set(p.name,p);
        }
      }
      return table.fact(table.object([...properties.values()]));
    });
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
    } else if(node.kind==='TsInterfaceDeclaration') {
      const n=cast<TsInterfaceDeclaration>(node);
      register(unit,n.id,()=>interfacePlan(unit,n));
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
    const from=evaluate(contextTask(unit,source,'check')),to=evaluate(target);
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
