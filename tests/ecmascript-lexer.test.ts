import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { Script } from 'node:vm';
import {
  createCompiler, formatCraftScript, scanSource, TokenType as T, toCompilerDiagnostic, type CompilerProfile,
} from '../src/index.js';
import { Lexer } from '../src/lexer/lexer.js';

const path = resolve('virtual', 'scanner.ts');
const scan = (source: string) => scanSource(source, path, 'compatible');
const significant = (source: string) => scan(source).filter(token => token.type !== T.EOF);

it('I.2.A: operadores ECMAScript con longitud máxima sin perder separación contextual', () => {
  const cases: [string, T][] = [
    ['=', T.ASSIGN], ['=>', T.ARROW], ['==', T.EQ], ['===', T.STRICT_EQ],
    ['!', T.BANG], ['!=', T.NEQ], ['!==', T.STRICT_NEQ], ['%', T.PERCENT],
    ['%=', T.PERCENT_ASSIGN], ['*=', T.STAR_ASSIGN], ['**', T.POWER],
    ['**=', T.POWER_ASSIGN], ['??=', T.NULLISH_ASSIGN], ['&&=', T.AND_ASSIGN],
    ['||=', T.OR_ASSIGN], ['&=', T.AMP_ASSIGN], ['|=', T.PIPE_ASSIGN],
    ['^=', T.XOR_ASSIGN], ['^', T.XOR], ['~', T.TILDE], ['<<', T.SHIFT_LEFT],
    ['>>', T.SHIFT_RIGHT], ['>>>', T.SHIFT_UNSIGNED], ['<<=', T.SHIFT_LEFT_ASSIGN],
    ['>>=', T.SHIFT_RIGHT_ASSIGN], ['>>>=', T.SHIFT_UNSIGNED_ASSIGN],
    ['?.', T.OPTIONAL_DOT], ['...', T.SPREAD], ['/=', T.SLASH_ASSIGN], ['/', T.SLASH],
    ['>=', T.GTE], ['<=', T.LTE],
  ];
  assert.deepEqual(significant(cases.map(([text]) => text).join(' '))
    .map(token => [token.raw, token.type]), cases);
  assert.deepEqual(significant('a?.b a?.5:b Box<T>=x Box<Box<T>>=x')
    .map(token => token.type), [
    T.IDENTIFIER, T.OPTIONAL_DOT, T.IDENTIFIER,
    T.IDENTIFIER, T.QUESTION, T.NUMBER, T.COLON, T.IDENTIFIER,
    T.IDENTIFIER, T.LT, T.IDENTIFIER, T.GTE, T.IDENTIFIER,
    T.IDENTIFIER, T.LT, T.IDENTIFIER, T.LT, T.IDENTIFIER, T.SHIFT_RIGHT_ASSIGN, T.IDENTIFIER,
  ]);
  assert.equal(significant('a?.5:b')[2].literal, 0.5);
});

it('I.2.A: valores numéricos ECMAScript reproducidos sin redondear bigint a number', () => {
  const cases: [string, number | bigint][] = [
    ['0', 0], ['42', 42], ['0x2A', 0x2a], ['0Xff_ff', 0xff_ff],
    ['0b1010_1010', 0b1010_1010], ['0O52', 0o52],
    ['1_000.2_5', 1_000.2_5], ['.5', .5], ['1.', 1.],
    ['1.e2', 1.e2], ['1e-2', 1e-2], ['2.5E+3', 2.5E+3],
    ['1e1_0', 1e1_0], ['1e400', Infinity], ['1e-400', 0],
    ['0n', 0n], ['9007199254740993n', 9007199254740993n],
    ['0xF_Fn', 0xF_Fn], ['0b10_01n', 0b10_01n], ['0o7_7n', 0o7_7n],
  ];
  for (const [source, value] of cases) {
    // Solo los literales originales y fijos de la prueba se interpretan
    // con V8 como referencia. El scanner no ejecuta código de entrada.
    const expected = new Script(`"use strict"; (${source})`).runInNewContext();
    assert.equal(expected, value, source);
    const [token, eof] = scan(source);
    assert.equal(token.type, typeof value === 'bigint' ? T.BIGINT : T.NUMBER, source);
    assert.equal(token.literal, typeof value === 'bigint' ? value.toString() : value, source);
    assert.equal(token.raw, source);
    assert.deepEqual([token.start, token.end, eof.start, eof.end], [0, source.length, source.length, source.length]);
    assert.equal(eof.type, T.EOF);
  }
  assert.deepEqual(significant('1..toString -2 0x2A.toString').map(t => t.raw),
    ['1.', '.', 'toString', '-', '2', '0x2A', '.', 'toString']);
});

it('I.2.A: rechaza literales numéricos mal formados como diagnóstico léxico localizado', () => {
  const invalid = [
    '00', '08', '01n', '0_1', '1_', '1__2', '1._2', '1e_2', '1e+_2',
    '1e', '1e+', '0x', '0x_1', '0b2', '0b102', '0o8', '0x1g',
    '1.0n', '1e2n', '123abc', '1n2', '0b1_n', '1$',
    String.raw`1\u0061`,
  ];
  for (const source of invalid) {
    assert.throws(() => new Script(`"use strict"; (${source})`), SyntaxError, source);
    assert.throws(() => scan('const x =\n  ' + source), (error: unknown) => {
      const d = toCompilerDiagnostic(error);
      return d.code === 'LEXER_ERROR' && d.filePath === path && d.line === 2 && d.column === 3;
    }, source);
  }
});

