import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatCraftScript } from '../src/formatter/formatter.js';

describe('Formateador Oficial (craftc fmt)', () => {
  it('estandariza indentación, operadores, comentarios y preserva sintaxis', () => {
    const feo = [
      '// comentario inicial',
      'fn sumar(a:number,b:number):number{',
      'const total=a+b;/* inline */',
      'if(total>10){',
      'print(`Alto: ${total}`);',
      '}else{',
      'print("Bajo");',
      '}',
      'return total;',
      '}',
    ].join('\n');

    const formateado = formatCraftScript(feo);

    assert.ok(formateado.includes('  const total = a + b;'));
    assert.ok(formateado.includes('  if (total > 10) {'));
    assert.ok(formateado.includes('    print(`Alto: ${total}`);'));
    assert.ok(formateado.includes('  } else {'));
  });
});
