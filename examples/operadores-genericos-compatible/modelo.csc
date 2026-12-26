export type Claves<T> = keyof T;
export type Valor<T, K extends keyof T = keyof T> = T[K];
export type Identificador<T extends { id: number }> = T["id"];

export function leer<T, K extends keyof T>(objeto: T, clave: K): T[K] {
  return objeto[clave];
}
