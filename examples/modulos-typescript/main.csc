import type Resultado from "./tipos.csc";
import type * as Tipos from "./tipos.csc";
import { inicial, type Factor } from "./modelo.csc";

export type * from "./tipos.csc";
export type * as Contratos from "./tipos.csc";
export { type Factor } from "./modelo.csc";

const modelo: Tipos.Modelo = inicial();
const factor: Factor = 2;
const resultado: Resultado = { total: modelo.valor * factor };

console.log("Módulos TypeScript: " + resultado.total);
