export interface Modelo {
  valor: number;
}

export function inicial(): unknown {
  return { valor: 21 };
}

// Las comprobaciones de ejecución son las que escribe el programador.
export function esModelo(v: unknown): v is Modelo {
  return typeof v === "object" && v !== null && "valor" in v &&
    typeof (v as Modelo).valor === "number";
}

export function comprobar(v: unknown): asserts v is Modelo {
  if (!esModelo(v)) throw Error("Modelo no válido");
}
