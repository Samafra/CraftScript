export enum TokenType {
  // Palabras reservadas (Keywords)
  LET = 'LET',
  CONST = 'CONST',
  FN = 'FN',
  RETURN = 'RETURN',
  IF = 'IF',
  ELSE = 'ELSE',
  WHILE = 'WHILE',
  TRUE = 'TRUE',
  FALSE = 'FALSE',
  NULL = 'NULL',
  VOID = 'VOID',
  NUMBER_TYPE = 'NUMBER_TYPE',
  STRING_TYPE = 'STRING_TYPE',
  BOOLEAN_TYPE = 'BOOLEAN_TYPE',
  PRINT = 'PRINT',
  IMPORT = 'IMPORT',
  EXPORT = 'EXPORT',
  FROM = 'FROM',
  AS = 'AS',
  FOR = 'FOR',
  IN = 'IN',
  BREAK = 'BREAK',
  CONTINUE = 'CONTINUE',
  STRUCT = 'STRUCT',
  MATCH = 'MATCH',
  TEMPLATE = 'TEMPLATE',
  THIS = 'THIS',
  ASYNC = 'ASYNC',
  AWAIT = 'AWAIT',
  TRY = 'TRY',
  CATCH = 'CATCH',
  FINALLY = 'FINALLY',
  THROW = 'THROW',
  DECLARE = 'DECLARE',
  INTERFACE = 'INTERFACE',
  SPREAD = 'SPREAD',     // ...

  // Operadores compuestos e incremento/decremento
  PLUS_ASSIGN = 'PLUS_ASSIGN',   // +=
  MINUS_ASSIGN = 'MINUS_ASSIGN', // -=
  STAR_ASSIGN = 'STAR_ASSIGN',   // *=
  SLASH_ASSIGN = 'SLASH_ASSIGN', // /=
  NULLISH_ASSIGN = 'NULLISH_ASSIGN', // ??=
  PLUS_PLUS = 'PLUS_PLUS',       // ++
  MINUS_MINUS = 'MINUS_MINUS',   // --

  // Identificadores y Literales
  IDENTIFIER = 'IDENTIFIER',
  NUMBER = 'NUMBER',
  STRING = 'STRING',

  // Operadores aritméticos y asignación
  PLUS = 'PLUS',         // +
  MINUS = 'MINUS',       // -
  STAR = 'STAR',         // *
  SLASH = 'SLASH',       // /
  ASSIGN = 'ASSIGN',     // =
  ARROW = 'ARROW',       // =>

  // Operadores de comparación y lógicos
  EQ = 'EQ',             // ==
  NEQ = 'NEQ',           // !=
  LT = 'LT',             // <
  LTE = 'LTE',           // <=
  GT = 'GT',             // >
  GTE = 'GTE',           // >=
  AND = 'AND',           // &&
  OR = 'OR',             // ||
  NULLISH = 'NULLISH',   // ??
  PIPE = 'PIPE',         // |
  AMP = 'AMP',           // & (solo tipos)
  BANG = 'BANG',         // !

  // Puntuación y delimitadores
  LPAREN = 'LPAREN',     // (
  RPAREN = 'RPAREN',     // )
  LBRACE = 'LBRACE',     // {
  RBRACE = 'RBRACE',     // }
  LBRACKET = 'LBRACKET', // [
  RBRACKET = 'RBRACKET', // ]
  COMMA = 'COMMA',       // ,
  QUESTION = 'QUESTION', // ?
  OPTIONAL_DOT = 'OPTIONAL_DOT', // ?.
  COLON = 'COLON',       // :
  SEMICOLON = 'SEMICOLON', // ;
  DOT = 'DOT',           // .

  // Tokens adicionales del scanner ECMAScript (no habilitan el parser nativo).
  KEYWORD = 'KEYWORD',           // reservadas aún sin nodo propio
  PRIVATE_IDENTIFIER = 'PRIVATE_IDENTIFIER',
  BIGINT = 'BIGINT',             // literal exacto como cadena decimal
  STRICT_EQ = 'STRICT_EQ',       // ===
  STRICT_NEQ = 'STRICT_NEQ',     // !==
  PERCENT = 'PERCENT',
  PERCENT_ASSIGN = 'PERCENT_ASSIGN',
  POWER = 'POWER',
  POWER_ASSIGN = 'POWER_ASSIGN',
  AND_ASSIGN = 'AND_ASSIGN',
  OR_ASSIGN = 'OR_ASSIGN',
  AMP_ASSIGN = 'AMP_ASSIGN',
  PIPE_ASSIGN = 'PIPE_ASSIGN',
  XOR = 'XOR',
  XOR_ASSIGN = 'XOR_ASSIGN',
  TILDE = 'TILDE',
  SHIFT_LEFT = 'SHIFT_LEFT',
  SHIFT_RIGHT = 'SHIFT_RIGHT',
  SHIFT_UNSIGNED = 'SHIFT_UNSIGNED',
  SHIFT_LEFT_ASSIGN = 'SHIFT_LEFT_ASSIGN',
  SHIFT_RIGHT_ASSIGN = 'SHIFT_RIGHT_ASSIGN',
  SHIFT_UNSIGNED_ASSIGN = 'SHIFT_UNSIGNED_ASSIGN',

  // Lexemas cuyo objetivo léxico lo determina el parser ECMAScript.
  REGEXP = 'REGEXP',
  TEMPLATE_NO_SUBSTITUTION = 'TEMPLATE_NO_SUBSTITUTION',
  TEMPLATE_HEAD = 'TEMPLATE_HEAD',
  TEMPLATE_MIDDLE = 'TEMPLATE_MIDDLE',
  TEMPLATE_TAIL = 'TEMPLATE_TAIL',

  EOF = 'EOF'
}

