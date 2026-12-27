import {Caja,extraer,elegir,esNumero} from "./modelo.csc";
import type {Nodo,Vista,Elemento,Leer} from "./contrato.csc";

type Numero=Leer<Nodo<number>,"valor">;
type Literal=Elemento<readonly [42]>;
type Campos=Vista<{readonly id:42;nombre?:string}>;
const nodo:Nodo<number>={valor:42,siguiente:{valor:1}};
const campos:Campos={getId:42};
const caja=new Caja(42);
const inferido=extraer(new Caja(42));
const elegido=elegir(42);
function normalizar(n:unknown):number {
  if(esNumero(n))return n;
  return 0;
}
const resultado=normalizar(elegido);
const total=6*7;
const literal:Literal=42;
console.log(String(caja.get()));
console.log(String(resultado));
console.log(String(total));
