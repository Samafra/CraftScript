// Alias transparentes: el tipo original conserva todas sus reglas.
type Identificador = number;
type Opcional<T> = T | null;
type Lista<T> = T[];
type Etiquetas = Lista<string>;

fn buscar(id: Identificador): Opcional<string> {
  if (id == 1) {
    return "CraftScript";
  }
  return null;
}

let etiquetas: Etiquetas = ["tipos", "alias"];
let nombre: Opcional<string> = buscar(1);
if (nombre != null) {
  etiquetas.push(nombre);
}
print(etiquetas.join(", "));
