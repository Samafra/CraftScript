import type { Elemento, Retorno, Valor, Id, Accesores } from "./modelo.csc";

type Numero = Elemento<readonly [42]>;
type Texto = Retorno<(id: number) => "Craft">;
type Dato = Valor<{ valor: number }>;
type Identificador = Id<"id_42">;
type Vista = Accesores<{ readonly id: 42; nombre?: string }>;

const numero: Numero = 42;
const texto: Texto = "Craft";
const dato: Dato = 42;
const id: Identificador = 42;
const vista: Vista = { getId: 42 };
console.log(numero);
console.log(texto);
console.log(id);
