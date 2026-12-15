#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { constants as osConstants, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CompiledModule, CompiledProject, createProjectCompiler } from './compiler.js';
import { toCompilerDiagnostic } from './compiler/diagnostics.js';

import { VERSION } from './version.js';

function printHelp(): void {
  console.log(`
CraftScript Compiler (craftc) v${VERSION}

Uso:
  craftc run <archivo.csc> [--ast]              Compila y ejecuta con Source Maps activos
  craftc build <archivo.csc> [-o <salida>]      Transpila a .js y genera .js.map
  craftc check <archivo.csc>                    Valida sintaxis y tipos de todo el árbol
  craftc fmt <archivo.csc> [--check]            Formatea el código a las normas estándar

Opciones:
  -o, --out <ruta>   Carpeta de salida para 'build' (por defecto: dist/)
                    Una ruta .js solo se admite para un proyecto de un módulo
  --project <ruta>   Elegir archivo JSON de configuración explícito
  --diagnostics-json  Salida de diagnósticos JSON (solo 'check', incompatible con --ast)
  --no-map           No generar archivos .js.map en 'build'
  --check            Comprueba formato sin escribir (solo 'fmt'; 0 correcto, 1 cambios/error)
  --ast              Muestra el AST del archivo de entrada en consola
  -h, --help         Muestra esta ayuda
  -v, --version      Muestra la versión
`);
}

function toJsRelativePath(commonRoot: string, filePath: string): string {
  const rel = relative(commonRoot, filePath);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) {
    throw new Error(`La ruta del módulo está fuera de la raíz de compilación: '${filePath}'`);
  }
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
  const relativeSource = relative(dirname(targetJsPath), mod.filePath);
  const relSource = isAbsolute(relativeSource)
    ? pathToFileURL(mod.filePath).href
    : relativeSource.split(sep).map(segment => encodeURIComponent(segment)).join('/');

  const mapPayload = {
    ...mod.sourceMap,
    file: jsFileName,
    sources: [relSource],
  };

  const jsWithComment = `${mod.jsCode}\n//# sourceMappingURL=${encodeURIComponent(mapFileName)}\n`;
  writeFileSync(targetJsPath, jsWithComment, 'utf-8');
  writeFileSync(`${targetJsPath}.map`, JSON.stringify(mapPayload), 'utf-8');
}

interface OutputModule {
  mod: CompiledModule;
  target: string;
}

function planOutput(project: CompiledProject, outDir: string, singleFile?: string): OutputModule[] {
  return [...project.modules.values()].map(mod => ({
    mod,
    target: singleFile ?? join(outDir, toJsRelativePath(project.commonRoot, mod.filePath)),
  }));
}

function fileExists(path: string): boolean {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`La ruta de salida no es un archivo regular: '${path}'`);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

// Comprobar todas las rutas antes de escribir para no destruir JavaScript
// ajeno ni seguir enlaces simbólicos al sobrescribir archivos de salida.
function validateBuildTargets(outputs: OutputModule[], includeMap: boolean): void {
  for (const { target } of outputs) {
    const existing = fileExists(target);
    if (existing && !readFileSync(target, 'utf8').startsWith('// Generado automáticamente por CraftScript ')) {
      throw new Error(`No se sobrescribirá un archivo no generado por CraftScript: '${target}'`);
    }
    const mapPath = target + '.map';
    if (includeMap && fileExists(mapPath)) {
      let map: { version?: number; file?: string; sources?: unknown[] };
      try {
        map = JSON.parse(readFileSync(mapPath, 'utf8'));
      } catch {
        throw new Error(`No se sobrescribirá un Source Map no reconocido: '${mapPath}'`);
      }
      if (!existing || map?.version !== 3 || map.file !== basename(target) ||
          !Array.isArray(map.sources) || map.sources.length !== 1) {
        throw new Error(`No se sobrescribirá un Source Map no reconocido: '${mapPath}'`);
      }
    }
  }
}

function prepareRunResolver(tempDir: string, outputs: OutputModule[]): string[] {
  // Cada módulo generado mantiene como origen la ubicación de su .csc.
  // El loader solo redirige imports que el checker identificó como externos.
  // Los imports CraftScript mantienen su resolución relativa en el temporal.
  const entries = outputs.flatMap(({ mod, target }) => {
    const imports = mod.ast.body.flatMap(stmt =>
      stmt.kind === 'Import' && stmt.isExternal ? [stmt.source] : []);
    return imports.length === 0 ? [] : [{
      generated: pathToFileURL(target).href,
      // En macOS /var puede ser un alias de /private/var; Node normalmente
      // canonicaliza el parentURL antes de resolver los imports.
      canonical: pathToFileURL(realpathSync(target)).href,
      original: pathToFileURL(realpathSync(mod.filePath)).href,
      imports,
    }];
  });
  if (entries.length === 0) return [];

  const runtimeDir = join(tempDir, 'runtime');
  mkdirSync(runtimeDir);
  const hook = join(runtimeDir, 'resolve.mjs');
  const bootstrap = join(runtimeDir, 'register.mjs');

  // Node conserva sus condiciones ESM (import, exports, imports, subpaths
  // y resolución de paquetes); no se utiliza createRequire ni se ejecutan
  // las dependencias para descubrir dónde están.
  writeFileSync(hook, `let origins;
export function initialize(entries) {
  origins = new Map();
  for (const entry of entries) {
    origins.set(entry.generated, entry);
    origins.set(entry.canonical, entry);
  }
}
export function resolve(specifier, context, nextResolve) {
  const parent = origins.get(context.parentURL);
  if (parent && parent.imports.includes(specifier)) {
    return nextResolve(specifier, { ...context, parentURL: parent.original });
  }
  return nextResolve(specifier, context);
}
`, 'utf8');
  writeFileSync(bootstrap, `import { register } from 'node:module';
register(new URL('./resolve.mjs', import.meta.url), { data: ${JSON.stringify(entries)} });
`, 'utf8');
  return ['--import', pathToFileURL(bootstrap).href];
}