it('I.2.A: identificadores Unicode, privados y palabras contextuales independientes del nativo', () => {
  const tokens = significant(String.raw`fn print struct match async as from number type undefined $x _x café 𐐀x \u0061 \u{10400}x #campo #\u0061 function class new let const true false null`);
  assert.deepEqual(tokens.slice(0, 16).map(t => t.type), Array(16).fill(T.IDENTIFIER));
  assert.deepEqual(tokens.slice(10, 18).map(t => t.lexeme), ['$x', '_x', 'café', '𐐀x', 'a', '𐐀x', '#campo', '#a']);
  assert.deepEqual(tokens.slice(16).map(t => t.type),
    [T.PRIVATE_IDENTIFIER, T.PRIVATE_IDENTIFIER, T.KEYWORD, T.KEYWORD, T.KEYWORD,
      T.LET, T.CONST, T.TRUE, T.FALSE, T.NULL]);
  assert.equal(tokens[14].raw, String.raw`\u0061`);
  assert.equal(tokens[23].literal, true);
  assert.equal(tokens[24].literal, false);
  assert.equal(significant('a\u200Cb\u200D')[0].lexeme, 'a\u200Cb\u200D');
  for (const source of ['#', '💡', String.raw`\u0030x`, String.raw`x\u0020`, String.raw`\u{110000}`, String.raw`\u00zz`]) {
    assert.throws(() => scan(source), error => toCompilerDiagnostic(error).code === 'LEXER_ERROR', source);
  }
});

it('I.2.A: cadenas estrictas conservan texto bruto, escapes y saltos de continuación', () => {
  const valid = [String.raw`"\x41\u0042\u{1F600}\0\b\f\n\r\t\v\q"`,
    '"a\\\r\nb"', "'a\\\nb'", '"a\u2028b\u2029c"', String.raw`"\uD800"`];
  for (const source of valid) {
    const expected = new Script(`"use strict"; (${source})`).runInNewContext();
    const [token] = scan(source);
    assert.equal(token.type, T.STRING);
    assert.equal(token.literal, expected);
    assert.equal(token.raw, source);
  }
  for (const source of [String.raw`"\x1"`, String.raw`"\u12"`, String.raw`"\u{}"`,
    String.raw`"\01"`, String.raw`"\8"`, String.raw`"\9"`, '"a\nb"', '"faltante']) {
    assert.throws(() => new Script(`"use strict"; (${source})`), SyntaxError, source);
    assert.throws(() => scan(source), error => toCompilerDiagnostic(error).code === 'LEXER_ERROR', source);
  }
});

it('I.2.A: rangos UTF-16 y terminadores ECMAScript para ASI (incluidos comentarios y hashbang)', () => {
  const source = '#!/usr/bin/env node\r\n\uFEFF𐐀x\u00A0=1// comentario\rfin/*\u2028*/next\u2029end\n';
  const tokens = scan(source);
  assert.deepEqual(tokens.map(t => [t.raw, t.line, t.column, t.endLine, t.endColumn, t.lineBreakBefore]), [
    ['𐐀x', 2, 2, 2, 5, true],
    ['=', 2, 6, 2, 7, false],
    ['1', 2, 7, 2, 8, false],
    ['fin', 3, 1, 3, 4, true],
    ['next', 4, 3, 4, 7, true],
    ['end', 5, 1, 5, 4, true],
    ['', 6, 1, 6, 1, true],
  ]);
  for (const token of tokens) assert.equal(source.slice(token.start, token.end), token.raw);
  assert.equal(tokens.at(-1)?.start, source.length);
  assert.equal(scan('')[0].lineBreakBefore, false);
  assert.throws(() => scan('x /* sin fin'), error => {
    const d = toCompilerDiagnostic(error);
    return d.code === 'LEXER_ERROR' && d.column === 3;
  });
});

it('I.2.A: el scanner compatible no activa el compilador ni modifica los tokens nativos', () => {
  const source = 'fn f():number { print("hola\\n"); return 1 == 1 ? 2 : 3; } // comentario';
  const oldTokens = new Lexer(source).tokenize();
  const native = scanSource(source, path);
  assert.deepEqual(native.map(t => [t.type, t.lexeme, t.literal, t.line, t.column]),
    oldTokens.map(t => [t.type, t.lexeme, t.literal, t.line, t.column]));
  assert.equal(native[0].type, T.FN);
  assert.equal(native.find(t => t.type === T.STRING)?.raw, '"hola\\n"');
  assert.equal(significant('fn')[0].type, T.IDENTIFIER);
  assert.throws(() => scanSource('1 % 2', path, 'native'), error => toCompilerDiagnostic(error).code === 'LEXER_ERROR');
  assert.throws(() => scanSource('x', path, 'otro' as CompilerProfile), error => toCompilerDiagnostic(error).code === 'INVALID_PROFILE');
  assert.throws(() => createCompiler({ profile: 'compatible' }), error => toCompilerDiagnostic(error).code === 'PROFILE_NOT_IMPLEMENTED');
  assert.throws(() => scan('`x`'), /todavía no está implementado/);
  assert.deepEqual(significant('a / b').map(t => t.type), [T.IDENTIFIER, T.SLASH, T.IDENTIFIER]);
});

it('I.2.A: el ejemplo CSC del scanner admite formato nativo y declara el import externo', () => {
  const file = resolve('examples/scanner-ecmascript/main.csc');
  const source = readFileSync(file, 'utf8');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  const compiler = createCompiler();
  for (const text of [source, formatted]) {
    const mod = compiler.compileSource(text, file);
    assert.match(mod.jsCode, /from "craftscript"/);
    assert.match(mod.jsCode, /scanSource\(/);
    assert.match(mod.jsCode, /9007199254740993n/);
  }
  // La ejecución completa se verifica contra el tarball instalado; no se
  // añade una dependencia al entorno de los ejemplos JS autónomos.
});
