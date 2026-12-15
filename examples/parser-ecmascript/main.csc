// I.2.C: CraftScript nativo consume el nuevo AST experimental.
// El texto de entrada se analiza, no se ejecuta ni se comprueba por tipos.
declare struct ExpresionECMA {
  kind: string;
  operator?: string;
  right?: ExpresionECMA;
}

declare struct DeclaradorECMA {
  init?: ExpresionECMA;
}

declare struct SentenciaECMA {
  kind: string;
  declarations?: DeclaradorECMA[];
}

declare struct ProgramaECMA {
  kind: string;
  body: SentenciaECMA[];
}

declare module "craftscript" {
  fn parseEcmaSource(source: string, filePath: string): ProgramaECMA;
}

import { parseEcmaSource } from "craftscript";

const source = "const potencia = 2 ** 3 ** 2; const texto = `Hola ${nombre}`; const doble = n => n * 2; if (doble(3)) /a/.test('a');";
const ast = parseEcmaSource(source, "demo.ts");

print("AST: " + ast.kind);
for (const statement in ast.body) {
  print(statement.kind);
}

const potencia = ast.body[0].declarations?.[0]?.init;
const texto = ast.body[1].declarations?.[0]?.init;
const doble = ast.body[2].declarations?.[0]?.init;
print("Potencia: " + (potencia?.operator ?? "-") + " / " + (potencia?.right?.operator ?? "-"));
print("Texto: " + (texto?.kind ?? "-"));
print("Doble: " + (doble?.kind ?? "-"));
