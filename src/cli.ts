#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { TypeChecker } from './checker/checker.js';
import { Emitter } from './codegen/emitter.js';
import { Lexer } from './lexer/lexer.js';
import { Program } from './parser/ast.js';
import { Parser } from './parser/parser.js';
import { CraftError } from './utils/errors.js';

const VERSION = '0.1.0';

function printHelp(): void {
  console.log(`
CraftScript Compiler (craftc) v${VERSION}

Uso:
  craftc run <archivo.csc> [--ast]              Compila en memoria y ejecuta el programa
  craftc build <archivo.csc> [-o <salida.js>]   Transpila el archivo .csc a JavaScript
  craftc check <archivo.csc>                    Valida sintaxis y tipos sin generar archivos

Opciones:
  -o, --out <ruta>   Ruta de salida para 'build' (por defecto: dist/<nombre>.js)
  --ast              Muestra el AST generado en consola
  -h, --help         Muestra esta ayuda
  -v, --version      Muestra la versión
`);
}

function compileSource(source: string): { ast: Program; jsCode: string } {
  const lexer = new Lexer(source);
  const tokens = lexer.tokenize();

  const parser = new Parser(tokens);
  const ast = parser.parse();

  const checker = new TypeChecker();
  checker.check(ast);

  const emitter = new Emitter();
  const jsCode = emitter.emit(ast);

  return { ast, jsCode };
}

function readSourceFile(filePath: string): string {
  const fullPath = resolve(filePath);
  if (!existsSync(fullPath)) {
    throw new Error(`No se encontró el archivo: '${filePath}'`);
  }
  return readFileSync(fullPath, 'utf-8');
}

function main(): void {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printHelp();
    process.exit(0);
  }

  if (args.includes('--version') || args.includes('-v')) {
    console.log(`CraftScript v${VERSION}`);
    process.exit(0);
  }

  const command = args[0];
  if (command !== 'run' && command !== 'build' && command !== 'check') {
    console.error(`Comando desconocido: '${command}'. Usa 'craftc --help' para ver las opciones.`);
    process.exit(1);
  }

  let filePath: string | undefined;
  let outOption: string | undefined;
  let showAst = false;

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--ast') {
      showAst = true;
    } else if (arg === '-o' || arg === '--out') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        console.error(`Error: '${arg}' requiere una ruta de salida.`);
        process.exit(1);
      }
      outOption = next;
      i++;
    } else if (arg.startsWith('-')) {
      console.error(`Opción desconocida: '${arg}'`);
      process.exit(1);
    } else if (!filePath) {
      filePath = arg;
    } else {
      console.error(`Argumento inesperado: '${arg}'`);
      process.exit(1);
    }
  }

  if (!filePath) {
    console.error(`Error: debes indicar un archivo .csc para '${command}'.`);
    process.exit(1);
  }

  try {
    const source = readSourceFile(filePath);
    const { ast, jsCode } = compileSource(source);

    if (showAst) {
      console.log('=== AST ===');
      console.log(JSON.stringify(ast, null, 2));
      console.log('');
    }

    if (command === 'check') {
      console.log(`✓ '${filePath}' es válido (0 errores).`);
      return;
    }

    if (command === 'build') {
      const defaultOut = join('dist', `${basename(filePath, '.csc')}.js`);
      const targetPath = resolve(outOption ?? defaultOut);
      mkdirSync(dirname(targetPath), { recursive: true });
      writeFileSync(targetPath, jsCode, 'utf-8');
      console.log(`✓ Compilado con éxito: ${filePath} -> ${outOption ?? defaultOut}`);
      return;
    }

    if (command === 'run') {
      const tempDir = mkdtempSync(join(tmpdir(), 'craftscript-'));
      const tempFile = join(tempDir, 'main.mjs');
      try {
        writeFileSync(tempFile, jsCode, 'utf-8');
        const result = spawnSync(process.execPath, [tempFile], { stdio: 'inherit' });
        if (result.status !== 0) {
          process.exit(result.status ?? 1);
        }
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    }
  } catch (error) {
    if (error instanceof CraftError) {
      console.error(error.message);
    } else if (error instanceof Error) {
      console.error(`Error: ${error.message}`);
    } else {
      console.error(error);
    }
    process.exit(1);
  }
}

main();