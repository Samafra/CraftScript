export function convertir(valor: number): number;
export function convertir(valor: string): string;
export function convertir(valor: any): any {
  return valor;
}

export function elegir(valor: string): string;
export function elegir(valor: "respuesta"): number;
export function elegir(valor: any): any {
  if (valor === "respuesta") return 42;
  return valor;
}

export class Caja {
  valor: number = 42;

  constructor(entrada: number);
  constructor(entrada: string);
  constructor(entrada: any) {}

  obtener(entrada: number): number;
  obtener(entrada: string): string;
  obtener(entrada: any): any {
    return entrada;
  }
}

export class CajaEspecial extends Caja {
  extra: number = 42;
}
