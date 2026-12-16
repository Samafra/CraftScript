// I.2.F: inspección sintáctica de clases ECMAScript desde el perfil nativo.
declare struct NodoECMA {
  kind: string;
  name?: string;
  body?: CuerpoECMA;
  declaration?: NodoECMA;
  superClass?: NodoECMA;
  key?: NodoECMA;
  methodKind?: string;
  declarations?: NodoECMA[];
  init?: NodoECMA;
  properties?: NodoECMA[];
}

declare struct CuerpoECMA {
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

// No se define Base ni se ejecuta la clase; se analiza su sintaxis.
const source = "export class Caja extends Base { #valor=1; static total=0; static { this.total++; } constructor(x=2) { super(x); this.#valor=x; } get valor() { return this.#valor; } set valor(x) { this.#valor=x; } async cargar() { return await fetch(); } } const instancia=new Caja(3); const obj={metodo(){return super.metodo();}}; export default class {}";

const ast = parseEcmaSource(source, "clases.mjs");
print("AST: " + ast.kind);
for (const statement in ast.body) {
  print(statement.kind);
}

const caja = ast.body[0].declaration;
const miembros = caja?.body?.body;
const campo = miembros?.[0];
const bloque = miembros?.[2];
const ctor = miembros?.[3];
const getter = miembros?.[4];
const setter = miembros?.[5];
const instancia = ast.body[1].declarations?.[0]?.init;
const objeto = ast.body[2].declarations?.[0]?.init;
print("Herencia: " + (caja?.superClass?.name ?? "-"));
print("Privado: " + (campo?.key?.kind ?? "-"));
print("Estatico: " + (bloque?.kind ?? "-"));
print("Constructor: " + (ctor?.methodKind ?? "-"));
print("Accesores: " + (getter?.methodKind ?? "-") + " / " + (setter?.methodKind ?? "-"));
print("Instancia: " + (instancia?.kind ?? "-"));
print("Metodo objeto: " + (objeto?.properties?.[0]?.kind ?? "-"));
