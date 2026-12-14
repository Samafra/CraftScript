// Contrato omitible no anulable para el callback de una entrada opcional.
type Accion<T, R> = (T=) => R;

struct Trabajo<T, R> {
  accion?: Accion<T, R>;
  datos?: T[];
}

fn ejecutar<T, R>(trabajo?: Trabajo<T, R>, valor?: T): R | null {
  if (valor == null) {
    return trabajo?.accion?.();
  }
  return trabajo?.accion?.(valor);
}

let llamadas = 0;
fn siguiente(): number {
  llamadas += 1;
  return llamadas;
}

let trabajo = Trabajo<number, number> {
  accion: (n = siguiente()) => n * 2,
  datos: [10, 20, 30]
};

print(ejecutar<number, number>());
print(llamadas);
print(ejecutar(trabajo));
print(llamadas);
print(ejecutar(trabajo, 0));
print(llamadas);

fn identidad<T>(valor: T): T {
  return valor;
}
print(trabajo?.datos?.map(identidad)?.[1]);

fn etiqueta(valor: string | null = "Predeterminado"): string | null {
  return valor;
}
print(etiqueta());
print(etiqueta(null));

// La entrada de la flecha devuelta depende del segundo callback.
fn construir<T, U, R>(valor: T, crear: (T) => ((U) => R), producir: (T) => U): R {
  return crear(valor)(producir(valor));
}
print(construir(123, (a) => (b) => b.length, (n) => n.toString()));

async fn consultar(trabajo?: Trabajo<number, Promise<number>>): Promise<number | null> {
  return await trabajo?.accion?.();
}
async fn main(): Promise<void> {
  let tarea = Trabajo<number, Promise<number>> { accion: async (n = 42) => n };
  print(await consultar());
  print(await consultar(tarea));
}
main();
