import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { Script } from 'node:vm';
import {
  createCompiler, createContextualScanner, formatCraftScript, scanSource, TokenType as T,
  toCompilerDiagnostic, type EcmaLexicalGoal, type ScannedToken,
} from '../src/index.js';

const path = resolve('virtual', 'contextual.ts');
const scanner = (source: string) => createContextualScanner(source, path);
const shape = (token: ScannedToken) => [token.type, token.raw];

it('I.2.B: objetivo regexp y división se eligen explícitamente, incluso después de ) y /=', () => {
  const input = scanner('x / 2; if (x) /* nota */ /=foo/ig.test(x);');
  for (const [type, raw] of [[T.IDENTIFIER, 'x'], [T.SLASH, '/'], [T.NUMBER, '2'],
    [T.SEMICOLON, ';'], [T.IF, 'if'], [T.LPAREN, '('], [T.IDENTIFIER, 'x'], [T.RPAREN, ')']]) {
    assert.deepEqual(shape(input.next()), [type, raw]);
  }
  const mark = input.checkpoint();
  assert.deepEqual(shape(input.peek()), [T.SLASH_ASSIGN, '/=']);
  const regex = input.peek('regexp');
  assert.deepEqual(shape(regex), [T.REGEXP, '/=foo/ig']);
  assert.deepEqual(regex.regexp, { pattern: '=foo', flags: 'ig' });
  assert.deepEqual(input.next('regexp'), regex);
  assert.deepEqual(shape(input.next()), [T.DOT, '.']);
  input.restore(mark);
  assert.deepEqual(shape(input.next()), [T.SLASH_ASSIGN, '/=']);
  assert.deepEqual(shape(input.next()), [T.IDENTIFIER, 'foo']);

  // Una misma puntuación no determina el objetivo léxico: el parser
  // puede tener una expresión entre paréntesis o un statement if.
  const second = scanner('(a) / 2');
  second.next(); second.next(); second.next();
  assert.equal(second.next().type, T.SLASH);
  assert.equal(scanner('name').next('regexp').type, T.IDENTIFIER);
});

it('I.2.B: límites de regexp, escapes, clases y flags se conservan sin ejecutar el patrón', () => {
  const valid = [String.raw`/a\/b/ig`, '/a[b/]c/gi', String.raw`/[\]\/]/g`,
    '/[[a-z]--[aeiou]]/v', '/./dmsuy', '/}/', '/=/'];
  for (const source of valid) {
    // Solo fixtures originales y fijos: V8 es la referencia de esta prueba,
    // no una dependencia del scanner ni un compilador de los patrones de usuario.
    const expected = new Script(`(${source})`).runInNewContext();
    const input = scanner(source + ' + 1');
    const token = input.next('regexp');
    assert.equal(token.type, T.REGEXP);
    assert.equal(token.raw, source);
    assert.equal(token.regexp?.pattern, expected.source);
    assert.equal([...token.regexp!.flags].sort().join(''), expected.flags);
    assert.deepEqual([token.start, token.end, token.column, token.endColumn],
      [0, source.length, 1, source.length + 1]);
    assert.deepEqual(shape(input.next()), [T.PLUS, '+']);
  }
  // El scanner solo delimita el literal; I.2.H valida la gramática en el parser.
  assert.throws(() => new Script('(/(?/)'), SyntaxError);
  assert.deepEqual(scanner('/(?/').next('regexp').regexp, { pattern: '(?', flags: '' });
});

it('I.2.B: regexp sin cierre, saltos y flags inválidos generan diagnósticos y no consumen el cursor', () => {
  const invalid = ['/abc', '/[abc/', '/a\n/', '/a\u2028/', '/a\\\r\n/', '/a/gg', '/a/uv',
    '/a/z', '/a/1', '/a/é', String.raw`/a/\u0067`, '/a\\'];
  for (const source of invalid) {
    assert.throws(() => new Script(`(${source})`), SyntaxError, source);
    const input = scanner('/* trivia */\r\n  ' + source);
    const start = input.checkpoint();
    assert.throws(() => input.next('regexp'), error => {
      const d = toCompilerDiagnostic(error);
      return d.code === 'LEXER_ERROR' && d.filePath === path && d.line === 2 && d.column === 3;
    }, source);
    assert.equal(input.checkpoint().offset, start.offset);
    assert.equal(input.peek().type, T.SLASH);
  }
  const input = scanner('// comentario\r\n /* bloque */ /a/;');
  const token = input.next('regexp');
  assert.equal(token.raw, '/a/');
  assert.equal(token.line, 2);
  assert.equal(token.lineBreakBefore, true);
});

