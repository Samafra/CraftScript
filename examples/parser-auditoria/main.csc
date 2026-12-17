// I.2.G: comprobación de declaraciones y exportaciones sin ejecutar JS.
declare struct NodoECMA {
  kind: string;
}

declare struct ProgramaECMA {
  kind: string;
  body: NodoECMA[];
}

declare module "craftscript" {
  fn parseEcmaSource(source: string, filePath: string): ProgramaECMA;
}

import { parseEcmaSource } from "craftscript";

const ast = parseEcmaSource("export {valor}; const valor=1; { let valor=2; }", "auditoria.mjs");
print("AST: " + ast.kind);
print("Exportacion adelantada: " + ast.body[0].kind);
print("Sombreado lexico: correcto");

try {
  parseEcmaSource("let x; { var x; }", "auditoria.mjs");
  print("Colision lexica: ERROR");
} catch (err) {
  print("Colision lexica: detectada");
}

try {
  parseEcmaSource("export {ausente};", "auditoria.mjs");
  print("Exportacion inexistente: ERROR");
} catch (err) {
  print("Exportacion inexistente: detectada");
}

try {
  parseEcmaSource("export default 1; export default 2;", "auditoria.mjs");
  print("Exportacion duplicada: ERROR");
} catch (err) {
  print("Exportacion duplicada: detectada");
}
