abstract class Base {
  abstract calcular(): number;
}
class Incompleta extends Base {}
class Fila {
  constructor(public readonly id: number, private secreto: string = "x") {}
  medida(): number { return this.id; }
}
new Base();
new Fila("incorrecto");
const fila = new Fila(42);
fila.id = 7;
fila.secreto;
