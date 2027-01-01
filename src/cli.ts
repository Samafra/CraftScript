#!/usr/bin/env node
import { isCompatibleLibrary, type CompatibleLibrary } from './compiler/compatible-libraries.js';

import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { constants as osConstants, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CompiledModule, CompiledProject, createProjectCompiler } from './compiler.js';
import { toCompilerDiagnostic } from './compiler/diagnostics.js';
import { loadProjectConfig } from './compiler/config.js';
import { runCompatibleCommand } from './cli-compatible.js';
import { writeCompiledModule, validateBuildTargets, type OutputModule } from './cli-output.js';

import { VERSION } from './version.js';

function printHelp(): void {
  console.log(`
CraftScript Compiler (craftc) v${VERSION}

Uso:
  craftc run <archivo.csc> [--ast]              Compila y ejecuta con Source Maps activos
  craftc build <archivo.csc> [-o <salida>]      Transpila a .js (nativo) o .mjs (compatible)
  craftc check <archivo.csc>                    Valida el grafo (tipos solo en nativo)
  craftc fmt <archivo.csc> [--check]            Formatea el código (solo nativo)

Opciones:
  -o, --out <ruta>   Carpeta de salida para 'build' (por defecto: dist/)
                    Archivo .js (nativo) o .mjs (compatible) solo para un módulo
  --project <ruta>   Elegir archivo JSON de configuración explícito
                    profile: native (por defecto) o compatible (experimental)
  --diagnostics-json  Salida de diagnósticos JSON (solo 'check', incompatible con --ast)
  --no-map           No generar archivos de mapas en 'build'
  --declaration      Genera contratos .d.mts junto a .mjs (build compatible)
  --check            Comprueba formato sin escribir (solo 'fmt'; 0 correcto, 1 cambios/error)
  --ast              Muestra el AST del archivo de entrada en consola
  --symbols          Emite tablas del binder JSON (check compatible, solo entrada)
  --references       Emite referencias locales JSON (check compatible, solo entrada)
  --semantic-project Emite enlace semántico JSON (check compatible, grafo local)
  --types            Emite modelo y diagnósticos de tipos JSON (check compatible)
  --external-declarations  Carga contratos .d.ts explícitos (--semantic-project o --types)
  --condition <nombre>  Condición adicional de contratos (--external-declarations)
  --lib <nombre>      Bibliotecas parciales: es-core, es-collections, es-async, host, dom, node
  --lib-declaration <ruta>  Añade biblioteca global .d.* (repetible)
  --strict-local     Diagnostica nombres no ligados (--references, --semantic-project o --types)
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

function planOutput(project: CompiledProject, outDir: string, singleFile?: string): OutputModule<CompiledModule>[] {
  return [...project.modules.values()].map(mod => ({
    mod,
    target: singleFile ?? join(outDir, toJsRelativePath(project.commonRoot, mod.filePath)),
  }));
}

function prepareRunResolver(tempDir: string, outputs: OutputModule<CompiledModule>[]): string[] {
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
  let showSymbols = false;
  let showReferences = false;
  let showSemanticProject = false;
  let showTypes = false;
  let strictLocal = false;
  let externalDeclarations = false;
  const conditions:string[]=[];
  const libraries:CompatibleLibrary[]=[];
  const globalDeclarations:string[]=[];
  let includeMap = true;
  let declarations = false;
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
    } else if (arg === '--symbols' && command === 'check') {
      showSymbols = true;
    } else if (arg === '--references' && command === 'check') {
      showReferences = true;
    } else if (arg === '--semantic-project' && command === 'check') {
      showSemanticProject = true;
    } else if (arg === '--types' && command === 'check') {
      showTypes = true;
    } else if ((arg === '--lib'||arg === '--lib-declaration') && command === 'check') {
      const next=args[++i];
      if(!next||next.startsWith('-')) {console.error("Error: '"+arg+"' requiere un argumento.");process.exit(1);}
      if(arg==='--lib') {
        if(!isCompatibleLibrary(next)) {console.error('Biblioteca compatible desconocida: '+next);process.exit(1);}
        libraries.push(next);
      } else globalDeclarations.push(next);
    } else if(arg==='--condition'&&command==='check'){
      const next=args[++i];
      if(!next||next.startsWith('-')||!/^[_a-zA-Z][\w.-]*$/.test(next)||['require','types','module-sync','node-addons'].includes(next)){console.error("Error: condición adicional no válida.");process.exit(1);}
      conditions.push(next);
    } else if (arg === '--external-declarations' && command === 'check') {
      externalDeclarations = true;
    } else if (arg === '--strict-local' && command === 'check') {
      strictLocal = true;
    } else if (arg === '--ast') {
      showAst = true;
    } else if (arg === '--declaration' && command === 'build') {
      declarations = true;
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

  if (showSymbols && (diagnosticsJson || showAst)) {
    console.error("Error: '--symbols' es incompatible con '--ast' y '--diagnostics-json'.");
    process.exit(1);
  }

  if (showReferences && (showSymbols || showAst || diagnosticsJson)) {
    console.error("Error: '--references' es incompatible con '--symbols', '--ast' y '--diagnostics-json'.");
    process.exit(1);
  }
  if (showSemanticProject && (showSymbols || showReferences || showAst || diagnosticsJson)) {
    console.error("Error: '--semantic-project' es incompatible con '--symbols', '--references', '--ast' y '--diagnostics-json'.");
    process.exit(1);
  }
  if (showTypes && (showSymbols || showReferences || showSemanticProject || showAst || diagnosticsJson)) {
    console.error("Error: '--types' es incompatible con '--symbols', '--references', '--semantic-project', '--ast' y '--diagnostics-json'.");
    process.exit(1);
  }
  if(conditions.length&&!externalDeclarations){console.error("Error: '--condition' requiere '--external-declarations'.");process.exit(1);}
  if ((externalDeclarations||libraries.length||globalDeclarations.length) && !showSemanticProject && !showTypes) {
    console.error("Error: '--external-declarations', '--lib' y '--lib-declaration' requieren '--semantic-project' o '--types'.");
    process.exit(1);
  }
  if (strictLocal && !showReferences && !showSemanticProject && !showTypes) {
    console.error("Error: '--strict-local' requiere '--references', '--semantic-project' o '--types'.");
    process.exit(1);
  }

  try {
    const config = loadProjectConfig(filePath, { configFile });
    if (config.profile === 'compatible') {
      process.exitCode = runCompatibleCommand({ command, filePath, config, configFile, outOption,
        diagnosticsJson, showAst, showSymbols, showReferences, showSemanticProject, showTypes, strictLocal, externalDeclarations, conditions, libraries, globalDeclarations, includeMap, declarations });
      return;
    }
    if(declarations) {console.error("Error: '--declaration' requiere el perfil compatible.");process.exitCode=1;return;}
    if (showSymbols || showReferences || showSemanticProject || showTypes) {
      console.error("Error: '"+(showTypes?"--types":showSemanticProject?"--semantic-project":showReferences?"--references":"--symbols")+"' requiere el perfil compatible.");
      process.exitCode = 1;
      return;
    }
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
