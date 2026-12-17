import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { Script } from 'node:vm';
import {
  createCompiler, formatCraftScript, parseEcmaSource, toCompilerDiagnostic,
  type EcmaExpression, type EcmaProgram, type EcmaArrayPattern, type EcmaObjectPattern,
} from '../src/index.js';

const path = resolve('virtual', 'parser.ts');
const parse = (source: string) => parseEcmaSource(source, path);
function expr(source: string): EcmaExpression {
  const [statement, ...rest] = parse(source).body;
  assert.equal(rest.length, 0, source);
  assert.ok(statement?.kind === 'ExpressionStatement', source);
  return statement.expression;
}
function initializer(source: string): EcmaExpression {
  const p = parse('const result = ' + source + ';');
  const first = p.body[0];
  assert.ok(first.kind === 'VariableDeclaration');
  assert.ok(first.declarations[0].init);
  return first.declarations[0].init;
}
function shape(node: EcmaExpression | EcmaArrayPattern | EcmaObjectPattern): unknown {
  switch (node.kind) {
    case 'Literal': return node.value;
    case 'Identifier': return node.name;
    case 'ParenthesizedExpression': return ['()', shape(node.expression)];
    case 'BinaryExpression': case 'LogicalExpression': case 'AssignmentExpression':
      return [node.operator, shape(node.left), shape(node.right)];
    case 'UnaryExpression': return [node.operator, shape(node.argument)];
    case 'UpdateExpression': return [node.prefix ? 'prefix' : 'postfix', node.operator, shape(node.argument)];
    case 'ConditionalExpression': return ['?:', shape(node.test), shape(node.consequent), shape(node.alternate)];
    case 'SequenceExpression': return [',', ...node.expressions.map(shape)];
    default: return node.kind;
  }
}

function strictSyntax(source: string): void {
  // Oráculo exclusivamente para fixtures originales y fijos de prueba.
  // El parser propio no consulta V8 ni ejecuta código de entrada.
  new Script('"use strict";\n' + source);
}

it('I.2.C: precedencia y asociatividad ECMAScript sin convertir igualdad o lógica al perfil nativo', () => {
  const cases: [string, unknown][] = [
    ['2 ** 3 ** 2', ['**', 2, ['**', 3, 2]]],
    ['2 ** -3', ['**', 2, ['-', 3]]],
    ['(-2) ** 2', ['**', ['()', ['-', 2]], 2]],
    ['2 + 3 * 4 ** 2', ['+', 2, ['*', 3, ['**', 4, 2]]]],
    ['a + b << c & d ^ e | f', ['|', ['^', ['&', ['<<', ['+', 'a', 'b'], 'c'], 'd'], 'e'], 'f']],
    ['a == b === c', ['===', ['==', 'a', 'b'], 'c']],
    ['a || b && c', ['||', 'a', ['&&', 'b', 'c']]],
    ['0 || 5', ['||', 0, 5]],
    ['a ?? b ?? c', ['??', ['??', 'a', 'b'], 'c']],
    ['a ?? (b || c)', ['??', 'a', ['()', ['||', 'b', 'c']]]],
    ['(a && b) ?? c', ['??', ['()', ['&&', 'a', 'b']], 'c']],
    ['a ? b : c ? d : e', ['?:', 'a', 'b', ['?:', 'c', 'd', 'e']]],
    ['a = b += c', ['=', 'a', ['+=', 'b', 'c']]],
    ['a &&= b ?? c', ['&&=', 'a', ['??', 'b', 'c']]],
    ['a = 1, b = 2', [',', ['=', 'a', 1], ['=', 'b', 2]]],
    ['++x + y--', ['+', ['prefix', '++', 'x'], ['postfix', '--', 'y']]],
    ['typeof x === "number"', ['===', ['typeof', 'x'], 'number']],
    ['"in" in x instanceof Y', ['instanceof', ['in', 'in', 'x'], 'Y']],
  ];
  for (const [source, expected] of cases) {
    strictSyntax(source);
    assert.deepEqual(shape(expr(source)), expected, source);
  }
  assert.equal(expr('1 == "1"').kind, 'BinaryExpression');
  assert.equal(expr('1 || 2').kind, 'LogicalExpression');
  assert.equal(expr('undefined').kind, 'Identifier');
});

