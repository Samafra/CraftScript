// I.3.E: parámetros, restricciones, defaults y métodos genéricos.
export interface Contenedor<T> {
  valor: T
}

export type Transformador<T, U = T> = (valor: T) => U

export class Caja<T> implements Contenedor<T> {
  valor: T

  constructor(valor: T) {
    this.valor = valor
  }

  transformar<U>(operacion: Transformador<T, U>): Caja<U> {
    return new Caja<U>(operacion(this.valor))
  }
}

export function identidad<const T>(valor: T): T {
  return valor
}
