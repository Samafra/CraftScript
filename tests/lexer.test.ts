import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { TokenType } from '../src/lexer/token.js';
import { CraftError } from '../src/utils/errors.js';

describe('Lexer', () => {
  it('tokeniza palabras clave, identificadores, números, strings y punto', () => {
    const code = `
      const pi: number = 3.14;
      let texto = "hola\\n";
      print(texto.length);
    `;
    const tokens = new Lexer(code).tokenize();
    const types = tokens.map((t) => t.type);

    assert.deepEqual(types, [
      TokenType.CONST, TokenType.IDENTIFIER, TokenType.COLON, TokenType.NUMBER_TYPE, TokenType.ASSIGN, TokenType.NUMBER, TokenType.SEMICOLON,
      TokenType.LET, TokenType.IDENTIFIER, TokenType.ASSIGN, TokenType.STRING, TokenType.SEMICOLON,
      TokenType.PRINT, TokenType.LPAREN, TokenType.IDENTIFIER, TokenType.DOT, TokenType.IDENTIFIER, TokenType.RPAREN, TokenType.SEMICOLON,
      TokenType.EOF,
    ]);
    assert.equal(tokens[5].literal, 3.14);
    assert.equal(tokens[10].literal, 'hola\n');
  });

  it('ignora comentarios de línea y multilínea', () => {
    const code = `
      // comentario de línea
      let x = 1; /* comentario
      multilínea */ let y = 2;
    `;
    const tokens = new Lexer(code).tokenize();
    assert.equal(tokens.filter((t) => t.type === TokenType.LET).length, 2);
  });

  it('lanza CraftError en cadenas sin cerrar o caracteres inválidos', () => {
    assert.throws(
      () => new Lexer('let s = "sin cerrar;').tokenize(),
      (err: unknown) => err instanceof CraftError && err.phase === 'Lexer'
    );
    assert.throws(
      () => new Lexer('let x = @;').tokenize(),
      (err: unknown) => err instanceof CraftError && err.phase === 'Lexer'
    );
  });
});
