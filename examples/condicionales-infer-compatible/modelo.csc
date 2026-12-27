export type Elemento<T> = T extends readonly (infer U)[] ? U : never;
export type Retorno<T> = T extends (...args: any[]) => infer R ? R : never;
export type Valor<T> = T extends { valor: infer V } ? V : never;
export type Id<T> = T extends `id_${infer N extends number}` ? N : never;
export type Accesores<T> = { [K in keyof T as `get${Capitalize<K & string>}`]: T[K] };
