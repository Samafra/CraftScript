import type { Id, Medible } from "./contrato.csc";

export class Base {
  constructor(public readonly id: Id) {}
}

export class Fila extends Base implements Medible {
  medida(): Id { return this.id; }
}

export function identidad(n: Id): Id { return n; }
