#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { CompiledModule, compileProject } from './compiler.js';
import { CraftError } from './utils/errors.js';
import { formatCraftScript } from './formatter/formatter.js';
import { Lexer } from './lexer/lexer.js';
import { Parser } from './parser/parser.js';

const VERSION = '0.2.0-dev';

function printHelp(): void {
  console.log(`
CraftScript Compiler (craftc) v${VERSION}

Uso:
  craftc run <archivo.csc> [--ast]              Compila y ejecuta con Source Maps activos
  craftc build <archivo.csc> [-o <salida>]      Transpila a .js y genera .js.map
  craftc check <archivo.csc>                    Valida sintaxis y tipos de todo el árbol
  craftc fmt <archivo.csc> [--check]            Formatea el código a las normas estándar

Opciones:
  -o, --out <ruta>   Ruta o carpeta de salida para 'build' (por defecto: dist/)
  --no-map           No generar archivos .js.map en 'build'
  --check            Comprueba formato sin escribir (solo 'fmt'; 0 correcto, 1 cambios/error)
  --ast              Muestra el AST del archivo de entrada en consola
  -h, --help         Muestra esta ayuda
  -v, --version      Muestra la versión
`);
}

function toJsRelativePath(commonRoot: string, filePath: string): string {
  const rel = relative(commonRoot, filePath);
  return rel.endsWith('.csc') ? rel.slice(0, -4) + '.js' : `${rel}.js`;
}

function writeCompiledModule(targetJsPath: string, mod: CompiledModule, includeMap: boolean): void {
  mkdirSync(dirname(targetJsPath), { recursive: true });

  if (!includeMap) {
    writeFileSync(targetJsPath, mod.jsCode, 'utf-8');
    return;
  }

  const jsFileName = basename(targetJsPath);
  const mapFileName = `${jsFileName}.map`;
  const relSource = relative(dirname(targetJsPath), mod.filePath).split(sep).join('/');

  const mapPayload = {
    ...mod.sourceMap,
    file: jsFileName,
    sources: [relSource],
  };

  const jsWithComment = `${mod.jsCode}\n//# sourceMappingURL=${mapFileName}\n`;
  writeFileSync(targetJsPath, jsWithComment, 'utf-8');
  writeFileSync(`${targetJsPath}.map`, JSON.stringify(mapPayload), 'utf-8');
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
  if (command !== 'run' && command !== 'build' && command !== 'check' && command !== 'fmt') {
    console.error(`Comando desconocido: '${command}'. Usa 'craftc --help' para ver las opciones.`);
    process.exit(1);
  }

  let filePath: string | undefined;
  let outOption: string | undefined;
  let showAst = false;
  let includeMap = true;
  let checkFormat = false;

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--check' && command === 'fmt') {
      checkFormat = true;
    } else if (arg === '--ast') {
      showAst = true;
    } else if (arg === '--no-map') {
      includeMap = false;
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
    if (command === 'fmt') {
      const fullPath = resolve(filePath);
      const original = readFileSync(fullPath, 'utf-8');
      const formatted = formatCraftScript(original);
      // fmt no depende de tipos ni de módulos externos, ni siquiera con --ast.
      if (showAst) {
        console.log('=== AST (archivo de entrada) ===');
        console.log(JSON.stringify(new Parser(new Lexer(original).tokenize()).parse(), null, 2));
        console.log('');
      }

      if (checkFormat) {
        if (original !== formatted) {
          console.error(`✗ '${filePath}' necesita formateo.`);
          process.exit(1);
        }
        console.log(`✓ '${filePath}' ya está correctamente formateado.`);
        return;
      }

      if (original !== formatted) {
        writeFileSync(fullPath, formatted, 'utf-8');
        console.log(`✓ Formateado: ${filePath}`);
      } else {
        console.log(`✓ '${filePath}' ya estaba formateado.`);
      }
      return;
    }

    const project = compileProject(filePath);
    const entryModule = project.modules.get(project.entryPath)!;

    if (showAst) {
      console.log('=== AST (archivo de entrada) ===');
      console.log(JSON.stringify(entryModule.ast, null, 2));
      console.log('');
    }

    if (command === 'check') {
      console.log(
        `✓ '${filePath}' validado correctamente (${project.modules.size} módulo(s), 0 errores).`
      );
      return;
    }

    if (command === 'build') {
      if (project.modules.size === 1 && outOption && outOption.endsWith('.js')) {
        const targetPath = resolve(outOption);
        writeCompiledModule(targetPath, entryModule, includeMap);
        console.log(`✓ Compilado con éxito: ${filePath} -> ${outOption}`);
        return;
      }

      const outBaseDir = outOption
        ? outOption.endsWith('.js')
          ? dirname(resolve(outOption))
          : resolve(outOption)
        : resolve('dist');

      for (const mod of project.modules.values()) {
        const relJs = toJsRelativePath(project.commonRoot, mod.filePath);
        const targetPath = join(outBaseDir, relJs);
        writeCompiledModule(targetPath, mod, includeMap);
      }

      console.log(
        `✓ Compilado con éxito: ${project.modules.size} módulo(s) generados en '${outOption ?? 'dist/'}'`
      );
      return;
    }

    if (command === 'run') {
      const tempDir = mkdtempSync(join(tmpdir(), 'craftscript-'));
      try {
        writeFileSync(join(tempDir, 'package.json'), '{"type":"module"}', 'utf-8');

        for (const mod of project.modules.values()) {
          const relJs = toJsRelativePath(project.commonRoot, mod.filePath);
          const targetPath = join(tempDir, relJs);
          writeCompiledModule(targetPath, mod, true);
        }

        const entryRelJs = toJsRelativePath(project.commonRoot, project.entryPath);
        const entryTempPath = join(tempDir, entryRelJs);

        const result = spawnSync(
          process.execPath,
          ['--enable-source-maps', entryTempPath],
          { stdio: 'inherit' }
        );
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