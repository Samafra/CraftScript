import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { createCompiler, createContextualScanner, parseEcmaSource, toCompilerDiagnostic } from '../src/index.js';
import { validateRegExpPattern } from '../src/parser/ecmascript-regexp.js';
import { regexpBinaryProperties, regexpGeneralCategories, regexpScripts } from '../src/parser/ecmascript-regexp-unicode.js';

const path = resolve('virtual', 'i2h.mjs');
const parse = (source: string) => parseEcmaSource(source, path);

// Exclusivamente un oráculo para fixtures propios: construimos patrones,
// nunca los ejecutamos sobre cadenas. El parser productivo no usa RegExp.
function reference(pattern: string, flags: string): boolean {
  try { new RegExp(pattern, flags); return true; }
  catch (error) {
    assert.ok(error instanceof SyntaxError);
    return false;
  }
}
class PatternError extends Error {
  constructor(readonly offset: number, message: string) { super(message); }
}
function own(pattern: string, flags: string): boolean {
  try {
    validateRegExpPattern({ pattern, flags }, (offset, message) => { throw new PatternError(offset, message); });
    return true;
  } catch (error) {
    assert.ok(error instanceof PatternError, String(error));
    assert.ok(error.offset >= 0 && error.offset <= pattern.length);
    return false;
  }
}
function fixture(pattern: string, flags: string, valid: boolean): void {
  assert.equal(reference(pattern, flags), valid, 'Node: /' + pattern + '/' + flags);
  assert.equal(own(pattern, flags), valid, 'Patrón propio: /' + pattern + '/' + flags);
  const source = 'const r=/' + pattern + '/' + flags + ';';
  if (valid) {
    const statement = parse(source).body[0];
    assert.ok(statement.kind === 'VariableDeclaration');
    const literal = statement.declarations[0].init;
    assert.ok(literal?.kind === 'Literal' && literal.literalKind === 'regexp');
    assert.deepEqual(literal.value, { pattern, flags });
    assert.equal(source.slice(literal.start, literal.end), '/' + pattern + '/' + flags);
  } else {
    assert.throws(() => parse(source), error => {
      const d = toCompilerDiagnostic(error);
      return (d.code === 'PARSER_ERROR' || d.code === 'LEXER_ERROR') && d.filePath === path;
    }, source);
  }
}

it('I.2.H: grupos, alternativas, cuantificadores y aserciones ECMAScript', () => {
  for (const p of ['^a(?:b|c)*?$', '(a)(b)\\2', '\\1(a)', 'a{0,999999999999999999999999}', 'a{0002,02}',
    'a{2,}', '(?=a)a', '(?!a)b', '(?<=a)b', '(?<!a)b', '(?:a|)', '(|a)', '\\bA\\B']) fixture(p, 'u', true);
  for (const p of ['(', ')', '(?', '(?z:a)', '*a', '+a', '{2}a', 'a{4,2}', 'a**', 'a?+', 'a{2}{3}',
    '^+', '$?', '\\b*', '(?<=a)*', '(?=a)*', 'a{1', 'a}', ']']) fixture(p, 'u', false);
  fixture('(?=a)*', '', true); // anexo B
  fixture('a{1', '', true);
  fixture('a}', '', true);
  fixture('a{4,2}', '', false);
});

it('I.2.H: capturas con nombre, referencias adelantadas, nombres Unicode y escapes decimales', () => {
  for (const p of ['(?<a>x)\\k<a>', '\\k<a>(?<a>x)', '(?<a>\\k<a>)', '(?<\\u0061>x)\\k<a>',
    '(?<\\u{61}>x)', '(?<𐐀>x)', '(?<\\uD801\\uDC00>x)', '(a)\\1', '\\2(a)(b)', '(?<a>x)\\1']) fixture(p, 'u', true);
  for (const p of ['\\k<a>', '(?<a>x)\\k<b>', '(?<a>x)(?<a>y)', '(?<a>x)(?<\\u0061>y)', '(?<>x)',
    '(?<1>x)', '(?<a-b>x)', '(?<😀>x)', '\\2(a)', '[\\1](a)', '[\\k<a>](?<a>x)', '\\01', '\\08']) fixture(p, 'u', false);
  for (const p of ['\\k<a>', '\\8', '\\9', '\\400', '\\01', '\\08', '[\\1](a)', '\\c1', '\\xG', '\\u12']) fixture(p, '', true);
  fixture('[\\k](?<a>x)', '', false);
});

