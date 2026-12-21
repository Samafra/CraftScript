import { identidad } from "./modelo.csc";
import type { Calculadora } from "./modelo.csc";

const calculadora: Calculadora = {
  calcular(n: number, extra: number = 0): number {
    return n + extra;
  }
};
const resultado = identidad(calculadora.calcular(42));
console.log(resultado);
