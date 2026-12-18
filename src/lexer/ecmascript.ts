import { KEYWORDS, TokenType, type RegExpLexeme, type EcmaTemplateSegment } from './token.js';

/**
 * Reglas léxicas ECMAScript para código de módulo estricto. Comparten el
 * cursor, trivia, rangos y diagnósticos del Lexer; aquí se distinguen los
 * tokens cuyo significado o grafía no coincide con CraftScript nativo.
 * No son un parser: los objetivos contextuales se eligen explícitamente.
 */
interface ScannedLexeme {
  type: TokenType;
  lexeme: string;
  literal?: number | string | boolean;
  regexp?: RegExpLexeme;
  templateSegment?: EcmaTemplateSegment;
  end: number;
}
type Fail = (message: string) => never;

/** El parser selecciona el objetivo léxico antes de consumir el token. */
export type EcmaLexicalGoal = 'normal' | 'regexp' | 'template-tail' | 'type-close' | 'type-open';
type LexicalGoal = EcmaLexicalGoal | 'plain';

const T = TokenType;
// Maximal munch: los cierres de genéricos (>>, >=, etc.) se deben separar
// contextualmente en el futuro parser, no tratar como casos del scanner.
const punctuators = new Map<string, TokenType>([
  ['(', T.LPAREN], [')', T.RPAREN], ['{', T.LBRACE], ['}', T.RBRACE],
  ['[', T.LBRACKET], [']', T.RBRACKET], [',', T.COMMA], [';', T.SEMICOLON],
  [':', T.COLON], ['.', T.DOT], ['...', T.SPREAD], ['?', T.QUESTION],
  ['?.', T.OPTIONAL_DOT], ['??', T.NULLISH], ['??=', T.NULLISH_ASSIGN],
  ['+', T.PLUS], ['++', T.PLUS_PLUS], ['+=', T.PLUS_ASSIGN],
  ['-', T.MINUS], ['--', T.MINUS_MINUS], ['-=', T.MINUS_ASSIGN],
  ['*', T.STAR], ['*=', T.STAR_ASSIGN], ['**', T.POWER], ['**=', T.POWER_ASSIGN],
  ['/', T.SLASH], ['/=', T.SLASH_ASSIGN], ['%', T.PERCENT], ['%=', T.PERCENT_ASSIGN],
  ['=', T.ASSIGN], ['=>', T.ARROW], ['==', T.EQ], ['===', T.STRICT_EQ],
  ['!', T.BANG], ['!=', T.NEQ], ['!==', T.STRICT_NEQ],
  ['<', T.LT], ['<=', T.LTE], ['>', T.GT], ['>=', T.GTE],
  ['<<', T.SHIFT_LEFT], ['<<=', T.SHIFT_LEFT_ASSIGN],
  ['>>', T.SHIFT_RIGHT], ['>>=', T.SHIFT_RIGHT_ASSIGN],
  ['>>>', T.SHIFT_UNSIGNED], ['>>>=', T.SHIFT_UNSIGNED_ASSIGN],
  ['&', T.AMP], ['&&', T.AND], ['&=', T.AMP_ASSIGN], ['&&=', T.AND_ASSIGN],
  ['|', T.PIPE], ['||', T.OR], ['|=', T.PIPE_ASSIGN], ['||=', T.OR_ASSIGN],
  ['^', T.XOR], ['^=', T.XOR_ASSIGN], ['~', T.TILDE],
]);

// Las palabras contextuales (async, as, from, type, declare, number...)
// se reconocen como identificadores. No se reservan fn, print, struct o
// match en ECMAScript. Las palabras de módulo estricto sí se distinguen.
const reserved = new Set((
  'await break case catch class const continue debugger default delete do else enum ' +
  'export extends false finally for function if implements import in instanceof interface ' +
  'let new null package private protected public return static super switch this throw ' +
  'true try typeof var void while with yield'
).split(' '));

export function isEcmaLineTerminator(char: string): boolean {
  return char === '\n' || char === '\r' || char === '\u2028' || char === '\u2029';
}

export function isEcmaWhitespace(char: string): boolean {
  return isEcmaLineTerminator(char) || /^[\t\v\f\uFEFF\p{Zs}]$/u.test(char);
}

