import { Lexer, SourceSpan } from '../lexer/lexer.js';
import { TokenType } from '../lexer/token.js';
import { Parser } from '../parser/parser.js';

const T = TokenType;

interface Piece extends SourceSpan {
  raw: string;
  binary: boolean;
}

// El parser permite distinguir comparaciones de argumentos genéricos y
// operadores binarios de los unarios. No se toca el interior de las plantillas.
function binaryPositions(node: unknown, positions: Set<string>): void {
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  if (obj.kind === 'Binary' || obj.kind === 'Conditional') positions.add(`${obj.line}:${obj.column}`);
  if (obj.kind === 'Conditional') {
    const colon = obj.colonPosition as { line: number; column: number };
    positions.add(`${colon.line}:${colon.column}`);
  }
  for (const child of Object.values(obj)) binaryPositions(child, positions);
}

function analyze(source: string): Piece[] {
  const lexer = new Lexer(source, 1, 1, true);
  const tokens = lexer.tokenize();
  const ast = new Parser(tokens).parse();
  const positions = new Set<string>();
  binaryPositions(ast, positions);

  let tokenIndex = 0;
  return lexer.sourceSpans.map(span => {
    const token = span.type === 'comment' ? undefined : tokens[tokenIndex++];
    return {
      ...span,
      raw: source.slice(span.start, span.end),
      binary: token !== undefined && positions.has(`${token.line}:${token.column}`),
    };
  });
}

const spacedOperators = new Set([
  T.ASSIGN, T.ARROW, T.PLUS_ASSIGN, T.MINUS_ASSIGN, T.STAR_ASSIGN, T.SLASH_ASSIGN, T.NULLISH_ASSIGN,
  T.EQ, T.NEQ, T.LTE, T.GTE, T.AND, T.OR, T.NULLISH, T.PIPE, T.AMP,
]);
const controlKeywords = new Set([T.IF, T.WHILE, T.FOR, T.MATCH, T.CATCH]);

function needsSpace(left: Piece, right: Piece): boolean {
  if (left.binary || right.binary) return true;
  if (spacedOperators.has(left.type as TokenType) || spacedOperators.has(right.type as TokenType)) return true;
  if (left.type === 'comment' || right.type === 'comment') return true;
  if ([T.COMMA, T.SEMICOLON, T.COLON].includes(left.type as TokenType)
      && ![T.RPAREN, T.RBRACKET, T.RBRACE].includes(right.type as TokenType)) return true;
  if (right.type === T.LPAREN && controlKeywords.has(left.type as TokenType)) return true;
  if (right.type === T.LBRACE && [T.RPAREN, T.RBRACKET, T.GT, T.IDENTIFIER, T.ELSE, T.TRY, T.FINALLY, T.CATCH].includes(left.type as TokenType)) return true;
  return left.type === T.RBRACE && [T.ELSE, T.CATCH, T.FINALLY].includes(right.type as TokenType);
}

export function formatCraftScript(source: string): string {
  let pieces: Piece[];
  try {
    pieces = analyze(source);
  } catch (err) {
    throw new Error(`Sintaxis inválida en el archivo: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  if (pieces.length === 0) return '';

  let result = '';
  let indent = 0;
  let previous: Piece | undefined;
  for (const piece of pieces) {
    if (piece.type === T.RBRACE) indent = Math.max(0, indent - 1);

    // Solo modificamos los huecos entre rangos. Ni siquiera se reconstruyen
    // con lexeme los literales: sus escapes y saltos de línea son datos.
    if (previous) {
      const gap = source.slice(previous.end, piece.start);
      const newlines = gap.match(/\r?\n/g);
      if (newlines) {
        result += newlines.join('') + '  '.repeat(indent);
      } else if (gap.length > 0 || needsSpace(previous, piece)) {
        // Mantener al menos un espacio existente evita fusionar tokens.
        result += ' ';
      }
    }
    result += piece.raw;
    if (piece.type === T.LBRACE) indent++;
    previous = piece;
  }

  // Mantener el estilo de fin de línea del archivo y los bytes del último token.
  const trailingGap = source.slice(pieces[pieces.length - 1].end);
  const eol = trailingGap.match(/\r?\n/)?.[0] ?? source.match(/\r?\n/)?.[0] ?? '\n';
  result += previous?.raw.endsWith('\r') ? '\r\n' : eol;

  // Defensa final: mismo texto exacto de tokens y comentarios, mismo orden y
  // sintaxis válida. Si una regla futura altera algo, nunca se entrega la edición.
  const formatted = analyze(result);
  if (formatted.length !== pieces.length || formatted.some((piece, i) =>
    piece.type !== pieces[i].type || piece.raw !== pieces[i].raw)) {
    throw new Error('El formateador alteró tokens o comentarios; edición cancelada.');
  }
  return result;
}
