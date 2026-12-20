// Los alias enlazan símbolos locales, no crean otra declaración del destino.
namespace Datos {
  export namespace Registro {
    export interface Tipo { valor: number }
    export const base = 21;
    const privado = 1;
  }
}
namespace Datos {
  export namespace Registro {
    export function doble(): number {
      return base * 2;
    }
  }
}

import Local = Datos.Registro;
export import Publico = Local;
const resultado: Publico.Tipo = { valor: Publico.doble() };
console.log(resultado.valor);