function codePointAt(source: string, index: number): string {
  const point = source.codePointAt(index);
  return point === undefined ? '' : String.fromCodePoint(point);
}
function idStart(char: string): boolean {
  return /^[$_\p{ID_Start}]$/u.test(char);
}
function idContinue(char: string): boolean {
  return /^[$_\u200C\u200D\p{ID_Continue}]$/u.test(char);
}
function decimal(char: string): boolean {
  return /^[0-9]$/.test(char);
}
function hex(char: string): boolean {
  return /^[0-9a-fA-F]$/.test(char);
}

/** Leer un escape Unicode después de la u, tanto fijo como por code point. */
function unicodeEscape(source: string, start: number, fail: Fail): { value: string; end: number } {
  let index = start;
  if (source[index] === '{') {
    index++;
    const first = index;
    let value = 0;
    while (hex(source[index] ?? '')) {
      value = value * 16 + Number.parseInt(source[index++], 16);
      if (value > 0x10ffff) fail('Escape Unicode fuera del rango permitido');
    }
    if (index === first || source[index] !== '}') fail('Escape Unicode inválido');
    return { value: String.fromCodePoint(value), end: index + 1 };
  }
  const digits = source.slice(index, index + 4);
  if (!/^[0-9a-fA-F]{4}$/.test(digits)) fail('Escape Unicode inválido');
  return { value: String.fromCharCode(Number.parseInt(digits, 16)), end: index + 4 };
}

function scanIdentifier(source: string, start: number, fail: Fail): ScannedLexeme {
  let index = start;
  const privateName = source[index] === '#';
  if (privateName) index++;
  let value = '';
  while (index < source.length) {
    const first = value.length === 0;
    const valid = first ? idStart : idContinue;
    let char = codePointAt(source, index);
    if (char === '\\') {
      if (source[index + 1] !== 'u') fail('Escape inválido en identificador');
      const escaped = unicodeEscape(source, index + 2, fail);
      char = escaped.value;
      if (!valid(char)) fail('Escape Unicode no válido en identificador');
      index = escaped.end;
    } else {
      if (!valid(char)) break;
      index += char.length;
    }
    value += char;
  }
  if (!value) fail('Identificador no válido');
  const lexeme = privateName ? '#' + value : value;
  const type = privateName ? T.PRIVATE_IDENTIFIER :
    reserved.has(value) ? KEYWORDS.get(value) ?? T.KEYWORD : T.IDENTIFIER;
  return { type, lexeme, end: index,
    ...(type === T.TRUE ? { literal: true } : type === T.FALSE ? { literal: false } : {}) };
}

function scanNumber(source: string, start: number, fail: Fail): ScannedLexeme {
  let index = start;
  let fractionOrExponent = false;
  const peek = () => source[index] ?? '';
  // Los separadores solo se permiten entre dos dígitos de la misma base.
  const digits = (valid: (char: string) => boolean, required: boolean) => {
    if (!valid(peek())) {
      if (required || peek() === '_') fail('Se esperaba un dígito válido');
      return;
    }
    index++;
    while (true) {
      if (peek() === '_') {
        index++;
        if (!valid(peek())) fail('Separador numérico no válido');
        index++;
      } else if (valid(peek())) index++;
      else break;
    }
  };
  const prefix = source.slice(start, start + 2).toLowerCase();
  if (prefix === '0x' || prefix === '0b' || prefix === '0o') {
    index += 2;
    digits(prefix === '0x' ? hex :
      prefix === '0b' ? char => /^[01]$/.test(char) : char => /^[0-7]$/.test(char), true);
  } else {
    if (peek() === '.') {
      index++;
      fractionOrExponent = true;
      digits(decimal, true);
    } else {
      if (peek() === '0' && (decimal(source[index + 1] ?? '') || source[index + 1] === '_')) {
        fail('Los ceros iniciales no están permitidos en literales decimales de módulo');
      }
      digits(decimal, true);
      if (peek() === '.') {
        index++;
        fractionOrExponent = true;
        digits(decimal, false);
      }
    }
    if (peek() === 'e' || peek() === 'E') {
      index++;
      fractionOrExponent = true;
      if (peek() === '+' || peek() === '-') index++;
      digits(decimal, true);
    }
  }
  const bigint = peek() === 'n';
  if (bigint) {
    if (fractionOrExponent) fail('Un literal bigint debe ser entero');
    index++;
  }
  const next = codePointAt(source, index);
  if (idContinue(next) || next === '\\') fail('Carácter no válido después del literal numérico');
  const lexeme = source.slice(start, index);
  const normalized = lexeme.replaceAll('_', '');
  // BigInt no se incorpora todavía al sistema de tipos nativo. Su valor
  // decimal exacto, como cadena, permite conservar precisión y serializarlo.
  return bigint
    ? { type: T.BIGINT, lexeme, literal: BigInt(normalized.slice(0, -1)).toString(), end: index }
    : { type: T.NUMBER, lexeme, literal: Number(normalized), end: index };
}

