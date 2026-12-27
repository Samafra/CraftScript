import type { Elemento, Id, Accesores } from "./modelo.csc";

const numero: Elemento<readonly [42]> = 43;
const id: Id<"id_42"> = "42";
const vista: Accesores<{ id: number }> = {};
const prefijo: `id_${string}` = "incorrecto";
