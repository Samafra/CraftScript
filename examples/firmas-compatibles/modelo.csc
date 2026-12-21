export interface Calculadora {
  calcular(n: number, extra?: number): number;
}
export function identidad(n: number): number {
  return n;
}
