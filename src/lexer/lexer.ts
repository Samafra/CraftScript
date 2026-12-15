import { CraftError } from '../utils/errors.js';
import { KEYWORDS, TemplateTokenPart, Token, TokenType } from './token.js';
import { isEcmaLineTerminator, isEcmaWhitespace, scanEcmaLexeme, type EcmaLexicalGoal } from './ecmascript.js';
import type { CompilerProfile } from '../compiler/config.js';

// Rangos UTF-16 de texto original; los comentarios son trivia, no tokens del parser.
export interface SourceSpan {
  type: TokenType | 'comment';
  start: number;
  end: number;
}

/** Estado interno del cursor en el límite de un token. */
export interface LexerCursor {
  pos: number;
  line: number;
  column: number;
}

export class Lexer {
  public readonly sourceSpans: SourceSpan[] = [];
  private pos = 0;
  private line: number;
  private column: number;
  private tokens: Token[] = [];

  constructor(
    private readonly source: string,
    startLine = 1,
    startColumn = 1,
    private readonly captureSpans = false,
    private readonly profile: CompilerProfile = 'native'
  ) {
    this.line = startLine;
    this.column = startColumn;
  }

  public tokenize(): Token[] {
    while (!this.isAtEnd()) {
      this.skipWhitespaceAndComments();
      if (this.isAtEnd()) break;

      const start = this.pos;
      const startLine = this.line;
      const startColumn = this.column;
      if (this.profile === 'compatible') {
        this.tokens.push(this.readEcmaToken());
      } else {
        this.scanNativeToken(startLine, startColumn);
      }
      const last = this.tokens[this.tokens.length - 1];
      last.endLine = this.line;
      last.endColumn = this.column;
      if (this.captureSpans) {
        this.sourceSpans.push({ type: last.type, start, end: this.pos });
      }
    }

    this.tokens.push({
      type: TokenType.EOF,
      lexeme: '',
      line: this.line,
      column: this.column,
    });

    return this.tokens;
  }

  /** Consumir exactamente un lexema con las reglas compartidas. */
  private readEcmaToken(goal?: EcmaLexicalGoal): Token {
    const line = this.line;
    const column = this.column;
    const { end, ...token } = scanEcmaLexeme(this.source, this.pos, message => {
      throw new CraftError('Lexer', message, line, column);
    }, goal);
    while (this.pos < end) this.advance();
    return { ...token, literal: token.literal, line, column, endLine: this.line, endColumn: this.column };
  }

  // El scanner incremental utiliza el mismo cursor y trivia pero no
  // acumula tokens ni sourceSpans. Solo se llama con captureSpans=false.
  public cursor(): LexerCursor {
    return { pos: this.pos, line: this.line, column: this.column };
  }

  public restoreCursor(cursor: LexerCursor): void {
    this.pos = cursor.pos;
    this.line = cursor.line;
    this.column = cursor.column;
  }

  public readContextual(goal: EcmaLexicalGoal): { token: Token; start: number; end: number } {
    if (this.profile !== 'compatible' || this.captureSpans) {
      throw new Error('El scanner contextual requiere un cursor compatible sin acumulación de rangos');
    }
    this.skipWhitespaceAndComments();
    const start = this.pos;
    const token = this.isAtEnd() && (goal === 'normal' || goal === 'regexp')
      ? { type: TokenType.EOF, lexeme: '', line: this.line, column: this.column,
          endLine: this.line, endColumn: this.column }
      : this.readEcmaToken(goal);
    return { token, start, end: this.pos };
  }

