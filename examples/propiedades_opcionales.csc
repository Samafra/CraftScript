struct Usuario {
  id: number;
  nombre: string;
  correo?: string;
  activo?: boolean;
}

let usuario = Usuario { id: 1, nombre: "Ada" };
const inicial = usuario.correo;
if (inicial == null) {
  print("Sin correo");
}

usuario.correo = "ada@example.com";
const correo = usuario.correo;
if (correo != null) {
  print(correo);
}

let copia = Usuario { ...usuario, correo: null };
let { correo: eliminado } = copia;
if (eliminado == null) {
  print("Correo eliminado");
}

struct Caja<T> { valor?: T; }
let caja = Caja<number> {};
caja.valor = 42;
print(caja.valor);
