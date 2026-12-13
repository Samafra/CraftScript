import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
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

describe('Auditoría A: edición segura', () => {
  it('conserva literalmente cadenas, escapes, comentarios y plantillas multilínea/anidadas', () => {
    const literals = [
      String.raw`"a+b, x: y \"q\" // /*"`,
      "'a=b  '",
      '`a+b\n    espacio     \n${`nested: ${1+2}`}`',
      '/* a+b {\n   \t x=y }  \n*/',
      '// x+y {   ',
    ];
    const source = [
      'fn demo():void{',
      'let a=' + literals[0] + ';',
      'let b=' + literals[1] + ';',
      'let c=' + literals[2] + ';',
      literals[3] + 'print(a); ' + literals[4],
      'print(b);print(c);',
      '}',
      'demo();',
    ].join('\n');
    const formatted = formatCraftScript(source);
    for (const raw of literals) assert.ok(formatted.includes(raw), raw);
    assert.equal(formatCraftScript(formatted), formatted);
    assert.ok(formatted.includes('  print(b); print(c);'));
  });

  it('distingue genéricos, comparaciones, operadores unarios y tokens contiguos', () => {
    const source = [
      'fn id<T>(v:T):T{return v;}',
      'let a=1;let b=2;',
      'if(a<b){a+=1;}',
      'let n=a- -b;',
      'let v=id<number>(n);',
      'print(v);',
    ].join('\n');
    const formatted = formatCraftScript(source);
    assert.ok(formatted.includes('id<T>'));
    assert.ok(formatted.includes('a < b'));
    assert.ok(formatted.includes('a += 1'));
    assert.ok(formatted.includes('a - -b'));
    assert.ok(formatted.includes('id<number>(n)'));
    assert.equal(formatCraftScript(formatted), formatted);
  });

  it('respeta CRLF, espacios internos, comentarios al final e idempotencia de todos los ejemplos', () => {
    const source = '\r\nif(true){\nprint(" a+b "); // x+y  \r\n}\n';
    const formatted = formatCraftScript(source);
    assert.ok(formatted.includes('  print(" a+b "); // x+y  \r\n'));
    assert.equal(formatCraftScript(formatted), formatted);
    for (const name of readdirSync('examples').filter(name => name.endsWith('.csc'))) {
      const raw = readFileSync(join('examples', name), 'utf8');
      // Los ejemplos de errores también se formatean si su sintaxis es válida.
      const output = formatCraftScript(raw);
      assert.equal(formatCraftScript(output), output, name);
    }
    assert.throws(() => formatCraftScript('let = ;'), /Sintaxis inválida/);
  });

  it('fmt --check no escribe, fmt acepta tipos incorrectos y rechaza sintaxis inválida', () => {
    const dir = mkdtempSync(join(tmpdir(), 'craft-fmt-'));
    const path = join(dir, 'test.csc');
    const cli = (...args: string[]) => spawnSync(process.execPath,
      ['--import', 'tsx', resolve('src/cli.ts'), ...args], { encoding: 'utf8' });
    try {
      const source = 'let value:number="a+b";';
      writeFileSync(path, source);
      const dirty = cli('fmt', path, '--check');
      assert.equal(dirty.status, 1, dirty.stderr);
      assert.match(dirty.stderr, /necesita formateo/);
      assert.equal(readFileSync(path, 'utf8'), source);
      assert.equal(cli('fmt', path).status, 0);
      assert.equal(readFileSync(path, 'utf8'), 'let value: number = "a+b";\n');
      assert.equal(cli('fmt', path, '--check').status, 0);
      assert.equal(cli('check', path).status, 1);
      writeFileSync(path, 'import { x } from "./missing.csc";');
      assert.equal(cli('fmt', path).status, 0);
      assert.equal(cli('fmt', path, '--check').status, 0);
      const invalid = 'let = ;';
      writeFileSync(path, invalid);
      assert.equal(cli('fmt', path).status, 1);
      assert.equal(cli('fmt', path, '--check').status, 1);
      assert.equal(readFileSync(path, 'utf8'), invalid);
      assert.equal(cli('check', path, '--check').status, 1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('ejecuta exactamente el mismo programa antes y después de formatear', () => {
    const dir = mkdtempSync(join(tmpdir(), 'craft-fmt-run-'));
    const path = join(dir, 'test.csc');
    const source = 'let x=2;print("a+b");print(`x=${x+1}\n  b+c`); // a=b';
    const run = (raw: string) => {
      writeFileSync(path, raw);
      return spawnSync(process.execPath, ['--import', 'tsx', resolve('src/cli.ts'), 'run', path], { encoding: 'utf8' });
    };
    try {
      const original = run(source);
      const formatted = run(formatCraftScript(source));
      assert.equal(original.status, 0, original.stderr);
      assert.equal(formatted.status, 0, formatted.stderr);
      assert.equal(formatted.stdout, original.stdout);
      assert.equal(original.stdout, 'a+b\nx=3\n  b+c\n');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
