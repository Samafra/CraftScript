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
  readonly typeId: CompatibleTypeId;
  readonly optional: boolean;
  readonly readonly: boolean;
}
export interface CompatibleTupleElement {
  readonly typeId: CompatibleTypeId;
  readonly optional: boolean;
}
export type CompatibleType =
  | { readonly id: CompatibleTypeId; readonly kind: 'keyword'; readonly name: TsKeyword }
  | { readonly id: CompatibleTypeId; readonly kind: 'literal'; readonly literalKind: 'number' | 'string' | 'boolean' | 'bigint';
      /** bigint se serializa como decimal exacto, sin perder precisión. */
      readonly value: number | string | boolean }
  | { readonly id: CompatibleTypeId; readonly kind: 'union' | 'intersection'; readonly members: readonly CompatibleTypeId[] }
  | { readonly id: CompatibleTypeId; readonly kind: 'array'; readonly elementTypeId: CompatibleTypeId; readonly readonly: boolean }
  | { readonly id: CompatibleTypeId; readonly kind: 'tuple'; readonly elements: readonly CompatibleTupleElement[]; readonly readonly: boolean }
  | { readonly id: CompatibleTypeId; readonly kind: 'object'; readonly properties: readonly CompatibleProperty[] }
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
  readonly operation: 'initializer' | 'assignment' | 'satisfies';
}
export type CompatibleTypeOptions = SemanticProjectOptions;
export interface CompatibleTypedModule {
  readonly filePath: string;
  readonly nodes: readonly CompatibleNodeType[];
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
  readonly diagnostics: readonly (SemanticProject['diagnostics'][number] | CompatibleTypeDiagnostic)[];
  moduleOf(filePath: string): CompatibleTypedModule | undefined;
  /** Relación estática del subconjunto; un tipo diferido nunca equivale a any. */
  isAssignable(source: CompatibleTypeId, target: CompatibleTypeId): CompatibleAssignability;
}