it('I.2.H: rangos, caracteres, escapes Unicode y propiedades exactas', () => {
  for (const p of ['[a-z]', '[^]', '[]', '[a-]', '[-a]', '[\\b-a]', '[\\uD83D\\uDE00-😁]',
    '[😀-😁]', '\\u{1F600}', '\\u{D800}', '\\u{0000000000000041}', '\\cA', '\\x41', '\\u0041',
    '\\p{L}', '\\P{ASCII}', '\\p{Script=Greek}', '\\p{sc=Latn}', '\\p{scx=Hira}', '\\p{gc=cntrl}']) fixture(p, 'u', true);
  for (const p of ['[z-a]', '[😁-😀]', '[\\d-a]', '[a-\\d]', '[a-\\b]', '[\\B]', '\\u{110000}',
    '\\u{}', '\\u123', '\\x1', '\\c1', '\\a', '\\-', '\\p{letter}', '\\p{sc=latin}', '\\p{NoExiste}',
    '\\p{Script=Greek=Latin}', '\\p{sc=}', '\\p{RGI_Emoji}', '\\P{Basic_Emoji}']) fixture(p, 'u', false);
  for (const p of ['[\\d-a]', '[a-\\d]', '[\\B]', '[\\c1]', '[\\c_]', '\\a', '\\-', '\\p{NoExiste}']) fixture(p, '', true);
});

it('I.2.H: conjuntos Unicode v, intersección, resta, clases anidadas y cadenas', () => {
  for (const p of ['[[a-z]--[aeiou]]', '[[a-z]&&[b-c]]', '[a&&[b--c]]', '[a--b--c]', '[a&&b&&c]',
    '[\\q{a|bc}]', '[^\\q{a|b}]', '[\\q{}]', '[\\q{a\\|b}]', '[\\q{\\b|\\u{1F600}}]',
    '[\\p{Basic_Emoji}]', '\\p{RGI_Emoji}', '[^\\p{RGI_Emoji}&&\\p{ASCII}]', '[^\\p{ASCII}--\\p{RGI_Emoji}]',
    '[\\-\\&\\!]', '[a!]','[a^]','[a-zb]']) fixture(p, 'v', true);
  for (const p of ['[a&&&]', '[a&&]', '[&&a]', '[a&&bc]', '[ab&&c]', '[a-z&&b]', '[a&&b-c]',
    '[a--b&&c]', '[[a]-b]', '[a-[b]]', '[\\p{ASCII}-a]', '[\\q{a}-b]', '[a-\\q{b}]',
    '[a-]', '[!!]', '[a^^]', '[a||b]', '[()]', '[^\\q{a|bc}]', '[^\\q{}]', '[\\q{\\d}]',
    '[\\q{\\p{ASCII}}]', '[\\q{\\k<a>}]', '[\\q{[}]', '[^\\p{RGI_Emoji}]',
    '[^\\p{RGI_Emoji}--\\p{ASCII}]', '\\P{RGI_Emoji}']) fixture(p, 'v', false);
});

it('I.2.H: gramática moderna de modificadores y capturas disjuntas, independiente de la versión de Node', () => {
  const valid = ['(?i:a)', '(?-i:a)', '(?i-:a)', '(?ims-:a)', '(?i-ms:a)', '(?<a>x)|(?<a>y)',
    '(?:(?<a>x)|(?<a>y))\\k<a>', '(?<a>x)|(?:b|(?<a>y))', '(?:(?<a>x)|(?<a>y))(?<b>z)'];
  const modifiers = reference('(?i:a)', 'u');
  const duplicateNames = reference('(?<a>x)|(?<a>y)', 'u');
  for (const p of valid) {
    assert.ok(own(p, 'u'), p);
    const ast = parse('const r=/' + p + '/u;');
    assert.equal(ast.body[0].kind, 'VariableDeclaration');
    if (p.startsWith('(?i') || p.startsWith('(?-')) assert.equal(reference(p, 'u'), modifiers, p);
    else assert.equal(reference(p, 'u'), duplicateNames, p);
  }
  for (const p of ['(?-:a)', '(?ii:a)', '(?i-i:a)', '(?i-mms:a)', '(?u:a)', '(?g:a)',
    '(?<a>x)(?<a>y)', '(?<a>(?<a>x))']) fixture(p, 'u', false);
  // MightBothParticipate de ECMA-262: el par puede participar a la vez
  // pese a que una de las capturas esté en alternativa. V8 moderno
  // acepta algunos casos de este tipo; no relajamos la regla.
  for (const p of ['(?<a>x)(?:b|(?<a>y))', '(?:(?<a>x)|b)(?:c|(?<a>y))']) {
    assert.equal(own(p, 'u'), false, p);
    assert.throws(() => parse('const r=/' + p + '/u;'), error => toCompilerDiagnostic(error).code === 'PARSER_ERROR');
    reference(p, 'u');
  }
});

