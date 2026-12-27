import type { Publico, Prefijo, Unificado } from "./modelo.csc";

type Registro = { readonly id: 42; etiqueta?: string; secreto: boolean };
type Vista = Publico<Registro>;
type Datos = Prefijo<Vista>;
type Alternativas = Unificado<"a" | "b">;
type Claves = keyof Datos;

const vista: Vista = { id: 42 };
const datos: Datos = { dato_id: 42, dato_etiqueta: "Craft" };
const alternativas: Alternativas = { valor: "b" };
const clave: Claves = "dato_id";

console.log(vista.id);
console.log(datos.dato_etiqueta);
console.log(alternativas.valor);
