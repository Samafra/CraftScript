export type Caja<T> = { valor: T };

export interface Par<T extends number, U extends T = T> {
  primero: T;
  segundo: U;
}

export function identidad<T>(valor: T): T {
  return valor;
}

export function limitar<T extends number>(valor: T): T {
  return valor;
}
