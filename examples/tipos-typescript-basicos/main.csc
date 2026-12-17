import { sumar } from "./calculos.csc"

class Calculadora {
  #factor: number = 2
  aplicar(n: number): number {
    return n * this.#factor
  }
}

const valores: (number | null)[] = [1, null, 0]
const normalizados = valores.map((n: number | null): number => n ?? 0)
const resultado: number = new Calculadora().aplicar(sumar(undefined, undefined, ...normalizados))
console.log("Sintaxis TypeScript: " + resultado)
