export interface Base {
  readonly id: number;
}
export interface Registro extends Base {
  nombre: string;
  nota?: string;
}
export type Estado = "activo" | "pendiente";
export type Fila = Registro & { estado: Estado };
