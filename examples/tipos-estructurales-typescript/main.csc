import { calcular } from "./modelo.csc"

type Opciones = { activo: boolean; etiqueta?: string }
type Resultado = { puntuacion: number } & { readonly nombre: string }
type Fila = readonly [nombre: string, puntuacion: number, bonus?: number]

const opciones: Opciones = { activo: true }
const fila: Fila = ["CraftScript", 40, 2]
const resultado: Resultado = calcular(fila)
console.log("Tipos estructurales: " + (opciones.activo ? resultado.puntuacion : 0))
