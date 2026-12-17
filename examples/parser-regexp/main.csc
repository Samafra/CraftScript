// I.2.H: validar patrones ECMAScript sin ejecutarlos.
declare struct RegExpECMA {
  pattern: string;
  flags: string;
}

declare struct NodoECMA {
  kind: string;
  literalKind?: string;
  value?: RegExpECMA;
  declarations?: NodoECMA[];
  init?: NodoECMA;
}

declare struct ProgramaECMA {
  kind: string;
  body: NodoECMA[];
}

declare module "craftscript" {
  fn parseEcmaSource(source: string, filePath: string): ProgramaECMA;
}

import { parseEcmaSource } from "craftscript";

const ast = parseEcmaSource("const r=/(?<letra>\\p{L}+)\\k<letra>/u; const conjunto=/[[a-z]--[aeiou]]/v; const division=8/2;", "regexp.mjs");
const captura = ast.body[0].declarations?.[0]?.init;
const conjunto = ast.body[1].declarations?.[0]?.init;
const division = ast.body[2].declarations?.[0]?.init;
print("AST: " + ast.kind);
print("Captura: " + (captura?.literalKind ?? "-") + " / " + (captura?.value?.flags ?? "-"));
print("Patron: " + (captura?.value?.pattern ?? "-"));
print("Conjunto Unicode: " + (conjunto?.value?.flags ?? "-"));
print("Division: " + (division?.kind ?? "-"));

try {
  parseEcmaSource("const r=/(/;", "regexp.mjs");
  print("Grupo sin cerrar: ERROR");
} catch (err) {
  print("Grupo sin cerrar: detectado");
}

try {
  parseEcmaSource("const r=/a{4,2}/;", "regexp.mjs");
  print("Cuantificador invalido: ERROR");
} catch (err) {
  print("Cuantificador invalido: detectado");
}

try {
  parseEcmaSource("const r=/\\k<ausente>/u;", "regexp.mjs");
  print("Referencia inexistente: ERROR");
} catch (err) {
  print("Referencia inexistente: detectada");
}

try {
  parseEcmaSource("const r=/[a&&&]/v;", "regexp.mjs");
  print("Conjunto invalido: ERROR");
} catch (err) {
  print("Conjunto invalido: detectado");
}
