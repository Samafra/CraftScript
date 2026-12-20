import { Datos } from "./modelo.csc";

const registro: Datos.Registro = { valor: Datos.incrementar(2) };
console.log("Namespaces TypeScript: " + registro.valor + ", " + Datos.Estado.etiqueta);
