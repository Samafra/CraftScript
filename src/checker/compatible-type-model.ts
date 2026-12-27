import type { BinderSpace, BinderSymbolId } from '../binder/model.js';
import type { SemanticProject, SemanticProjectOptions } from '../binder/semantic-model.js';
import type { CompilerDiagnostic } from '../compiler/diagnostics.js';
import type { EcmaNode, EcmaRange } from '../parser/ecmascript-ast.js';
import type { TsKeyword } from '../parser/typescript-ast.js';

/** Identidades canónicas dentro de un análisis, no persistentes entre proyectos. */
export type CompatibleTypeId = number;
export type CompatibleDeferredReason = 'unsupported-syntax' | 'unresolved-symbol' | 'multiple-declarations' |
  'no-annotation-or-initializer' | 'cycle' | 'flow-dependent' | 'generic' | 'namespace';
export interface CompatibleProperty {
  readonly name: string;
  /** Una clave numérica y su cadena comparten acceso, no identidad en keyof. */
  readonly numericKey?: true;
  readonly typeId: CompatibleTypeId;
  readonly optional: boolean;
  readonly readonly: boolean;
}
export interface CompatibleTupleElement {
  readonly typeId: CompatibleTypeId;
  readonly optional: boolean;
}
/** Parámetros sin nombre: las firmas se comparan por posición y contrato. */
export interface CompatibleSignatureParameter {
  readonly typeId: CompatibleTypeId;
  readonly optional: boolean;
  readonly rest: boolean;
}
/** Contrato explícito de un parámetro, no inferencia del cuerpo. */
export interface CompatiblePredicate {
  readonly kind: 'is' | 'asserts-is' | 'asserts-truthy';
  readonly parameterIndex: number;
  readonly typeId?: CompatibleTypeId;
}
export interface CompatibleSignatureType {
  readonly id: CompatibleTypeId;
  readonly kind: 'function' | 'constructor';
  readonly parameters: readonly CompatibleSignatureParameter[];
  readonly returnTypeId: CompatibleTypeId;
  readonly predicate?: CompatiblePredicate;
  /** Los métodos usan la excepción de bivarianza de strictFunctionTypes. */
  readonly method: boolean;
  readonly abstract: boolean;
}
/** Familia ordenada de contratos públicos, nunca la firma del cuerpo. */
export interface CompatibleOverloadType {
  readonly id: CompatibleTypeId;
  readonly kind: 'overload';
  readonly signatureKind: 'function' | 'constructor';
  readonly signatureTypeIds: readonly CompatibleTypeId[];
  /** Prioridad sintáctica de literal directo, paralela a las firmas. */
  readonly literalPriority: readonly boolean[];
}
export type CompatibleMemberVisibility = 'public' | 'protected' | 'private' | 'ecmascript-private';
/** El origen de un miembro no público se conserva a través de la herencia. */
export interface CompatibleClassMember extends CompatibleProperty {
  readonly visibility: CompatibleMemberVisibility;
  readonly declaringClass: string;
  readonly memberKind: 'field' | 'method';
  readonly static: boolean;
  readonly abstract: boolean;
  readonly override: boolean;
}
interface CompatibleClassSide {
  readonly id: CompatibleTypeId;
  /** Identidad de declaración dentro de este grafo, incluso para clases anónimas. */
  readonly classId: string;
  readonly name: string;
  readonly abstract: boolean;
  readonly members: readonly CompatibleClassMember[];
  readonly baseTypeId?: CompatibleTypeId;
  /** Argumentos de una cara genérica, independientes de la identidad nominal. */
  readonly typeArgumentIds?: readonly CompatibleTypeId[];
}
export interface CompatibleClassInstanceType extends CompatibleClassSide {
  readonly kind: 'class-instance';
}
export interface CompatibleClassConstructorType extends CompatibleClassSide {
  readonly kind: 'class-constructor';
  readonly instanceTypeId: CompatibleTypeId;
  /** Puede señalar un tipo diferido si el contrato de construcción no se conoce. */
  readonly constructSignatureId: CompatibleTypeId;
  readonly constructorVisibility: Exclude<CompatibleMemberVisibility,'ecmascript-private'>;
}
/** Parámetro léxico: su restricción no sustituye al parámetro. */
export interface CompatibleTypeParameter {
  readonly id: CompatibleTypeId;
  readonly kind: 'type-parameter';
  readonly declarationId: string;
  readonly name: string;
  readonly constraintTypeId?: CompatibleTypeId;
  readonly defaultTypeId?: CompatibleTypeId;
  readonly inferred?: true;
}
/** Plantilla cerrada sobre sus parámetros; no es una instancia concreta. */
export interface CompatibleGenericType {
  readonly id: CompatibleTypeId;
  readonly kind: 'generic';
  readonly category: 'type' | 'signature';
  readonly parameterTypeIds: readonly CompatibleTypeId[];
  readonly bodyTypeId: CompatibleTypeId;
}
/** Plantilla de proyección finita con parámetro local ligado por identidad. */
export type CompatibleMappedModifier = 'preserve' | 'add' | 'remove';
export interface CompatibleMappedType {
  readonly id: CompatibleTypeId;
  readonly kind: 'mapped';
  readonly parameterTypeId: CompatibleTypeId;
  readonly constraintTypeId: CompatibleTypeId;
  readonly valueTypeId: CompatibleTypeId;
  readonly sourceTypeId?: CompatibleTypeId;
  /** Transformación de la clave local (as), ausente en mapas de identidad. */
  readonly nameTypeId?: CompatibleTypeId;
  readonly readonlyModifier: CompatibleMappedModifier;
  readonly optionalModifier: CompatibleMappedModifier;
}
export interface CompatibleInferBinding { readonly parameterTypeId: CompatibleTypeId; readonly constraintTypeId?: CompatibleTypeId }
export type CompatibleStringIntrinsic = 'Uppercase' | 'Lowercase' | 'Capitalize' | 'Uncapitalize';
export type CompatibleType =
  | CompatibleClassInstanceType | CompatibleClassConstructorType
  | CompatibleSignatureType | CompatibleTypeParameter | CompatibleGenericType | CompatibleOverloadType | CompatibleMappedType
  /** Operadores dependientes: aristas del DAG, no valores ni any. */
  | { readonly id: CompatibleTypeId; readonly kind: 'keyof'; readonly operandTypeId: CompatibleTypeId }
  | { readonly id: CompatibleTypeId; readonly kind: 'indexed-access'; readonly objectTypeId: CompatibleTypeId; readonly indexTypeId: CompatibleTypeId }
  /** Operadores finitos para transformar y filtrar nombres de mapas. */
  | { readonly id: CompatibleTypeId; readonly kind: 'template-literal'; readonly quasis: readonly string[]; readonly substitutions: readonly CompatibleTypeId[] }
  | { readonly id: CompatibleTypeId; readonly kind: 'key-conditional'; readonly checkTypeId: CompatibleTypeId; readonly extendsTypeId: CompatibleTypeId;
      readonly trueTypeId: CompatibleTypeId; readonly falseTypeId: CompatibleTypeId; readonly distributive: boolean; readonly parameterTypeId?: CompatibleTypeId; readonly inferBindings?: readonly CompatibleInferBinding[] }
  | { readonly id: CompatibleTypeId; readonly kind: 'string-intrinsic'; readonly operation: CompatibleStringIntrinsic; readonly operandTypeId: CompatibleTypeId }
  /** La recursión guardada usa una identidad declarativa, no una arista hacia delante. */
  | { readonly id: CompatibleTypeId; readonly kind: 'recursive-ref'; readonly declarationId: string; readonly name: string; readonly typeArgumentIds: readonly CompatibleTypeId[] }
  | { readonly id: CompatibleTypeId; readonly kind: 'recursive'; readonly declarationId: string; readonly name: string; readonly typeArgumentIds: readonly CompatibleTypeId[]; readonly bodyTypeId: CompatibleTypeId }
  | { readonly id: CompatibleTypeId; readonly kind: 'keyword'; readonly name: TsKeyword }
  | { readonly id: CompatibleTypeId; readonly kind: 'literal'; readonly literalKind: 'number' | 'string' | 'boolean' | 'bigint';
      /** bigint se serializa como decimal exacto, sin perder precisión. */
      readonly value: number | string | boolean }
  | { readonly id: CompatibleTypeId; readonly kind: 'union' | 'intersection'; readonly members: readonly CompatibleTypeId[] }
  | { readonly id: CompatibleTypeId; readonly kind: 'array'; readonly elementTypeId: CompatibleTypeId; readonly readonly: boolean }
  | { readonly id: CompatibleTypeId; readonly kind: 'tuple'; readonly elements: readonly CompatibleTupleElement[]; readonly readonly: boolean }
  | { readonly id: CompatibleTypeId; readonly kind: 'object'; readonly properties: readonly CompatibleProperty[]; readonly callSignatureId?: CompatibleTypeId; readonly constructSignatureId?: CompatibleTypeId }
  | { readonly id: CompatibleTypeId; readonly kind: 'deferred'; readonly reason: CompatibleDeferredReason };
