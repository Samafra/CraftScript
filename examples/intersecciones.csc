// Cada instancia debe satisfacer todos los contratos de la intersección.
interface Identificable {
  id: number;
}

interface Nombrable {
  nombre: string;
  fn describir(): string;
}

type Registro = Identificable & Nombrable;

struct Usuario {
  id: number;
  nombre: string;
  fn describir(): string {
    return this.nombre;
  }
}

fn presentar(registro: Registro): string {
  return `${registro.id}: ${registro.describir()}`;
}

let registro: Registro = Usuario { id: 1, nombre: "CraftScript" };
registro.id += 1;
print(presentar(registro));

// La intersección también restringe un conjunto de literales.
type Codigo = (200 | 404 | "error") & number;
let codigo: Codigo = 404;
print(codigo);
