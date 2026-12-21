import { Fila } from "./modelo.csc";
import type { Medible } from "./modelo.csc";

const fila = new Fila(42);
const contrato: Medible = fila;
const resultado = fila.medida();
console.log(resultado);
