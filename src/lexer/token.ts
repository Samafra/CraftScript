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
  PIPE = 'PIPE',         // |
  BANG = 'BANG',         // !

  // Puntuación y delimitadores
  LPAREN = 'LPAREN',     // (
  RPAREN = 'RPAREN',     // )
  LBRACE = 'LBRACE',     // {
  RBRACE = 'RBRACE',     // }
  LBRACKET = 'LBRACKET', // [
  RBRACKET = 'RBRACKET', // ]
  COMMA = 'COMMA',       // ,
  COLON = 'COLON',       // :
  SEMICOLON = 'SEMICOLON', // ;
  DOT = 'DOT',           // .

  EOF = 'EOF'
}

export interface Token {
  type: TokenType;
  lexeme: string;
  literal?: number | string | boolean;
  line: number;
  column: number;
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
]);