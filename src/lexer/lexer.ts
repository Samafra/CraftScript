import { CraftError } from '../utils/errors.js';
import { KEYWORDS, Token, TokenType } from './token.js';

export class Lexer {
  private pos = 0;
  private line = 1;
  private column = 1;
  private tokens: Token[] = [];

  constructor(private readonly source: string) {}

  public tokenize(): Token[] {
    while (!this.isAtEnd()) {
      this.skipWhitespaceAndComments();
      if (this.isAtEnd()) break;

      const startLine = this.line;
      const startColumn = this.column;
      const char = this.advance();

      switch (char) {
        case '(': this.addToken(TokenType.LPAREN, '(', startLine, startColumn); break;
        case ')': this.addToken(TokenType.RPAREN, ')', startLine, startColumn); break;
        case '{': this.addToken(TokenType.LBRACE, '{', startLine, startColumn); break;
        case '}': this.addToken(TokenType.RBRACE, '}', startLine, startColumn); break;
        case '[': this.addToken(TokenType.LBRACKET, '[', startLine, startColumn); break;
        case ']': this.addToken(TokenType.RBRACKET, ']', startLine, startColumn); break;
        case ',': this.addToken(TokenType.COMMA, ',', startLine, startColumn); break;
        case ':': this.addToken(TokenType.COLON, ':', startLine, startColumn); break;
        case ';': this.addToken(TokenType.SEMICOLON, ';', startLine, startColumn); break;
        case '.': this.addToken(TokenType.DOT, '.', startLine, startColumn); break;
        case '+': this.addToken(TokenType.PLUS, '+', startLine, startColumn); break;
        case '-': this.addToken(TokenType.MINUS, '-', startLine, startColumn); break;
        case '*': this.addToken(TokenType.STAR, '*', startLine, startColumn); break;
        case '/': this.addToken(TokenType.SLASH, '/', startLine, startColumn); break;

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
            throw new CraftError('Lexer', "Se esperaba '&&' después de '&'", startLine, startColumn);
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

    this.tokens.push({
      type: TokenType.EOF,
      lexeme: '',
      line: this.line,
      column: this.column,
    });

    return this.tokens;
  }

  private skipWhitespaceAndComments(): void {
    while (!this.isAtEnd()) {
      const char = this.peek();

      if (char === ' ' || char === '\r' || char === '\t' || char === '\n') {
        this.advance();
      } else if (char === '/' && this.peek(1) === '/') {
        // Comentario de línea
        while (!this.isAtEnd() && this.peek() !== '\n') {
          this.advance();
        }
      } else if (char === '/' && this.peek(1) === '*') {
        // Comentario multilínea
        const startLine = this.line;
        const startCol = this.column;
        this.advance(); // '/'
        this.advance(); // '*'
        while (!this.isAtEnd() && !(this.peek() === '*' && this.peek(1) === '/')) {
          this.advance();
        }
        if (this.isAtEnd()) {
          throw new CraftError('Lexer', 'Comentario multilínea sin cerrar', startLine, startCol);
        }
        this.advance(); // '*'
        this.advance(); // '/'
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

    this.advance(); // Comilla de cierre
    this.addToken(TokenType.STRING, `${quote}${value}${quote}`, startLine, startColumn, value);
  }

  private scanNumber(firstDigit: string, startLine: number, startColumn: number): void {
    let numStr = firstDigit;

    while (this.isDigit(this.peek())) {
      numStr += this.advance();
    }

    if (this.peek() === '.' && this.isDigit(this.peek(1))) {
      numStr += this.advance(); // '.'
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
    if (char === '\n') {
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