import { Caja, identidad } from "./modelo.csc"

interface Valor<T> {
  valor: T
}

interface Resultado<T = number> extends Valor<T> {}

class CajaNumerica extends Caja<number> {}

function obtener<T extends Valor<number>>(caja: T): number {
  return caja.valor
}

const conservar = <T,>(valor: T): T => identidad<T>(valor)
const valor: Resultado<number> = new CajaNumerica(21)
const caja = new Caja<number>(conservar<number>(valor.valor))
const resultado = caja.transformar<number>(n => n * 2)
console.log("Genéricos TypeScript: " + obtener(resultado))
