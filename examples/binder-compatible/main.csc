// Un solo nombre, dos contribuciones en espacios diferentes.
type Datos = number;
const Datos = 21;

interface Registro { valor: number }
interface Registro { etiqueta: string }

function identidad<T>(valor: T): T {
  return valor;
}

// Los dos cuerpos comparten exportaciones, no los miembros privados.
namespace Estado {
  const privado = 1;
  export const base = Datos;
}
namespace Estado {
  const privado = 2;
  export function doble(): number {
    return base * 2;
  }
}

const registro: Registro = { valor: identidad(Estado.doble()), etiqueta: "ok" };
console.log("Binder I.4.A: " + registro.valor + ", " + registro.etiqueta);
