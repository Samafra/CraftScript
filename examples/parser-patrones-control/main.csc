// I.2.E: inspección sintáctica de patrones y flujo ECMAScript.
declare struct NodoECMA {
  kind: string;
  declarations?: NodoECMA[];
  id?: NodoECMA;
  params?: NodoECMA[];
  left?: NodoECMA;
  label?: EtiquetaECMA;
  cases?: NodoECMA[];
  handler?: NodoECMA;
  param?: NodoECMA;
}

declare struct EtiquetaECMA {
  name: string;
}

declare struct ProgramaECMA {
  kind: string;
  body: NodoECMA[];
}

declare module "craftscript" {
  fn parseEcmaSource(source: string, filePath: string): ProgramaECMA;
}

import { parseEcmaSource } from "craftscript";

const source = "const [primero, ...resto] = datos; let {x=1, ...otros} = objeto; function f({x}, [y=2]) { return x+y; } for (let i=0;i<3;i++){} for (const {x} of items){} for (const k in objeto){} for await (const x of flujo){} repetir: do { break repetir; } while (true); switch (x) { case 1: break; default: break; } try { throw x; } catch ({message}) {} finally {}";

const ast = parseEcmaSource(source, "control.mjs");
print("AST: " + ast.kind);
for (const statement in ast.body) {
  print(statement.kind);
}

const array = ast.body[0].declarations?.[0]?.id;
const objeto = ast.body[1].declarations?.[0]?.id;
const params = ast.body[2].params;
const iteracion = ast.body[4].left?.declarations?.[0]?.id;
const etiqueta = ast.body[7].label;
const caso = ast.body[8].cases?.[0];
const captura = ast.body[9].handler?.param;
print("Patrones: " + (array?.kind ?? "-") + " / " + (objeto?.kind ?? "-"));
print("Parametros: " + (params?.[0]?.kind ?? "-") + " / " + (params?.[1]?.kind ?? "-"));
print("Iteracion: " + (iteracion?.kind ?? "-"));
print("Etiqueta: " + (etiqueta?.name ?? "-"));
print("Caso: " + (caso?.kind ?? "-"));
print("Captura: " + (captura?.kind ?? "-"));
