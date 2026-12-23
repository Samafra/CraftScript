import { identidad, limitar } from "./modelo.csc";
import type { Caja, Par } from "./modelo.csc";

type CajaNumero = Caja<number>;
type ParNumero = Par<number>;

const caja: CajaNumero = { valor: 42 };
const par: ParNumero = { primero: 42, segundo: 42 };
const resultado = identidad<number>(42);
const literal = limitar<42>(42);
const especializada = identidad<number>;
const aplicacion = especializada(42);

console.log(caja.valor);
console.log(par.segundo);
console.log(resultado);
console.log(literal);
console.log(aplicacion);
