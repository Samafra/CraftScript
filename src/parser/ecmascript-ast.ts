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

export interface EcmaObject extends EcmaNode<'ObjectExpression'> {
  properties: (EcmaProperty | EcmaSpread)[];
}

export interface EcmaTemplateElement extends EcmaNode<'TemplateElement'>, EcmaTemplateSegment {
  tail: boolean;
}

export interface EcmaTemplate extends EcmaNode<'TemplateLiteral'> {
  quasis: EcmaTemplateElement[];
  expressions: EcmaExpression[];
}

export interface EcmaTaggedTemplate extends EcmaNode<'TaggedTemplateExpression'> {
  tag: EcmaExpression;
  quasi: EcmaTemplate;
}

export interface EcmaMember extends EcmaNode<'MemberExpression'> {
  object: EcmaExpression;
  property: EcmaExpression;
  computed: boolean;
  optional: boolean;
}

export interface EcmaCall extends EcmaNode<'CallExpression'> {
  callee: EcmaExpression;
  arguments: (EcmaExpression | EcmaSpread)[];
  optional: boolean;
}

/** Delimita el encadenamiento opcional; los paréntesis pueden interrumpirlo. */
export interface EcmaChain extends EcmaNode<'ChainExpression'> {
  expression: EcmaMember | EcmaCall;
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
export type EcmaPatternTarget = EcmaBindingTarget | EcmaMember | EcmaParenthesized;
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
export type EcmaParameter = EcmaBindingTarget | EcmaAssignmentPattern | EcmaRestElement;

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
export interface EcmaImportMeta extends EcmaNode<'MetaProperty'> {
  meta: EcmaIdentifier;
  property: EcmaIdentifier;
}

export interface EcmaFunctionExpression extends EcmaNode<'FunctionExpression'> {
  id: EcmaIdentifier | null;
  async: boolean;
  generator: boolean;
  params: EcmaParameter[];
  body: EcmaBlock;
}

export interface EcmaArrow extends EcmaNode<'ArrowFunctionExpression'> {
  async: boolean;
  params: EcmaParameter[];
  body: EcmaBlock | EcmaExpression;
  expression: boolean;
}

export type EcmaExpression =
  | EcmaIdentifier | EcmaLiteral | EcmaThis | EcmaParenthesized | EcmaArray | EcmaObject
  | EcmaTemplate | EcmaTaggedTemplate | EcmaMember | EcmaCall | EcmaChain
  | EcmaUnary | EcmaUpdate | EcmaBinary | EcmaLogical | EcmaConditional | EcmaAssignment
  | EcmaSequence | EcmaFunctionExpression | EcmaArrow | EcmaAwait | EcmaYield
  | EcmaImportExpression | EcmaImportMeta;

export interface EcmaVariableDeclarator extends EcmaNode<'VariableDeclarator'> {
  id: EcmaBindingTarget;
  init: EcmaExpression | null;
}

export interface EcmaVariableDeclaration extends EcmaNode<'VariableDeclaration'> {
  declarationKind: 'let' | 'const' | 'var';
  declarations: EcmaVariableDeclarator[];
}

export interface EcmaDefaultFunctionDeclaration extends EcmaNode<'FunctionDeclaration'> {
  id: EcmaIdentifier | null;
  async: boolean;
  generator: boolean;
  params: EcmaParameter[];
  body: EcmaBlock;
}

export interface EcmaFunctionDeclaration extends EcmaDefaultFunctionDeclaration {
  id: EcmaIdentifier;
}

export interface EcmaImportDefaultSpecifier extends EcmaNode<'ImportDefaultSpecifier'> {
  local: EcmaIdentifier;
}
export interface EcmaImportNamespaceSpecifier extends EcmaNode<'ImportNamespaceSpecifier'> {
  local: EcmaIdentifier;
}
export interface EcmaImportSpecifier extends EcmaNode<'ImportSpecifier'> {
  imported: EcmaModuleName;
  local: EcmaIdentifier;
}
export type EcmaImportBinding = EcmaImportDefaultSpecifier | EcmaImportNamespaceSpecifier | EcmaImportSpecifier;

export interface EcmaImportAttribute extends EcmaNode<'ImportAttribute'> {
  key: EcmaModuleName;
  value: EcmaStringLiteral;
}

export interface EcmaImportDeclaration extends EcmaNode<'ImportDeclaration'> {
  specifiers: EcmaImportBinding[];
  source: EcmaStringLiteral;
  attributes: EcmaImportAttribute[];
}

export interface EcmaExportSpecifier extends EcmaNode<'ExportSpecifier'> {
  local: EcmaModuleName;
  exported: EcmaModuleName;
}

export interface EcmaExportDeclaration extends EcmaNode<'ExportNamedDeclaration'> {
  declaration: EcmaVariableDeclaration | EcmaFunctionDeclaration | null;
  specifiers: EcmaExportSpecifier[];
  source: EcmaStringLiteral | null;
  attributes: EcmaImportAttribute[];
}
export interface EcmaExportDefaultDeclaration extends EcmaNode<'ExportDefaultDeclaration'> {
  declaration: EcmaDefaultFunctionDeclaration | EcmaExpression;
}
export interface EcmaExportAllDeclaration extends EcmaNode<'ExportAllDeclaration'> {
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
  | EcmaVariableDeclaration | EcmaFunctionDeclaration | EcmaExportDeclaration
  | EcmaImportDeclaration | EcmaExportDefaultDeclaration | EcmaExportAllDeclaration
  | EcmaBlock | EcmaEmpty | EcmaExpressionStatement | EcmaIf | EcmaWhile
  | EcmaReturn | EcmaThrow | EcmaBreak | EcmaContinue
  | EcmaDoWhile | EcmaFor | EcmaForIn | EcmaForOf | EcmaSwitch | EcmaTry | EcmaLabeled | EcmaDebugger;
