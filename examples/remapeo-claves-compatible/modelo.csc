export type Publico<T> = {
  [K in keyof T as K extends "secreto" ? never : K]: T[K]
};
export type Prefijo<T> = {
  [K in keyof T as `dato_${K & string}`]: T[K]
};
export type Unificado<K extends string> = { [P in K as "valor"]: P };
