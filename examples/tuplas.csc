// Cada posición tiene su propio tipo y la longitud es fija.
type Registro = [number, string, boolean];

fn crear(id: number, nombre: string): Registro {
  return [id, nombre, true];
}

let registro: Registro = crear(1, "CraftScript");
registro[0] += 1;
let [id, nombre, activo] = registro;

print(`${id}: ${nombre}`);
print(activo);
print(registro.length);

// El resto conserva los tipos y el número de posiciones.
let [primero, ...resto] = registro;
let detalles: [string, boolean] = resto;
print(detalles.join(", "));

// Para modificar la longitud, se crea una copia independiente como array.
let valores: (number | string | boolean)[] = [...registro];
valores.push("nuevo");
print(valores.length);