it('I.2.C: declaraciones variables múltiples, exportaciones y funciones conservan el AST del módulo', () => {
  const source = 'export const n = 2, text = "a";\nlet value; var legacy = n; export function doble(x){return x*2;}';
  const ref = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: source, encoding: 'utf8' });
  assert.equal(ref.status, 0, ref.stderr);
  const program: EcmaProgram = parse(source);
  assert.equal(program.kind, 'Program');
  assert.equal(program.sourceType, 'module');
  assert.deepEqual(program.body.map(n => n.kind),
    ['ExportNamedDeclaration', 'VariableDeclaration', 'VariableDeclaration', 'ExportNamedDeclaration']);
  const first = program.body[0];
  assert.ok(first.kind === 'ExportNamedDeclaration' && first.declaration?.kind === 'VariableDeclaration');
  assert.equal(first.declaration.declarationKind, 'const');
  assert.deepEqual(first.declaration.declarations.map(d => d.id.kind === 'Identifier' ? d.id.name : d.id.kind), ['n', 'text']);
  assert.deepEqual(first.declaration.declarations.map(d => d.init && shape(d.init)), [2, 'a']);
  const second = program.body[1];
  assert.ok(second.kind === 'VariableDeclaration');
  assert.equal(second.declarationKind, 'let');
  assert.equal(second.declarations[0].init, null);
  const fourth = program.body[3];
  assert.ok(fourth.kind === 'ExportNamedDeclaration' && fourth.declaration?.kind === 'FunctionDeclaration');
  assert.equal(fourth.declaration.id.name, 'doble');
  const ret = fourth.declaration.body.body[0];
  assert.ok(ret.kind === 'ReturnStatement' && ret.argument);
  assert.deepEqual(shape(ret.argument), ['*', 'x', 2]);
  assert.equal(parse('').body.length, 0);
});

it('I.2.C: funciones simples, flechas y agrupaciones no se confunden durante la especulación', () => {
  const cases = ['(n)=>n*2', 'n=>n*2', '(x,y,)=>x+y', '()=>({x:1})',
    '()=>{return 2;}', 'function named(a,b){return a+b;}', 'function(){return;}'];
  for (const source of cases) {
    strictSyntax('const f=' + source + ';');
    const node = initializer(source);
    assert.ok(node.kind === 'ArrowFunctionExpression' || node.kind === 'FunctionExpression');
  }
  const arrow = initializer('(x,y)=>x+y');
  assert.ok(arrow.kind === 'ArrowFunctionExpression' && arrow.body.kind === 'BinaryExpression');
  assert.deepEqual(arrow.params.map(p => p.kind === 'Identifier' ? p.name : p.kind), ['x', 'y']);
  assert.deepEqual(shape(arrow.body), ['+', 'x', 'y']);
  assert.deepEqual(shape(expr('(a,b)+c')), ['+', ['()', [',', 'a', 'b']], 'c']);
  assert.deepEqual(shape(expr('(a=2)')), ['()', ['=', 'a', 2]]);
  const outer = initializer('x=>y=>x+y');
  assert.ok(outer.kind === 'ArrowFunctionExpression' && outer.body.kind === 'ArrowFunctionExpression');
  const fn = initializer('function f(a){return a;}');
  assert.ok(fn.kind === 'FunctionExpression' && fn.id?.name === 'f');
});

it('I.2.C: arrays, huecos, claves calculadas, abreviaturas y spread son nodos distintos', () => {
  const raw = '[,1,null,...items,,]';
  strictSyntax(raw);
  const arr = expr(raw);
  assert.ok(arr.kind === 'ArrayExpression');
  assert.equal(arr.elements.length, 5);
  assert.equal(arr.elements[0], null);
  assert.deepEqual([arr.elements[2]?.kind, arr.elements[3]?.kind, arr.elements[4]],
    ['Literal', 'SpreadElement', null]);
  const source = '{x, ["k"]:2, ...other, if:true, 1n:"big", __proto__:null}';
  strictSyntax('const x=' + source + ';');
  const obj = initializer(source);
  assert.ok(obj.kind === 'ObjectExpression');
  const [x, computed, spread, reserved, number, proto] = obj.properties;
  assert.ok(x.kind === 'Property' && x.shorthand && x.key.kind === 'Identifier');
  assert.ok(computed.kind === 'Property' && computed.computed);
  assert.equal(spread.kind, 'SpreadElement');
  assert.ok(reserved.kind === 'Property' && reserved.key.kind === 'Identifier' && reserved.key.name === 'if');
  assert.ok(number.kind === 'Property' && number.key.kind === 'Literal' && number.key.literalKind === 'bigint');
  assert.ok(proto.kind === 'Property' && proto.key.kind === 'Identifier');
  const call = expr('fn(1,...items,)');
  assert.ok(call.kind === 'CallExpression' && call.arguments[1].kind === 'SpreadElement');
});

