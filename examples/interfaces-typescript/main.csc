import { inicial } from "./modelo.csc"

interface Identificado {
  readonly nombre: string
}

interface Acumulador {
  sumar(extra: number): this
}

interface Resultado extends Identificado, Acumulador {
  calcular(): number
}

class Contador implements Resultado {
  nombre: string
  valor: number

  constructor(nombre: string, valor: number) {
    this.nombre = nombre
    this.valor = valor
  }

  sumar(extra: number): this {
    this.valor += extra
    return this
  }

  calcular(): number {
    return this.valor
  }
}

const resultado: Resultado = new Contador("CraftScript", inicial()).sumar(21)
console.log("Interfaces TypeScript: " + resultado.calcular())
