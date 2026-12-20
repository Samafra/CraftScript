import { Estado, Etiqueta } from "./modelo.csc";

const estado: Estado = Estado.Procesado;
console.log("Enumeraciones TypeScript: " + estado + ", " + Estado[estado] + ", " + Etiqueta.Correcto);
