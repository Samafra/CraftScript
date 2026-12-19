import { Base } from "./modelo.csc";

class Calculadora extends Base {
  public etiqueta?: string;
  override resultado(): number {
    return this.n * 2;
  }
}

const c = new Calculadora();
console.log("Declaraciones TypeScript: " + c.resultado());
