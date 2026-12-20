// Alias de valor local: conserva la identidad del objeto.
namespace Datos {
  export namespace Estado {
    export let valor = 40;
    export function incrementar(paso: number): number {
      valor += paso;
      return valor;
    }
  }
}

export import Estado = Datos.Estado;
export import Instantanea = Datos.Estado.valor;

// Estas declaraciones solo describen tipos, sin solicitudes de ejecución.
import type Externo = require("servicio-externo");
declare module "servicio-legacy" {
  function consultar(): number;
  export = consultar;
}
