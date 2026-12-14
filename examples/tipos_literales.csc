// El valor debe pertenecer exactamente al conjunto anotado.
type Estado = "pendiente" | "activo" | "finalizado";
type Codigo = 200 | 404 | -1;

fn describir(estado: Estado): string {
  // Todos los valores de Estado están cubiertos; no hace falta el comodín.
  return match (estado) {
    "pendiente" => "Pendiente",
    "activo" => "Activo",
    "finalizado" => "Finalizado"
  };
}

fn comprobar(codigo: Codigo): string {
  if (codigo == 200) {
    let correcto: 200 = codigo;
    return correcto.toString();
  }
  let error: 404 | -1 = codigo;
  return error.toString();
}

let estado: Estado = "activo";
let disponible: true = true;
let codigos: Codigo[] = [200, 404];
codigos.push(-1);
if (disponible) {
  print(describir(estado));
  print(comprobar(codigos[0]));
  print(codigos.join(", "));
}
