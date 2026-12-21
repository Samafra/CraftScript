import type { Estado, Fila } from "./modelo.csc";
const estado: Estado = "activo";
const fila: Fila = { id: 42, nombre: "CraftScript", estado: "activo" };
const datos: readonly [number, string?] = [42, "ok"];
const ids: number[] = [42, 7];
console.log(fila.id);
