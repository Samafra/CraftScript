import type { Completo, Seleccion, Diccionario } from "./modelo.csc";

const incompleto: Completo<{ id?: number }> = {};
const ausente: Diccionario<"a" | "b", number> = { a: 42 };
const incorrecto: Diccionario<"a", number> = { a: "texto" };
type ClaveIncorrecta = Seleccion<{ id: number }, "otro">;
