// I.3.B: el alias exportado existe en el AST, no en el namespace ESM.
export type Esquema = {
  readonly nombre: string
  puntuacion: number
  bonus?: number
}

type Fila = readonly [nombre: string, puntuacion: number, bonus?: number]

export function calcular(fila: Fila): Esquema {
  const [nombre, puntuacion, bonus] = fila
  return { nombre, puntuacion: puntuacion + (bonus ?? 0) }
}