export type CompatibleAssignability = 'yes' | 'no' | 'deferred';
export interface CompatibleTypeFact {
  readonly typeId: CompatibleTypeId;
  /** Literal fresco susceptible de ensanchamiento en let/var. */
  readonly widening: boolean;
  /** Tipo estático conocido, sin determinar refinamientos de flujo en este uso. */
  readonly flowSensitive: boolean;
}
export interface CompatibleNodeType extends CompatibleTypeFact {
  readonly nodeKind: string;
  readonly role: 'type' | 'annotation' | 'expression' | 'declaration';
  readonly range: Readonly<EcmaRange>;
}
export interface CompatibleSymbolType extends CompatibleTypeFact {
  readonly symbolId: BinderSymbolId;
  readonly name: string;
  readonly space: Exclude<BinderSpace, 'namespace'>;
}
export interface CompatibleTypeDiagnostic extends CompilerDiagnostic {
  readonly code: 'COMPATIBLE_TYPE_NOT_ASSIGNABLE';
  readonly phase: 'TypeChecker';
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly range: Readonly<EcmaRange>;
  readonly sourceTypeId: CompatibleTypeId;
  readonly targetTypeId: CompatibleTypeId;
  readonly operation: 'initializer' | 'assignment' | 'satisfies' | 'argument' | 'return' | 'parameter-default' | 'implements' | 'extends' | 'predicate' | 'type-argument' | 'type-parameter-default';
}
export interface CompatibleCallDiagnostic extends CompilerDiagnostic {
  readonly code: 'COMPATIBLE_NO_MATCHING_OVERLOAD' | 'COMPATIBLE_CALL_ARITY' | 'COMPATIBLE_CALL_KIND' | 'COMPATIBLE_ABSTRACT_CONSTRUCT' | 'COMPATIBLE_CONSTRUCTOR_ACCESS';
  readonly phase: 'TypeChecker';
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly range: Readonly<EcmaRange>;
  readonly calleeTypeId: CompatibleTypeId;
  readonly operation: 'call' | 'construct';
}
export interface CompatibleIndexDiagnostic extends CompilerDiagnostic {
  readonly code: 'COMPATIBLE_INVALID_TYPE_INDEX';
  readonly phase: 'TypeChecker';
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly range: Readonly<EcmaRange>;
  readonly objectTypeId: CompatibleTypeId;
  readonly indexTypeId: CompatibleTypeId;
  readonly operation: 'indexed-access';
}
export interface CompatibleGenericDiagnostic extends CompilerDiagnostic {
  readonly code: 'COMPATIBLE_TYPE_ARGUMENT_ARITY';
  readonly phase: 'TypeChecker';
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly range: Readonly<EcmaRange>;
  readonly genericTypeId: CompatibleTypeId;
  readonly operation: 'type-arguments';
}
export interface CompatibleClassDiagnostic extends CompilerDiagnostic {
  readonly code: 'COMPATIBLE_CLASS_MEMBER_ACCESS' | 'COMPATIBLE_CLASS_READONLY' | 'COMPATIBLE_CLASS_ABSTRACT_MEMBER' | 'COMPATIBLE_CLASS_INVALID_OVERRIDE';
  readonly phase: 'TypeChecker';
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly range: Readonly<EcmaRange>;
  readonly receiverTypeId: CompatibleTypeId;
  readonly member: string;
  readonly operation: 'member-access' | 'member-write' | 'member-implementation' | 'member-override';
}
export type CompatibleTypeOptions = SemanticProjectOptions;
/** Grafo estructurado del subconjunto I.5.E; IDs locales a cada grafo. */
export interface CompatibleFlowBlock {
  readonly id: number;
  readonly kind: 'entry' | 'exit' | 'statement' | 'expression' | 'condition' | 'join' | 'loop' | 'switch' | 'case' | 'try' | 'catch' | 'finally' | 'break' | 'continue' | 'return' | 'throw' | 'opaque';
  readonly range: Readonly<EcmaRange>;
}
export interface CompatibleFlowEdge {
  readonly from: number;
  readonly to: number;
  readonly kind: 'next' | 'true' | 'false' | 'back' | 'break' | 'continue' | 'return' | 'throw' | 'exception' | 'opaque';
}
/** Resultado del punto fijo de un encabezado de bucle. No afirma cuántas
 * iteraciones ejecutará el programa. */