it('I.2.H: 1902 consultas de alias Unicode 17.0, sin depender de RegExp en el parser', () => {
  let count = 0;
  let mismatches = 0;
  // Node 22 inicial puede usar Unicode anterior a 17. Solo se toleran
  // exactamente los alias nuevos para esa versión del motor de referencia.
  assert.ok(process.versions.unicode, "Node debe indicar su versión Unicode");
  const unicodeMajor = Number.parseInt(process.versions.unicode, 10);
  const added16 = new Set('Gara Gukh Krai Onao Sunu Todr Tutg Garay Gurung_Khema Kirat_Rai Ol_Onal Sunuwar Todhri Tulu_Tigalari'.split(' '));
  const added17 = new Set('Berf Sidt Tayo Tols Beria_Erfe Sidetic Tai_Yo Tolong_Siki'.split(' '));
  for (const flags of ['u', 'v']) {
    for (const [prefix, values] of [
      ['', regexpBinaryProperties], ['', regexpGeneralCategories], ['gc=', regexpGeneralCategories],
      ['Script=', regexpScripts], ['scx=', regexpScripts],
    ] as const) {
      for (const value of values) {
        const p = '\\p{' + prefix + value + '}';
        assert.ok(own(p, flags), p);
        if (!reference(p, flags)) {
          // Alias del fichero PropertyValueAliases; V8/ICU 17.0 no
          // admite Hrkt/Katakana_Or_Hiragana como Script/Script_Extensions.
          assert.ok((prefix === 'Script=' || prefix === 'scx=') &&
            (value === 'Hrkt' || value === 'Katakana_Or_Hiragana' ||
             (unicodeMajor < 17 && added17.has(value)) || (unicodeMajor < 16 && added16.has(value))), p);
          mismatches++;
        }
        count++;
      }
    }
  }
  assert.equal(count, 1902);
  assert.ok(mismatches <= 8 + (unicodeMajor < 17 ? 4 * added17.size : 0) + (unicodeMajor < 16 ? 4 * added16.size : 0));
});

function differential(cases: Set<string>): void {
  const failures: string[] = [];
  for (const item of cases) {
    const [pattern, flags] = JSON.parse(item) as [string, string];
    const expected = reference(pattern, flags);
    const actual = own(pattern, flags);
    if (expected !== actual) failures.push('Node=' + expected + ' CraftScript=' + actual + ': ' + item);
  }
  assert.equal(failures.length, 0, failures.slice(0, 15).join('\n'));
}

