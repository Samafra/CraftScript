import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { hasTypeScriptDiagnostic } from './audit-diagnostics.mjs';
import { createCompiler } from '../build/compiler.js';
import { CraftError } from '../build/utils/errors.js';
import { probes } from '../compatibility/probes.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const typescript = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const versionExpected = '7.0.2';
// Los procesos del auditor no dependen de la configuración del terminal.
const env = { ...process.env, NO_COLOR: '1', NODE_DISABLE_COLORS: '1' };
delete env.FORCE_COLOR;
delete env.CLICOLOR_FORCE;
const options = new Set(process.argv.slice(2));
for (const opt of options) assert.ok(['--json', '--verify'].includes(opt), `Opción desconocida: ${opt}`);

function run(args, cwd = root) {
  const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 25_000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.signal || result.status === null) {
    throw new Error(`No se pudo completar el proceso: ${result.error ?? result.signal}`);
  }
  return result;
}
const version = run([typescript, '--version']);
assert.equal(version.status, 0, version.stderr);
assert.equal(stripVTControlCharacters(version.stdout).trim(), `Version ${versionExpected}`, 'La referencia TypeScript debe coincidir con la versión auditada');

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const cscName = name => name.endsWith('.d.ts') ? name : name.replace(/\.tsx?$/, '.csc');

// Comparar resultados exportados sin confundir undefined con null ni
// perder NaN, -0 o Infinity por la serialización JSON ordinaria.
function observe(file, cwd) {
  const code = `
    try {
      const mod = await import(${JSON.stringify(pathToFileURL(file).href)});
      if (!Object.hasOwn(mod, "result")) throw Error("Falta export result");
      const value = JSON.stringify(mod.result, (_, v) =>
        v === undefined ? {$value:"undefined"} :
        typeof v === "number" && (!Number.isFinite(v) || Object.is(v, -0))
          ? {$value: Object.is(v,-0) ? "-0" : String(v)}
          : typeof v === "bigint" ? {$value:"bigint", text:String(v)} : v);
      process.stdout.write(value);
    } catch (error) {
      process.stderr.write(String(error));
      process.exitCode = 1;
    }`;
  const result = run(['--input-type=module', '-e', code], cwd);
  // Un error al ejecutar JS generado es una discrepancia observada;
  // los errores de infraestructura ya se distinguen en run().
  return result.status === 0
    ? { status: 'value', value: JSON.parse(result.stdout) }
    : { status: 'error' };
}

function evaluate(probe, parent) {
  const tsDir = join(parent, probe.id, 'ts');
  const craftDir = join(parent, probe.id, 'craft');
  const entry = probe.entry ?? 'main.ts';
  const files = { [entry]: probe.source, ...(probe.files ?? {}) };
  for (const dir of [tsDir, craftDir]) write(join(dir, 'package.json'), '{"type":"module"}');
  for (const [name, content] of Object.entries(files)) {
    write(join(tsDir, name), content);
    write(join(craftDir, cscName(name)), content);
  }
  // Sin @types globales del entorno. Las declaraciones sintéticas solo
  // pertenecen a la sonda que las necesita; React real no se simula.
  const compilerOptions = {
    strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler',
    lib: ['ES2022', 'DOM'], types: [], skipLibCheck: false, jsx: 'preserve',
    noUncheckedIndexedAccess: false, exactOptionalPropertyTypes: false,
    noEmitOnError: true, rootDir: '.', outDir: 'output', noEmit: !probe.runtime,
  };
  write(join(tsDir, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: ['**/*.ts', '**/*.tsx'], exclude: ['node_modules', 'output'] }));
  // TypeScript nativo también reconoce --pretty; no confiar solo en NO_COLOR.
  const tsRun = run([typescript, '--pretty', 'false', '--project', join(tsDir, 'tsconfig.json')], tsDir);
  const ts = tsRun.status === 0 ? 'accept' : 'reject';
  if (ts === 'reject') assert.ok(hasTypeScriptDiagnostic(tsRun.stdout, tsRun.stderr),
    `Fallo no semántico de TypeScript: ${probe.id}\n${tsRun.stdout}${tsRun.stderr}`);
  assert.equal(ts, probe.ts, `El oráculo TS no cumple la precondición de ${probe.id}: ${tsRun.stdout} ${tsRun.stderr}`);

  let reference;
  if (probe.runtime) {
    reference = observe(join(tsDir, 'output', entry.replace(/\.tsx?$/, '.js')), tsDir);
    assert.deepEqual(reference, { status: 'value', value: probe.expected }, `Salida inesperada de TypeScript: ${probe.id}`);
  }

  let craft = 'accept', phase, observed;
  try {
    // La auditoría fija su perfil y no hereda configuraciones externas al corpus.
    const graph = createCompiler({ profile: 'native' }).compileProject(join(craftDir, cscName(entry)));
    if (probe.runtime) {
      for (const [path, mod] of graph.modules) {
        write(join(craftDir, 'output', relative(craftDir, path).replace(/\.csc$/, '.js')), mod.jsCode);
      }
      observed = observe(join(craftDir, 'output', cscName(entry).replace(/\.csc$/, '.js')), craftDir);
    }
  } catch (error) {
    if (!(error instanceof CraftError)) throw error; // no ocultar defectos del auditor
    craft = 'reject';
    phase = error.phase;
  }

  let status;
  if (ts === 'reject') status = craft === 'reject' ? 'same-reject' : 'unexpected-accept';
  else if (craft === 'reject') status = 'missing';
  else if (probe.runtime) status = JSON.stringify(reference) === JSON.stringify(observed)
      ? 'same-runtime' : 'different-runtime';
  else status = 'same-check';

  return { id: probe.id, area: probe.area, ts, craft, status, ...(phase ? { phase } : {}),
    ...(reference ? { reference } : {}), ...(observed ? { observed } : {}) };
}

assert.equal(new Set(probes.map(p => p.id)).size, probes.length, 'IDs de sondas duplicados');
const temporary = mkdtempSync(join(tmpdir(), 'craftscript-i0-'));
let report;
try {
  const cases = probes.map(probe => evaluate(probe, temporary));
  const counts = {};
  for (const item of cases) counts[item.status] = (counts[item.status] ?? 0) + 1;
  report = { typescript: versionExpected, profile: 'strict-es2022-esnext-bundler', total: cases.length, counts, cases };
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
if (options.has('--json')) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`Auditoría I.0 · TypeScript ${versionExpected} · ${report.total} sondas\n`);
  for (const [key, count] of Object.entries(report.counts)) console.log(`${key}: ${count}`);
  console.log('\nEstas cifras son una muestra diagnóstica, no un porcentaje de compatibilidad.');
}
if (options.has('--verify')) {
  const baseline = resolve(root, 'compatibility', 'baseline-i0.json');
  assert.ok(existsSync(baseline), 'Falta la línea base I.0');
  assert.deepEqual(report, readJson(baseline),
    'La auditoría ha cambiado: revisar diferencias y registrar conscientemente una nueva línea base');
  if (!options.has('--json')) console.log('Línea base I.0 verificada.');
}
