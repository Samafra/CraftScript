// I.2.D: analizar módulos y funciones avanzadas sin cargar dependencias.
// El texto de entrada es ECMAScript; el programa que consume el AST es CSC.
declare struct NodoECMA {
  kind: string;
  source?: NodoECMA;
  value?: string;
  specifiers?: NodoECMA[];
  declaration?: NodoECMA;
  declarations?: NodoECMA[];
  init?: NodoECMA;
  params?: NodoECMA[];
  body?: BloqueECMA;
  generator?: boolean;
  argument?: NodoECMA;
}

declare struct BloqueECMA {
  body: NodoECMA[];
}

declare struct ProgramaECMA {
  kind: string;
  body: NodoECMA[];
}

declare module "craftscript" {
  fn parseEcmaSource(source: string, filePath: string): ProgramaECMA;
}

import { parseEcmaSource } from "craftscript";

// Los imports simulados no existen: el parser no intenta resolverlos.
const source = "import dato, { x as y } from 'datos'; export * as util from 'utils'; export async function cargar(n = 2, cb = x => x * 2, ...args) { return await cb(n); } function* serie() { yield 1; yield* [2,3]; } const modulo = await import('otro'); const doble = async (x = 2) => await x; export default doble;";

const ast = parseEcmaSource(source, "modulo.mjs");
print("AST: " + ast.kind);
for (const statement in ast.body) {
  print(statement.kind);
}

const nombre = ast.body[0].source?.value;
const importar = ast.body[0].specifiers;
const cargar = ast.body[2].declaration;
const params = cargar?.params;
const generador = ast.body[3];
const dinamico = ast.body[4].declarations?.[0]?.init;
const flecha = ast.body[5].declarations?.[0]?.init;
print("Import: " + (nombre ?? "-") + " / " + (importar?.[1]?.kind ?? "-"));
print("Parametros: " + (params?.[0]?.kind ?? "-") + " / " + (params?.[1]?.kind ?? "-") + " / " + (params?.[2]?.kind ?? "-"));
print("Await: " + (cargar?.body?.body?.[0]?.argument?.kind ?? "-"));
print("Generador: " + (generador.generator == true ? "si" : "no"));
print("Dinamico: " + (dinamico?.argument?.kind ?? "-"));
print("Flecha: " + (flecha?.kind ?? "-"));
