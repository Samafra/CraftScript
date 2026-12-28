import { isCompatibleDeclarationFile } from '../compiler/compatible-module-resolution.js';
import { aliasKey, resolveQualifiedReferences, type ReferenceSeed, type ReferenceWork } from './compatible-qualified.js';
import { bindCompatibleProgram } from './compatible-binder.js';
import { parseCompatibleSource } from '../parser/ecmascript-parser.js';
import type { EcmaIdentifier, EcmaNode, EcmaProgram, EcmaRange, EcmaExportDeclaration } from '../parser/ecmascript-ast.js';
import type { TsTypeReference, TsTypeQuery, TsComputedTypeKey, TsEntityNameReference,
  TsTypePredicate, TsAmbientClassDeclaration, TsImportEqualsDeclaration } from '../parser/typescript-ast.js';
import type { BinderScope, BinderSpace, BinderSymbol } from './model.js';
import type { BinderReference, CompatibleResolution, ReferenceDiagnostic, ReferenceOptions,
  ReferenceRole, ReferenceSegment, ReferenceSpace, ReferenceStatus } from './reference-model.js';

const spaces: readonly BinderSpace[] = ['value', 'type', 'namespace'];
type NodeFields = EcmaNode & Record<string, unknown>;
type Match = { symbol: BinderSymbol; space: BinderSpace; indices: number[] };
function range(n: EcmaRange): Readonly<EcmaRange> {
  const {start,end,line,column,endLine,endColumn}=n;
  return Object.freeze({start,end,line,column,endLine,endColumn});
}
function isNode(value: unknown): value is NodeFields {
  return !!value && typeof value === 'object' && 'kind' in value && typeof value.kind === 'string';
}

/** Resolución léxica sobre tablas ya completas: no modifica AST, busca
 * archivos, evalúa expresiones ni determina tipos/orden de inicialización. */
