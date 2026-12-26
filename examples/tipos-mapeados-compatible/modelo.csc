export type Parcial<T> = { [K in keyof T]?: T[K] };
export type Completo<T> = { [K in keyof T]-?: T[K] };
export type Seleccion<T, K extends keyof T> = { [P in K]: T[P] };
export type Diccionario<K extends string | number, V> = { [P in K]: V };
export type SoloLectura<T> = { readonly [K in keyof T]: T[K] };