export interface CompatibleFlowLoop {
  readonly header: number;
  readonly status: 'converged' | 'deferred';
  readonly passes: number;
  readonly reason?: 'opaque-or-path-budget' | 'iteration-budget' | 'iteration-protocol';
}
export interface CompatibleFlowGraph {
  readonly id: number;
  readonly ownerKind: string;
  readonly range: Readonly<EcmaRange>;
  readonly entry: number;
  readonly exit: number;
  /** false si alguna construcción no pertenece al subconjunto estructurado. */
  readonly complete: boolean;
  readonly blocks: readonly CompatibleFlowBlock[];
  readonly edges: readonly CompatibleFlowEdge[];
  readonly loops: readonly CompatibleFlowLoop[];
}
export interface CompatibleTypedModule {
  readonly filePath: string;
  readonly nodes: readonly CompatibleNodeType[];
  readonly flows: readonly CompatibleFlowGraph[];
  readonly symbols: readonly CompatibleSymbolType[];
  /** Identidad del AST del grafo semántico, no coincidencia de texto o rango. */
  typeOf(node: EcmaNode): CompatibleNodeType | undefined;
  symbolType(symbolId: BinderSymbolId, space: 'type' | 'value'): CompatibleSymbolType | undefined;
}
export interface CompatibleTypeProject {
  readonly entryPath: string;
  readonly types: readonly CompatibleType[];
  readonly modules: readonly CompatibleTypedModule[];
  readonly semanticProject: SemanticProject;
  readonly diagnostics: readonly (SemanticProject['diagnostics'][number] | CompatibleTypeDiagnostic | CompatibleCallDiagnostic | CompatibleClassDiagnostic | CompatibleGenericDiagnostic | CompatibleIndexDiagnostic)[];
  moduleOf(filePath: string): CompatibleTypedModule | undefined;
  /** Relación estática del subconjunto; un tipo diferido nunca equivale a any. */
  isAssignable(source: CompatibleTypeId, target: CompatibleTypeId): CompatibleAssignability;
}
