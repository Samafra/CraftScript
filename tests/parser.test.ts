import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Lexer } from '../src/lexer/lexer.js';
import { Parser } from '../src/parser/parser.js';
import { CraftError } from '../src/utils/errors.js';

function parse(code: string) {
  const tokens = new Lexer(code).tokenize();
  return new Parser(tokens).parse();
}

describe('Parser', () => {
  it('respeta la precedencia de operadores y paréntesis', () => {
    const ast = parse('2 + 3 * 4;');
    const stmt = ast.body[0];
    assert.equal(stmt.kind, 'ExprStmt');
    if (stmt.kind === 'ExprStmt') {
      assert.equal(stmt.expression.kind, 'Binary');
      if (stmt.expression.kind === 'Binary') {
        assert.equal(stmt.expression.operator, '+');
        assert.equal(stmt.expression.right.kind, 'Binary');
      }
    }
  });

  it('parsea structs, bucles for / for-in e importaciones con alias', () => {
    const ast = parse(`
      import { sumar as add } from "./mate.csc";
      export struct Punto { x: number; y: number; }
      for (let i = 0; i < 3; i = i + 1) { print(i); }
      for (const p in [Punto { x: 1, y: 2 }]) { print(p.x); }
    `);

    assert.equal(ast.body[0].kind, 'Import');
    assert.equal(ast.body[1].kind, 'Export');
    assert.equal(ast.body[2].kind, 'For');
    assert.equal(ast.body[3].kind, 'ForIn');
  });

  it('rechaza import/export fuera del nivel superior o falta de punto y coma', () => {
    assert.throws(
      () => parse('fn test(): void { import { a } from "./a.csc"; }'),
      (err: unknown) => err instanceof CraftError && err.phase === 'Parser'
    );
    assert.throws(
      () => parse('let x = 10'),
      (err: unknown) => err instanceof CraftError && err.phase === 'Parser'
    );
  });
});
