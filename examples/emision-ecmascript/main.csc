// I.2.I: analizar y emitir ESM con CraftScript y ejecutar la salida en Node.
declare struct ProgramaECMA {
  kind: string;
}

declare struct MapaECMA {
  file: string;
}

declare struct EmisionECMA {
  ast: ProgramaECMA;
  code: string;
  map: MapaECMA;
}

struct OpcionesProceso {
  encoding: string;
}

declare module "craftscript" {
  fn emitEcmaSource(source: string, filePath: string): EmisionECMA;
}

declare module "node:child_process" {
  fn execFileSync(file: string, args: string[], options: OpcionesProceso): string;
}

import { emitEcmaSource } from "craftscript";
import { execFileSync } from "node:child_process";

const fuente = "export const doble=n=>n*2; console.log(String(doble(21)));";
const emision = emitEcmaSource(fuente, "ejemplo.mjs");
print("AST: " + emision.ast.kind);
print("JavaScript:");
print(emision.code.trim());
print("Mapa: " + emision.map.file);
// La API de emisión nunca ejecuta el texto; el ejemplo lo hace expresamente.
const salida = execFileSync("node", ["--input-type=module", "-e", emision.code], OpcionesProceso { encoding: "utf8" });
print("Resultado: " + salida.trim());
