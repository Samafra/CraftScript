import type { TsTypeAnnotation, TsParameterSyntax, TsTypeAliasDeclaration, TsInterfaceDeclaration, TsTypeReference, TsGenericDeclaration, TsGenericUse, TsInstantiationExpression, TsAssertionExpression, TsNonNullExpression, TsReturnTypeAnnotation, TsClassMemberSyntax, TsClassPropertySignature, TsClassMethodSignature, TsAmbientDeclaration, TsFunctionOverloadDeclaration, TsClassMethodOverload, TsEnumDeclaration, TsNamespaceDeclaration, TsAmbientModuleDeclaration, TsImportEqualsDeclaration, TsExportAssignment } from './typescript-ast.js';
import type { EcmaTemplateSegment, RegExpLexeme } from '../lexer/token.js';

/**
 * AST sintáctico ECMAScript del perfil compatible. No se convierte al AST
 * nativo (por ejemplo, == no equivale a ===, undefined no equivale a null).
 * Las futuras fases de binder/checker/emisión consumirán este contrato.
 */
export interface EcmaRange {
  /** Rango UTF-16 de base 0 (fin exclusivo). */
  start: number;
  end: number;
  /** Coordenadas de base 1 (fin exclusivo). */
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

export interface EcmaNode<K extends string = string> extends EcmaRange {
  kind: K;
}

export interface EcmaProgram extends EcmaNode<'Program'> {
  sourceType: 'module';
  body: EcmaStatement[];
}

export interface EcmaIdentifier extends EcmaNode<'Identifier'> {
  name: string;
  raw: string;
}

export interface EcmaLiteral extends EcmaNode<'Literal'> {
  literalKind: 'number' | 'string' | 'boolean' | 'null' | 'bigint' | 'regexp';
  /** bigint: cadena decimal exacta; regexp: patrón y flags sin ejecutar. */
  value: number | string | boolean | null | RegExpLexeme;
  raw: string;
}

export interface EcmaParenthesized extends EcmaNode<'ParenthesizedExpression'> {
  expression: EcmaExpression;
}

export interface EcmaThis extends EcmaNode<'ThisExpression'> {}
export interface EcmaSuper extends EcmaNode<'Super'> {}

/** El nombre decodificado no incluye #; raw conserva el token completo. */
export interface EcmaPrivateIdentifier extends EcmaNode<'PrivateIdentifier'> {
  name: string;
  raw: string;
}

export interface EcmaSpread extends EcmaNode<'SpreadElement'> {
  argument: EcmaExpression;
}

export interface EcmaArray extends EcmaNode<'ArrayExpression'> {
  /** null es un hueco, distinto de un literal null. */
  elements: (EcmaExpression | EcmaSpread | null)[];
}

export interface EcmaProperty extends EcmaNode<'Property'> {
  key: EcmaExpression;
  value: EcmaExpression;
  computed: boolean;
  shorthand: boolean;
}

export type EcmaMethodKind = 'method' | 'get' | 'set';
export interface EcmaObjectMethod extends EcmaNode<'ObjectMethod'> {
  key: EcmaExpression;
  computed: boolean;
  methodKind: EcmaMethodKind;
  value: EcmaFunctionExpression;
}

export interface EcmaObject extends EcmaNode<'ObjectExpression'> {
  properties: (EcmaProperty | EcmaObjectMethod | EcmaSpread)[];
}

export interface EcmaTemplateElement extends EcmaNode<'TemplateElement'>, EcmaTemplateSegment {
  tail: boolean;
}

export interface EcmaTemplate extends EcmaNode<'TemplateLiteral'> {
  quasis: EcmaTemplateElement[];
  expressions: EcmaExpression[];
}

export interface EcmaTaggedTemplate extends EcmaNode<'TaggedTemplateExpression'>, TsGenericUse {
  tag: EcmaExpression;
  quasi: EcmaTemplate;
}

export interface EcmaMember extends EcmaNode<'MemberExpression'> {
  object: EcmaExpression;
  property: EcmaExpression;
  computed: boolean;
  optional: boolean;
}

export interface EcmaCall extends EcmaNode<'CallExpression'>, TsGenericUse {
  callee: EcmaExpression;
  arguments: (EcmaExpression | EcmaSpread)[];
  optional: boolean;
}

export interface EcmaNewExpression extends EcmaNode<'NewExpression'>, TsGenericUse {
  callee: EcmaExpression;
  arguments: (EcmaExpression | EcmaSpread)[];
  /** Distingue new C de new C(), relevante para precedencia y emisión. */
  hasArguments: boolean;
}

/** Delimita el encadenamiento opcional; los paréntesis pueden interrumpirlo. */
export interface EcmaChain extends EcmaNode<'ChainExpression'> {
  expression: EcmaMember | EcmaCall | TsNonNullExpression;
}

export type EcmaUnaryOperator = '+' | '-' | '!' | '~' | 'typeof' | 'void' | 'delete';
export interface EcmaUnary extends EcmaNode<'UnaryExpression'> {
  operator: EcmaUnaryOperator;
  argument: EcmaExpression;
}

export interface EcmaUpdate extends EcmaNode<'UpdateExpression'> {
  operator: '++' | '--';
  argument: EcmaExpression;
  prefix: boolean;
}

export type EcmaBinaryOperator =
  | '+' | '-' | '*' | '/' | '%' | '**' | '<<' | '>>' | '>>>'
  | '<' | '<=' | '>' | '>=' | 'in' | 'instanceof'
  | '==' | '!=' | '===' | '!==' | '&' | '|' | '^';
export type EcmaLogicalOperator = '&&' | '||' | '??';

export interface EcmaBinary extends EcmaNode<'BinaryExpression'> {
  operator: EcmaBinaryOperator;
  left: EcmaExpression;
  right: EcmaExpression;
}
export interface EcmaLogical extends EcmaNode<'LogicalExpression'> {
  operator: EcmaLogicalOperator;
  left: EcmaExpression;
  right: EcmaExpression;
}

export interface EcmaConditional extends EcmaNode<'ConditionalExpression'> {
  test: EcmaExpression;
  consequent: EcmaExpression;
  alternate: EcmaExpression;
}

export type EcmaAssignmentOperator = '=' | '+=' | '-=' | '*=' | '/=' | '%=' | '**='
  | '<<=' | '>>=' | '>>>=' | '&=' | '|=' | '^=' | '&&=' | '||=' | '??=';
export interface EcmaAssignment extends EcmaNode<'AssignmentExpression'> {
  operator: EcmaAssignmentOperator;
  left: EcmaExpression | EcmaArrayPattern | EcmaObjectPattern;
  right: EcmaExpression;
}

export interface EcmaSequence extends EcmaNode<'SequenceExpression'> {
  expressions: EcmaExpression[];
}

/**
 * Las mismas producciones de patrón representan bindings o destinos de
 * asignación. En bindings el parser rechaza miembros y paréntesis incluso
 * en hijos anidados; en asignación los destinos simples sí son válidos.
 */
export type EcmaBindingTarget = EcmaIdentifier | EcmaArrayPattern | EcmaObjectPattern;
export type EcmaPatternTarget = EcmaBindingTarget | EcmaMember | EcmaParenthesized | TsNonNullExpression;
export interface EcmaAssignmentPattern extends EcmaNode<'AssignmentPattern'> {
  left: EcmaPatternTarget;
  right: EcmaExpression;
}

export interface EcmaRestElement extends EcmaNode<'RestElement'> {
  argument: EcmaPatternTarget;
}

export type EcmaPatternElement = EcmaPatternTarget | EcmaAssignmentPattern;
export interface EcmaArrayPattern extends EcmaNode<'ArrayPattern'> {
  elements: (EcmaPatternElement | EcmaRestElement | null)[];
}
export interface EcmaPatternProperty extends EcmaNode<'Property'> {
  key: EcmaExpression;
  value: EcmaPatternElement;
  computed: boolean;
  shorthand: boolean;
}
export interface EcmaObjectPattern extends EcmaNode<'ObjectPattern'> {
  properties: (EcmaPatternProperty | EcmaRestElement)[];
}
export type EcmaParameter = (EcmaBindingTarget | EcmaAssignmentPattern | EcmaRestElement) & TsParameterSyntax;

export interface EcmaAwait extends EcmaNode<'AwaitExpression'> {
  argument: EcmaExpression;
}
export interface EcmaYield extends EcmaNode<'YieldExpression'> {
  argument: EcmaExpression | null;
  delegate: boolean;
}

export type EcmaStringLiteral = EcmaLiteral & { literalKind: 'string'; value: string };
export type EcmaModuleName = EcmaIdentifier | EcmaStringLiteral;

export interface EcmaImportExpression extends EcmaNode<'ImportExpression'> {
  source: EcmaExpression;
  options: EcmaExpression | null;
}
export interface EcmaMetaProperty extends EcmaNode<'MetaProperty'> {
  meta: EcmaIdentifier;
  property: EcmaIdentifier;
}

// Alias conservado para los consumidores de import.meta de I.2.D.
export type EcmaImportMeta = EcmaMetaProperty;

export interface EcmaMethodDefinition extends EcmaNode<'MethodDefinition'>, TsClassMemberSyntax {
  key: EcmaExpression;
  computed: boolean;
  static: boolean;
  methodKind: EcmaMethodKind | 'constructor';
  value: EcmaFunctionExpression;
}
export interface EcmaPropertyDefinition extends EcmaNode<'PropertyDefinition'>, TsClassMemberSyntax {
  definite?: true;
  typeAnnotation?: TsTypeAnnotation;
  key: EcmaExpression;
  computed: boolean;
  static: boolean;
  value: EcmaExpression | null;
}
export interface EcmaStaticBlock extends EcmaNode<'StaticBlock'> {
  body: EcmaStatement[];
}
export type EcmaClassElement = EcmaMethodDefinition | EcmaPropertyDefinition | EcmaStaticBlock | TsClassPropertySignature | TsClassMethodSignature | TsClassMethodOverload;
export interface EcmaClassBody extends EcmaNode<'ClassBody'> {
  body: EcmaClassElement[];
}
export interface EcmaClassExpression extends EcmaNode<'ClassExpression'>, TsGenericDeclaration {
  id: EcmaIdentifier | null;
  superClass: EcmaExpression | null;
  /** I.3.D: referencias de tipo; no se evalúan ni se emiten. */
  implements?: TsTypeReference[];
  body: EcmaClassBody;
}
export interface EcmaDefaultClassDeclaration extends EcmaNode<'ClassDeclaration'>, TsGenericDeclaration {
  abstract?: true;
  id: EcmaIdentifier | null;
  superClass: EcmaExpression | null;
  /** I.3.D: referencias de tipo; no se evalúan ni se emiten. */
  implements?: TsTypeReference[];
  body: EcmaClassBody;
}
export interface EcmaClassDeclaration extends EcmaDefaultClassDeclaration {
  id: EcmaIdentifier;
}

export interface EcmaFunctionExpression extends EcmaNode<'FunctionExpression'>, TsGenericDeclaration {
  id: EcmaIdentifier | null;
  async: boolean;
  generator: boolean;
  params: EcmaParameter[];
  returnType?: TsReturnTypeAnnotation;
  body: EcmaBlock;
}

export interface EcmaArrow extends EcmaNode<'ArrowFunctionExpression'>, TsGenericDeclaration {
  async: boolean;
  params: EcmaParameter[];
  returnType?: TsReturnTypeAnnotation;
  body: EcmaBlock | EcmaExpression;
  expression: boolean;
}

export type EcmaExpression =
  | EcmaIdentifier | EcmaLiteral | EcmaThis | EcmaParenthesized | EcmaArray | EcmaObject
  | EcmaTemplate | EcmaTaggedTemplate | EcmaMember | EcmaCall | EcmaChain
  | EcmaUnary | EcmaUpdate | EcmaBinary | EcmaLogical | EcmaConditional | EcmaAssignment
  | EcmaSequence | EcmaFunctionExpression | EcmaArrow | EcmaAwait | EcmaYield
  | EcmaImportExpression | EcmaMetaProperty | EcmaClassExpression
  | EcmaNewExpression | EcmaSuper | EcmaPrivateIdentifier | TsInstantiationExpression | TsAssertionExpression;

export interface EcmaVariableDeclarator extends EcmaNode<'VariableDeclarator'> {
  definite?: true;
  typeAnnotation?: TsTypeAnnotation;
  id: EcmaBindingTarget;
  init: EcmaExpression | null;
}

export interface EcmaVariableDeclaration extends EcmaNode<'VariableDeclaration'> {
  declarationKind: 'let' | 'const' | 'var';
  declarations: EcmaVariableDeclarator[];
}

export interface EcmaDefaultFunctionDeclaration extends EcmaNode<'FunctionDeclaration'>, TsGenericDeclaration {
  id: EcmaIdentifier | null;
  async: boolean;
  generator: boolean;
  params: EcmaParameter[];
  returnType?: TsReturnTypeAnnotation;
  body: EcmaBlock;
}

export interface EcmaFunctionDeclaration extends EcmaDefaultFunctionDeclaration {
  id: EcmaIdentifier;
}

export interface EcmaImportDefaultSpecifier extends EcmaNode<'ImportDefaultSpecifier'> {
  /** Marca explícita de TypeScript; ausente en AST ECMAScript. */
  typeOnly?: true;
  local: EcmaIdentifier;
}
export interface EcmaImportNamespaceSpecifier extends EcmaNode<'ImportNamespaceSpecifier'> {
  /** Marca explícita de TypeScript; ausente en AST ECMAScript. */
  typeOnly?: true;
  local: EcmaIdentifier;
}
export interface EcmaImportSpecifier extends EcmaNode<'ImportSpecifier'> {
  /** Marca explícita de TypeScript; ausente en AST ECMAScript. */
  typeOnly?: true;
  imported: EcmaModuleName;
  local: EcmaIdentifier;
}
export type EcmaImportBinding = EcmaImportDefaultSpecifier | EcmaImportNamespaceSpecifier | EcmaImportSpecifier;

export interface EcmaImportAttribute extends EcmaNode<'ImportAttribute'> {
  key: EcmaModuleName;
  value: EcmaStringLiteral;
}

export interface EcmaImportDeclaration extends EcmaNode<'ImportDeclaration'> {
  /** Marca explícita de TypeScript; ausente en AST ECMAScript. */
  typeOnly?: true;
  specifiers: EcmaImportBinding[];
  source: EcmaStringLiteral;
  attributes: EcmaImportAttribute[];
}

export interface EcmaExportSpecifier extends EcmaNode<'ExportSpecifier'> {
  /** Marca explícita de TypeScript; ausente en AST ECMAScript. */
  typeOnly?: true;
  local: EcmaModuleName;
  exported: EcmaModuleName;
}

export interface EcmaExportDeclaration extends EcmaNode<'ExportNamedDeclaration'> {
  /** Marca explícita de TypeScript; ausente en AST ECMAScript. */
  typeOnly?: true;
  declaration: EcmaVariableDeclaration | EcmaFunctionDeclaration | EcmaClassDeclaration | null;
  specifiers: EcmaExportSpecifier[];
  source: EcmaStringLiteral | null;
  attributes: EcmaImportAttribute[];
}
export interface EcmaExportDefaultDeclaration extends EcmaNode<'ExportDefaultDeclaration'> {
  declaration: EcmaDefaultFunctionDeclaration | EcmaDefaultClassDeclaration | EcmaExpression;
}
export interface EcmaExportAllDeclaration extends EcmaNode<'ExportAllDeclaration'> {
  /** Marca explícita de TypeScript; ausente en AST ECMAScript. */
  typeOnly?: true;
  exported: EcmaModuleName | null;
  source: EcmaStringLiteral;
  attributes: EcmaImportAttribute[];
}

export interface EcmaBlock extends EcmaNode<'BlockStatement'> {
  body: EcmaStatement[];
}

export interface EcmaEmpty extends EcmaNode<'EmptyStatement'> {}

export interface EcmaExpressionStatement extends EcmaNode<'ExpressionStatement'> {
  expression: EcmaExpression;
}

export interface EcmaIf extends EcmaNode<'IfStatement'> {
  test: EcmaExpression;
  consequent: EcmaStatement;
  alternate: EcmaStatement | null;
}

export interface EcmaWhile extends EcmaNode<'WhileStatement'> {
  test: EcmaExpression;
  body: EcmaStatement;
}

export interface EcmaReturn extends EcmaNode<'ReturnStatement'> {
  argument: EcmaExpression | null;
}

export interface EcmaThrow extends EcmaNode<'ThrowStatement'> {
  argument: EcmaExpression;
}

export interface EcmaBreak extends EcmaNode<'BreakStatement'> {
  label: EcmaIdentifier | null;
}

export interface EcmaContinue extends EcmaNode<'ContinueStatement'> {
  label: EcmaIdentifier | null;
}

export interface EcmaDoWhile extends EcmaNode<'DoWhileStatement'> {
  body: EcmaStatement;
  test: EcmaExpression;
}
export interface EcmaFor extends EcmaNode<'ForStatement'> {
  init: EcmaVariableDeclaration | EcmaExpression | null;
  test: EcmaExpression | null;
  update: EcmaExpression | null;
  body: EcmaStatement;
}
export interface EcmaForIn extends EcmaNode<'ForInStatement'> {
  left: EcmaVariableDeclaration | EcmaPatternTarget;
  right: EcmaExpression;
  body: EcmaStatement;
}
export interface EcmaForOf extends EcmaNode<'ForOfStatement'> {
  left: EcmaVariableDeclaration | EcmaPatternTarget;
  right: EcmaExpression;
  body: EcmaStatement;
  await: boolean;
}
export interface EcmaSwitchCase extends EcmaNode<'SwitchCase'> {
  test: EcmaExpression | null;
  consequent: EcmaStatement[];
}
export interface EcmaSwitch extends EcmaNode<'SwitchStatement'> {
  discriminant: EcmaExpression;
  cases: EcmaSwitchCase[];
}
export interface EcmaCatchClause extends EcmaNode<'CatchClause'> {
  typeAnnotation?: TsTypeAnnotation;
  param: EcmaBindingTarget | null;
  body: EcmaBlock;
}
export interface EcmaTry extends EcmaNode<'TryStatement'> {
  block: EcmaBlock;
  handler: EcmaCatchClause | null;
  finalizer: EcmaBlock | null;
}
export interface EcmaLabeled extends EcmaNode<'LabeledStatement'> {
  label: EcmaIdentifier;
  body: EcmaStatement;
}
export interface EcmaDebugger extends EcmaNode<'DebuggerStatement'> {}

export type EcmaStatement =
  | TsTypeAliasDeclaration
  | TsInterfaceDeclaration
  | TsAmbientDeclaration | TsFunctionOverloadDeclaration | TsEnumDeclaration | TsNamespaceDeclaration | TsAmbientModuleDeclaration | TsImportEqualsDeclaration | TsExportAssignment
  | EcmaVariableDeclaration | EcmaFunctionDeclaration | EcmaClassDeclaration | EcmaExportDeclaration
  | EcmaImportDeclaration | EcmaExportDefaultDeclaration | EcmaExportAllDeclaration
  | EcmaBlock | EcmaEmpty | EcmaExpressionStatement | EcmaIf | EcmaWhile
  | EcmaReturn | EcmaThrow | EcmaBreak | EcmaContinue
  | EcmaDoWhile | EcmaFor | EcmaForIn | EcmaForOf | EcmaSwitch | EcmaTry | EcmaLabeled | EcmaDebugger;
