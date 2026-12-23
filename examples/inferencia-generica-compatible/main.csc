import { identidad, caja, leer, primero } from "./modelo.csc";

const literal = identidad(42);
let ampliado = identidad(42);
const registro = caja(42);
const limitado = leer({ valor: 42 });
const elemento = primero([42, 42]);

console.log(literal);
console.log(ampliado);
console.log(registro.valor);
console.log(limitado);
console.log(elemento);
