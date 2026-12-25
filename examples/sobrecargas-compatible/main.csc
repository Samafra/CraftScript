import { convertir, elegir, Caja, CajaEspecial } from "./modelo.csc";

const numero = convertir(42);
const texto = convertir("42");
const especifico = elegir("respuesta");
const caja = new Caja("42");
const metodo = caja.obtener(42);
const derivada = new CajaEspecial(42);

console.log(numero);
console.log(texto);
console.log(especifico);
console.log(metodo);
console.log(derivada.extra);
