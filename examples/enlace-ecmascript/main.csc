// I.2.J: compilar módulos ESM con el pipeline compatible experimental.
declare struct ResolucionECMA {
  kind: string;
}

declare struct EnlaceECMA {
  name: string;
  resolution: ResolucionECMA;
}

declare struct MapaECMA {
  file: string;
}

declare struct ModuloECMA {
  code: string;
  map: MapaECMA;
  bindings: EnlaceECMA[];
}

declare struct CompiladorECMA {
  profile: string;
  compileSource: (string, string) => ModuloECMA;
}

struct OpcionesProceso {
  encoding: string;
}

struct OpcionesBorrado {
  recursive: boolean;
  force: boolean;
}

declare struct DiagnosticoECMA {
  code: string;
}

declare module "craftscript" {
  fn createCompatibleCompiler(): CompiladorECMA;
  fn toCompilerDiagnostic<T>(err: T): DiagnosticoECMA;
}

declare module "node:fs" {
  fn mkdtempSync(prefix: string): string;
  fn writeFileSync(file: string, text: string): void;
  fn rmSync(path: string, options: OpcionesBorrado): void;
}

declare module "node:path" {
  fn join(a: string, b: string): string;
}

declare module "node:os" {
  fn tmpdir(): string;
}

declare module "node:child_process" {
  fn execFileSync(file: string, args: string[], options: OpcionesProceso): string;
}

import { createCompatibleCompiler, toCompilerDiagnostic } from "craftscript";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

const compiler = createCompatibleCompiler();
const dir = mkdtempSync(join(tmpdir(), "craftscript-enlace-"));
try {
  const entrada = join(dir, "entrada.mjs");
  const dependencia = join(dir, "dep.mjs");
  const puente = join(dir, "puente.mjs");
  writeFileSync(dependencia, "export const valor=21;");
  writeFileSync(puente, "export {valor} from './dep.mjs';");
  const mod = compiler.compileSource("import {valor} from './puente.mjs'; console.log(String(valor*2));", entrada);
  print("Perfil: " + compiler.profile);
  print("Enlace: " + mod.bindings[0].resolution.kind);
  print("Nombre: " + mod.bindings[0].name);
  print("Mapa: " + mod.map.file);
  writeFileSync(entrada, mod.code);
  const salida = execFileSync("node", [entrada], OpcionesProceso { encoding: "utf8" });
  print("Resultado: " + salida.trim());
  try {
    compiler.compileSource("import {ausente} from './puente.mjs';", entrada);
    print("Exportacion inexistente: ERROR");
  } catch (err) {
    const diagnostico = toCompilerDiagnostic(err);
    if (diagnostico.code != "MODULE_LINK_ERROR") { throw err; }
    print("Exportacion inexistente: " + diagnostico.code);
  }
} finally {
  rmSync(dir, OpcionesBorrado { recursive: true, force: true });
}
