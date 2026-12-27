export type Nodo<T>={valor:T;siguiente?:Nodo<T>};
export class Caja<T>{
  constructor(public valor:T){}
  get():T{return this.valor;}
}
export function extraer<T>(c:Caja<T>):T{return c.valor;}
