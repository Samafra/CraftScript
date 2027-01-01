import type { EcmaNode, EcmaProgram, EcmaRange } from '../parser/ecmascript-ast.js';
import type { CompatibleLibrary } from '../compiler/compatible-libraries.js';
import type { CompatibleModuleResolution } from '../compiler/compatible-module-resolution.js';
import type { CompilerDiagnostic } from '../compiler/diagnostics.js';
import type { BinderSpace, BinderSymbolId } from './model.js';
import type { CompatibleResolution, ReferenceOptions, ReferenceRole, ReferenceSpace } from './reference-model.js';

export interface SemanticRequest {
  readonly id: number;
  readonly kind: 'import' | 'reexport' | 'import-type';
  readonly specifier: string;
  /** Grafo semántico: local histórico o declaración externa optativa. */
  readonly target: string | null;
  /** Presente si I.6.B consultó el resolvedor de declaraciones. */
  readonly moduleResolution?: CompatibleModuleResolution;
  readonly typeOnly: boolean;
  readonly range: Readonly<EcmaRange>;
}
interface SemanticDestinationBase {
  readonly filePath: string;
  /** Espacios del destino, sin borrar el lado consultable por typeof. */
  readonly spaces: readonly BinderSpace[];
  /** Restricción explícita de todas las rutas que llegaron a este destino. */
  readonly typeOnly: boolean;
  /** Disponibilidad semántica de valor, no garantía de emisión ni inicialización. */
  readonly valueAvailable: boolean;
}
export interface SemanticSymbolTarget extends SemanticDestinationBase {
  readonly kind: 'symbol';
  readonly symbolId: BinderSymbolId;
  readonly declarationIndices: readonly number[];
  readonly valueDeclarationIndices: readonly number[];
}
export interface SemanticNamespaceTarget extends SemanticDestinationBase {
  readonly kind: 'module-namespace';
  /** Distingue sitios de creación de namespace reexportados por diferentes rutas. */
  readonly origin: { readonly kind: 'import'; readonly filePath: string; readonly symbolId: BinderSymbolId } |
    { readonly kind: 'export'; readonly filePath: string; readonly name: string } | null;
}
export type SemanticTarget = SemanticSymbolTarget | SemanticNamespaceTarget;
export type SemanticStatus = 'resolved' | 'missing' | 'missing-module' | 'ambiguous' | 'cycle' |
  'deferred-external' | 'deferred-member' | 'deferred-ambiguous' | 'deferred-implicit' |
  'deferred-legacy-alias' | 'private-member' | 'wrong-space' | 'unresolved';
export interface SemanticResolution {
  readonly status: SemanticStatus;
  /** En wrong-space puede conservar el candidato; solo resolved es un enlace válido. */
  readonly target: SemanticTarget | null;
}
export interface SemanticExport {
  readonly name: string;
  readonly resolution: SemanticResolution;
}
export interface SemanticImport {
  readonly symbolId: BinderSymbolId;
  readonly declarationIndex: number;
  readonly requestId: number;
  readonly importedName: string | null;
  readonly typeOnly: boolean;
  readonly resolution: SemanticResolution;
}
export interface SemanticUse {
  readonly role: ReferenceRole;
  readonly space: ReferenceSpace;
  readonly resolution: SemanticResolution;
  readonly matchedSpace: BinderSpace | null;
  readonly declarationIndices: readonly number[];
  /** Primer segmento que no pudo ligarse (índice de path, no ID global). */
  readonly failureIndex: number | null;
}
export interface SemanticReference extends SemanticUse {
  readonly referenceId: number;
  /** Raíz global de una ruta, incluso si el miembro es estructural. */
  readonly globalRoot?: SemanticUse;
}
export interface SemanticImportType extends SemanticUse {
  readonly requestId: number;
  readonly path: readonly string[];
  readonly range: Readonly<EcmaRange>;
  readonly isTypeOf: boolean;
}
export interface SemanticDiagnostic extends CompilerDiagnostic {
  readonly code: 'SEMANTIC_MODULE_NOT_FOUND' | 'SEMANTIC_EXPORT_MISSING' | 'SEMANTIC_EXPORT_AMBIGUOUS' |
    'SEMANTIC_EXPORT_CYCLE' | 'SEMANTIC_VALUE_REQUIRED' | 'SEMANTIC_REFERENCE_WRONG_SPACE' |
    'SEMANTIC_MEMBER_MISSING' | 'SEMANTIC_MEMBER_PRIVATE' | 'SEMANTIC_DECLARATION_RESOLUTION' | 'SEMANTIC_GLOBAL_AMBIGUOUS';
  readonly phase: 'ModuleLinker';
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly range: Readonly<EcmaRange>;
}
export interface SemanticProjectOptions extends ReferenceOptions {
  /** Opt-in: contratos .d.ts/.d.mts/.d.cts sin incorporarlos al runtime. */
  readonly externalDeclarations?: boolean;
  /** Condiciones ESM adicionales para contratos externos (p. ej. browser). */
  readonly conditions?: readonly string[];
  /** Contratos globales incorporados, sin selección automática del entorno. */
  readonly libraries?: readonly CompatibleLibrary[];
  /** Archivos globales .d.* explícitos; rutas relativas al cwd, no al importador. */
  readonly globalDeclarations?: readonly string[];
}
export interface SemanticModule {
  readonly filePath: string;
  readonly declarationFile?: true;
  readonly globalDeclarationFile?: true;
  readonly ast: EcmaProgram;
  readonly binding: CompatibleResolution;
  readonly requests: readonly SemanticRequest[];
  readonly imports: readonly SemanticImport[];
  readonly exports: readonly SemanticExport[];
  readonly references: readonly SemanticReference[];
  readonly importTypes: readonly SemanticImportType[];
  referenceOf(node: EcmaNode): SemanticReference | undefined;
  importTypeOf(node: EcmaNode): SemanticImportType | undefined;
}
/** Identidades por archivo, no por índices de módulo ni IDs del runtime. */
export interface SemanticProject {
  readonly entryPath: string;
  readonly modules: readonly SemanticModule[];
  readonly diagnostics: readonly (CompatibleResolution['diagnostics'][number] | SemanticDiagnostic)[];
  moduleOf(filePath: string): SemanticModule | undefined;
  resolveExport(filePath: string, name: string): SemanticResolution;
}
