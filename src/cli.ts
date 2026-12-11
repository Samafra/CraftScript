import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Lexer } from './lexer/lexer.js';
import { Parser } from './parser/parser.js';

const filePath = process.argv[2];

if (!filePath) {
  console.error('Uso: npm run dev <archivo.csc>');
  process.exit(1);
}

try {
  const fullPath = resolve(filePath);
  const source = readFileSync(fullPath, 'utf-8');

  const lexer = new Lexer(source);
  const tokens = lexer.tokenize();

  const parser = new Parser(tokens);
  const ast = parser.parse();

  console.log(`=== AST generado para ${filePath} ===`);
  console.log(JSON.stringify(ast, null, 2));
} catch (error) {
  if (error instanceof Error) {
    console.error(error.message);
  } else {
    console.error(error);
  }
  process.exit(1);
}