  /** Mantener exactamente el reconocimiento de lexemas nativos. */
  private scanNativeToken(startLine: number, startColumn: number): void {
    const char = this.advance();
    switch (char) {
      case '(': this.addToken(TokenType.LPAREN, '(', startLine, startColumn); break;
      case ')': this.addToken(TokenType.RPAREN, ')', startLine, startColumn); break;
      case '{': this.addToken(TokenType.LBRACE, '{', startLine, startColumn); break;
      case '}': this.addToken(TokenType.RBRACE, '}', startLine, startColumn); break;
      case '[': this.addToken(TokenType.LBRACKET, '[', startLine, startColumn); break;
      case ']': this.addToken(TokenType.RBRACKET, ']', startLine, startColumn); break;
      case ',': this.addToken(TokenType.COMMA, ',', startLine, startColumn); break;
      case '?':
        if (this.match('?')) {
          if (this.match('=')) this.addToken(TokenType.NULLISH_ASSIGN, '??=', startLine, startColumn);
          else this.addToken(TokenType.NULLISH, '??', startLine, startColumn);
        }
        else if (this.match('.')) this.addToken(TokenType.OPTIONAL_DOT, '?.', startLine, startColumn);
        else this.addToken(TokenType.QUESTION, '?', startLine, startColumn);
        break;
      case ':': this.addToken(TokenType.COLON, ':', startLine, startColumn); break;
      case ';': this.addToken(TokenType.SEMICOLON, ';', startLine, startColumn); break;
      case '.':
        if (this.peek() === '.' && this.peek(1) === '.') {
          this.advance();
          this.advance();
          this.addToken(TokenType.SPREAD, '...', startLine, startColumn);
        } else {
          this.addToken(TokenType.DOT, '.', startLine, startColumn);
        }
        break;

      case '+':
        if (this.match('+')) {
          this.addToken(TokenType.PLUS_PLUS, '++', startLine, startColumn);
        } else if (this.match('=')) {
          this.addToken(TokenType.PLUS_ASSIGN, '+=', startLine, startColumn);
        } else {
          this.addToken(TokenType.PLUS, '+', startLine, startColumn);
        }
        break;

      case '-':
        if (this.match('-')) {
          this.addToken(TokenType.MINUS_MINUS, '--', startLine, startColumn);
        } else if (this.match('=')) {
          this.addToken(TokenType.MINUS_ASSIGN, '-=', startLine, startColumn);
        } else {
          this.addToken(TokenType.MINUS, '-', startLine, startColumn);
        }
        break;

      case '*':
        if (this.match('=')) {
          this.addToken(TokenType.STAR_ASSIGN, '*=', startLine, startColumn);
        } else {
          this.addToken(TokenType.STAR, '*', startLine, startColumn);
        }
        break;

      case '/':
        if (this.match('=')) {
          this.addToken(TokenType.SLASH_ASSIGN, '/=', startLine, startColumn);
        } else {
          this.addToken(TokenType.SLASH, '/', startLine, startColumn);
        }
        break;

      case '=':
        if (this.match('=')) {
          this.addToken(TokenType.EQ, '==', startLine, startColumn);
        } else if (this.match('>')) {
          this.addToken(TokenType.ARROW, '=>', startLine, startColumn);
        } else {
          this.addToken(TokenType.ASSIGN, '=', startLine, startColumn);
        }
        break;

      case '!':
        if (this.match('=')) {
          this.addToken(TokenType.NEQ, '!=', startLine, startColumn);
        } else {
          this.addToken(TokenType.BANG, '!', startLine, startColumn);
        }
        break;

      case '<':
        if (this.match('=')) {
          this.addToken(TokenType.LTE, '<=', startLine, startColumn);
        } else {
          this.addToken(TokenType.LT, '<', startLine, startColumn);
        }
        break;

      case '>':
        if (this.match('=')) {
          this.addToken(TokenType.GTE, '>=', startLine, startColumn);
        } else {
          this.addToken(TokenType.GT, '>', startLine, startColumn);
        }
        break;

      case '&':
        if (this.match('&')) {
          this.addToken(TokenType.AND, '&&', startLine, startColumn);
        } else {
          this.addToken(TokenType.AMP, '&', startLine, startColumn);
        }
        break;

      case '|':
        if (this.match('|')) {
          this.addToken(TokenType.OR, '||', startLine, startColumn);
        } else {
          this.addToken(TokenType.PIPE, '|', startLine, startColumn);
        }
        break;

      case '"':
      case "'":
        this.scanString(char, startLine, startColumn);
        break;

      case '`':
        this.scanTemplate(startLine, startColumn);
        break;

      default:
        if (this.isDigit(char)) {
          this.scanNumber(char, startLine, startColumn);
        } else if (this.isAlpha(char)) {
          this.scanIdentifier(char, startLine, startColumn);
        } else {
          throw new CraftError('Lexer', `Carácter inesperado: '${char}'`, startLine, startColumn);
        }
        break;
    }
  }