export type TemplateTokenPart =
  | { kind: 'text'; value: string }
  | { kind: 'expr'; source: string; line: number; column: number };

/** Descripción léxica, sin compilar ni ejecutar el patrón. */
export interface RegExpLexeme {
  pattern: string;
  flags: string;
}

/** Valor de un segmento de plantilla ECMAScript sin sus delimitadores. */
export interface EcmaTemplateSegment {
  /** Valor raw de ECMAScript: CR y CRLF se normalizan a LF. */
  raw: string;
  /** null representa un escape inválido (admisible solo con etiqueta). */
  cooked: string | null;
}

export interface Token {
  type: TokenType;
  lexeme: string;
  literal?: number | string | boolean;
  templateParts?: TemplateTokenPart[];
  regexp?: RegExpLexeme;
  templateSegment?: EcmaTemplateSegment;
  line: number;
  column: number;
  // Posición exclusiva: el lexeme de las cadenas puede estar decodificado.
  endLine?: number;
  endColumn?: number;
}

export const KEYWORDS = new Map<string, TokenType>([
  ['let', TokenType.LET],
  ['const', TokenType.CONST],
  ['fn', TokenType.FN],
  ['return', TokenType.RETURN],
  ['if', TokenType.IF],
  ['else', TokenType.ELSE],
  ['while', TokenType.WHILE],
  ['true', TokenType.TRUE],
  ['false', TokenType.FALSE],
  ['void', TokenType.VOID],
  ['number', TokenType.NUMBER_TYPE],
  ['string', TokenType.STRING_TYPE],
  ['boolean', TokenType.BOOLEAN_TYPE],
  ['print', TokenType.PRINT],
  ['import', TokenType.IMPORT],
  ['export', TokenType.EXPORT],
  ['from', TokenType.FROM],
  ['as', TokenType.AS],
  ['for', TokenType.FOR],
  ['in', TokenType.IN],
  ['break', TokenType.BREAK],
  ['continue', TokenType.CONTINUE],
  ['struct', TokenType.STRUCT],
  ['null', TokenType.NULL],
  ['match', TokenType.MATCH],
  ['this', TokenType.THIS],
  ['async', TokenType.ASYNC],
  ['await', TokenType.AWAIT],
  ['try', TokenType.TRY],
  ['catch', TokenType.CATCH],
  ['finally', TokenType.FINALLY],
  ['throw', TokenType.THROW],
  ['declare', TokenType.DECLARE],
  ['interface', TokenType.INTERFACE],
]);