import { Fila } from "./modelo.csc";
import type { Debil } from "./contrato.csc";

const debil: Debil = {} as { (n: number): number };
new Fila("incorrecto");
const fila = new Fila(42);
fila.id = 7;
