import type { Parcial, Completo, Seleccion, Diccionario, SoloLectura } from "./modelo.csc";

type Registro = { readonly id: 42; etiqueta?: string };
type Vista = Seleccion<Registro, "id">;
type Opcional = Parcial<Registro>;
type Obligatorio = Completo<Registro>;
type Lectura = SoloLectura<Registro>;
type Pares = Diccionario<"a" | "b", number>;

const vista: Vista = { id: 42 };
const opciones: Opcional = {};
const completo: Obligatorio = { id: 42, etiqueta: "Craft" };
const lectura: Lectura = { id: 42 };
const pares: Pares = { a: 20, b: 22 };

console.log(vista.id);
console.log(completo.etiqueta);
console.log(pares.a + pares.b);
