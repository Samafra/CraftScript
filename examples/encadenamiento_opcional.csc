struct Usuario {
  nombre: string;
  correo?: string;
}

fn buscar(existe: boolean): Usuario | null {
  if (existe) {
    return Usuario { nombre: "Ada", correo: "ada@example.com" };
  }
  return null;
}

let ausente = buscar(false);
print(ausente?.nombre);
let presente = buscar(true);
print(presente?.correo?.toUpperCase());

let fila: [number, string] | null = [7, "hola"];
print(fila?.[0]);
let doble: ((number) => number) | null = (n: number) => n * 2;
print(doble?.(21));