export function resolveCompatibleProgram(program: EcmaProgram, filePath: string,
  options: ReferenceOptions = {}): CompatibleResolution {
  const binding=bindCompatibleProgram(program,filePath);
  const works: ReferenceWork[]=[];
  const aliasRoots=new Map<string,EcmaIdentifier>();
  const diagnostics: (typeof binding.diagnostics[number] | ReferenceDiagnostic)[]=[...binding.diagnostics];
  const seedsByNode=new WeakMap<EcmaNode,ReferenceSeed>();
  // Cada función no flecha introduce arguments implícito, sin crear
  // un símbolo ficticio; las flechas conservan el entorno exterior.
  const argumentsScopes=new Set<number>();
  let typeKeyDepth=0;

  function candidate(scope: number, name: string): BinderSymbol | undefined {
    for(const space of spaces) {
      const symbol=binding.ownSymbol(scope,name,space);
      if(symbol) return symbol;
    }
  }

  function match(symbol: BinderSymbol, requested: ReferenceSpace, role: ReferenceRole): Match | undefined {
    const wanted=requested==='any'?spaces:[requested];
    for(const space of wanted) {
      const indices=symbol.declarations.flatMap((d,i)=>d.spaces.includes(space)&&
        (role!=='predicate'||d.kind==='parameter'||d.kind==='signature-parameter')?[i]:[]);
      if(indices.length) return {symbol,space,indices};
    }
    // typeof consulta el lado de valor de un alias incluso import type;
    // no afirmamos que el objetivo externo posea ese lado.
    if(role==='type-query'||role==='computed-type-key'||role==='heritage-value') {
      const indices=symbol.declarations.flatMap((d,i)=>d.alias?.typeOnly?[i]:[]);
      if(indices.length) return {symbol,space:symbol.declarations[indices[0]].spaces[0],indices};
    }
  }

  function record(ids: readonly EcmaIdentifier[], requested: ReferenceSpace, role: ReferenceRole,
    targetRole: ReferenceRole=role): void {
    const root=ids[0];
    if(!root||seedsByNode.has(root)) return;
    const scopeId=binding.scopeOf(root);
    if(scopeId===undefined) throw new Error('Referencia sin ámbito del binder: '+root.name);
    let found: Match|undefined, wrong: BinderSymbol|undefined;
    let implicit=role==='type-query'&&root.name==='this';
    let definiteWrong=false;
    for(let id: number|null=scopeId;id!==null&&!implicit;) {
      const scope: BinderScope=binding.scopes[id];
      // Los predicados apuntan a parámetros de su propia firma, no a
      // una variable del mismo nombre en un ámbito envolvente.
      if(role==='predicate'&&scope.kind!=='parameters'&&scope.kind!=='signature') {id=scope.parentId;continue;}
      for(const table of [id,scope.sharedScopeId]) {
        if(table===undefined) continue;
        const symbol=candidate(table,root.name);
        if(!symbol) continue;
        found=match(symbol,requested,role);
        if(found) break;
        wrong??=symbol;
        // Un alias explícitamente solo de tipo no es un valor runtime.
        if(requested==='value'&&role!=='predicate'&&symbol.declarations.some(d=>d.alias?.typeOnly)) {
          wrong=symbol;definiteWrong=true;break;
        }
      }
      if(found||definiteWrong||role==='predicate') break;
      if(requested==='value'&&root.name==='arguments'&&argumentsScopes.has(id)) {implicit=true;break;}
      id=scope.parentId;
    }
    const status: ReferenceStatus=found?
      (found.indices.some(i=>found!.symbol.declarations[i].alias)?'deferred-alias':'resolved'):
      implicit?'deferred-implicit':wrong?'wrong-space':'unresolved';
    const reference: ReferenceSeed=Object.freeze({
      id:works.length,name:root.name,range:range(root),scopeId,space:requested,role,
      path:Object.freeze(ids.map(n=>n.name)),pathRanges:Object.freeze(ids.map(range)),qualifiedTailDeferred:ids.length>1,status,
      symbolId:found?.symbol.id??(implicit?null:wrong?.id??null),matchedSpace:found?.space??null,
      declarationIndices:Object.freeze(found?.indices??[]),
    });
    works.push({reference,nodes:ids,targetRole});seedsByNode.set(root,reference);
    let code: ReferenceDiagnostic['code']|undefined;
    if(role==='predicate'&&!found) code='BINDER_INVALID_PREDICATE_PARAMETER';
    else if(definiteWrong||(options.strictLocal&&status==='wrong-space')) code='BINDER_REFERENCE_WRONG_SPACE';
    else if(options.strictLocal&&status==='unresolved') code='BINDER_UNRESOLVED_REFERENCE';
    if(code) diagnostics.push(Object.freeze({
      code,phase:'Binder',severity:'error',filePath:binding.filePath,line:root.line,column:root.column,
      range:reference.range,referenceId:reference.id,
      message:code==='BINDER_INVALID_PREDICATE_PARAMETER'?'El predicado no nombra un parámetro de su firma: '+root.name:
        code==='BINDER_REFERENCE_WRONG_SPACE'?'Nombre no disponible en el espacio '+requested+': '+root.name:
        'Referencia no ligada localmente: '+root.name,
    }));
  }
  function children(n: NodeFields, skip: readonly string[]=[]): void {
    for(const [key,value] of Object.entries(n)) if(!skip.includes(key)) walk(value);
  }
  /** Ruta de puntos sin evaluaciones intermedias. Las claves calculadas,
   * privadas o receptores arbitrarios siguen el recorrido ordinario. */
  function memberPath(value:unknown): EcmaIdentifier[]|undefined {
    const tail:EcmaIdentifier[]=[];
    let current=value;
    while(isNode(current)&&current.kind==='MemberExpression'&&!current.computed&&
      isNode(current.property)&&current.property.kind==='Identifier') {
      tail.push(current.property as unknown as EcmaIdentifier);current=current.object;
    }
    if(!isNode(current)||current.kind!=='Identifier') return;
    tail.push(current as unknown as EcmaIdentifier);return tail.reverse();
  }
  function member(value:NodeFields, role:'read'|'write'|'read-write'):void {
    const ids=memberPath(value);
    if(ids) {
      const lexicalRole=typeKeyDepth?'computed-type-key':'read';
      record(ids,'value',lexicalRole,typeKeyDepth?'computed-type-key':role);return;
    }
    walk(value.object);if(value.computed) walk(value.property);
  }
  // Un destino de asignación no convierte en escritura su receptor ni
  // su índice (obj[key]); los defaults son también lecturas.
  function target(value: unknown, role: 'write'|'read-write'): void {
    if(Array.isArray(value)) {for(const item of value) target(item,role);return;}
    if(!isNode(value)) return;
    switch(value.kind) {
      case 'Identifier': record([value as unknown as EcmaIdentifier],'value',role);return;
      case 'MemberExpression':member(value,role);return;
      case 'ArrayPattern': target(value.elements,role);return;
      case 'ObjectPattern': target(value.properties,role);return;
      case 'Property': if(value.computed) walk(value.key);target(value.value,role);return;
      case 'AssignmentPattern': target(value.left,role);walk(value.right);return;
      case 'RestElement': target(value.argument,role);return;
      case 'ParenthesizedExpression':case 'TsNonNullExpression': target(value.expression,role);return;
      default:walk(value);
    }
  }
  function typeReference(n: TsTypeReference, heritage=false): void {
    record(n.name,heritage?'value':n.name.length>1?'namespace':'type',
      heritage?'heritage-value':n.name.length>1?'namespace-qualifier':'type');
    walk(n.typeArguments);
  }
  function computedSignatureKey(key: unknown): void {
    // La clave de una firma borrada solo se consulta estáticamente, incluso
    // si su AST comparte la forma de una expresión ECMAScript.
    typeKeyDepth++;
    try {walk(key);} finally {typeKeyDepth--;}
  }
  function walk(value: unknown): void {
    if(Array.isArray(value)) {for(const item of value) walk(item);return;}
    if(!isNode(value)) return;
    const n=value;
    switch(n.kind) {
      case 'Identifier':
        if(binding.symbolOfDeclaration(n)===undefined) record([n as unknown as EcmaIdentifier],'value',typeKeyDepth?'computed-type-key':'read');
        // El identificador de un parámetro puede llevar anotación propia.
        children(n);return;
      case 'PrivateIdentifier':case 'MetaProperty':case 'BreakStatement':case 'ContinueStatement':
      case 'ImportDeclaration':case 'ExportAllDeclaration':case 'TsExternalModuleReference':return;
      case 'LabeledStatement':walk(n.body);return;
      case 'MemberExpression':member(n,'read');return;
      case 'Property':case 'ObjectMethod':case 'MethodDefinition':case 'PropertyDefinition':
        if(n.computed) walk(n.key);children(n,['key']);return;
      case 'TsClassPropertySignature':case 'TsClassMethodSignature':case 'TsClassMethodOverload':
        if(n.computed) computedSignatureKey(n.key);children(n,['key']);return;
      case 'TsPropertySignature':case 'TsMethodSignature':
        if(isNode(n.key)&&n.key.kind==='TsComputedTypeKey') walk(n.key);
        children(n,['key']);return;
      case 'TsTupleElement':children(n,['label']);return;
      case 'TsIndexSignature':children(n,['parameter']);return;
      case 'TsSignatureParameter':children(n,n.receiver?['binding']:[]);return;
      case 'TsTypeReference':typeReference(n as unknown as TsTypeReference);return;
      case 'TsTypeQuery': {
        const node=n as unknown as TsTypeQuery;
        record(node.name,'value','type-query');walk(node.typeArguments);return;
      }
      case 'TsComputedTypeKey': {
        const node=n as unknown as TsComputedTypeKey;
        if(Array.isArray(node.value)) record(node.value,'value','computed-type-key');return;
      }
      case 'TsImportType':walk(n.typeArguments);return;
      case 'TsTypePredicate': {
        const node=n as unknown as TsTypePredicate;
        if(node.parameter.kind==='Identifier') record([node.parameter],'value','predicate');
        walk(node.type);return;
      }
      case 'TsInferType':case 'TsTypeParameter':children(n,['id']);return;
      case 'TsMappedType':children(n,['parameter']);return;
      case 'TsNamespaceDeclaration':case 'TsEnumDeclaration':children(n,['id']);return;
      case 'TsEnumMember':walk(n.initializer);return;
      case 'ExportNamedDeclaration': {
        const node=n as unknown as EcmaExportDeclaration;
        if(node.declaration) walk(node.declaration);
        else if(!node.source) for(const spec of node.specifiers) {
          if(spec.local.kind==='Identifier') {
            const typeOnly=node.typeOnly||spec.typeOnly||isCompatibleDeclarationFile(filePath);
            record([spec.local],typeOnly?'any':'value',typeOnly?'type-export':'export');
          }
        }
        return;
      }
      case 'TsImportEqualsDeclaration':case 'TsExportAssignment': {
        if(isNode(n.target)&&n.target.kind==='TsEntityNameReference') {
          const entity=n.target as unknown as TsEntityNameReference;
          record(entity.name,n.kind==='TsExportAssignment'?'any':entity.name.length>1?'namespace':'any',
            n.kind==='TsExportAssignment'?'export-assignment':'alias-target');
          if(n.kind==='TsImportEqualsDeclaration') {
            const node=n as unknown as TsImportEqualsDeclaration;
            const symbolId=binding.symbolOfDeclaration(node.id);
            if(symbolId!==undefined) {
              const index=binding.symbols[symbolId].declarations.findIndex(d=>d.alias&&d.range.start===node.id.start);
              if(index>=0) aliasRoots.set(aliasKey(symbolId,index),entity.name[0]);
            }
          }
        }
        return;
      }
      case 'TsAmbientClassDeclaration': {
        const node=n as unknown as TsAmbientClassDeclaration;
        walk(node.typeParameters);if(node.extends) typeReference(node.extends,true);
        walk(node.implements);walk(node.body);return;
      }
      case 'FunctionDeclaration':case 'FunctionExpression': {
        const id=binding.scopeOf(n);
        if(id!==undefined) argumentsScopes.add(id);
        children(n,['id']);return;
      }
      case 'AssignmentExpression':
        target(n.left,n.operator==='='?'write':'read-write');walk(n.right);return;
      case 'UpdateExpression':target(n.argument,'read-write');return;
      case 'ForInStatement':case 'ForOfStatement':
        if(isNode(n.left)&&n.left.kind==='VariableDeclaration') walk(n.left);
        else target(n.left,'write');
        walk(n.right);walk(n.body);return;
      default:children(n);
    }
  }

  walk(program);
  // El orden de campos de un nodo (p. ej. init antes de typeAnnotation)
  // no garantiza el orden de origen. Numerar finalmente por rango hace
  // estable la presentación CLI y la navegación de referencias.
  const finalIds: number[]=[];
  works.sort((a,b)=>a.reference.range.start-b.reference.range.start||
    a.reference.range.end-b.reference.range.end||a.reference.id-b.reference.id);
  const orderedWorks=works.map((work,id)=>{
    finalIds[work.reference.id]=id;
    return {...work,reference:Object.freeze({...work.reference,id})};
  });
  const qualified=resolveQualifiedReferences(binding,orderedWorks,aliasRoots,options);
  const byNode=new WeakMap<EcmaNode,BinderReference>();
  const bySegment=new WeakMap<EcmaNode,ReferenceSegment>();
  const ordered=orderedWorks.map((work,i)=>{
    const target=qualified.targets[i];
    const reference:BinderReference=Object.freeze({...work.reference,target,
      qualifiedTailDeferred:work.nodes.length>1&&target.status!=='resolved'});
    byNode.set(work.nodes[0],reference);
    target.segments.forEach((s,index)=>bySegment.set(work.nodes[index],s));
    return reference;
  });
  const orderedDiagnostics=diagnostics.map(d=>'referenceId' in d?
    Object.freeze({...d,referenceId:finalIds[d.referenceId]}):d);
  orderedDiagnostics.push(...qualified.diagnostics);
  orderedDiagnostics.sort((a,b)=>a.range.start-b.range.start||a.range.end-b.range.end);
  return Object.freeze({...binding,references:Object.freeze(ordered),aliases:qualified.aliases,
    diagnostics:Object.freeze(orderedDiagnostics),referenceOf:(node: EcmaNode)=>byNode.get(node),
    segmentOf:(node:EcmaNode)=>bySegment.get(node),aliasOf:qualified.aliasOf});
}

/** Entrada unitaria sin acceso al host, idéntica gramática a bindSource. */
export function resolveCompatibleSource(source: string, filePath: string,
  options: ReferenceOptions = {}): CompatibleResolution {
  return resolveCompatibleProgram(parseCompatibleSource(source,filePath),filePath,options);
}