it('I.2.H: matriz diferencial reproducible de combinaciones de patrones comunes', () => {
  const cases = new Set<string>();
  const add = (pattern: string, flags: string) => cases.add(JSON.stringify([pattern,flags]));
  const base = [
    "a", ".", "^", "$", "\\b", "\\B", "\\d", "\\D", "\\s", "\\w", "\\k", "\\k<a>", "\\k<", "\\p{ASCII}",
    "\\P{ASCII}", "\\p{Script=Greek}", "\\p{sc=Latn}", "\\p{Basic_Emoji}", "\\P{RGI_Emoji}", "\\p{Foo}",
    "\\q{a}", "\\0", "\\00", "\\08", "\\1", "\\11", "\\400", "\\8", "\\9", "\\cA", "\\c1", "\\c_", "\\c",
    "\\x00", "\\x1", "\\x", "\\xGG", "\\u1234", "\\u123", "\\u{1F600}", "\\u{110000}", "\\u{}",
    "\\u{00000000000041}", "\\uD83D\\uDE00", "\\u{D800}", "\\a", "\\-", "\\!", "\\&", "\\%", "\\:", "\\@",
    "\\_", "\\[", "\\]", "\\{", "\\}", "\\\\", "\\/", "\\*", "\\+", "\\?", "\\|", "\\(", "\\)", "\\$",
    "\\^", "\\.", "]", "{", "}", "{1", "{1,}", "{1,2}", "{2,1}", "{01,000}", "{,1}", "{1,2,3}", "(", ")",
    "\\", "\\u{", "\\c*", "😀", "[a]", "[]", "[^]", "[a-z]", "[z-a]", "[\\d-a]", "[a-\\d]", "[\\b-a]",
    "[a-\\b]", "[a-]", "[-a]", "[--]", "[a--b]", "[a&&b]", "[a&&&]", "[a&&&b]", "[a&&]", "[&&a]",
    "[a--b--c]", "[a--b&&c]", "[a-z&&b]", "[a&&b-c]", "[[a-z]&&[b-c]]", "[ab&&c]", "[a&&bc]", "[a b]",
    "[a^]", "[a^^]", "[a!]", "[!!]", "[a||b]", "[\\q{a|b}]", "[\\q{a|bc}]", "[^\\q{a|bc}]", "[^\\q{a|b}]",
    "[\\q{}]", "[^\\q{}]", "[\\q{\\d}]", "[\\q{\\p{ASCII}}]", "[\\q{\\0}]", "[\\q{\\b}]", "[\\q{\\-}]",
    "[\\q{\\k<a>}]", "[\\q{\\cA}]", "[\\q{\\u{1F600}}]", "[\\q{a\\|b}]", "[\\q{[}]", "[^\\p{RGI_Emoji}]",
    "[^\\p{RGI_Emoji}&&\\p{ASCII}]", "[^\\p{RGI_Emoji}--\\p{ASCII}]", "[^\\p{ASCII}--\\p{RGI_Emoji}]",
    "[\\p{ASCII}-a]", "[[a]-b]", "[a-[b]]", "[\\q{a}-b]", "[a-\\q{b}]", "[a&&[b]--c]", "[a&&[b--c]]",
    "[\\p{ASCII}]", "[\\B]", "[\\k<a>]", "(?i:a)", "(?-i:a)", "(?i-:a)", "(?i-m:a)", "(?i-i:a)",
    "(?ims-:a)", "(?ims:a)", "(?iim:a)", "(?u:a)", "(?-:a)", "(?i-mms:a)", "(?<a>x)", "(?<a>x)(?<a>y)",
    "(?<a>x)|(?<a>y)", "(?<a>x)(?:b|(?<a>y))", "(?:(?<a>x)|b)(?:c|(?<a>y))", "(?:(?<a>x)|(?<a>y))\\k<a>",
    "(?<a>x)\\k<a>", "\\k<a>(?<a>x)", "(?<a>x)\\k<b>", "(?<\\u0061>x)", "(?<\\u{61}>x)",
    "(?<\\uD801\\uDC00>x)", "(?<1>x)", "(?<>x)", "(?<a-b>x)", "(?<😀>x)", "(?<𐐀>x)", "(?<a>\\1)",
    "(?<a>\\k<a>)", "(?<a>[\\k])", "[\\k](?<a>x)", "(a)\\1", "\\1(a)", "\\2(a)", "(a)(b)\\2", "(a)\\10",
    "(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)\\10", "[\\1](a)", "(?:a)", "(?=a)", "(?!a)", "(?<=a)", "(?<!a)",
    "(?=a)*", "(?<=a)*", "(?=a){2}", "(?<!a)?", "(?:)", "()", "(|a)", "a|", "|a", "(a|)", "(?", "(?x)",
    "[", "[a", "[a\\", "[\\c]", "[\\c1]", "[\\c_]", "[\\c-z]", "[\\c-a]", "[a-\\c]",
    "[\\uD83D\\uDE00-😀]", "[😀-😁]", "[😁-😀]", "[\\u{1F600}-\\u{1F601}]",
  ];
  const common = base.filter(p => !p.startsWith('(?i') && !p.startsWith('(?-') &&
    p.split('(?<a>').length < 3);
  for (const flags of ['', 'u', 'v']) {
    for (const p of common) {
      add(p, flags);
      for (const q of ['*','+','?','{2}','{2,1}','{2,}','{1,2}?','??','**','{','{1','}']) add(p + q, flags);
    }
    for (const a of common.slice(0,75)) for (const b of common.slice(0,75)) {
      add('[' + a + '-' + b + ']', flags);
      add(a + b, flags);
    }
  }
  assert.equal(cases.size, 40533);
  differential(cases);
});

