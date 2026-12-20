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
  /** Solo se liga la raíz; los segmentos restantes se conservan para I.4.C. */
  readonly path: readonly string[];
  readonly qualifiedTailDeferred: boolean;
  readonly status: ReferenceStatus;
  /** En wrong-space identifica el candidato incompatible, no un enlace válido. */
  readonly symbolId: BinderSymbolId | null;
  readonly matchedSpace: BinderSpace | null;
  readonly declarationIndices: readonly number[];
}

export interface ReferenceDiagnostic extends CompilerDiagnostic {
  readonly code: 'BINDER_UNRESOLVED_REFERENCE' | 'BINDER_REFERENCE_WRONG_SPACE' | 'BINDER_INVALID_PREDICATE_PARAMETER';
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
  readonly diagnostics: readonly (BinderDiagnostic | ReferenceDiagnostic)[];
  /** Solo identifica el nodo original de la raíz; no nombres de propiedad. */
  referenceOf(node: EcmaNode): BinderReference | undefined;
}
