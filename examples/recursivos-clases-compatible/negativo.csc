import {Caja} from "./modelo.csc";
import type {Nodo} from "./modelo.csc";
const nodo:Nodo<number>={valor:42,siguiente:{valor:"error"}};
const caja=new Caja<42>(43);
const texto:string=new Caja<number>(42);
