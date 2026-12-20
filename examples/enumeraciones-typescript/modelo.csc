// Los enum ordinarios tienen un objeto de ejecución además del tipo.
export enum Estado {
  Inicio = 21,
  Procesado = Inicio * 2,
}

export enum Estado {
  Terminado = 43,
}

export enum Etiqueta {
  Correcto = "ok",
  Error = "error",
}

// Una declaración ambiental no crea un objeto ni un export ESM.
export declare enum Externo { Pendiente = 1 }
