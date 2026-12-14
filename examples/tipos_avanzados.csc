// Composición de alias, literales, intersecciones, tuplas y opcionales.
type Estado = ("abierto" | "cerrado" | 404) & string;
type Datos<T> = [Estado, T];

interface Identificable {
  id: number;
}
interface ConDatos<T> {
  datos?: Datos<T>;
}
type Vista<T> = Identificable & ConDatos<T>;

struct Registro<T> {
  id: number;
  datos?: Datos<T>;
}

fn crear<T>(id: number, valor: T): Registro<T> {
  return Registro<T> { id: id, datos: ["abierto", valor] };
}

let registro: Vista<string> = crear(7, "Ada");
const datos = registro.datos;
if (datos != null) {
  let [estado, nombre] = datos;
  let mensaje = match (estado) {
    "abierto" => nombre.toUpperCase(),
    "cerrado" => nombre
  };
  print(mensaje);
  print(registro.id);
}

registro.datos = null;
let copia = Registro<string> { ...registro };
if (copia.datos == null) {
  print("Sin datos");
}
