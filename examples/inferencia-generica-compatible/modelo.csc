export function identidad<T>(valor: T): T {
  return valor;
}

export function caja<T>(valor: T): { valor: T } {
  return { valor };
}

export function leer<T extends number>(entrada: { valor: T }): T {
  return entrada.valor;
}

export function primero<T>(valores: T[]): T {
  return valores[0];
}
