// Inferencia de la entrada y del resultado del callback.
type Transformar<T, R> = (T) => R;

fn aplicar<T, R>(valor: T, accion: Transformar<T, R>): R {
  return accion(valor);
}
print(aplicar(21, (n) => n * 2));
print(aplicar("CraftScript", (s) => s.length));

// Una función genérica puede reutilizarse como callback.
fn identidad<T>(valor: T): T {
  return valor;
}
print(aplicar(7, identidad));
print(aplicar("Hola", identidad));

// Un callback puede devolver otro callback que captura un binding.
fn crearMultiplicador(factor: number): (number) => number {
  return (valor) => valor * factor;
}
let triple = crearMultiplicador(3);
print(triple(5));

// Los callbacks de un struct genérico se contextualizan al inferir sus campos.
struct Operacion<T, R> {
  dato: T;
  accion: (T) => R;

  fn ejecutar(): R {
    return this.accion(this.dato);
  }
}
let op = Operacion { accion: (n) => n.toString(), dato: 123 };
print(op.ejecutar());

let numeros = [10, 20, 30];
print(numeros.map(identidad)[2]);
print(numeros.filter((n) => n > 10).length);

// Defaults y encadenamiento opcional conservan sus contratos.
fn sumar(valor: number, extra: number = 5): number {
  return valor + extra;
}
print(aplicar(10, sumar));
let ausente: ((number) => number) | null = null;
print(ausente?.(10));

// Un callback asíncrono conserva el tipo de la promesa y su resultado.
async fn aplicarAsync<T, R>(valor: T, cb: (T) => Promise<R>): Promise<R> {
  return await cb(valor);
}

async fn main(): Promise<void> {
  print(await aplicarAsync(21, async (n) => n * 2));
  let promesas = numeros.map(async (n) => n + 1);
  print(await promesas[0]);
}
main();
