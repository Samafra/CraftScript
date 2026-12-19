import { Base, doble } from "./modelo.csc";

class Calculadora extends Base {
  constructor(valor: number);
  constructor(public readonly valor: number) {
    super(2);
  }

  resultado(): number;
  resultado(etiqueta: string): string;
  resultado(etiqueta?: string): number | string {
    const n = this.valor * this.factor;
    return etiqueta === undefined ? n : etiqueta + n;
  }
}

const c = new Calculadora(21);
console.log("Sobrecargas TypeScript: " + c.resultado() + ", " + doble("ok"));
