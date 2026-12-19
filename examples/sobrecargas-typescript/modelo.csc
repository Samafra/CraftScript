// Las sobrecargas describen llamadas; solo la implementación se emite.
export function doble(valor: number): number;
export function doble(valor: string): string;
export function doble(valor: number | string): number | string {
  return typeof valor === "number" ? valor * 2 : valor + valor;
}

export class Base {
  constructor(protected readonly factor: number) {}
}