const escapes: Record<string, string> = {
  b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '0': '\0',
};

/** Consumir el escape tras la barra inversa; compartido por cadenas y plantillas. */
function readEscape(source: string, start: number, fail: Fail): { value: string; end: number } {
  let index = start;
  if (index >= source.length) fail('Escape sin cerrar');
  const escape = source[index++];
  if (isEcmaLineTerminator(escape)) {
    if (escape === '\r' && source[index] === '\n') index++;
    return { value: '', end: index };
  }
  if (escape === 'u') return unicodeEscape(source, index, fail);
  if (escape === 'x') {
    const digits = source.slice(index, index + 2);
    if (!/^[0-9a-fA-F]{2}$/.test(digits)) fail('Escape hexadecimal inválido');
    return { value: String.fromCharCode(Number.parseInt(digits, 16)), end: index + 2 };
  }
  if (decimal(escape) && (escape !== '0' || decimal(source[index] ?? ''))) {
    fail('Escape octal o decimal no permitido en cadena de módulo');
  }
  return { value: Object.hasOwn(escapes, escape) ? escapes[escape] : escape, end: index };
}

function scanString(source: string, start: number, fail: Fail): ScannedLexeme {
  const quote = source[start];
  let index = start + 1;
  let value = '';
  while (index < source.length) {
    const char = source[index++];
    if (char === quote) return { type: T.STRING, lexeme: source.slice(start, index), literal: value, end: index };
    if (char === '\n' || char === '\r') fail('Cadena de texto sin cerrar antes del salto de línea');
    if (char !== '\\') {
      value += char;
      continue;
    }
    if (index === source.length) break;
    const decoded = readEscape(source, index, fail);
    value += decoded.value;
    index = decoded.end;
  }
  return fail('Cadena de texto sin cerrar');
}

/**
 * Localizar el cierre de un literal regexp sin ejecutar ni compilar el
 * patrón. I.2.H valida grupos, clases y cuantificadores en el parser;
 * aquí se validan únicamente delimitadores, saltos y flags.
 */
function scanRegExp(source: string, start: number, fail: Fail): ScannedLexeme {
  let index = start + 1;
  let inClass = false;
  while (index < source.length) {
    const char = source[index++];
    if (isEcmaLineTerminator(char)) fail('Expresión regular sin cerrar antes del salto de línea');
    if (char === '\\') {
      if (index === source.length || isEcmaLineTerminator(source[index])) {
        fail('Escape sin cerrar en expresión regular');
      }
      index++;
    } else if (char === '[') {
      inClass = true;
    } else if (char === ']') {
      inClass = false;
    } else if (char === '/' && !inClass) {
      const pattern = source.slice(start + 1, index - 1);
      const flagStart = index;
      while (index < source.length) {
        const flag = codePointAt(source, index);
        if (flag === '\\') fail('Escapes no permitidos en flags de expresión regular');
        if (!idContinue(flag)) break;
        index += flag.length;
      }
      const flags = source.slice(flagStart, index);
      const seen = new Set<string>();
      for (const flag of flags) {
        if (!'dgimsuvy'.includes(flag)) fail(`Flag de expresión regular no válido: '${flag}'`);
        if (seen.has(flag)) fail(`Flag de expresión regular duplicado: '${flag}'`);
        seen.add(flag);
      }
      if (seen.has('u') && seen.has('v')) fail('Los flags u y v de expresión regular son excluyentes');
      return { type: T.REGEXP, lexeme: source.slice(start, index), regexp: { pattern, flags }, end: index };
    }
  }
  return fail('Expresión regular sin cerrar');
}

