import { leer } from "./modelo.csc";
import type { Claves, Identificador, Valor } from "./modelo.csc";

type Registro = { id: 42; etiqueta?: string };
type Campo = Claves<Registro>;
type Id = Valor<Registro, "id">;
type Todos = Valor<Registro>;

const clave: Campo = "id";
const inferido = leer({ id: 42 }, "id");
const literal = leer({ id: 42 } as const, "id");
const explicito = leer<{ id: 42 }, "id">({ id: 42 }, "id");
const especializado = leer<{ id: 42 }, "id">;
const directo = especializado({ id: 42 }, "id");
const valor: Id = 42;
const restringido: Identificador<{ id: 42; extra: string }> = 42;

console.log(inferido);
console.log(literal);
console.log(explicito);
console.log(directo);
console.log(valor);
console.log(restringido);
