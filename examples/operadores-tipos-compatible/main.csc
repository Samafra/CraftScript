import { obtenerId } from "./modelo.csc";
import type { Campo, Entrada, Id, Registro } from "./modelo.csc";

const clave: Campo = "id";
const registro: Registro = { id: 42, 0: 42, detalle: { valor: 42 } };
const resultado: Id = obtenerId(registro);
const posicion: Registro[0] = 42;
const detalle: Registro["detalle"]["valor"] = 42;
const entrada: Entrada = [42];
const primero: Entrada[0] = 42;

const config = { valor: 42, etiqueta: "demo" } as const;
type ClaveConfig = keyof typeof config;
type ValorConfig = (typeof config)["valor"];
const claveConfig: ClaveConfig = "valor";
const literal: ValorConfig = 42;

console.log(resultado);
console.log(posicion);
console.log(detalle);
console.log(primero);
console.log(literal);
