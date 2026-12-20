// Cada declaración fusionada conserva sus propios miembros privados.
export namespace Datos {
  export interface Registro { valor: number }
  export let valor = 40;
  export namespace Estado {
    export const etiqueta = "ok";
  }
}

export namespace Datos {
  export function incrementar(paso: number): number {
    valor += paso;
    return valor;
  }
}

// Este módulo ambiental solo describe tipos; no se carga en ejecución.
declare module "servicio-externo" {
  export interface Respuesta { total: number }
}
