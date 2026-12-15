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
  left: EcmaExpression;
  right: EcmaExpression;
}

export interface EcmaSequence extends EcmaNode<'SequenceExpression'> {
  expressions: EcmaExpression[];
}

export interface EcmaFunctionExpression extends EcmaNode<'FunctionExpression'> {
  id: EcmaIdentifier | null;
  params: EcmaIdentifier[];
  body: EcmaBlock;
}

export interface EcmaArrow extends EcmaNode<'ArrowFunctionExpression'> {
  params: EcmaIdentifier[];
  body: EcmaBlock | EcmaExpression;
  expression: boolean;
}

export type EcmaExpression =
  | EcmaIdentifier | EcmaLiteral | EcmaThis | EcmaParenthesized | EcmaArray | EcmaObject
  | EcmaTemplate | EcmaTaggedTemplate | EcmaMember | EcmaCall | EcmaChain
  | EcmaUnary | EcmaUpdate | EcmaBinary | EcmaLogical | EcmaConditional | EcmaAssignment
  | EcmaSequence | EcmaFunctionExpression | EcmaArrow;

export interface EcmaVariableDeclarator extends EcmaNode<'VariableDeclarator'> {
  id: EcmaIdentifier;
  init: EcmaExpression | null;
}

export interface EcmaVariableDeclaration extends EcmaNode<'VariableDeclaration'> {
  declarationKind: 'let' | 'const' | 'var';
  declarations: EcmaVariableDeclarator[];
}

export interface EcmaFunctionDeclaration extends EcmaNode<'FunctionDeclaration'> {
  id: EcmaIdentifier;
  params: EcmaIdentifier[];
  body: EcmaBlock;
}

export interface EcmaExportDeclaration extends EcmaNode<'ExportNamedDeclaration'> {
  declaration: EcmaVariableDeclaration | EcmaFunctionDeclaration;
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

export interface EcmaBreak extends EcmaNode<'BreakStatement'> {}

export interface EcmaContinue extends EcmaNode<'ContinueStatement'> {}

export type EcmaStatement =
  | EcmaVariableDeclaration | EcmaFunctionDeclaration | EcmaExportDeclaration
  | EcmaBlock | EcmaEmpty | EcmaExpressionStatement | EcmaIf | EcmaWhile
  | EcmaReturn | EcmaThrow | EcmaBreak | EcmaContinue;
