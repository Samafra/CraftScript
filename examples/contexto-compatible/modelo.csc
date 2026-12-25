export type Transformacion = (valor: number) => number;

export function aplicar(fn: Transformacion): number {
  return fn(42);
}

export class Caja {
  valor: number;
  constructor(fn: Transformacion) {
    this.valor = fn(42);
  }
}
