// I.3.D: se exporta el contrato del AST, nunca como valor en ESM.
export interface Puntuacion {
  readonly valor: number
  calcular(): number
}

export function inicial(): number {
  return 21
}
