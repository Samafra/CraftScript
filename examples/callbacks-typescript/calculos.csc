// I.3.C: el callback y la firma de llamada son tipos, no valores ESM.
export type Transformador = (valor: number) => number

export function aplicar(valor: number, transformar: Transformador = (n: number): number => n * 2): number {
  return transformar(valor)
}