it('I.2.B: plantillas sin sustitución conservan el valor raw y cooked incluso con CRLF', () => {
  const fixtures = [
    '`texto`', '``', '`a\r\nb\rc\nd\u2028e\u2029f`', '`a\\\r\nb`',
    '`' + String.raw`\x41\u0042\u{1F600}\0\b\f\n\r\t\v\q` + '`',
    '`' + '\\`' + '\\${literal}' + '`',
    '`' + String.raw`\uD800` + '`',
  ];
  for (const source of fixtures) {
    const expected = new Script('((parts)=>({raw:parts.raw[0],cooked:parts[0]}))' + source).runInNewContext();
    const input = scanner(source);
    const token = input.next();
    assert.deepEqual(shape(token), [T.TEMPLATE_NO_SUBSTITUTION, source]);
    assert.equal(token.templateSegment?.raw, expected.raw);
    assert.equal(token.templateSegment?.cooked, expected.cooked);
    assert.equal(token.literal, expected.cooked);
    assert.equal(token.end, source.length);
    assert.equal(input.next().type, T.EOF);
  }
});

it('I.2.B: segmentos anidados permiten objetos, regexp con llave y texto que parece comentario', () => {
  const source = '`a${{x:`b${y}c`}.x}d${/}/.test("}")}/* texto */e`';
  const input = scanner(source);
  const expected: [EcmaLexicalGoal, T, string][] = [
    ['normal', T.TEMPLATE_HEAD, '`a${'],
    ['normal', T.LBRACE, '{'],
    ['normal', T.IDENTIFIER, 'x'],
    ['normal', T.COLON, ':'],
    ['normal', T.TEMPLATE_HEAD, '`b${'],
    ['normal', T.IDENTIFIER, 'y'],
    ['template-tail', T.TEMPLATE_TAIL, '}c`'],
    ['normal', T.RBRACE, '}'],
    ['normal', T.DOT, '.'],
    ['normal', T.IDENTIFIER, 'x'],
    ['template-tail', T.TEMPLATE_MIDDLE, '}d${'],
    ['regexp', T.REGEXP, '/}/'],
    ['normal', T.DOT, '.'],
    ['normal', T.IDENTIFIER, 'test'],
    ['normal', T.LPAREN, '('],
    ['normal', T.STRING, '"}"'],
    ['normal', T.RPAREN, ')'],
    ['template-tail', T.TEMPLATE_TAIL, '}/* texto */e`'],
    ['normal', T.EOF, ''],
  ];
  let offset = 0;
  for (const [goal, type, raw] of expected) {
    if (goal === 'template-tail') assert.equal(input.peek().type, T.RBRACE);
    const token = input.next(goal);
    assert.deepEqual(shape(token), [type, raw]);
    assert.deepEqual([token.start, token.end], [offset, offset + raw.length]);
    assert.equal(token.raw, source.slice(token.start, token.end));
    offset = token.end;
    if (type === T.TEMPLATE_MIDDLE) assert.deepEqual(token.templateSegment, { raw: 'd', cooked: 'd' });
    if (raw === '}/* texto */e`') assert.deepEqual(token.templateSegment,
      { raw: '/* texto */e', cooked: '/* texto */e' });
  }
  assert.equal(offset, source.length);
});

it('I.2.B: escapes inválidos de plantillas etiquetadas se preservan sin aceptar el programa sin etiqueta', () => {
  for (const raw of [String.raw`\8`, String.raw`\01`, String.raw`\xZ`, String.raw`\u{}`,
    String.raw`\u{110000}`, String.raw`\u12`, String.raw`\9`]) {
    const source = '`' + raw + '`';
    assert.throws(() => new Script(source), SyntaxError);
    const expected = new Script('((parts)=>({raw:parts.raw[0],cooked:parts[0]}))' + source).runInNewContext();
    const token = scanner(source).next();
    assert.equal(expected.cooked, undefined);
    assert.equal(token.templateSegment?.raw, expected.raw);
    assert.equal(token.templateSegment?.cooked, null);
    assert.equal(token.literal, undefined);
  }
  const input = scanner('`${x}${y}`');
  assert.deepEqual(input.next().templateSegment, { raw: '', cooked: '' });
  input.next();
  assert.equal(input.next('template-tail').type, T.TEMPLATE_MIDDLE);
  input.next();
  assert.deepEqual(input.next('template-tail').templateSegment, { raw: '', cooked: '' });

  for (const [text, goal] of [['`sin cierre', 'normal'], ['}sin cierre', 'template-tail'],
    ['`\\', 'normal'], ['x', 'template-tail'], ['', 'template-tail']] as const) {
    const input = scanner(text);
    assert.throws(() => input.next(goal), error => toCompilerDiagnostic(error).code === 'LEXER_ERROR');
    assert.equal(input.checkpoint().offset, 0);
  }
});

