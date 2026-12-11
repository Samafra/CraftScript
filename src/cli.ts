#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { compileProject } from './compiler.js';
import { CraftError } from './utils/errors.js';

const VERSION = '0.2.0-dev';

function printHelp(): void {
  console.log(`
CraftScript Compiler (craftc) v${VERSION}

Uso:
  craftc run <archivo.csc> [--ast]              Compila módulos y ejecuta el programa
  craftc build <archivo.csc> [-o <salida>]      Transpila todos los módulos a JavaScript
  craftc check <archivo.csc>                    Valida sintaxis y tipos de todo el árbol

Opciones:
  -o, --out <ruta>   Ruta o carpeta de salida para 'build' (por defecto: dist/)
  --ast              Muestra el AST del archivo de entrada en consola
  -h, --help         Muestra esta ayuda
  -v, --version      Muestra la versión
`);
}

function toJsRelativePath(commonRoot: string, filePath: string): string {
  const rel = relative(commonRoot, filePath);
  return rel.endsWith('.csc') ? rel.slice(0, -4) + '.js' : `${rel}.js`;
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
        mkdirSync(dirname(targetPath), { recursive: true });
        writeFileSync(targetPath, entryModule.jsCode, 'utf-8');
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
        mkdirSync(dirname(targetPath), { recursive: true });
        writeFileSync(targetPath, mod.jsCode, 'utf-8');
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
          mkdirSync(dirname(targetPath), { recursive: true });
          writeFileSync(targetPath, mod.jsCode, 'utf-8');
        }

        const entryRelJs = toJsRelativePath(project.commonRoot, project.entryPath);
        const entryTempPath = join(tempDir, entryRelJs);

        const result = spawnSync(process.execPath, [entryTempPath], { stdio: 'inherit' });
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