// Cada posición selecciona la contribución del espacio correspondiente.
type Datos = number;
const Datos = 21;

namespace Estado {
  export const base: Datos = Datos;
}
namespace Estado {
  export function doble(): Datos {
    return base * 2;
  }
}
const resultado = Estado.doble();
console.log(resultado);