  private skipWhitespaceAndComments(): void {
    while (!this.isAtEnd()) {
      const char = this.peek();

      if (this.profile === 'compatible' ? isEcmaWhitespace(char) :
          char === ' ' || char === '\r' || char === '\t' || char === '\n') {
        this.advance();
      } else if ((char === '/' && this.peek(1) === '/') ||
          (this.profile === 'compatible' && this.pos === 0 && char === '#' && this.peek(1) === '!')) {
        const start = this.pos;
        while (!this.isAtEnd() && !(this.profile === 'compatible' ?
          isEcmaLineTerminator(this.peek()) : this.peek() === '\n')) {
          this.advance();
        }
        // CRLF pertenece al espacio entre tokens, no al comentario.
        const end = this.peek() === '\n' && this.source[this.pos - 1] === '\r' ? this.pos - 1 : this.pos;
        if (this.captureSpans) this.sourceSpans.push({ type: 'comment', start, end });
      } else if (char === '/' && this.peek(1) === '*') {
        const start = this.pos;
        const startLine = this.line;
        const startCol = this.column;
        this.advance();
        this.advance();
        while (!this.isAtEnd() && !(this.peek() === '*' && this.peek(1) === '/')) {
          this.advance();
        }
        if (this.isAtEnd()) {
          throw new CraftError('Lexer', 'Comentario multilínea sin cerrar', startLine, startCol);
        }
        this.advance();
        this.advance();
        if (this.captureSpans) this.sourceSpans.push({ type: 'comment', start, end: this.pos });
      } else {
        break;
      }
    }
  }

  private scanString(quote: string, startLine: number, startColumn: number): void {
    let value = '';
    while (!this.isAtEnd() && this.peek() !== quote) {
      const char = this.advance();
      if (char === '\\') {
        if (this.isAtEnd()) break;
        const escaped = this.advance();
        switch (escaped) {
          case 'n': value += '\n'; break;
          case 't': value += '\t'; break;
          case 'r': value += '\r'; break;
          case '\\': value += '\\'; break;
          case '"': value += '"'; break;
          case "'": value += "'"; break;
          default: value += escaped; break;
        }
      } else {
        value += char;
      }
    }

    if (this.isAtEnd()) {
      throw new CraftError('Lexer', 'Cadena de texto sin cerrar', startLine, startColumn);
    }

    this.advance();
    this.addToken(TokenType.STRING, `${quote}${value}${quote}`, startLine, startColumn, value);
  }

  private skipQuotedRaw(quote: string): void {
    while (!this.isAtEnd() && this.peek() !== quote) {
      const ch = this.advance();
      if (ch === '\\' && !this.isAtEnd()) {
        this.advance();
      }
    }
    if (!this.isAtEnd()) this.advance();
  }

  private skipTemplateRaw(): void {
    while (!this.isAtEnd() && this.peek() !== '`') {
      if (this.peek() === '$' && this.peek(1) === '{') {
        this.advance();
        this.advance();
        let depth = 1;
        while (!this.isAtEnd() && depth > 0) {
          const ch = this.advance();
          if (ch === '"' || ch === "'") this.skipQuotedRaw(ch);
          else if (ch === '`') this.skipTemplateRaw();
          else if (ch === '{') depth++;
          else if (ch === '}') depth--;
        }
      } else {
        const ch = this.advance();
        if (ch === '\\' && !this.isAtEnd()) this.advance();
      }
    }
    if (!this.isAtEnd()) this.advance();
  }

