import { sumar } from "./numeros.csc";
const datos = { valores: [3, 7, 11] };
console.log("Perfil compatible: " + sumar(datos?.valores ?? []));
