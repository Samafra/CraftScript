import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TypeChecker } from './checker/checker.js';
import { Lexer } from './lexer/lexer.js';
import { Parser } from './parser/parser.js';

const args = process.argv.slice(2);
const filePath = args.find((a) => !a.startsWith('--'));
const showAst = args.includes('--ast');

if (!filePath) {
  console.error('Uso: npm run dev <archivo.csc> [--ast]');
  process.exit(1);
}

try {
  const fullPath = resolve(filePath);
  const source = readFileSync(fullPath, 'utf-8');

  const lexer = new Lexer(source);
  const tokens = lexer.tokenize();

  const parser = new Parser(tokens);
  const ast = parser.parse();

  const checker = new TypeChecker();
  checker.check(ast);

  console.log(`✓ '${filePath}' validado correctamente (Lexer + Parser + TypeChecker).`);

  if (showAst) {
    console.log(JSON.stringify(ast, null, 2));
  }
} catch (error) {
  if (error instanceof Error) {
    console.error(error.message);
  } else {
    console.error(error);
  }
  process.exit(1);
}