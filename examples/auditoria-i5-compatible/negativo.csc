import {Caja,elegir} from "./modelo.csc";
import type {Nodo,Vista,Elemento} from "./contrato.csc";

const nodo:Nodo<number>={valor:42,siguiente:{valor:"error"}};
const caja=new Caja<42>(43);
const campos:Vista<{id:number}>={getId:"error"};
const literal:Elemento<readonly [42]>=43;
elegir(false);
const resultado:string=6*7;
