import { identidad, valor } from "./estado.mjs";
import { identidad as otra, valor as valorPuente, incrementar } from "./puente.js";

incrementar();
if (identidad !== otra || valor !== valorPuente) {
    throw new Error("Se ha duplicado la instancia del módulo ESM");
}
console.log("Auditoría ECMAScript:", valor * 2);
export const resultado = valor * 2;
