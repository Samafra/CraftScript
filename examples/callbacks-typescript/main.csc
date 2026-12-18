import { aplicar } from "./calculos.csc"

type Transformador = (valor: number) => number
type Operaciones = {
  ejecutar(valor: number, transformar?: Transformador): number
}

const operaciones: Operaciones = {
  ejecutar(valor, transformar) {
    return aplicar(valor, transformar)
  }
}

const preparar = (base: number): (extra: number) => number => extra => base + extra
const resultado: number = operaciones.ejecutar(21, preparar(21))
console.log("Callbacks TypeScript: " + resultado)
