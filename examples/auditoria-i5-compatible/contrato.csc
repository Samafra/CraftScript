export type Nodo<T>={valor:T;siguiente?:Nodo<T>};
export type Vista<T>={[K in keyof T as `get${Capitalize<K & string>}`]:T[K]};
export type Elemento<T>=T extends readonly (infer U)[]?U:never;
export type Leer<T,K extends keyof T>=T[K];
