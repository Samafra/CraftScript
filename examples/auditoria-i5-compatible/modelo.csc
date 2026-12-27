export class Caja<T>{
  constructor(public readonly valor:T){}
  get():T{return this.valor;}
}
export function extraer<T>(caja:Caja<T>):T{return caja.valor;}
export function elegir(n:number):number;
export function elegir(n:string):string;
export function elegir(n:number|string):number|string{return n;}
export function esNumero(n:unknown):n is number{return typeof n==="number";}