function runProject(project: CompiledProject): number {
  const tempDir = mkdtempSync(join(tmpdir(), 'craftscript-'));
  try {
    // Separar los artefactos generados de la infraestructura del loader.
    // El directorio es único y se elimina aun si falla la compilación,
    // el arranque de Node o el código ejecutado.
    const modulesDir = join(tempDir, 'modules');
    writeFileSync(join(tempDir, 'package.json'), '{"type":"module"}', 'utf8');
    const outputs = planOutput(project, modulesDir);
    for (const { mod, target } of outputs) writeCompiledModule(target, mod, true);
    const entry = outputs.find(output => output.mod.filePath === project.entryPath)!;
    const loaderArgs = prepareRunResolver(tempDir, outputs);
    const result = spawnSync(process.execPath, [
      '--enable-source-maps', ...loaderArgs, entry.target,
    ], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.signal) {
      console.error(`La ejecución terminó por señal ${result.signal}`);
      return 128 + (osConstants.signals[result.signal] ?? 0);
    }
    return result.status ?? 1;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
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
  let configFile: string | undefined;
  let diagnosticsJson = false;
  let showAst = false;
  let includeMap = true;
  let checkFormat = false;

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--check' && command === 'fmt') {
      checkFormat = true;
    } else if (arg === '--diagnostics-json' && command === 'check') {
      diagnosticsJson = true;
    } else if (arg === '--project') {
      const next = args[i + 1];
      if (!next || next.startsWith('-') || configFile !== undefined) {
        console.error("Error: '--project' requiere una única ruta de configuración.");
        process.exit(1);
      }
      configFile = next;
      i++;
    } else if (arg === '--ast') {
      showAst = true;
    } else if (arg === '--no-map' && command === 'build') {
      includeMap = false;
    } else if ((arg === '-o' || arg === '--out') && command === 'build') {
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

  if (diagnosticsJson && showAst) {
    console.error("Error: '--diagnostics-json' y '--ast' son incompatibles.");
    process.exit(1);
  }

  try {
    const compiler = createProjectCompiler(filePath, { configFile });
    if (command === 'fmt') {
      const fullPath = resolve(filePath);
      const original = readFileSync(fullPath, 'utf-8');
      const formatted = compiler.formatSource(original, fullPath);
      // fmt no depende de tipos ni de módulos externos, ni siquiera con --ast.
      if (showAst) {
        console.log('=== AST (archivo de entrada) ===');
        console.log(JSON.stringify(compiler.parseSource(original, fullPath).ast, null, 2));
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

    const project = compiler.compileProject(filePath);
    const entryModule = project.modules.get(project.entryPath)!;

    if (showAst) {
      console.log('=== AST (archivo de entrada) ===');
      console.log(JSON.stringify(entryModule.ast, null, 2));
      console.log('');
    }

    if (command === 'check') {
      if (diagnosticsJson) console.log('[]');
      else console.log(
        `✓ '${filePath}' validado correctamente (${project.modules.size} módulo(s), 0 errores).`
      );
      return;
    }

    if (command === 'build') {
      const explicitFile = outOption?.endsWith('.js') ? resolve(outOption) : undefined;
      // Renombrar solo la entrada de un grafo sin reescribir sus enlaces
      // relativos sería ambiguo. En proyectos multiarchivo se exige una carpeta.
      if (explicitFile && project.modules.size !== 1) {
        throw new Error("La salida .js solo se admite para un módulo. Usa -o <carpeta> para proyectos multiarchivo.");
      }
      const outDir = explicitFile ? dirname(explicitFile) : resolve(outOption ?? 'dist');
      const outputs = planOutput(project, outDir, explicitFile);
      validateBuildTargets(outputs, includeMap);
      for (const { mod, target } of outputs) writeCompiledModule(target, mod, includeMap);
      console.log(explicitFile
        ? `✓ Compilado con éxito: ${filePath} -> ${explicitFile}`
        : `✓ Compilado con éxito: ${outputs.length} módulo(s) generados en '${outDir}'`);
      return;
    }

    if (command === 'run') {
      // Asignar el código de salida solo después de que finally haya eliminado
      // todos los artefactos temporales. process.exit interrumpiría esa limpieza.
      process.exitCode = runProject(project);
    }
  } catch (error) {
    const diagnostic = toCompilerDiagnostic(error, resolve(filePath));
    if (diagnosticsJson) {
      console.log(JSON.stringify([diagnostic]));
    } else {
      const location = diagnostic.filePath ? `${diagnostic.filePath}: ` : '';
      console.error(`[${diagnostic.code}] ${location}${diagnostic.message}`);
    }
    process.exit(1);
  }
}

main();