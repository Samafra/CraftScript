import { inicial } from "./modelo.csc";

// Referencia exclusivamente de tipo: no crea una dependencia de ejecución.
type Base = import("./modelo.csc").Modelo;
type Editable<T> = { -readonly [K in keyof T]-?: T[K] };
type Resultado<T> = T extends { valor: infer U } ? U : never;
type Acceso = Base["valor"];
type Eventos = `${keyof Base & string}Actualizado`;
type Lectores<T> = { [K in keyof T as `leer${Capitalize<K & string>}`]: () => T[K] };
type Inicializador = typeof inicial;

const obtener: Inicializador = inicial;
const datos: Editable<Base> = { valor: obtener() };
const evento: Eventos = "valorActualizado";
const lectores: Lectores<Base> = {
  leerValor: () => datos.valor
};
const valor: Acceso = lectores.leerValor();
const resultado: Resultado<Base> = evento === "valorActualizado" ? valor * 2 : 0;
console.log("Tipos avanzados TypeScript: " + resultado);
