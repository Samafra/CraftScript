import type { Modelo } from "./tipos.csc";

export type Factor = number;
export type { Modelo } from "./tipos.csc";

export function inicial(): Modelo {
  return { valor: 21 };
}
