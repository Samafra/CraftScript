import { aplicar, Caja } from "./modelo.csc";
import type { Transformacion } from "./modelo.csc";

const identidad: Transformacion = desdeVariable => desdeVariable;
const directo = aplicar(desdeLlamada => desdeLlamada);
const caja = new Caja(desdeConstructor => desdeConstructor);
const opciones: { convertir: Transformacion } = {
  convertir: desdeObjeto => desdeObjeto
};
const valido = (desdeContrato => desdeContrato) satisfies Transformacion;
const lista: [Transformacion] = [desdeTupla => desdeTupla];

console.log(identidad(42));
console.log(directo);
console.log(caja.valor);
console.log(opciones.convertir(42));
console.log(valido(42));
console.log(lista[0](42));
