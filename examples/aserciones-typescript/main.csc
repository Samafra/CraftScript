import { inicial, comprobar } from "./modelo.csc";

type Modelo = import("./modelo.csc").Modelo;

let entrada!: unknown;
entrada = inicial();
comprobar(entrada);
const modelo = entrada as Modelo;
const datos = { valor: modelo.valor! } satisfies Modelo;
const factor = [2] as const;
const resultado = <number>(datos.valor * factor[0]);

console.log("Aserciones TypeScript: " + resultado);