it('I.2.H: 61259 combinaciones pseudoaleatorias deterministas de sintaxis de patrones', () => {
  const tokens = ['a','b','-','&','[',']','(',')','^','$','?','*','+','|','{','}',',','0','1','9','=',':',
    '\\','\\u','\\u{','\\u0041','\\x','\\x01','\\c','\\d','\\b','\\B','\\k','\\p{ASCII}','\\q{',
    '\\0','\\1','\\2','\\8','😀','\\uD800','\\uDC00','\\!','\\-','\\[','\\]'];
  let seed = 12345678;
  const rand = (max: number) => {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    return seed % max;
  };
  const cases = new Set<string>();
  for (let i=0; i<75000; i++) {
    let pattern = '';
    const size = 1 + rand(10);
    for (let j=0; j<size; j++) pattern += tokens[rand(tokens.length)];
    const flags = ['', 'u', 'v'][rand(3)];
    cases.add(JSON.stringify([pattern, flags]));
  }
  assert.equal(cases.size, 61259);
  differential(cases);
});

it('I.2.H: conserva frontera léxica, división y coordenadas UTF-16 de errores', () => {
  const scanner = createContextualScanner('/(?/', path);
  assert.deepEqual(scanner.next('regexp').regexp, { pattern: '(?', flags: '' });
  assert.throws(() => parse('const r=/(?/;'), error => toCompilerDiagnostic(error).code === 'PARSER_ERROR');
  const ast = parse('const a=/x/u; const b=8/2; const c=' + String.fromCharCode(96) +
    '$' + '{/a/.test(x)}' + String.fromCharCode(96) + ';');
  assert.equal(ast.body.length, 3);
  const [a,b] = ast.body;
  assert.ok(a.kind === 'VariableDeclaration' && a.declarations[0].init?.kind === 'Literal');
  assert.ok(b.kind === 'VariableDeclaration' && b.declarations[0].init?.kind === 'BinaryExpression');
  // La columna de { es posterior al code point astral de dos unidades.
  assert.throws(() => parse('const ok=1;\r\n  const r=/😀{4,2}/u;'), error => {
    const d = toCompilerDiagnostic(error);
    assert.equal(d.code, 'PARSER_ERROR');
    assert.equal(d.filePath, path);
    assert.equal(d.line, 2);
    assert.equal(d.column, 14);
    return true;
  });
  assert.throws(() => parse('const r=/a/uv;'), error => toCompilerDiagnostic(error).code === 'LEXER_ERROR');
});

it('I.2.H: límite controlado de anidamiento, ejemplo CSC y ausencia de ejecución', () => {
  const deep = '('.repeat(513) + 'x' + ')'.repeat(513);
  assert.throws(() => parse('const r=/' + deep + '/u;'), error => {
    const d = toCompilerDiagnostic(error);
    return d.code === 'PARSER_ERROR' && d.message.includes('512');
  });
  const deepClass = '['.repeat(513) + 'x' + ']'.repeat(513);
  assert.throws(() => parse('const r=/' + deepClass + '/v;'), error => toCompilerDiagnostic(error).code === 'PARSER_ERROR');
  const marker = '__craftscript_regexp_no_execute__';
  assert.equal(Object.hasOwn(globalThis, marker), false);
  parse('const r=/^(a+)+$/; globalThis.' + marker + '=true; throw Error("No ejecutar");');
  assert.equal(Object.hasOwn(globalThis, marker), false);
  const source = readFileSync(new URL('../examples/parser-regexp/main.csc', import.meta.url), 'utf8');
  assert.doesNotThrow(() => createCompiler({ profile: 'native' }).compileSource(source, resolve('examples/parser-regexp/main.csc')));
  assert.throws(() => createCompiler({ profile: 'compatible' }), { name: 'CompilerProfileError' });
});
