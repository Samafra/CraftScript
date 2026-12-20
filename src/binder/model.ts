import type { EcmaNode, EcmaRange } from '../parser/ecmascript-ast.js';
import type { CompilerDiagnostic } from '../compiler/diagnostics.js';

/** IDs locales y deterministas para una sola unidad ligada. Nunca son
 * identificadores persistentes ni identidades entre módulos o versiones. */
export type BinderSymbolId = number;
export type BinderScopeId = number;
export type BinderSpace = 'value' | 'type' | 'namespace';
export type BinderScopeKind = 'module' | 'block' | 'function' | 'parameters' |
  'function-body' | 'class' | 'static-block' | 'loop' | 'switch' | 'catch' |
  'type-declaration' | 'signature' | 'mapped-type' | 'conditional-infer' |
  'namespace-body' | 'namespace-exports' | 'enum-body' | 'enum-members' |
  'ambient-module' | 'ambient-global';
export type BinderDeclarationKind = 'var' | 'let' | 'const' | 'function' | 'overload' |
  'class' | 'interface' | 'type-alias' | 'type-parameter' | 'infer-parameter' |
  'mapped-parameter' | 'parameter' | 'signature-parameter' | 'catch-parameter' |
  'namespace' | 'enum' | 'enum-member' | 'import-alias' | 'default-expression';

export type BinderAlias =
  | { readonly kind: 'esm'; readonly source: string; readonly imported: string; readonly typeOnly: boolean }
  | { readonly kind: 'require'; readonly source: string; readonly typeOnly: boolean }
  | { readonly kind: 'entity'; readonly target: readonly string[]; readonly typeOnly: boolean };

/** Cada contribución conserva sus espacios. Un nombre agrupado puede
 * tener, por ejemplo, un const (valor) y una interfaz (tipo), sin conflicto. */
export interface BinderDeclaration {
  readonly kind: BinderDeclarationKind;
  readonly range: Readonly<EcmaRange>;
  readonly spaces: readonly BinderSpace[];
  /** Los espacios de un alias son candidatos, no resolución de su objetivo. */
  readonly alias?: BinderAlias;
  readonly ambient: boolean;
  readonly exportedAs: string | null;
  readonly implicitExport: boolean;
  readonly parameterProperty: boolean;
  /** Coordenadas léxicas, incluso para var alzado a otro ámbito. */
  readonly locationScopeId: BinderScopeId;
}

export interface BinderSymbol {
  readonly id: BinderSymbolId;
  readonly name: string;
  readonly scopeId: BinderScopeId;
  readonly spaces: readonly BinderSpace[];
  readonly declarations: readonly BinderDeclaration[];
  /** Un default anónimo no crea un nombre léxico local. */
  readonly synthetic: boolean;
}

export interface BinderBinding {
  readonly name: string;
  readonly symbolId: BinderSymbolId;
}

export interface BinderScope {
  readonly id: BinderScopeId;
  readonly kind: BinderScopeKind;
  readonly parentId: BinderScopeId | null;
  readonly varScopeId: BinderScopeId;
  /** Tabla de miembros compartida; no es el padre léxico. Un cuerpo
   * fusionado nunca hereda el ámbito privado de otra declaración. */
  readonly sharedScopeId?: BinderScopeId;
  readonly ownerSymbolId?: BinderSymbolId;
  readonly label?: string;
  readonly origins: readonly Readonly<EcmaRange>[];
  readonly bindings: readonly BinderBinding[];
}

/** Cláusulas que no declaran un nombre léxico. Se registran para una
 * futura resolución de exports/augmentations sin crear símbolos falsos. */
export interface BinderExportClause {
  readonly scopeId: BinderScopeId;
  readonly kind: 'specifier' | 'star' | 'namespace-star' | 'export-assignment';
  readonly range: Readonly<EcmaRange>;
  readonly localName: string | null;
  readonly exportedName: string | null;
  readonly source: string | null;
  readonly typeOnly: boolean;
}
export interface BinderDiagnostic extends CompilerDiagnostic {
  readonly code: 'BINDER_DUPLICATE_DECLARATION';
  readonly phase: 'Binder';
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly range: Readonly<EcmaRange>;
  readonly previous: Readonly<EcmaRange>;
}
export interface CompatibleBinding {
  readonly filePath: string;
  readonly rootScopeId: BinderScopeId;
  readonly scopes: readonly BinderScope[];
  readonly symbols: readonly BinderSymbol[];
  readonly exportClauses: readonly BinderExportClause[];
  readonly diagnostics: readonly BinderDiagnostic[];
  /** Consultas por identidad del AST original, no por sustitución de texto.
   * Las referencias de uso nunca tienen symbolId en I.4.A. */
  scopeOf(node: EcmaNode): BinderScopeId | undefined;
  symbolOfDeclaration(node: EcmaNode): BinderSymbolId | undefined;
  /** Solo tabla propia: sin ascender padres, compartir miembros ni resolver imports. */
  ownSymbol(scopeId: BinderScopeId, name: string, space: BinderSpace): BinderSymbol | undefined;
}