  private scanTemplate(startLine: number, startColumn: number): void {
    const tokenStartPos = this.pos - 1;
    const parts: TemplateTokenPart[] = [];
    let text = '';

    while (!this.isAtEnd() && this.peek() !== '`') {
      if (this.peek() === '$' && this.peek(1) === '{') {
        if (text.length > 0) {
          parts.push({ kind: 'text', value: text });
          text = '';
        }
        this.advance(); // '$'
        this.advance(); // '{'

        const exprStartLine = this.line;
        const exprStartCol = this.column;
        const exprStartPos = this.pos;
        let braceDepth = 1;

        while (!this.isAtEnd() && braceDepth > 0) {
          const ch = this.advance();
          if (ch === '"' || ch === "'") {
            this.skipQuotedRaw(ch);
          } else if (ch === '`') {
            this.skipTemplateRaw();
          } else if (ch === '{') {
            braceDepth++;
          } else if (ch === '}') {
            braceDepth--;
          }
        }

        if (braceDepth !== 0) {
          throw new CraftError(
            'Lexer',
            'Expresión ${...} sin cerrar en template string',
            exprStartLine,
            exprStartCol
          );
        }

        parts.push({
          kind: 'expr',
          source: this.source.slice(exprStartPos, this.pos - 1),
          line: exprStartLine,
          column: exprStartCol,
        });
      } else {
        const ch = this.advance();
        if (ch === '\\') {
          if (this.isAtEnd()) break;
          const escaped = this.advance();
          switch (escaped) {
            case 'n': text += '\n'; break;
            case 't': text += '\t'; break;
            case 'r': text += '\r'; break;
            case '\\': text += '\\'; break;
            case '`': text += '`'; break;
            case '$': text += '$'; break;
            default: text += escaped; break;
          }
        } else {
          text += ch;
        }
      }
    }

    if (this.isAtEnd()) {
      throw new CraftError('Lexer', 'Template string sin cerrar', startLine, startColumn);
    }

    if (text.length > 0) {
      parts.push({ kind: 'text', value: text });
    }

    this.advance(); // '`' de cierre
    this.tokens.push({
      type: TokenType.TEMPLATE,
      lexeme: this.source.slice(tokenStartPos, this.pos),
      templateParts: parts,
      line: startLine,
      column: startColumn,
    });
  }

  private scanNumber(firstDigit: string, startLine: number, startColumn: number): void {
    let numStr = firstDigit;

    while (this.isDigit(this.peek())) {
      numStr += this.advance();
    }

    if (this.peek() === '.' && this.isDigit(this.peek(1))) {
      numStr += this.advance();
      while (this.isDigit(this.peek())) {
        numStr += this.advance();
      }
    }

    this.addToken(TokenType.NUMBER, numStr, startLine, startColumn, Number(numStr));
  }

  private scanIdentifier(firstChar: string, startLine: number, startColumn: number): void {
    let text = firstChar;
    while (this.isAlphaNumeric(this.peek())) {
      text += this.advance();
    }

    const keywordType = KEYWORDS.get(text);
    if (keywordType) {
      const literal =
        keywordType === TokenType.TRUE ? true :
        keywordType === TokenType.FALSE ? false :
        undefined;
      this.addToken(keywordType, text, startLine, startColumn, literal);
    } else {
      this.addToken(TokenType.IDENTIFIER, text, startLine, startColumn);
    }
  }

  private addToken(
    type: TokenType,
    lexeme: string,
    line: number,
    column: number,
    literal?: number | string | boolean
  ): void {
    this.tokens.push({ type, lexeme, literal, line, column });
  }

  private isAtEnd(): boolean {
    return this.pos >= this.source.length;
  }

  private advance(): string {
    const char = this.source[this.pos++];
    if (this.profile === 'compatible' && isEcmaLineTerminator(char)) {
      // CRLF representa un solo salto; las columnas son unidades UTF-16.
      if (!(char === '\n' && this.source[this.pos - 2] === '\r')) this.line++;
      this.column = 1;
    } else if (char === '\n') {
      this.line++;
      this.column = 1;
    } else {
      this.column++;
    }
    return char;
  }

  private peek(offset = 0): string {
    const idx = this.pos + offset;
    return idx < this.source.length && idx >= 0 ? this.source[idx] : '\0';
  }

  private match(expected: string): boolean {
    if (this.isAtEnd() || this.peek() !== expected) return false;
    this.advance();
    return true;
  }

  private isDigit(char: string): boolean {
    return char >= '0' && char <= '9';
  }

  private isAlpha(char: string): boolean {
    return (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || char === '_';
  }

  private isAlphaNumeric(char: string): boolean {
    return this.isAlpha(char) || this.isDigit(char);
  }
}