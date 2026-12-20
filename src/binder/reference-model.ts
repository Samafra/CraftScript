import type { EcmaNode, EcmaRange } from '../parser/ecmascript-ast.js';
import type { CompilerDiagnostic } from '../compiler/diagnostics.js';
import type { BinderDiagnostic, BinderScopeId, BinderSpace, BinderSymbolId, CompatibleBinding } from './model.js';

export type ReferenceSpace = BinderSpace | 'any';
export type ReferenceRole = 'read' | 'write' | 'read-write' | 'type' | 'namespace-qualifier' |
  'type-query' | 'computed-type-key' | 'predicate' | 'alias-target' | 'export' |
  'type-export' | 'export-assignment' | 'heritage-value';
export type ReferenceStatus = 'resolved' | 'deferred-alias' | 'deferred-implicit' | 'unresolved' | 'wrong-space';

export interface BinderReference {
  readonly id: number;
  readonly name: string;
  /** Rango del identificador raíz, no de toda la expresión cualificada. */
  readonly range: Readonly<EcmaRange>;
  readonly scopeId: BinderScopeId;
  readonly space: ReferenceSpace;
  readonly role: ReferenceRole;
  /** Ruta sintáctica: la raíz conserva el enlace léxico I.4.B. */
  readonly path: readonly string[];
  /** Rangos de todos los segmentos, incluso si una raíz queda diferida. */
  readonly pathRanges: readonly Readonly<EcmaRange>[];
  /** Una cola existe pero no se ha podido ligar completamente. */
  readonly qualifiedTailDeferred: boolean;
  readonly status: ReferenceStatus;
  /** En wrong-space identifica el candidato incompatible, no un enlace válido. */
  readonly symbolId: BinderSymbolId | null;
  readonly matchedSpace: BinderSpace | null;
  readonly declarationIndices: readonly number[];
  /** Destino I.4.C, independiente del candidato léxico de la raíz. */
  readonly target: ReferenceTarget;
}

/** No se inventan propiedades de instancias ni símbolos de módulos externos. */
export type TargetStatus = 'resolved' | 'unresolved' | 'wrong-space' |
  'deferred-external' | 'deferred-implicit' | 'deferred-member' | 'deferred-ambiguous' |
  'missing-member' | 'private-member' | 'alias-cycle';

export interface ReferenceSegment {
  readonly name: string;
  readonly range: Readonly<EcmaRange>;
  /** Miembro/candidato directo, antes de seguir posibles alias. */
  readonly symbolId: BinderSymbolId | null;
  readonly targetSymbolId: BinderSymbolId | null;
  readonly status: TargetStatus;
}

export interface ReferenceTarget {
  readonly status: TargetStatus;
  readonly role: ReferenceRole;
  /** Espacio del último segmento, que puede diferir del de la raíz. */
  readonly space: ReferenceSpace;
  /** Solo se rellena cuando se liga un destino final concreto. */
  readonly symbolId: BinderSymbolId | null;
  readonly matchedSpace: BinderSpace | null;
  readonly declarationIndices: readonly number[];
  /** Restricción explícita type-only encontrada al seguir alias. */
  readonly typeOnly: boolean;
  /** Segmentos visitados, incluido el primero que no se pudo resolver. */
  readonly segments: readonly ReferenceSegment[];
  readonly failureIndex: number | null;
  /** El fallo se originó en el destino de un alias, no en esta ruta. */
  readonly failureViaAlias: boolean;
}

export interface AliasResolution {
  readonly symbolId: BinderSymbolId;
  readonly declarationIndex: number;
  /** Conserva el alias declarado incluso cuando el destino es externo. */
  readonly target: ReferenceTarget;
}

export interface ReferenceDiagnostic extends CompilerDiagnostic {
  readonly code: 'BINDER_UNRESOLVED_REFERENCE' | 'BINDER_REFERENCE_WRONG_SPACE' | 'BINDER_INVALID_PREDICATE_PARAMETER' |
    'BINDER_MISSING_MEMBER' | 'BINDER_PRIVATE_MEMBER' | 'BINDER_TARGET_WRONG_SPACE' | 'BINDER_ALIAS_CYCLE';
  readonly phase: 'Binder';
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly range: Readonly<EcmaRange>;
  readonly referenceId: number;
}

export interface ReferenceOptions {
  /** Mundo cerrado, sin librerías/globales externos. Por defecto se
   * conservan los usos no ligados sin convertirlos en falsos errores. */
  readonly strictLocal?: boolean;
}

export interface CompatibleResolution extends Omit<CompatibleBinding, 'diagnostics'> {
  readonly references: readonly BinderReference[];
  readonly aliases: readonly AliasResolution[];
  readonly diagnostics: readonly (BinderDiagnostic | ReferenceDiagnostic)[];
  /** Solo identifica el nodo original de la raíz; no nombres de propiedad. */
  referenceOf(node: EcmaNode): BinderReference | undefined;
  /** Consulta por identidad de un segmento visitado (incluye la raíz). */
  segmentOf(node: EcmaNode): ReferenceSegment | undefined;
  /** Un símbolo ambiguo puede contener varias declaraciones de alias. */
  aliasOf(symbolId: BinderSymbolId, declarationIndex: number): AliasResolution | undefined;
}