it('I.2.C: miembros, llamadas, cadenas opcionales y paréntesis preservan límites de evaluación', () => {
  const source = 'a?.b[c]?.(d).e';
  strictSyntax(source);
  const chain = expr(source);
  assert.ok(chain.kind === 'ChainExpression' && chain.expression.kind === 'MemberExpression');
  const outer = chain.expression;
  assert.equal(outer.optional, false);
  assert.ok(outer.object.kind === 'CallExpression' && outer.object.optional);
  assert.ok(outer.object.callee.kind === 'MemberExpression' && outer.object.callee.computed);
  const initial = outer.object.callee.object;
  assert.ok(initial.kind === 'MemberExpression' && initial.optional);
  const separate = expr('(a?.b).c');
  assert.ok(separate.kind === 'MemberExpression' && separate.object.kind === 'ParenthesizedExpression');
  assert.equal(separate.object.expression.kind, 'ChainExpression');
  assert.equal(expr('(a?.b).c = 1').kind, 'AssignmentExpression');
  assert.equal(expr('a?.[x]').kind, 'ChainExpression');
  assert.equal(expr('delete a?.b').kind, 'UnaryExpression');
  const property = expr(String.raw`a.\u0069f`);
  assert.ok(property.kind === 'MemberExpression' && property.property.kind === 'Identifier');
  assert.equal(property.property.name, 'if');
  assert.equal(property.property.raw, String.raw`\u0069f`);
});

it('I.2.C: el parser escoge regexp o división y cierra plantillas anidadas por contexto', () => {
  const source = 'if(x) /a[b/]c/gi.test("a/b"); x / 2; const texto = `a${{x:`b${y}c`}.x}${/}/.test("}") }e`;';
  strictSyntax(source);
  const [first, second, third] = parse(source).body;
  assert.ok(first.kind === 'IfStatement' && first.consequent.kind === 'ExpressionStatement');
  const call = first.consequent.expression;
  assert.ok(call.kind === 'CallExpression' && call.callee.kind === 'MemberExpression' && call.callee.object.kind === 'Literal');
  assert.equal(call.callee.object.literalKind, 'regexp');
  assert.deepEqual(call.callee.object.value, { pattern: 'a[b/]c', flags: 'gi' });
  assert.ok(second.kind === 'ExpressionStatement');
  assert.deepEqual(shape(second.expression), ['/', 'x', 2]);
  assert.ok(third.kind === 'VariableDeclaration');
  const template = third.declarations[0].init;
  assert.ok(template?.kind === 'TemplateLiteral');
  assert.deepEqual(template.quasis.map(q => q.cooked), ['a', '', 'e']);
  assert.equal(template.expressions.length, 2);
  assert.ok(template.expressions[0].kind === 'MemberExpression' && template.expressions[0].object.kind === 'ObjectExpression');
  const tagged = expr('tag`bad' + String.raw`\8` + '`');
  assert.ok(tagged.kind === 'TaggedTemplateExpression');
  assert.equal(tagged.quasi.quasis[0].cooked, null);
  assert.equal(tagged.quasi.quasis[0].raw, String.raw`bad\8`);
});

it('I.2.C: ASI, restricciones de salto, control de flujo y continuidad de expresiones', () => {
  const source = 'let x=1\r\nlet y=2\nx\n++y\nif(x) /x/.test("x")\nwhile(x){x--;break}\nfunction f(){ return /*\n*/ /a/.test("a") }';
  strictSyntax(source);
  const body = parse(source).body;
  assert.deepEqual(body.map(n => n.kind), ['VariableDeclaration', 'VariableDeclaration',
    'ExpressionStatement', 'ExpressionStatement', 'IfStatement', 'WhileStatement', 'FunctionDeclaration']);
  const fn = body[6];
  assert.ok(fn.kind === 'FunctionDeclaration');
  assert.ok(fn.body.body[0].kind === 'ReturnStatement' && fn.body.body[0].argument === null);
  assert.equal(fn.body.body[1].kind, 'ExpressionStatement');
  assert.equal(expr('a\n(b)').kind, 'CallExpression');
  assert.equal(expr('a\n[b]').kind, 'MemberExpression');
  assert.equal(expr('a\n+ b').kind, 'BinaryExpression');
  assert.equal(expr('tag\n`texto`').kind, 'TaggedTemplateExpression');
  const result = parse('while(x) {continue;break;} if(a) if(b) x; else y;');
  const conditional = result.body[1];
  assert.ok(conditional.kind === 'IfStatement' && conditional.alternate === null &&
    conditional.consequent.kind === 'IfStatement' && conditional.consequent.alternate);
});

