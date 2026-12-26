export interface Registro {
  id: number;
  etiqueta?: string;
  0: number;
  detalle: { valor: number };
}

export type Campo = keyof Registro;
export type Id = Registro["id"];
export type Entrada = readonly [number, string?];

export function obtenerId(registro: Registro): Id {
  return registro.id;
}