/** El valor cooked inválido no es error léxico de una plantilla etiquetada. */
function cookTemplate(raw: string): string | null {
  const invalidEscape = Symbol('invalid template escape');
  let cooked = '';
  try {
    let index = 0;
    while (index < raw.length) {
      const char = raw[index++];
      if (char !== '\\') {
        cooked += char;
      } else {
        const decoded = readEscape(raw, index, () => { throw invalidEscape; });
        cooked += decoded.value;
        index = decoded.end;
      }
    }
    return cooked;
  } catch (error) {
    if (error === invalidEscape) return null;
    throw error;
  }
}

/**
 * Un segmento comienza en el backtick inicial o en la llave que cierra una
 * interpolación. El parser decide cuándo esa llave no cierra un objeto.
 * No recorrer expresiones interpoladas ni intentar adivinar sus límites.
 */
function scanTemplateSegment(source: string, start: number, continuation: boolean, fail: Fail): ScannedLexeme {
  let index = start + 1;
  while (index < source.length) {
    const char = source[index++];
    if (char === '\\') {
      if (index < source.length) index++;
      continue;
    }
    const substitution = char === '$' && source[index] === '{';
    if (char !== '`' && !substitution) continue;
    // TRV normaliza saltos CR/CRLF; lexeme y ScannedToken.raw mantienen
    // intactos los caracteres del archivo para diagnósticos y sourcemaps.
    const raw = source.slice(start + 1, index - 1).replace(/\r\n?/g, '\n');
    const cooked = cookTemplate(raw);
    if (substitution) index++;
    const type = substitution
      ? continuation ? T.TEMPLATE_MIDDLE : T.TEMPLATE_HEAD
      : continuation ? T.TEMPLATE_TAIL : T.TEMPLATE_NO_SUBSTITUTION;
    return {
      type, lexeme: source.slice(start, index), end: index,
      templateSegment: { raw, cooked },
      ...(cooked === null ? {} : { literal: cooked }),
    };
  }
  return fail('Plantilla ECMAScript sin cerrar');
}

/** Reconoce un lexema sin ejecutar código ni consultar archivos. */
export function scanEcmaLexeme(source: string, start: number, fail: Fail, goal: LexicalGoal = 'plain'): ScannedLexeme {
  const char = codePointAt(source, start);
  if (goal === 'type-open') {
    if (char !== '<') return fail("Se esperaba '<' para abrir una lista de tipos");
    return { type: T.LT, lexeme: '<', end: start + 1 };
  }
  if (goal === 'type-close') {
    if (char !== '>') return fail("Se esperaba '>' para cerrar un argumento de tipo");
    return { type: T.GT, lexeme: '>', end: start + 1 };
  }
  if (goal === 'template-tail') {
    if (char !== '}') return fail("Se esperaba '}' al continuar la plantilla");
    return scanTemplateSegment(source, start, true, fail);
  }
  if (goal === 'regexp' && char === '/') return scanRegExp(source, start, fail);
  if (decimal(char) || (char === '.' && decimal(source[start + 1] ?? ''))) return scanNumber(source, start, fail);
  if (idStart(char) || char === '\\' || char === '#') return scanIdentifier(source, start, fail);
  if (char === '"' || char === "'") return scanString(source, start, fail);
  if (char === '`') {
    if (goal === 'plain') return fail('El rescaneo contextual de template strings ECMAScript todavía no está implementado en scanSource; usa createContextualScanner');
    return scanTemplateSegment(source, start, false, fail);
  }
  for (let length = Math.min(4, source.length - start); length > 0; length--) {
    const lexeme = source.slice(start, start + length);
    // ?. seguido de un dígito es ? más un literal decimal (.5).
    if (lexeme === '?.' && decimal(source[start + 2] ?? '')) continue;
    const type = punctuators.get(lexeme);
    if (type !== undefined) return { type, lexeme, end: start + length };
  }
  return fail(`Carácter inesperado: '${char}'`);
}
