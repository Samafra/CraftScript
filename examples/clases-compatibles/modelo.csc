export interface Medible {
  medida(): number;
}

export abstract class Base implements Medible {
  constructor(public readonly id: number) {}
  abstract medida(): number;
}

export class Fila extends Base {
  static readonly categoria = "fila";
  override medida(): number {
    return this.id;
  }
}
