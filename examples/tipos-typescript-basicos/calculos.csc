// I.3.A: anotaciones sintácticas del perfil compatible.
export function sumar(base: number = 20, extra?: number, ...otros: number[]): number {
  return base + (extra ?? 0) + otros.reduce((s: number, n: number): number => s + n, 0)
}
