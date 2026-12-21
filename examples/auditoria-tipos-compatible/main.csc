import { Fila, identidad } from "./modelo.csc";
import type { Opciones, Medible } from "./contrato.csc";

const opciones: Opciones = { a: 42 };
const fila = new Fila(42);
const contrato: Medible = fila;
const resultado = identidad(fila.medida());
console.log(resultado);