it('I.2.C: rangos UTF-16 y texto original de todos los nodos se conservan, incluso con ASI', () => {
  const source = '/* nota */\r\nconst 𐐀x = 0x2a\r\nlet y = "😀";\n/* fin */';
  const program = parse(source);
  assert.deepEqual([program.start, program.end, program.line, program.column, program.endLine],
    [0, source.length, 1, 1, 4]);
  const first = program.body[0];
  assert.ok(first.kind === 'VariableDeclaration');
  assert.equal(source.slice(first.start, first.end), 'const 𐐀x = 0x2a');
  const id = first.declarations[0].id;
  assert.deepEqual([id.line, id.column, id.endLine, id.endColumn, id.end - id.start], [2, 7, 2, 10, 3]);
  const literal = first.declarations[0].init;
  assert.ok(literal?.kind === 'Literal');
  assert.equal(literal.value, 42);
  assert.equal(literal.raw, '0x2a');
  const visit = (value: unknown, parent?: { start: number; end: number }) => {
    if (Array.isArray(value)) { value.forEach(v => visit(v, parent)); return; }
    if (!value || typeof value !== 'object') return;
    if ('kind' in value && 'start' in value && 'end' in value) {
      const node = value as { start: number; end: number; raw?: string; kind: string };
      assert.ok(node.end >= node.start && node.end <= source.length);
      if (parent) assert.ok(node.start >= parent.start && node.end <= parent.end, node.kind);
      if (node.kind === 'Literal' || node.kind === 'Identifier') {
        assert.equal(source.slice(node.start, node.end), node.raw);
      }
      parent = node;
    }
    Object.values(value).forEach(v => visit(v, parent));
  };
  visit(program);
});

it('I.2.C: rechaza errores de sintaxis del subconjunto con diagnóstico localizado (referencia V8)', () => {
  const invalid = [
    '-2**2', 'a??b||c', 'a&&b??c', 'a??b&&c', 'a?.b=1', '(a?.b)++', '++(a+b)',
    'delete (x)', 'eval++', 'arguments=2', 'const x;', 'const x=1 const y=2',
    'if(x) const n=1;', 'if(x) function f(){}', 'function f(a,a){}', 'function eval(){}',
    'throw\n1', 'while(x){function f(){break;}}', 'break;', 'continue;', 'return 1;',
    'const fn=(a,a)=>a;', 'const fn=(x)\n=>x;', 'x?.`a`',
    String.raw`let \u0069f=1;`, String.raw`let x=\u0074rue;`,
    'const a={__proto__:1,"__proto__":2};', 'const x=;', 'const x=(1,);',
    'if(x){', 'const x=`a${1`;','const x=`bad\\8`;','const x=/a/gg;',
  ];
  for (const source of invalid) {
    assert.throws(() => strictSyntax(source), SyntaxError, source);
    assert.throws(() => parse(source), error => {
      const d = toCompilerDiagnostic(error);
      return (d.code === 'PARSER_ERROR' || d.code === 'LEXER_ERROR') && d.filePath === path
        && (d.line ?? 0) > 0 && (d.column ?? 0) > 0;
    }, source);
  }
  assert.throws(() => parse('let ok=1;\r\n  const x;'), error => {
    const d = toCompilerDiagnostic(error);
    return d.code === 'PARSER_ERROR' && d.line === 2 && d.column === 9;
  });
});

it('I.2.C: delimitación explícita de capacidades pendientes y no ejecución del texto fuente', () => {
  for (const source of [
    'let x: number=1;', 'interface Box { value: number; }',
    'const x = <div />;', 'const f = <T>(x: T) => x;',
  ]) {
    assert.throws(() => parse(source), error => toCompilerDiagnostic(error).code === 'PARSER_ERROR', source);
  }
  assert.throws(() => createCompiler({ profile: 'compatible' }), error => toCompilerDiagnostic(error).code === 'PROFILE_NOT_IMPLEMENTED');
  // Desde I.2.H la frontera léxica no basta: el parser rechaza el grupo.
  assert.throws(() => expr('/(?/'), error => toCompilerDiagnostic(error).code === 'PARSER_ERROR');
  const regex = expr('/(?:a)/');
  assert.ok(regex.kind === 'Literal' && regex.literalKind === 'regexp');
  const marker = '__craftscript_parser_no_execute__';
  assert.equal(Object.hasOwn(globalThis, marker), false);
  parse(`globalThis.${marker} = true; throw "no ejecutar";`);
  assert.equal(Object.hasOwn(globalThis, marker), false);
});

it('I.2.C: ejemplo CSC nativo tipable y formateable consume el AST sin el compilador compatible', () => {
  const file = resolve('examples/parser-ecmascript/main.csc');
  const source = readFileSync(file, 'utf8');
  const formatted = formatCraftScript(source);
  assert.equal(formatCraftScript(formatted), formatted);
  for (const text of [source, formatted]) {
    const mod = createCompiler().compileSource(text, file);
    assert.match(mod.jsCode, /from "craftscript"/);
    assert.match(mod.jsCode, /parseEcmaSource\(/);
  }
});