it('I.2.B: cierres genéricos separables desde cualquier operador > sin cambiar el desplazamiento', () => {
  const cases: [string, T, number, string, T][] = [
    ['>=x', T.GTE, 1, '=', T.ASSIGN],
    ['>>x', T.SHIFT_RIGHT, 1, '>', T.GT],
    ['>>=x', T.SHIFT_RIGHT_ASSIGN, 2, '=', T.ASSIGN],
    ['>>>x', T.SHIFT_UNSIGNED, 2, '>', T.GT],
    ['>>>=x', T.SHIFT_UNSIGNED_ASSIGN, 3, '=', T.ASSIGN],
    ['>=>x', T.GTE, 1, '=>', T.ARROW],
  ];
  for (const [source, normal, closes, rest, kind] of cases) {
    const input = scanner(source);
    const start = input.checkpoint();
    assert.equal(input.peek().type, normal);
    for (let n = 0; n < closes; n++) {
      const close = input.next('type-close');
      assert.deepEqual(shape(close), [T.GT, '>']);
      assert.deepEqual([close.start, close.end, close.column, close.endColumn], [n, n + 1, n + 1, n + 2]);
    }
    assert.deepEqual(shape(input.next()), [kind, rest]);
    assert.deepEqual(shape(input.next()), [T.IDENTIFIER, 'x']);
    input.restore(start);
    assert.equal(input.next().type, normal);
  }
  const nested = scanner('Box<Box<T>>=x');
  for (const expected of [T.IDENTIFIER, T.LT, T.IDENTIFIER, T.LT, T.IDENTIFIER]) {
    assert.equal(nested.next().type, expected);
  }
  assert.equal(nested.next('type-close').type, T.GT);
  assert.equal(nested.peek().type, T.GTE);
  assert.equal(nested.next('type-close').type, T.GT);
  assert.equal(nested.next().type, T.ASSIGN);
  assert.throws(() => nested.next('type-close'), error => toCompilerDiagnostic(error).code === 'LEXER_ERROR');
  assert.equal(nested.next().lexeme, 'x');
});

it('I.2.B: checkpoints, lookahead y rangos UTF-16 preservan la información de ASI', () => {
  const input = scanner('a /*\r\n*/\u2028`𐐀\r\n${x /*\n*/ }fin`\n');
  const source = 'a /*\r\n*/\u2028`𐐀\r\n${x /*\n*/ }fin`\n';
  assert.equal(input.next().raw, 'a');
  const mark = input.checkpoint();
  assert.equal(mark.offset, 1);
  const head = input.peek();
  assert.deepEqual(shape(head), [T.TEMPLATE_HEAD, '`𐐀\r\n${']);
  assert.deepEqual([head.line, head.column, head.endLine, head.endColumn, head.lineBreakBefore], [3, 1, 4, 3, true]);
  assert.equal(head.templateSegment?.cooked, '𐐀\n');
  assert.equal(source.slice(head.start, head.end), head.raw);
  assert.deepEqual(input.next(), head);
  const after = input.checkpoint();
  assert.equal(input.next().lineBreakBefore, false);
  const tail = input.peek('template-tail');
  assert.equal(tail.lineBreakBefore, true);
  assert.deepEqual([tail.line, tail.column], [5, 4]);
  assert.deepEqual(input.next('template-tail'), tail);
  const eof = input.next();
  assert.equal(eof.type, T.EOF);
  assert.equal(eof.lineBreakBefore, true);
  assert.deepEqual(input.next(), eof);
  // Marcas de una misma instancia pueden reutilizarse en cualquier orden.
  input.restore(mark);
  assert.deepEqual(input.next(), head);
  input.restore(after);
  assert.equal(input.next().raw, 'x');
  assert.throws(() => input.restore(scanner(source).checkpoint()), /no pertenece/);
  assert.throws(() => input.restore({ offset: 1 }), /no pertenece/);
  assert.throws(() => input.next('desconocido' as EcmaLexicalGoal), /no válido/);
  assert.deepEqual(input.next('template-tail'), tail);
});

it('I.2.B: ejemplo CSC nativo tipable y scanner básico siguen siendo independientes del parser compatible', () => {
  const file = resolve('examples/scanner-contextual/main.csc');
  const source = readFileSync(file, 'utf8');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  for (const text of [source, formatted]) {
    const result = createCompiler().compileSource(text, file);
    assert.match(result.jsCode, /from "craftscript"/);
    assert.match(result.jsCode, /createContextualScanner\(/);
  }
  // scanSource conserva el contrato de I.2.A, sin adivinar objetivos.
  assert.deepEqual(scanSource('x / 2 >> y', path, 'compatible').map(t => t.type),
    [T.IDENTIFIER, T.SLASH, T.NUMBER, T.SHIFT_RIGHT, T.IDENTIFIER, T.EOF]);
  assert.throws(() => scanSource('`x`', path, 'compatible'), /createContextualScanner/);
  assert.throws(() => createCompiler({ profile: 'compatible' }), error => toCompilerDiagnostic(error).code === 'PROFILE_NOT_IMPLEMENTED');
});
